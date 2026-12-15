#!/bin/bash
#
# css/build.sh — CSS 合并构建脚本
#
# 用途：将 css/src/ 源文件合并为 css/style.css
# 用法：bash css/build.sh
# 依赖：cat / cp（POSIX 工具集）
set -euo pipefail

# 定位仓库根目录：任 cwd 调用都正确（audit C12）
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/css/src"
OUT="$ROOT/css/style.css"
TMP="${OUT}.tmp.$$"

# 构建中途失败（如源文件缺失/被截断）时不留在已截断的 style.css：
# 先写临时文件，成功后原子 mv；失败则清理临时文件并保留旧档案。
trap 'rm -f "$TMP"' EXIT

if [ -f "$OUT" ]; then
    cp "$OUT" "${OUT}.bak"
fi

cat \
    "$SRC/_header.css" \
    "$SRC/variables.css" \
    "$SRC/base.css" \
    "$SRC/layout.css" \
    "$SRC/components/header.css" \
    "$SRC/components/tabs.css" \
    "$SRC/components/plugins.css" \
    "$SRC/components/dashboard.css" \
    "$SRC/components/navigation.css" \
    "$SRC/components/blog.css" \
    "$SRC/components/gallery.css" \
    "$SRC/components/models.css" \
    "$SRC/components/markdown-content.css" \
    "$SRC/components/tikz.css" \
    "$SRC/components/image-lightbox.css" \
    "$SRC/components/toast.css" \
    "$SRC/components/bottom-nav.css" \
    "$SRC/themes/dark.css" \
    "$SRC/responsive.css" \
    > "$TMP"

# 反向校验：css/src 下每个 .css 必须已登记在上面的 cat 列表里。
# 与 build.sh 对 js 的 SHELL 校验对称，防止新增组件样式漏打包而静默失效。
missing=""
while IFS= read -r f; do
    # cat 列表写成 "$SRC/components/x.css"（$SRC 为运行时变量，文件里是字面 "$SRC/..."）。
    # 用单引号构造字面匹配串，避免本校验代码里的错误消息行造成自匹配。
    rel="${f#"$SRC/"}"
    if ! grep -qF "\"\$SRC/$rel\"" "$0"; then
        missing="${missing}  css/src/${rel}"
    fi
done < <(find "$SRC" -name '*.css' | sort)
if [ -n "$missing" ]; then
    echo "css/build.sh: 以下 CSS 源未登记到合并列表，将不会被打包：" >&2
    echo "$missing" >&2
    echo "请把上述文件加入 css/build.sh 的 cat 列表后重跑。" >&2
    rm -f "$TMP"
    exit 1
fi

mv "$TMP" "$OUT"

echo "构建完成: $OUT ($(wc -l < "$OUT") 行)"
echo "备份: ${OUT}.bak"
