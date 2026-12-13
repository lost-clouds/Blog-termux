/**
 * @module models-core
 * @description 模型可用性检测纯逻辑层：CLIProxyAPI（OpenAI 兼容 /v1）的模型列表解析、
 *              单模型探测分类（HTTP 200 → 可用，4xx/5xx → 不可用，超时/网络异常分别标注）、
 *              有界并发调度。本模块不触碰 DOM，网络访问一律通过注入的 fetcher 完成，
 *              因此可在 Node 中以 mock fetcher 全量测试（与 tikz 渲染器"逻辑/DOM 分离"同一套路）。
 * @requires none
 *
 * 使用：import { PROBE_STATUS, fetchModelsList, probeAllModels } from './models-core.js'
 */

'use strict';

/* ---- 模块级常量 ---- */

// 探测状态集合。PENDING 为初始态；字符串值同时是行元素的 data-status 值，
// 驱动 models.css 的徽章配色与筛选，改名必须同步 models.js 与 models.css。
const PROBE_STATUS = {
    PENDING: 'pending',
    AVAILABLE: 'available',
    UNAVAILABLE: 'unavailable',
    TIMEOUT: 'timeout',
    UNREACHABLE: 'unreachable',
};

// 有界并发上限：过高易触发上游渠道限流（列表含多家 free 渠道），
// 过低则 50 余个模型整轮过久（实测推理模型单次约 7s，串行需数分钟）。6 是两端折中。
const PROBE_CONCURRENCY = 6;

// 单请求探测超时：实测最慢的正常模型约 7s，30s 足以覆盖极慢链路，
// 同时保证整轮（56 模型 / 并发 6）在数分钟内必然收敛，不会无限挂起。
const PROBE_TIMEOUT_MS = 30000;

// 模型列表请求超时：该接口实测 <0.2s，10s 足以区分"服务未启动/不可达"与"慢"。
const LIST_TIMEOUT_MS = 10000;

/* ---- 工具函数（模块私有）---- */

/**
 * 去除 baseUrl 尾部斜杠，防止拼出 "/v1//models" 这类双斜杠路径。
 *
 * @param {string} baseUrl - API 根地址，如 "http://127.0.0.1:8317/v1"
 * @returns {string} 去尾斜杠后的地址
 */
function _trimBaseUrl(baseUrl) {
    return String(baseUrl || '').replace(/\/+$/, '');
}

/**
 * 判断主机名是否属于"回环地址"。
 * 回环地址只在**运行 API 的那台机器**上有效；浏览器从其他设备打开页面时，
 * 127.0.0.1 会指向用户自己那台设备，请求必然连接失败（实测 Firefox 报
 * "NetworkError when attempting to fetch resource."，Chrome 还会因
 * Private Network Access 直接拦截）。因此需要按页面实际主机换算。
 *
 * @param {string} host - 主机名（可能带 IPv6 方括号）
 * @returns {boolean} 是回环地址返回 true
 */
function isLoopbackHost(host) {
    const h = String(host || '')
        .trim()
        .toLowerCase()
        .replace(/^\[/, '')
        .replace(/\]$/, '');
    return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

/**
 * 把 config.json 中配置的 API 基址解析为"当前浏览器真正可访问的地址"。
 *
 * 规则（按优先级）：
 * 1. 相对路径（如 `/proxy-api/v1`）—— 原样返回，由浏览器按页面 origin 解析，
 *    适合同源反向代理部署；
 * 2. 绝对地址且主机为回环地址，而页面本身不是回环地址 —— 把主机替换为页面主机名，
 *    保留原协议、端口与路径（页面用 otserver.local:7443 打开时，API 自动变成
 *    otserver.local:8317，而不是指向用户自己的 127.0.0.1）；
 * 3. 其余情况原样返回（显式配置的远程地址不被改写，避免破坏"API 在另一台机器"的部署）。
 *
 * @param {string} baseUrl - config.json 中 proxyApi.baseUrl 的原始值
 * @param {{href?: string, hostname?: string}} [pageLocation] - 页面位置（通常传 window.location）
 * @returns {string} 去掉尾斜杠的可用基址；无法解析时返回原始值
 */
function resolveBaseUrl(baseUrl, pageLocation) {
    const raw = String(baseUrl === undefined || baseUrl === null ? '' : baseUrl).trim();
    if (!raw) return '';

    // 相对路径交给浏览器按页面 origin 解析，这里不做任何改写
    if (raw.charAt(0) === '/') return _trimBaseUrl(raw);

    const page = pageLocation || {};
    const pageHref = page.href || '';
    let pageHost = page.hostname || '';
    if (!pageHost && pageHref) {
        try {
            pageHost = new URL(pageHref).hostname;
        } catch (e) {
            pageHost = '';
        }
    }

    let parsed;
    try {
        parsed = new URL(raw, pageHref || undefined);
    } catch (e) {
        return _trimBaseUrl(raw);
    }
    // 非 http(s)（如误写成 mailto:）不做处理，交由后续请求自然失败并给出可读错误
    if (!/^https?:$/.test(parsed.protocol)) return _trimBaseUrl(raw);

    if (isLoopbackHost(parsed.hostname) && pageHost && !isLoopbackHost(pageHost)) {
        parsed.hostname = pageHost;
    }
    return _trimBaseUrl(parsed.href);
}

/**
 * 构造模型列表接口地址（GET /v1/models）。
 * 密钥不再拼进查询串（会进服务端/代理访问日志），改由调用方放入 Authorization 头。
 * CLIProxyAPI 的 CORS 预检已允许 Authorization，远程访问同样可用。
 *
 * @param {{baseUrl: string, apiKey: string}} apiConfig - API 地址与密钥
 * @returns {string} 完整 URL
 */
function _modelsUrl(apiConfig) {
    return _trimBaseUrl(apiConfig.baseUrl) + '/models';
}

/**
 * 构造对话补全接口地址（POST /v1/chat/completions）。
 *
 * @param {{baseUrl: string, apiKey: string}} apiConfig - API 地址与密钥
 * @returns {string} 完整 URL
 */
function _chatUrl(apiConfig) {
    return _trimBaseUrl(apiConfig.baseUrl) + '/chat/completions';
}

/**
 * 构造带鉴权头的请求头对象。Key 为空时不带 Authorization（避免发出空 Bearer）。
 *
 * @param {{apiKey: string}} apiConfig - API 地址与密钥
 * @param {Object} [extra] - 额外请求头（如 Content-Type）
 * @returns {Object} 请求头
 */
function _authHeaders(apiConfig, extra) {
    const headers = Object.assign({}, extra);
    if (apiConfig && apiConfig.apiKey) {
        headers.Authorization = 'Bearer ' + apiConfig.apiKey;
    }
    return headers;
}

/**
 * 构建"单请求超时 + 级联外部中止"的 AbortController，并返回清理函数。
 * 为什么级联：轮次作废（再次点击/离开 tab）时必须联动终止在途探测，
 * 否则旧请求会继续占用并发名额并可能在新一轮之后才回调，产生串台。
 *
 * @param {AbortSignal} [externalSignal] - 轮次级信号（可能为 null）
 * @param {number} timeoutMs - 单请求超时毫秒数
 * @returns {{controller: AbortController, cleanup: Function}} controller 供 fetch 使用；cleanup 必须在请求 settle 后调用以释放计时器与监听器
 */
function _makeScopedController(externalSignal, timeoutMs) {
    const controller = new AbortController();
    const onExternalAbort = function () {
        controller.abort();
    };
    if (externalSignal) {
        // 已中止的外部信号直接联动中止，避免竞态窗口
        if (externalSignal.aborted) controller.abort();
        else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timer = setTimeout(function () {
        controller.abort();
    }, timeoutMs);
    // 清理：取消超时计时器、摘除外部监听。不清理会导致计时器悬挂与监听器堆积。
    const cleanup = function () {
        clearTimeout(timer);
        if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    };
    return { controller: controller, cleanup: cleanup };
}

/**
 * 安全读取响应体 JSON，失败（非 JSON / 网络中断）返回 null 而不是抛错。
 * 错误响应体格式不可控，解析失败必须降级而不是让整个探测失败。
 *
 * @param {Object} resp - fetch 响应对象
 * @returns {Promise<*>} 解析后的对象，失败返回 null
 */
async function _safeJson(resp) {
    try {
        return await resp.json();
    } catch (e) {
        return null;
    }
}

/* ---- 纯函数（导出，全部可单测）---- */

/**
 * 解析 /v1/models 响应为标准化模型数组。
 * 只保留有非空字符串 id 的条目（无 id 无法探测，属于脏数据）；
 * owned_by 缺失时降级为 "--"，保持行结构完整。
 *
 * @param {Object} json - /v1/models 响应体（OpenAI 兼容格式）
 * @param {Array} json.data - 模型条目数组
 * @returns {Array<{id: string, ownedBy: string}>} 标准化模型列表
 * @throws {Error} 响应缺少 data 数组时抛出带可读说明的错误
 */
function parseModelsResponse(json) {
    if (!json || typeof json !== 'object') {
        throw new Error('模型列表响应格式异常：非 JSON 对象');
    }
    if (!Array.isArray(json.data)) {
        throw new Error('模型列表响应缺少 data 数组');
    }
    const models = [];
    // 去重：上游渠道可能对同一模型 id 返回多条，重复 id 会让 models.js 的
    // id→行映射覆盖、进度分母与实际行数错配，因此这里只保留首条。
    const seen = new Set();
    for (let i = 0; i < json.data.length; i++) {
        const item = json.data[i];
        if (!item || typeof item !== 'object') continue;
        if (typeof item.id !== 'string' || !item.id) continue;
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        models.push({
            id: item.id,
            ownedBy:
                typeof item.owned_by === 'string' && item.owned_by ? item.owned_by : '--',
        });
    }
    return models;
}

/**
 * 从错误响应体中提取人类可读的失败摘要。
 * 兼容实测到的三种形态：OpenAI 风格 body.error.message、顶层 body.message、纯文本体；
 * 均不命中时兜底 "HTTP <code>"，保证任何错误至少有可展示的文本。
 *
 * @param {*} body - 响应体（JSON 解析结果或字符串，也可能为 null）
 * @param {number} httpStatus - HTTP 状态码（用于兜底文案）
 * @returns {string} 截断到 200 字符以内的错误摘要（防长文案撑爆单元格）
 */
function extractErrorMessage(body, httpStatus) {
    let message = '';
    if (body && typeof body === 'object') {
        const err = body.error;
        if (err && typeof err === 'object' && typeof err.message === 'string' && err.message) {
            message = err.message;
        } else if (typeof body.message === 'string' && body.message) {
            message = body.message;
        } else if (typeof err === 'string' && err) {
            message = err;
        }
    } else if (typeof body === 'string' && body) {
        message = body;
    }
    if (!message) message = 'HTTP ' + httpStatus;
    return message.slice(0, 200);
}

/**
 * 将耗时毫秒数格式化为可读字符串：<1s 取整毫秒，≥1s 保留一位小数秒。
 *
 * @param {number} ms - 耗时毫秒数
 * @returns {string} 如 "312ms" / "6.7s"；非法输入返回 "--"
 */
function formatDuration(ms) {
    if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return '--';
    if (ms < 1000) return Math.round(ms) + 'ms';
    return (ms / 1000).toFixed(1) + 's';
}

/* ---- 网络请求（fetcher 注入）---- */

/**
 * 拉取模型列表（GET /v1/models），带单请求超时与外部中止级联。
 * 外部信号中止：原样抛 AbortError（调用方据此静默作废本轮）；
 * 自身超时：改抛带说明的普通 Error（调用方需要向用户展示"列表超时"而非误判为作废）。
 *
 * @param {{baseUrl: string, apiKey: string}} apiConfig - API 地址与密钥
 * @param {Object} [options] - 可选项
 * @param {Function} [options.fetcher] - fetch 实现（默认全局 fetch；测试注入 mock）
 * @param {AbortSignal} [options.signal] - 轮次级中止信号
 * @param {number} [options.timeoutMs] - 超时毫秒数（默认 LIST_TIMEOUT_MS；测试可调短）
 * @returns {Promise<Array<{id: string, ownedBy: string}>>} 标准化模型列表
 */
async function fetchModelsList(apiConfig, options) {
    const opts = options || {};
    const fetcher = opts.fetcher || fetch;
    const scoped = _makeScopedController(opts.signal, opts.timeoutMs || LIST_TIMEOUT_MS);
    try {
        const resp = await fetcher(_modelsUrl(apiConfig), {
            method: 'GET',
            headers: _authHeaders(apiConfig),
            signal: scoped.controller.signal,
        });
        if (!resp.ok) {
            // 列表失败要给用户看状态码，便于区分 key 失效(401)与服务故障(5xx)
            throw new Error('模型列表请求失败：HTTP ' + resp.status);
        }
        const json = await resp.json();
        return parseModelsResponse(json);
    } catch (err) {
        // 区分"轮次作废"与"自身超时"：外部信号未中止却收到 AbortError，只能是超时计时器触发
        if (err && err.name === 'AbortError' && !(opts.signal && opts.signal.aborted)) {
            throw new Error('模型列表请求超时（' + (opts.timeoutMs || LIST_TIMEOUT_MS) + 'ms）');
        }
        throw err;
    } finally {
        scoped.cleanup();
    }
}

/**
 * 探测单个模型的可用性：POST /v1/chat/completions，max_tokens 限制为 1，
 * 把探测成本压到单模型最低（实测推理模型仍会消耗约 150 completion tokens，无法再省）。
 * HTTP 200 → available；4xx/5xx → unavailable（附错误摘要）；
 * 单请求超时 → timeout；其余异常（含网络层错误）→ unreachable。
 * 外部信号中止时原样抛 AbortError，由调度层丢弃（不产生"假超时"结果）。
 *
 * @param {{id: string}} model - 目标模型
 * @param {{baseUrl: string, apiKey: string}} apiConfig - API 地址与密钥
 * @param {Function} fetcher - fetch 实现
 * @param {number} timeoutMs - 单请求超时毫秒数
 * @param {AbortSignal} externalSignal - 轮次级中止信号
 * @returns {Promise<{status: string, httpCode: number|null, elapsedMs: number, message: string}>} 探测结果
 */
async function _probeOne(model, apiConfig, fetcher, timeoutMs, externalSignal) {
    const scoped = _makeScopedController(externalSignal, timeoutMs);
    const startedAt = Date.now();
    try {
        const resp = await fetcher(_chatUrl(apiConfig), {
            method: 'POST',
            headers: _authHeaders(apiConfig, { 'Content-Type': 'application/json' }),
            body: JSON.stringify({
                model: model.id,
                messages: [{ role: 'user', content: 'ping' }],
                max_tokens: 1,
            }),
            signal: scoped.controller.signal,
        });
        const elapsedMs = Date.now() - startedAt;
        if (resp.ok) {
            return { status: PROBE_STATUS.AVAILABLE, httpCode: resp.status, elapsedMs: elapsedMs, message: '' };
        }
        const body = await _safeJson(resp);
        return {
            status: PROBE_STATUS.UNAVAILABLE,
            httpCode: resp.status,
            elapsedMs: elapsedMs,
            message: extractErrorMessage(body, resp.status),
        };
    } catch (err) {
        const elapsedMs = Date.now() - startedAt;
        if (err && err.name === 'AbortError') {
            // 外部信号已中止 → 是轮次作废而非超时，上抛由调度层统一丢弃
            if (externalSignal && externalSignal.aborted) throw err;
            return {
                status: PROBE_STATUS.TIMEOUT,
                httpCode: null,
                elapsedMs: elapsedMs,
                message: '> ' + timeoutMs + 'ms',
            };
        }
        return {
            status: PROBE_STATUS.UNREACHABLE,
            httpCode: null,
            elapsedMs: elapsedMs,
            message: extractErrorMessage(String((err && err.message) || '网络错误'), 0),
        };
    } finally {
        scoped.cleanup();
    }
}

/**
 * 有界并发地对全部模型执行探测，每完成一个立即通过 onResult 增量回调
 * （不等全部完成，行状态实时刷新）。
 *
 * 竞态与作废语义：options.signal 中止后，在途探测被级联中止且其结果不再回调；
 * 返回的 Promise 以 name='AbortError' 的错误拒绝。调用方（models.js）以
 * 请求 ID 双保险丢弃旧轮次，与 blog.js 的竞态保护同一思路。
 *
 * @param {Array<{id: string}>} models - 待探测模型列表
 * @param {{baseUrl: string, apiKey: string}} apiConfig - API 地址与密钥
 * @param {Object} [options] - 可选项
 * @param {Function} [options.fetcher] - fetch 实现（默认全局 fetch；测试注入 mock）
 * @param {Function} [options.onResult] - 单模型完成回调 (model, result) => void
 * @param {AbortSignal} [options.signal] - 轮次级中止信号
 * @param {number} [options.concurrency] - 并发上限（默认 PROBE_CONCURRENCY）
 * @param {number} [options.timeoutMs] - 单请求超时毫秒数（默认 PROBE_TIMEOUT_MS）
 * @returns {Promise<void>} 全部完成 resolve；轮次作废 reject(name='AbortError')
 */
function probeAllModels(models, apiConfig, options) {
    const opts = options || {};
    const fetcher = opts.fetcher || fetch;
    const list = Array.isArray(models) ? models : [];
    // 并发上限夹在 [1, min(默认值, 任务数)]：空列表时至少 1 个 worker 立即退出
    const concurrency = Math.max(
        1,
        Math.min(opts.concurrency || PROBE_CONCURRENCY, list.length || 1)
    );
    const timeoutMs = opts.timeoutMs || PROBE_TIMEOUT_MS;
    const signal = opts.signal || null;
    const onResult = typeof opts.onResult === 'function' ? opts.onResult : null;

    return new Promise(function (resolve, reject) {
        // 固定 worker 池 + 共享游标：worker 空闲即取下一个任务，
        // 保证峰值并发恒 ≤ concurrency 且无需预分片
        let cursor = 0;

        const worker = async function () {
            while (true) {
                // 每次取任务前先查轮次信号：作废后不再发起新探测，快速失败
                if (signal && signal.aborted) {
                    const abortErr = new Error('探测轮次已中止');
                    abortErr.name = 'AbortError';
                    throw abortErr;
                }
                const index = cursor;
                cursor = index + 1;
                if (index >= list.length) return;
                const model = list[index];
                try {
                    const result = await _probeOne(model, apiConfig, fetcher, timeoutMs, signal);
                    // 结果落地前再查一次：晚归的旧轮结果直接丢弃，不串台。
                    // 此处必须 continue 而非 return：return 会退出整个 worker、绕过
                    // 循环顶部的作废检查，让 Promise.all 误 resolve，违反
                    // "作废轮次必须以 AbortError 拒绝"的契约；continue 回到循环顶统一抛出
                    if (signal && signal.aborted) continue;
                    if (onResult) onResult(model, result);
                } catch (err) {
                    // _probeOne 仅在外部中止时上抛 AbortError；其余异常兜底为不可达。
                    // 同上：作废时 continue 回到循环顶抛出作废错误，而非静默 return
                    if (signal && signal.aborted) continue;
                    if (onResult) {
                        onResult(model, {
                            status: PROBE_STATUS.UNREACHABLE,
                            httpCode: null,
                            elapsedMs: 0,
                            message: extractErrorMessage(String((err && err.message) || '探测异常'), 0),
                        });
                    }
                }
            }
        };

        // Promise.all 已订阅全部 worker，首个拒绝后其余拒绝被吞掉，不会产生 unhandledrejection
        const workers = [];
        for (let i = 0; i < concurrency; i++) workers.push(worker());
        Promise.all(workers).then(
            function () {
                resolve();
            },
            function (err) {
                reject(err);
            }
        );
    });
}

export {
    PROBE_STATUS,
    PROBE_CONCURRENCY,
    PROBE_TIMEOUT_MS,
    LIST_TIMEOUT_MS,
    parseModelsResponse,
    extractErrorMessage,
    formatDuration,
    isLoopbackHost,
    resolveBaseUrl,
    fetchModelsList,
    probeAllModels,
};
