#!/bin/bash
#
# cron.sh — 系统指标采集器
#
# 用途：采集 CPU/内存/存储/网络/电池/服务/运行时长，输出为 dashboard.json
# 用法：cron.sh [输出路径，默认 ./dashboard.json]
# 依赖：lscpu / cpufreq sysfs / /proc/stat / top / free / uptime / getprop / ps（无需 root）
# 由 cron 每 30 秒调用一次
#
# 性能（本次优化，目标单次 < 2s）：
#   原实现单次约 7.9s，热点是「逐项 fork」：CPU 集群聚合每核/每集群各起 awk+sed+grep、
#   服务扫描逐行 echo|grep、25 个字段逐个 echo|xargs|sed 清洗、getprop 每次 4 次、
#   lscpu 全量解析、电池与 curl 串行。现改为：
#     1) 静态信息缓存：设备型号/品牌/Android/内核/CPU 型号 + lscpu 集群名映射
#        写入 ${TMPDIR:-/tmp}/.cron_static_cache，TTL 3600s，过期才重新采集；
#        每轮只保留一次 lscpu -e 取动态频率。
#     2) 公网 IPv6 单独缓存：TTL 300s；curl 缺失/失败/空结果不写缓存，字段仍为 "-"。
#     3) 电池（termux-api 通常数百 ms~2s）与 IPv6 后台并行采集，与其他指标重叠。
#     4) CPU 集群聚合、服务扫描、JSON 字段清洗改为单进程 awk 或 bash 内建，
#        不再逐核/逐字段 fork。
#   动态指标（CPU 使用率/内存/磁盘/电池/运行时长/服务列表）仍然每轮刷新。
#   缓存文件均先写本次运行独有临时文件再 mv 原子替换，cron 并发时互不污染。
set -uo pipefail

# 数字/日期固定用 C locale，避免非英文环境下 awk/printf/free/df/top 输出本地化
# （如 "," 小数点）导致 clean_num 判非法或拼出坏数（audit C3）。
export LC_ALL=C

OUTPUT="${1:-./dashboard.json}"

# FREE_OUT 仅在 free 命令存在时被赋值；提前置空，避免 set -u 下因 free 缺失
# 触发 unbound variable 使整份 dashboard.json 永不更新（audit H4/C1）。
FREE_OUT=""

# 本次运行独有的临时目录 + trap 清理：cron 每 30s 并发时互不污染，异常退出也不留残渣
# （audit C4/C5）。
RUN_TMP="${TMPDIR:-/tmp}/cron.$$"
OUT_TMP="${OUTPUT}.tmp.$$"
BAT_PID=""
IPV6_PID=""
cleanup() {
    # 后台采集任务（电池/IPv6）在异常退出时一并回收，避免残留进程
    [ -n "${BAT_PID:-}" ] && kill "$BAT_PID" 2>/dev/null
    [ -n "${IPV6_PID:-}" ] && kill "$IPV6_PID" 2>/dev/null
    rm -rf "$RUN_TMP" "$OUT_TMP" 2>/dev/null || true
}
trap cleanup EXIT
mkdir -p "$RUN_TMP"

# ============================================================
# 缓存文件位置与 TTL
#   STATIC_CACHE：几乎不变的信息（设备/系统/CPU 型号/lscpu 集群名映射）
#   IPV6_CACHE  ：公网 IPv6（外网查询，失败频繁，单独长 TTL）
# ============================================================
CACHE_DIR="${TMPDIR:-/tmp}"
STATIC_CACHE="${CACHE_DIR}/.cron_static_cache"
IPV6_CACHE="${CACHE_DIR}/.cron_ipv6_cache"
STATIC_TTL="${CRON_STATIC_TTL:-3600}"
IPV6_TTL="${CRON_IPV6_TTL:-300}"
NOW_EPOCH=$(date +%s 2>/dev/null || echo 0)

# 静态字段（缓存命中时由 load_static_cache 填充，否则由 compute_static 填充）
DEV_FULL=""
ANDROID_VER=""
KERNEL_VER=""
CPU_CORES=""
CPU_MODEL=""
LSCPU_MAP=""

# ============================================================
# 辅助函数
# ============================================================
sval() { echo "${1:-$2}"; }
fval() { awk "BEGIN { printf \"%.1f\", $1 }" 2>/dev/null || echo "$2"; }

# ARM CPU part → 核心微架构名称映射
map_cpu_part() {
    case "$1" in
        # ARM Cortex-A 系列
        0xd03) echo "Cortex-A53" ;;  0xd04) echo "Cortex-A35" ;;
        0xd05) echo "Cortex-A55" ;;  0xd07) echo "Cortex-A57" ;;
        0xd08) echo "Cortex-A72" ;;  0xd09) echo "Cortex-A73" ;;
        0xd0a) echo "Cortex-A75" ;;  0xd0b) echo "Cortex-A76" ;;
        0xd0c) echo "Cortex-A77" ;;  0xd0d) echo "Cortex-A78" ;;
        0xd0e) echo "Cortex-A78AE" ;;
        0xd41) echo "Cortex-A78C" ;;
        # ARM Cortex-X 系列
        0xd42) echo "Cortex-X2" ;;   0xd44) echo "Cortex-X1" ;;
        0xd48) echo "Cortex-X3" ;;   0xd4b) echo "Cortex-X4" ;;
        0xd4c) echo "Cortex-X925" ;; 0xd4f) echo "Cortex-X5" ;;
        # ARM Cortex-A 系列 (ARMv9 / 新一代)
        0xd43) echo "Cortex-A710" ;; 0xd46) echo "Cortex-A510" ;;
        0xd47) echo "Cortex-A715" ;; 0xd49) echo "Cortex-A520" ;;
        0xd4a) echo "Cortex-A720" ;; 0xd4d) echo "Cortex-A725" ;;
        0xd4e) echo "Cortex-A730" ;;
        # Qualcomm Kryo (implementer 0x51)
        0x801) echo "Cortex-A53" ;;  0x802) echo "Cortex-A75" ;;
        0x803) echo "Cortex-A55" ;;  0x804) echo "Cortex-A76" ;;
        0x805) echo "Cortex-A55" ;;
        0x000) echo "Unknown" ;;
        *)     echo "Unknown" ;;
    esac
}

# ============================================================
# 静态信息缓存：读取 / 采集 / 写回
# ============================================================

# 读取静态缓存。命中（未过期且文件完整）返回 0 并填充全局静态变量，否则返回 1。
# 缓存格式（每行 KEY=VALUE，集群名映射每行一条 M=<kHz>=<名称>）：
#   TS / DEV_FULL / ANDROID_VER / KERNEL_VER / CPU_CORES / CPU_MODEL / M=...
load_static_cache() {
    local first line k v
    [ -r "$STATIC_CACHE" ] || return 1
    IFS= read -r first < "$STATIC_CACHE" || return 1
    case "$first" in
        TS=) return 1 ;;
        TS=*[!0-9]*) return 1 ;;
        TS=*) ;;
        *) return 1 ;;
    esac
    [ $(( NOW_EPOCH - ${first#TS=} )) -lt "$STATIC_TTL" ] 2>/dev/null || return 1

    DEV_FULL=""
    ANDROID_VER=""
    KERNEL_VER=""
    CPU_CORES=""
    CPU_MODEL=""
    LSCPU_MAP=""
    while IFS='=' read -r k v; do
        case "$k" in
            TS) ;;
            DEV_FULL) DEV_FULL="$v" ;;
            ANDROID_VER) ANDROID_VER="$v" ;;
            KERNEL_VER) KERNEL_VER="$v" ;;
            CPU_CORES) CPU_CORES="$v" ;;
            CPU_MODEL) CPU_MODEL="$v" ;;
            M) LSCPU_MAP="${LSCPU_MAP}${v}"$'\n' ;;
        esac
    done < "$STATIC_CACHE"
    return 0
}

# 采集静态信息（仅缓存未命中时调用）。原实现每次运行都重复执行这段 getprop/lscpu。
compute_static() {
    local model brand line mhz khz model_name

    model=$(getprop ro.product.model 2>/dev/null) || model=""
    [ -z "$model" ] && model="Unknown"
    brand=$(getprop ro.product.brand 2>/dev/null) || brand=""
    ANDROID_VER=$(getprop ro.build.version.release 2>/dev/null) || ANDROID_VER=""
    [ -z "$ANDROID_VER" ] && ANDROID_VER="?"
    KERNEL_VER=$(uname -r 2>/dev/null) || KERNEL_VER=""
    [ -z "$KERNEL_VER" ] && KERNEL_VER="?"
    CPU_CORES=$(nproc 2>/dev/null) || CPU_CORES=""
    [ -z "$CPU_CORES" ] && CPU_CORES="?"
    CPU_MODEL=$(getprop ro.board.platform 2>/dev/null) || CPU_MODEL=""
    if [ -z "$CPU_MODEL" ]; then
        CPU_MODEL=$(getprop ro.product.cpu.abi 2>/dev/null) || CPU_MODEL=""
        [ -z "$CPU_MODEL" ] && CPU_MODEL="ARM"
    fi

    if [ -n "$brand" ] && [ "$brand" != "Unknown" ]; then
        DEV_FULL="${brand} ${model}"
    else
        DEV_FULL="$model"
    fi

    # lscpu 按 cluster 分组输出「Model name:」+「CPU max MHz:」配对；
    # 这里只解析一次并缓存成 kHz→名称 映射，后续每轮 CPU 采集不再调用 lscpu 全量输出。
    LSCPU_MAP=""
    if command -v lscpu &>/dev/null; then
        model_name=""
        while IFS= read -r line; do
            case "$line" in
                "Model name:"*)
                    model_name="${line#Model name:}"
                    model_name="${model_name#"${model_name%%[![:space:]]*}"}"
                    model_name="${model_name%"${model_name##*[![:space:]]}"}"
                    ;;
                "CPU max MHz:"*)
                    mhz="${line#CPU max MHz:}"
                    mhz="${mhz//[[:space:]]/}"
                    if [ -n "$model_name" ] && [ -n "$mhz" ]; then
                        khz=$(awk -v m="$mhz" 'BEGIN { printf "%d", m * 1000 }' 2>/dev/null)
                        if [ -n "$khz" ]; then
                            LSCPU_MAP="${LSCPU_MAP}${khz}=${model_name}"$'\n'
                        fi
                    fi
                    model_name=""
                    ;;
            esac
        done < <(lscpu 2>/dev/null)
    fi
}

# 原子写回静态缓存：先写本次运行独有临时文件再 mv（同目录原子替换）。
# 并发 cron 各自 mv 时只会有相同内容互相覆盖；写失败（TMPDIR 不可写）静默降级。
save_static_cache() {
    local tmp="$RUN_TMP/static.cache" line
    {
        printf 'TS=%s\n' "$NOW_EPOCH"
        printf 'DEV_FULL=%s\n' "$DEV_FULL"
        printf 'ANDROID_VER=%s\n' "$ANDROID_VER"
        printf 'KERNEL_VER=%s\n' "$KERNEL_VER"
        printf 'CPU_CORES=%s\n' "$CPU_CORES"
        printf 'CPU_MODEL=%s\n' "$CPU_MODEL"
        while IFS= read -r line; do
            [ -z "$line" ] && continue
            printf 'M=%s\n' "$line"
        done <<< "$LSCPU_MAP"
    } > "$tmp" 2>/dev/null && mv -f "$tmp" "$STATIC_CACHE" 2>/dev/null
}

# ============================================================
# 公网 IPv6 缓存（TTL 300s）
# ============================================================

# 命中且未过期返回 0 并设置 IPV6_ADDR；否则返回 1。
load_ipv6_cache() {
    local first second
    [ -r "$IPV6_CACHE" ] || return 1
    { IFS= read -r first; IFS= read -r second; } < "$IPV6_CACHE" || return 1
    case "$first" in
        TS=) return 1 ;;
        TS=*[!0-9]*) return 1 ;;
        TS=*) ;;
        *) return 1 ;;
    esac
    case "$second" in
        ADDR=?*) ;;
        *) return 1 ;;
    esac
    [ $(( NOW_EPOCH - ${first#TS=} )) -lt "$IPV6_TTL" ] 2>/dev/null || return 1
    IPV6_ADDR="${second#ADDR=}"
    return 0
}

# 仅缓存成功结果：curl 缺失/失败/空输出时保持字段 "-"，且不写缓存，下一轮继续重试。
save_ipv6_cache() {
    local tmp="$RUN_TMP/ipv6.cache"
    [ -n "${IPV6_ADDR:-}" ] || return 0
    { printf 'TS=%s\nADDR=%s\n' "$NOW_EPOCH" "$IPV6_ADDR"; } > "$tmp" 2>/dev/null &&
        mv -f "$tmp" "$IPV6_CACHE" 2>/dev/null
}

# ============================================================
# 0. 后台并行启动慢速采集：电池 + 公网 IPv6
#    这两项原先串行阻塞（电池常 0.5~2s、IPv6 受网络影响），放到后台后
#    与静态/网络/CPU/内存/磁盘采集重叠，总耗时不再累加。
# ============================================================
BAT_JSON_FILE="$RUN_TMP/battery.json"
IPV6_FILE="$RUN_TMP/ipv6.out"

if command -v termux-battery-status &>/dev/null; then
    termux-battery-status > "$BAT_JSON_FILE" 2>/dev/null &
    BAT_PID=$!
fi

IPV6_ADDR=""
if ! load_ipv6_cache; then
    if command -v curl &>/dev/null; then
        # 公网 IPv6：短超时，避免无 IPv6 网络时拖慢整轮采集
        curl -6 -s --connect-timeout 1 ifconfig.me > "$IPV6_FILE" 2>/dev/null &
        IPV6_PID=$!
    fi
fi

# ============================================================
# 1. 设备信息（静态缓存命中则跳过 getprop / uname / lscpu）
# ============================================================
if ! load_static_cache; then
    compute_static
    save_static_cache
fi

# ============================================================
# 2. 网络信息（本地 IP 动态，每轮刷新）
# ============================================================
LOCAL_IP=""
IFACE_NAME=""

if command -v ifconfig &>/dev/null; then
    # 只调用一次 ifconfig（无参列出全部接口），再按原优先级在 awk 内选接口：
    #   wlan0 → eth0 → rmnet_data0 → 其它非回环接口（沿用 "auto" 标签）。
    # 原实现最多要串行调 4 次 ifconfig（手机上单次可达数百 ms），是网络段热点。
    ifconfig 2>/dev/null | awk '
        /^[A-Za-z0-9_.-]+:/ { iface = $1; sub(/:$/, "", iface); next }
        /inet / && $0 !~ /127\.0\.0\.1/ {
            if ($2 == "") next
            p = 4
            if (iface == "wlan0") p = 1
            else if (iface == "eth0") p = 2
            else if (iface == "rmnet_data0") p = 3
            if (best == "" || p < bestp) { best = iface; bestip = $2; bestp = p }
        }
        END { if (best != "") printf "%s %s\n", (bestp < 4 ? best : "auto"), bestip }
    ' > "$RUN_TMP/.net" 2>/dev/null
    if [ -s "$RUN_TMP/.net" ]; then
        read -r IFACE_NAME LOCAL_IP < "$RUN_TMP/.net"
    fi
fi

# 回收后台 IPv6 任务（缓存未命中时）
if [ -n "$IPV6_PID" ]; then
    wait "$IPV6_PID" 2>/dev/null
    IPV6_PID=""
    [ -r "$IPV6_FILE" ] && IPV6_ADDR=$(<"$IPV6_FILE")
    save_ipv6_cache
fi

# ============================================================
# 3. CPU 信息
# ============================================================
CPU_MODEL="${CPU_MODEL:-ARM}"
CPU_CORES="${CPU_CORES:-?}"

# CPU 使用率（多层回退：lscpu → cpufreq+/proc/cpuinfo → /proc/stat → top → loadavg）
# 同时按核心微架构名称分组 → CPU_CLUSTERS_JSON
get_cpu_usage() {
    local cache_file="${TMPDIR:-/tmp}/.cpu_stat_cache"
    local cpu_fields ci ct pi pt top_out idle_val load1
    local cur_freq max_freq min_freq core_usage total_usage core_count
    local cpu_path cpu_num core_n core_name

    CPU_CLUSTERS_JSON=""

    # ================================================================
    # 方法零：lscpu（最优，直接提供 core 名 + 每核频率）
    #   集群名映射已由静态缓存提供（LSCPU_MAP），本处只需一次 lscpu -e 取
    #   每核当前 MHz，再由单个 awk 同时算出总使用率与各集群 JSON。
    #   原实现按核/按集群反复起 awk/sed/grep（8 核 20+ 次进程），是主要热点。
    # ================================================================
    if command -v lscpu &>/dev/null; then
        local cpu_rows usage_json
        cpu_rows=$(lscpu -e 2>/dev/null)
        if [ -n "$cpu_rows" ]; then
            # 映射文件首行若为空时补一个哨兵行，保证 awk 的 FNR==NR 分文件可靠
            { printf '%s\n' "$LSCPU_MAP"; printf '=\n'; } > "$RUN_TMP/.cpu_map" 2>/dev/null
            usage_json=$(awk '
                FNR == NR {
                    eq = index($0, "=")
                    if (eq > 1) names[substr($0, 1, eq - 1)] = substr($0, eq + 1)
                    next
                }
                FNR > 1 && NF >= 8 && $6 + 0 > $7 + 0 {
                    key = sprintf("%.0f", $6 * 1000)
                    if (!(key in cores)) {
                        keys[++nkeys] = key
                        fmin[key] = $7 + 0
                        fmax[key] = $6 + 0
                    }
                    cores[key]++
                    usum[key] += ($8 - $7) / ($6 - $7) * 100
                    if ($6 + 0 > fmax[key]) fmax[key] = $6 + 0
                }
                END {
                    # 与旧实现「按集群临时文件名（kHz）glob 排序」保持相同输出顺序
                    for (i = 2; i <= nkeys; i++) {
                        v = keys[i]
                        j = i - 1
                        while (j >= 1 && keys[j] > v) { keys[j + 1] = keys[j]; j-- }
                        keys[j + 1] = v
                    }
                    total = 0
                    cnt = 0
                    json = ""
                    for (i = 1; i <= nkeys; i++) {
                        k = keys[i]
                        c = cores[k]
                        u = usum[k] / c
                        total += usum[k]
                        cnt += c
                        name = names[k]
                        if (name == "") name = "Cluster-" sprintf("%d", fmax[k]) "MHz"
                        gsub(/\\/, "\\\\", name)
                        gsub(/"/, "\\\"", name)
                        json = json (i > 1 ? "," : "") "\"" name "\":{\"cores\":" c ",\"usage\":" sprintf("%.1f", u) ",\"freq_max\":" sprintf("%d", fmax[k]) ",\"freq_min\":" sprintf("%d", fmin[k]) "}"
                    }
                    if (cnt > 0) printf "%.1f\t{%s}\n", total / cnt, json
                }
            ' "$RUN_TMP/.cpu_map" - <<< "$cpu_rows")
            case "$usage_json" in
                *$'\t'*)
                    CPU_USAGE="${usage_json%%$'\t'*}"
                    CPU_CLUSTERS_JSON="${usage_json#*$'\t'}"
                    rm -f "$RUN_TMP/.cpu_map" 2>/dev/null
                    return
                    ;;
            esac
            rm -f "$RUN_TMP/.cpu_map" 2>/dev/null
        fi
    fi

    # ================================================================
    # 方法零(备)：cpufreq sysfs + /proc/cpuinfo（lscpu 不可用时）
    # ================================================================
    total_usage=0
    core_count=0

    # 读 /proc/cpuinfo 获取每核 CPU part → 核心名
    local cpuinfo_names="" cpu_line cpu_idx part
    if [ -r /proc/cpuinfo ]; then
        while IFS= read -r cpu_line; do
            case "$cpu_line" in
                processor*) cpu_idx=$(echo "$cpu_line" | grep -oP '\d+') ;;
                "CPU part"*)
                    part=$(echo "$cpu_line" | awk '{print $NF}')
                    cpuinfo_names="${cpuinfo_names}${cpu_idx}=$(map_cpu_part "$part")"$'\n'
                    ;;
            esac
        done < /proc/cpuinfo
    fi

    local cluster_tmp="$RUN_TMP/.cpu_cluster_tmp"
    rm -rf "$cluster_tmp" 2>/dev/null
    mkdir -p "$cluster_tmp" 2>/dev/null

    for cpu_path in /sys/devices/system/cpu/cpu[0-9]*/cpufreq; do
        [ -d "$cpu_path" ] || continue
        cpu_num=$(basename "$(dirname "$cpu_path")")
        core_n=$(echo "$cpu_num" | sed 's/cpu//')

        cur_freq=$(cat "$cpu_path/scaling_cur_freq" 2>/dev/null)
        max_freq=$(cat "$cpu_path/cpuinfo_max_freq" 2>/dev/null)
        min_freq=$(cat "$cpu_path/scaling_min_freq" 2>/dev/null)
        [ -z "$cur_freq" ] || [ -z "$max_freq" ] || [ -z "$min_freq" ] && continue
        [ "$max_freq" -le "$min_freq" ] 2>/dev/null && continue

        core_usage=$(awk -v c="$cur_freq" -v x="$max_freq" -v n="$min_freq" \
            'BEGIN { printf "%.1f", (c - n) / (x - n) * 100 }' 2>/dev/null)
        [ -z "$core_usage" ] && continue

        total_usage=$(awk "BEGIN { printf \"%.1f\", $total_usage + $core_usage }" 2>/dev/null)
        core_count=$((core_count + 1))

        core_name=$(echo "$cpuinfo_names" | grep "^${core_n}=" | cut -d= -f2)
        [ -z "$core_name" ] && core_name="Unknown"

        local cfile="${cluster_tmp}/${core_name}"
        if [ -f "$cfile" ]; then
            read -r old_cores old_usum old_fmax old_fmin < "$cfile"
            new_cores=$((old_cores + 1))
            new_usum=$(awk "BEGIN { printf \"%.1f\", $old_usum + $core_usage }" 2>/dev/null)
            [ "$max_freq" -gt "$old_fmax" ] 2>/dev/null && old_fmax="$max_freq"
            [ "$min_freq" -lt "$old_fmin" ] 2>/dev/null || [ "$old_fmin" = "0" ] && old_fmin="$min_freq"
            echo "$new_cores $new_usum $old_fmax $old_fmin" > "$cfile"
        else
            echo "1 $core_usage $max_freq $min_freq" > "$cfile"
        fi
    done

    if [ "$core_count" -gt 0 ] 2>/dev/null; then
        CPU_USAGE=$(fval "$total_usage / $core_count" "0.0")

        local first=1 c_cores c_usum c_fmax c_fmin c_usage c_fmax_mhz c_fmin_mhz
        CPU_CLUSTERS_JSON=""
        for cfile in "${cluster_tmp}"/*; do
            [ -f "$cfile" ] || continue
            core_name=$(basename "$cfile")
            read -r c_cores c_usum c_fmax c_fmin < "$cfile"
            c_usage=$(fval "$c_usum / $c_cores" "0.0")
            c_fmax_mhz=$((c_fmax / 1000))
            c_fmin_mhz=$((c_fmin / 1000))
            if [ "$first" -eq 1 ]; then first=0; else CPU_CLUSTERS_JSON="${CPU_CLUSTERS_JSON},"; fi
            CPU_CLUSTERS_JSON="${CPU_CLUSTERS_JSON}\"${core_name}\":{\"cores\":${c_cores},\"usage\":${c_usage},\"freq_max\":${c_fmax_mhz},\"freq_min\":${c_fmin_mhz}}"
        done
        if [ -n "$CPU_CLUSTERS_JSON" ]; then
            CPU_CLUSTERS_JSON="{${CPU_CLUSTERS_JSON}}"
        fi

        rm -rf "$cluster_tmp" 2>/dev/null
        return
    fi

    rm -rf "$cluster_tmp" 2>/dev/null

    # 方法一：/proc/stat（最可靠，标准 Linux / 部分 Termux）
    if [ -r /proc/stat ]; then
        cpu_fields=$(awk '/^cpu /{print $2, $3, $4, $5, $6, $7, $8, $9}' /proc/stat 2>/dev/null)
        if [ -n "$cpu_fields" ]; then
            ci=$(echo "$cpu_fields" | awk '{print $4}')
            ct=$(echo "$cpu_fields" | awk '{print $1+$2+$3+$4+$5+$6+$7+$8}')

            if [ -f "$cache_file" ]; then
                pi=$(sed -n 's/^IDLE=//p' "$cache_file" 2>/dev/null)
                pt=$(sed -n 's/^TOTAL=//p' "$cache_file" 2>/dev/null)
            fi

            { echo "IDLE=$ci"; echo "TOTAL=$ct"; } > "$cache_file"

            if [ -n "$pi" ] && [ -n "$pt" ]; then
                CPU_USAGE=$(awk -v pi="$pi" -v pt="$pt" -v ci="$ci" -v ct="$ct" \
                    'BEGIN {
                        di = ci - pi; dt = ct - pt;
                        if (dt <= 0) printf "0.0";
                        else printf "%.1f", 100 * (1 - di / dt);
                    }' 2>/dev/null || echo "0.0")
                return
            fi
            CPU_USAGE="0.0"
            return
        fi
    fi

    # 方法二：top -bn1（Termux toybox / 标准 Linux 回退）
    if command -v top &>/dev/null; then
        top_out=$(top -bn1 2>/dev/null)
        if [ -n "$top_out" ]; then
            # 标准 Linux top: "92.0 id"
            idle_val=$(echo "$top_out" | grep -oP '\d+\.?\d+\s+id\b' | head -1 | grep -oP '\d+\.?\d+')
            if [ -n "$idle_val" ]; then
                CPU_USAGE=$(fval "100 - $idle_val" "0.0")
                return
            fi
            # toybox top: "800%idle"（全核汇总，需除以核心数）
            idle_val=$(echo "$top_out" | grep -oP '\d+\.?\d*%idle' | head -1 | grep -oP '\d+\.?\d*')
            if [ -n "$idle_val" ] && [ -n "$CPU_CORES" ] && [ "$CPU_CORES" -gt 0 ] 2>/dev/null; then
                CPU_USAGE=$(fval "100 - ($idle_val / $CPU_CORES)" "0.0")
                # 交叉验证：若 top 报告近乎空闲但 uptime load 明显偏高，
                # 说明 top 数据为 Android sandbox 假值，改用 load average
                local top_idle_pct
                load1=$(uptime 2>/dev/null | grep -oP 'load average: \K[\d.]+')
                if [ -n "$load1" ]; then
                    top_idle_pct=$(echo "$CPU_USAGE" | cut -d. -f1)
                    if [ "$top_idle_pct" -le 5 ] 2>/dev/null; then
                        if [ "$(awk -v l="$load1" 'BEGIN { print (l >= 1 ? 1 : 0) }' 2>/dev/null)" = "1" ]; then
                            CPU_USAGE=$(fval "($load1 / $CPU_CORES) * 100" "0.0")
                            [ "$(echo "$CPU_USAGE" | cut -d. -f1)" -gt 100 ] 2>/dev/null && CPU_USAGE="100.0"
                        fi
                    fi
                fi
                return
            fi
        fi
    fi

    # 方法三：uptime load average（最通用回退，Android/Termux 均可用）
    load1=$(uptime 2>/dev/null | grep -oP 'load average: \K[\d.]+')
    if [ -n "$load1" ] && [ -n "$CPU_CORES" ] && [ "$CPU_CORES" -gt 0 ] 2>/dev/null; then
        CPU_USAGE=$(fval "($load1 / $CPU_CORES) * 100" "0.0")
        [ "$(echo "$CPU_USAGE" | cut -d. -f1)" -gt 100 ] 2>/dev/null && CPU_USAGE="100.0"
        return
    fi

    CPU_USAGE="0.0"
}

get_cpu_usage

# ============================================================
# 4. 内存信息
# ============================================================
MEM_TOTAL_FMT="?"
MEM_USED_FMT="?"
MEM_UNIT="MB"
MEM_TOTAL=""
MEM_USED=""
SWAP_TOTAL=""
SWAP_USED=""

if command -v free &>/dev/null; then
    FREE_OUT=$(free -m 2>/dev/null)
    if [ -n "$FREE_OUT" ]; then
        # 一次 awk 同时取出 Mem/Swap 四个数（原实现 4 次 awk）
        read -r MEM_TOTAL MEM_USED SWAP_TOTAL SWAP_USED < <(awk '
            /^Mem:/  { mt = $2; mu = $3 }
            /^Swap:/ { st = $2; su = $3 }
            END { printf "%s %s %s %s\n", mt, mu, st, su }
        ' <<< "$FREE_OUT" 2>/dev/null)
        if [ -n "$MEM_TOTAL" ] && [ -n "$MEM_USED" ] && [ "$MEM_TOTAL" -eq "$MEM_TOTAL" ] 2>/dev/null && [ "$MEM_USED" -eq "$MEM_USED" ] 2>/dev/null; then
            if [ "$MEM_TOTAL" -ge 1024 ] 2>/dev/null; then
                MEM_UNIT="GB"
                MEM_TOTAL_FMT=$(fval "$MEM_TOTAL / 1024" "?")
                MEM_USED_FMT=$(fval  "$MEM_USED  / 1024" "?")
            else
                MEM_TOTAL_FMT="$MEM_TOTAL"
                MEM_USED_FMT="$MEM_USED"
            fi
        fi
    fi
fi

# Swap 解析（同一 free -m 输出中提取）
SWAP_TOTAL_FMT="0"
SWAP_USED_FMT="0"
if [ -n "$FREE_OUT" ]; then
    if [ -n "$SWAP_TOTAL" ] && [ -n "$SWAP_USED" ] && [ "$SWAP_TOTAL" -eq "$SWAP_TOTAL" ] 2>/dev/null && [ "$SWAP_USED" -eq "$SWAP_USED" ] 2>/dev/null; then
        if [ "$SWAP_TOTAL" -ge 0 ] 2>/dev/null; then
            if [ "$SWAP_TOTAL" -ge 1024 ] 2>/dev/null; then
                SWAP_TOTAL_FMT=$(fval "$SWAP_TOTAL / 1024" "0")
                SWAP_USED_FMT=$(fval  "$SWAP_USED  / 1024" "0")
            else
                SWAP_TOTAL_FMT="$SWAP_TOTAL"
                SWAP_USED_FMT="$SWAP_USED"
            fi
        fi
    fi
fi

# ============================================================
# 5. 储存信息
# ============================================================
DISK_USED_GB="?"
DISK_TOTAL_GB="?"
if command -v df &>/dev/null; then
    DISK_INFO=$(df -k /data 2>/dev/null | awk 'NR==2 {print $2, $3}')
    if [ -n "$DISK_INFO" ]; then
        DISK_TOTAL_KB=$(echo "$DISK_INFO" | awk '{print $1}')
        DISK_USED_KB=$(echo  "$DISK_INFO" | awk '{print $2}')
        DISK_TOTAL_GB=$(fval "$DISK_TOTAL_KB / 1024 / 1024" "?")
        DISK_USED_GB=$(fval  "$DISK_USED_KB  / 1024 / 1024" "?")
    fi
fi

# ============================================================
# 6. 运行时间
# ============================================================
UPTIME="?"
UPTIME_RAW=$(uptime -p 2>/dev/null | sed 's/^up //')
[ -z "$UPTIME_RAW" ] && UPTIME_RAW=$(uptime 2>/dev/null | sed 's/.*up \([^,]*\).*/\1/')
[ -n "$UPTIME_RAW" ] && UPTIME="$UPTIME_RAW"

# ============================================================
# 7. 电池信息（需要 termux-api；采集在脚本开头已后台启动）
# ============================================================
BAT_LEVEL=""
BAT_STATUS=""
BAT_TEMP=""

if [ -n "$BAT_PID" ]; then
    wait "$BAT_PID" 2>/dev/null
    BAT_PID=""
fi

if [ -r "$BAT_JSON_FILE" ]; then
    BAT_JSON=$(<"$BAT_JSON_FILE")
    if [ -n "$BAT_JSON" ]; then
        # 纯 bash 正则解析，替代原来的 echo|grep|cut|xargs 三次 fork
        BAT_RE_LEVEL='"percentage": *([0-9]+)'
        BAT_RE_STATUS='"status": *"([^"]*)"'
        BAT_RE_TEMP='"temperature": *([0-9.]+)'
        [[ $BAT_JSON =~ $BAT_RE_LEVEL ]] && BAT_LEVEL="${BASH_REMATCH[1]}"
        [[ $BAT_JSON =~ $BAT_RE_STATUS ]] && BAT_STATUS="${BASH_REMATCH[1]}"
        [[ $BAT_JSON =~ $BAT_RE_TEMP ]] && BAT_TEMP="${BASH_REMATCH[1]}"
    fi
fi

# ============================================================
# 8. 正在运行的服务（自动检测，无需 root）
#    策略：扫描所有进程 → 过滤噪音 → 去重 → 必要时从参数解析真实名称
#    如需排除某服务，添加到下面 NOISE 列表中即可
#    性能：过滤/去重改用 bash 内建匹配，不再逐行 fork grep/basename；
#    进程快照只取两次 ps（pid+comm / pid+args），替代原来每个候选进程
#    一次 pgrep + 一次 ps -p（手机上单次 100~300ms）。
# ============================================================
SVC_ARRAY=""
SVC_COUNT=0
PS_LIST=""
PS_ARGS=""

add_svc() {
    local name="${1-}"
    name="${name//\\/\\\\}"
    name="${name//\"/\\\"}"
    [ -n "$SVC_ARRAY" ] && SVC_ARRAY="${SVC_ARRAY},"
    SVC_ARRAY="${SVC_ARRAY}\"${name}\""
    SVC_COUNT=$((SVC_COUNT + 1))
}

# 从 PS_ARGS 快照里取某个 pid 的完整命令行（纯 bash，避免 ps -p 再 fork）
args_of() {
    local want="$1" line
    while IFS= read -r line; do
        [ -z "$line" ] && continue
        line="${line#"${line%%[![:space:]]*}"}"
        if [ "${line%% *}" = "$want" ]; then
            printf '%s\n' "${line#* }"
            return 0
        fi
    done <<< "$PS_ARGS"
    return 1
}

# 噪音列表（basename 后匹配，不视为服务的进程）
NOISE="bash|zsh|sh|dash|fish|-bash|-zsh|-sh|su|sudo|login|ps|grep|awk|sed|find|cat|ls|top|head|tail|wc|sort|uniq|xargs|cut|tr|sleep|echo|pstree|pgrep|kill|killall|tmux|screen|dbus-daemon|logcat|getprop|erl_child_setup|inet_gethost|epmd|disksup"
# 从命令行解析真实服务名（与原 grep -oP '[^/ ]+\.py' / grep -oP '/opt/\K[^/]+' 等价）
PY_RE='[^/ ]+\.py'
BEAM_RE='/opt/([^/]+)'

detect_services() {
    local seen="" comm raw name pid pname line args
    local -a comms=()
    local i j tmp

    # 两次 ps 快照：pid+comm 用于遍历进程名，pid+args 用于解析 python/beam 真实名称
    PS_LIST=$(ps -e -o pid=,comm= --no-headers 2>/dev/null) || PS_LIST=""
    PS_ARGS=$(ps -e -o pid=,args= --no-headers 2>/dev/null) || PS_ARGS=""

    # 收集进程名并去重（保持旧实现 `ps | sort -u` 的字典序输出，LC_ALL=C 下按字节序）
    while IFS= read -r line; do
        [ -z "$line" ] && continue
        line="${line#"${line%%[![:space:]]*}"}"
        raw="${line#* }"
        [ -z "$raw" ] && continue
        [ "$raw" = "$line" ] && continue
        tmp=0
        for i in "${comms[@]}"; do
            if [ "$i" = "$raw" ]; then tmp=1; break; fi
        done
        [ "$tmp" -eq 1 ] && continue
        comms+=("$raw")
    done <<< "$PS_LIST"

    for ((i = 1; i < ${#comms[@]}; i++)); do
        tmp="${comms[i]}"
        j=$((i - 1))
        while [ "$j" -ge 0 ] && [[ "${comms[j]}" > "$tmp" ]]; do
            comms[j + 1]="${comms[j]}"
            j=$((j - 1))
        done
        comms[j + 1]="$tmp"
    done

    for raw in "${comms[@]}"; do
        # 1. 路径压缩：取 basename（bash 内建，不再 fork basename）
        comm="${raw##*/}"

        # 2. nginx 变体归一化
        case "$comm" in nginx:*) comm="nginx" ;; esac

        # 3. 跳过噪音和系统进程
        [[ "$comm" =~ ^(${NOISE})$ ]] && continue
        [[ "$comm" == com.* ]] && continue

        name="$comm"

        # 4. 通用进程名 → 从命令参数解析真实服务（参数来自 PS_ARGS 快照）
        case "$comm" in
            python|python3)
                while IFS= read -r line; do
                    [ -z "$line" ] && continue
                    line="${line#"${line%%[![:space:]]*}"}"
                    pid="${line%% *}"
                    [ "${line#* }" = "$raw" ] || continue
                    args=$(args_of "$pid")
                    pname=""
                    [[ $args =~ $PY_RE ]] && pname="${BASH_REMATCH[0]}"
                    [ -z "$pname" ] && pname="$comm"
                    [[ "$seen " == *" $pname "* ]] && continue
                    seen="${seen} ${pname}"
                    add_svc "$pname"
                done <<< "$PS_LIST"
                continue
                ;;
            beam\.smp)
                name=""
                while IFS= read -r line; do
                    [ -z "$line" ] && continue
                    line="${line#"${line%%[![:space:]]*}"}"
                    pid="${line%% *}"
                    [ "${line#* }" = "$raw" ] || continue
                    args=$(args_of "$pid")
                    [[ $args =~ $BEAM_RE ]] && name="${BASH_REMATCH[1]}"
                    break
                done <<< "$PS_LIST"
                [ -z "$name" ] && name="beam.smp"
                ;;
        esac

        # 去重
        [[ "$seen " == *" $name "* ]] && continue
        seen="${seen} ${name}"
        add_svc "$name"
    done
}

detect_services

# ============================================================
# 9. 数值清洗 & JSON 生成
# ============================================================

# 数值清洗：纯 bash 实现（原来每个字段都 fork 一次 echo|xargs[|grep]，共 25 次）
clean_num() {
    local v="${1-}" def="${2:-0}"
    v="${v#"${v%%[![:space:]]*}"}"
    v="${v%"${v##*[![:space:]]}"}"
    if [ -z "$v" ] || [ "$v" = "?" ] || [ "$v" = "-" ]; then
        printf '%s\n' "$def"
    elif [[ "$v" =~ ^[0-9]+\.?[0-9]*$ ]]; then
        printf '%s\n' "$v"
    else
        printf '%s\n' "$def"
    fi
}

# 字符串清洗：去首尾空白、空值/问号回退默认值、转义反斜杠与双引号（纯 bash）
clean_str() {
    local v="${1-}" def="${2:--}"
    v="${v#"${v%%[![:space:]]*}"}"
    v="${v%"${v##*[![:space:]]}"}"
    if [ -z "$v" ] || [ "$v" = "?" ]; then
        printf '%s\n' "$def"
    else
        v="${v//\\/\\\\}"
        v="${v//\"/\\\"}"
        printf '%s\n' "$v"
    fi
}

# 清洗所有值
V_DEV_MODEL=$(clean_str "$DEV_FULL" "Unknown")
V_ANDROID=$(clean_str "$ANDROID_VER" "-")
V_KERNEL=$(clean_str "$KERNEL_VER" "-")
V_LOCAL_IP=$(clean_str "$LOCAL_IP" "-")
V_IPV6=$(clean_str "$IPV6_ADDR" "-")
V_IFACE=$(clean_str "$IFACE_NAME" "-")
V_CPU_USAGE=$(clean_num "$CPU_USAGE" "0")
V_CPU_CORES=$(clean_num "$CPU_CORES" "0")
V_CPU_MODEL=$(clean_str "$CPU_MODEL" "ARM")
V_MEM_USED=$(clean_num "$MEM_USED_FMT" "0")
V_MEM_TOTAL=$(clean_num "$MEM_TOTAL_FMT" "0")
V_MEM_UNIT=$(clean_str "$MEM_UNIT" "MB")
V_SWAP_USED=$(clean_num "$SWAP_USED_FMT" "0")
V_SWAP_TOTAL=$(clean_num "$SWAP_TOTAL_FMT" "0")
V_DISK_USED=$(clean_num "$DISK_USED_GB" "0")
V_DISK_TOTAL=$(clean_num "$DISK_TOTAL_GB" "0")
V_UPTIME=$(clean_str "$UPTIME" "-")
V_BAT_LEVEL=$(clean_num "${BAT_LEVEL:--1}" "-1")
V_BAT_STATUS=$(clean_str "${BAT_STATUS:-}" "-")
V_BAT_TEMP=$(clean_num "${BAT_TEMP:-0}" "0")
V_SVC_COUNT="$SVC_COUNT"

OUT_DIR="${OUTPUT%/*}"
[ "$OUT_DIR" = "$OUTPUT" ] && OUT_DIR="."
mkdir -p "$OUT_DIR" 2>/dev/null || true

TS=$(date -Iseconds 2>/dev/null || date +"%Y-%m-%dT%H:%M:%S%z" 2>/dev/null || date 2>/dev/null || echo "?")

# 构建 CPU JSON 行（可选集群信息）
CPU_JSON_LINE="\"cpu\": {\"usage\": ${V_CPU_USAGE}, \"cores\": ${V_CPU_CORES}, \"model\": \"${V_CPU_MODEL}\"}"
if [ -n "$CPU_CLUSTERS_JSON" ]; then
    CPU_JSON_LINE="\"cpu\": {\"usage\": ${V_CPU_USAGE}, \"cores\": ${V_CPU_CORES}, \"model\": \"${V_CPU_MODEL}\", \"clusters\": ${CPU_CLUSTERS_JSON}}"
fi

# 构建内存 JSON 行（可选 SWAP 信息）
MEM_JSON_LINE="\"memory\": {\"used\": ${V_MEM_USED}, \"total\": ${V_MEM_TOTAL}, \"unit\": \"${V_MEM_UNIT}\"}"
if [ "$V_SWAP_TOTAL" != "0" ] && [ -n "$V_SWAP_TOTAL" ]; then
    MEM_JSON_LINE="\"memory\": {\"used\": ${V_MEM_USED}, \"total\": ${V_MEM_TOTAL}, \"unit\": \"${V_MEM_UNIT}\", \"swap_used\": ${V_SWAP_USED}, \"swap_total\": ${V_SWAP_TOTAL}}"
fi

# 原子写入：先写本次运行唯一的临时文件再 mv（同文件系统内为原子操作），
# 避免前端读到不完整 JSON；trap 在上方负责清理 $OUT_TMP（audit C4/C5）。
cat > "$OUT_TMP" <<EOF
{
  "timestamp": "${TS}",
  "device": {"model": "${V_DEV_MODEL}", "android": "${V_ANDROID}", "kernel": "${V_KERNEL}"},
  ${CPU_JSON_LINE},
  ${MEM_JSON_LINE},
  "disk": {"used": ${V_DISK_USED}, "total": ${V_DISK_TOTAL}, "unit": "GB"},
  "network": {"ip": "${V_LOCAL_IP}", "ipv6": "${V_IPV6}", "iface": "${V_IFACE}"},
  "services": {"running": [${SVC_ARRAY}], "count": ${V_SVC_COUNT}},
  "battery": {"level": ${V_BAT_LEVEL}, "status": "${V_BAT_STATUS}", "temp": ${V_BAT_TEMP}},
  "uptime": "${V_UPTIME}"
}
EOF
mv "$OUT_TMP" "$OUTPUT" || { echo "cron.sh: 写入 $OUTPUT 失败" >&2; exit 1; }

# 轻量校验（无 jq 依赖）：去掉首尾空白后以 { 开头、} 结尾即视为基本合法，
# 异常时提示便于排查（文件常以换行收尾，故先去除空白再比对）。
OUT_BODY=$(<"$OUTPUT")
OUT_BODY="${OUT_BODY//[[:space:]]/}"
first="${OUT_BODY:0:1}"
last="${OUT_BODY: -1}"
if [ "$first" != "{" ] || [ "$last" != "}" ]; then
    echo "cron.sh: 警告: $OUTPUT 格式异常（首={$first 尾=$last）" >&2
fi
