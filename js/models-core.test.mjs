/**
 * @module models-core.test
 * @description 模型可用性检测纯逻辑层的 Node 测试：列表解析、探测分类、错误摘要提取、
 *              耗时格式化、有界并发调度、单请求超时与轮次作废竞态。
 *              全部通过 mock fetcher 注入完成，零网络、零新依赖（与 tikz-renderer.test 同套路）。
 *              运行：node js/models-core.test.mjs
 */

'use strict';

import {
    PROBE_STATUS,
    parseModelsResponse,
    extractErrorMessage,
    formatDuration,
    isLoopbackHost,
    resolveBaseUrl,
    fetchModelsList,
    probeAllModels,
} from './models-core.js';

/* ---- 测试 harness（套件本地，不与 tikz 测试耦合）---- */

let failures = 0;

/**
 * 断言辅助：通过打印 PASS，失败打印 FAIL 并计数。
 *
 * @param {string} name - 用例名
 * @param {boolean} cond - 断言条件
 * @param {string} [detail] - 失败时的补充说明
 * @returns {void}
 */
function check(name, cond, detail) {
    console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name + (cond ? '' : ' | ' + (detail || '')));
    if (!cond) failures++;
}

/* ---- mock 工具 ---- */

/**
 * 构造最小 fetch Response 桩（只实现本模块用到的 ok/status/json）。
 *
 * @param {number} status - HTTP 状态码
 * @param {*} body - json() 的返回值
 * @returns {{ok: boolean, status: number, json: Function}} 响应桩
 */
function makeJsonResp(status, body) {
    return {
        ok: status >= 200 && status < 300,
        status: status,
        json: async function () {
            return body;
        },
    };
}

/**
 * 挂起 fetcher：永不完成，但正确响应 signal 中止（模拟在途请求被 abort 的真实行为）。
 * 超时/作废测试都依赖它——真实 fetch 在 signal abort 时以 AbortError 拒绝。
 *
 * @returns {Function} fetcher 桩
 */
function makeHangingFetcher() {
    return function (url, opts) {
        return new Promise(function (resolve, reject) {
            const signal = opts && opts.signal;
            const onAbort = function () {
                const e = new Error('The operation was aborted');
                e.name = 'AbortError';
                reject(e);
            };
            if (signal) {
                if (signal.aborted) {
                    onAbort();
                    return;
                }
                signal.addEventListener('abort', onAbort, { once: true });
            }
        });
    };
}

/**
 * 脚本化 chat fetcher：按请求体中的 model 字段路由到预设结果。
 * 未配置的模型抛 TypeError（模拟网络层失败）；delay 用 setTimeout 实现，
 * 与真实网络延迟同量级，保证时序类用例确定性。
 *
 * @param {Object} byModel - { [modelId]: {status, body, delay, reject} }
 * @returns {Function} fetcher 桩
 */
function makeChatFetcher(byModel) {
    return async function (url, opts) {
        const reqBody = JSON.parse(opts.body);
        const route = byModel[reqBody.model];
        if (!route) throw new TypeError('Failed to fetch');
        if (route.delay) {
            await new Promise(function (r) {
                setTimeout(r, route.delay);
            });
        }
        if (route.reject) throw route.reject;
        return makeJsonResp(route.status, route.body);
    };
}

/**
 * sleep 辅助（测试节奏控制）。
 *
 * @param {number} ms - 毫秒
 * @returns {Promise<void>}
 */
function sleep(ms) {
    return new Promise(function (r) {
        setTimeout(r, ms);
    });
}

/* ---- 1. parseModelsResponse ---- */

function testParseModelsResponse() {
    const models = parseModelsResponse({
        data: [
            { id: 'glm-5.3', owned_by: 'shangtang' },
            { id: 'nvidia/nemotron-3.5:free', owned_by: 'openrouter' },
            { no_id: true },
            { id: '', owned_by: 'x' },
            null,
            { id: 'no-owner' },
        ],
    });
    // 6 个条目中 {no_id}、{id:''}、null 三条为脏数据被跳过,合法条目应保留 3 个
    check('解析:保留有 id 的条目并保留顺序', models.length === 3, 'got ' + models.length);
    check('解析:id 原样保留(含斜杠冒号)', models[1].id === 'nvidia/nemotron-3.5:free');
    check('解析:owned_by 缺失降级为 --', models[2].ownedBy === '--');

    check('解析:空 data 数组返回空列表', parseModelsResponse({ data: [] }).length === 0);
    check(
        '解析:重复 id 去重只保留首条',
        parseModelsResponse({ data: [{ id: 'gpt' }, { id: 'gpt' }, { id: 'other' }] }).length === 2
    );

    let threw = false;
    try {
        parseModelsResponse({ foo: 1 });
    } catch (e) {
        threw = true;
    }
    check('解析:缺少 data 数组抛错', threw);

    threw = false;
    try {
        parseModelsResponse(null);
    } catch (e) {
        threw = true;
    }
    check('解析:null 输入抛错', threw);
}

/* ---- 2. extractErrorMessage ---- */

function testExtractErrorMessage() {
    check(
        '摘要:OpenAI 风格 error.message',
        extractErrorMessage({ error: { message: 'unknown provider', code: 'model_not_found' } }, 400) ===
            'unknown provider'
    );
    check('摘要:顶层 message', extractErrorMessage({ message: 'status 502' }, 502) === 'status 502');
    check('摘要:纯字符串体', extractErrorMessage('Bad Gateway', 502) === 'Bad Gateway');
    check('摘要:无可读信息时兜底 HTTP 码', extractErrorMessage(null, 503) === 'HTTP 503');
    check(
        '摘要:超长文案截断到 200 字符',
        extractErrorMessage({ error: { message: 'x'.repeat(500) } }, 400).length === 200
    );
}

/* ---- 3. formatDuration ---- */

function testFormatDuration() {
    check('耗时:312ms', formatDuration(312) === '312ms');
    check('耗时:999ms 临界取整', formatDuration(999.6) === '1000ms');
    check('耗时:1000ms 进位为 1.0s', formatDuration(1000) === '1.0s');
    check('耗时:6704ms 保留一位小数', formatDuration(6704) === '6.7s');
    check('耗时:非法输入返回 --', formatDuration(NaN) === '--' && formatDuration(-5) === '--' && formatDuration(null) === '--');
}

/* ---- 3.5 isLoopbackHost / resolveBaseUrl（跨设备访问的核心修复） ---- */

function testResolveBaseUrl() {
    check('回环识别:127.0.0.1', isLoopbackHost('127.0.0.1') === true);
    check('回环识别:localhost', isLoopbackHost('localhost') === true);
    check(
        '回环识别:IPv6 ::1（含方括号）',
        isLoopbackHost('[::1]') === true && isLoopbackHost('::1') === true
    );
    check('回环识别:大写与空格', isLoopbackHost('  LOCALHOST ') === true);
    check('回环识别:LAN IP 不是回环', isLoopbackHost('192.168.1.7') === false);
    check('回环识别:域名不是回环', isLoopbackHost('otserver.local') === false);

    const pageLan = { href: 'http://otserver.local:7443/', hostname: 'otserver.local' };
    // 本次 bug 的直接回归用例：页面在 otserver.local，配置写死 127.0.0.1
    check(
        '换算:回环地址按页面主机改写（保留端口/路径）',
        resolveBaseUrl('http://127.0.0.1:8317/v1', pageLan) === 'http://otserver.local:8317/v1',
        resolveBaseUrl('http://127.0.0.1:8317/v1', pageLan)
    );
    check(
        '换算:localhost 同样改写',
        resolveBaseUrl('http://localhost:8317/v1', pageLan) === 'http://otserver.local:8317/v1'
    );
    check(
        '换算:IPv6 回环改写为页面主机',
        resolveBaseUrl('http://[::1]:8317/v1', pageLan) === 'http://otserver.local:8317/v1'
    );

    const pageLoop = { href: 'http://127.0.0.1:7443/', hostname: '127.0.0.1' };
    check(
        '换算:页面本身是回环时保持不变',
        resolveBaseUrl('http://127.0.0.1:8317/v1', pageLoop) === 'http://127.0.0.1:8317/v1'
    );
    check(
        '换算:显式配置的远程地址不被改写',
        resolveBaseUrl('http://10.0.0.5:8317/v1', pageLan) === 'http://10.0.0.5:8317/v1'
    );
    check(
        '换算:相对路径原样返回（同源反向代理）',
        resolveBaseUrl('/proxy-api/v1/', pageLan) === '/proxy-api/v1'
    );
    check(
        '换算:尾斜杠被去掉',
        resolveBaseUrl('http://127.0.0.1:8317/v1/', pageLan) === 'http://otserver.local:8317/v1'
    );
    check('换算:空输入返回空串', resolveBaseUrl('', pageLan) === '' && resolveBaseUrl(null, pageLan) === '');
    check(
        '换算:无页面信息时保持原样（Node 环境）',
        resolveBaseUrl('http://127.0.0.1:8317/v1', null) === 'http://127.0.0.1:8317/v1'
    );
    check(
        '换算:只给 href 也能推导主机',
        resolveBaseUrl('http://127.0.0.1:8317/v1', { href: 'http://otserver.local:7443/' }) ===
            'http://otserver.local:8317/v1'
    );
}

/* ---- 4. fetchModelsList ---- */

async function testFetchModelsList() {
    const config = { baseUrl: 'http://127.0.0.1:8317/v1/', apiKey: 'sk-test' };
    let lastUrl = '';
    let lastHeaders = null;

    const okFetcher = async function (url, init) {
        lastUrl = url;
        lastHeaders = (init && init.headers) || null;
        return makeJsonResp(200, { data: [{ id: 'a', owned_by: 'x' }] });
    };
    const models = await fetchModelsList(config, { fetcher: okFetcher });
    check('列表:返回标准化模型', models.length === 1 && models[0].id === 'a');
    check('列表:URL 去尾斜杠且不含 key', lastUrl === 'http://127.0.0.1:8317/v1/models', lastUrl);
    check(
        '列表:密钥走 Authorization Bearer 头',
        !!lastHeaders && lastHeaders.Authorization === 'Bearer sk-test',
        JSON.stringify(lastHeaders)
    );

    let threwMsg = '';
    try {
        await fetchModelsList(config, { fetcher: async () => makeJsonResp(401, {}) });
    } catch (e) {
        threwMsg = e.message;
    }
    check('列表:非 2xx 抛错并含状态码', threwMsg.indexOf('401') !== -1, threwMsg);

    // 挂起 fetcher + 短超时:自身超时必须转为普通 Error(而非 AbortError),
    // 否则调用方会误判为"轮次作废"而静默吞掉超时
    let timeoutErr = null;
    try {
        await fetchModelsList(config, { fetcher: makeHangingFetcher(), timeoutMs: 50 });
    } catch (e) {
        timeoutErr = e;
    }
    check('列表:自身超时抛普通 Error', timeoutErr !== null && timeoutErr.name !== 'AbortError' && timeoutErr.message.indexOf('超时') !== -1);

    // 外部信号中止:AbortError 原样上抛(调用方据此静默作废)
    const ac = new AbortController();
    const abortP = fetchModelsList(config, { fetcher: makeHangingFetcher(), timeoutMs: 5000, signal: ac.signal });
    ac.abort();
    let abortErr = null;
    try {
        await abortP;
    } catch (e) {
        abortErr = e;
    }
    check('列表:外部中止原样抛 AbortError', abortErr !== null && abortErr.name === 'AbortError');
}

/* ---- 5. probeAllModels 分类 ---- */

async function testProbeClassification() {
    const config = { baseUrl: 'http://x/v1', apiKey: 'k' };
    const byModel = {
        ok: { status: 200, body: { choices: [] } },
        bad: { status: 400, body: { error: { message: 'unknown provider for model bad', code: 'model_not_found' } } },
        channel: { status: 503, body: { error: { message: 'No available channel', type: 'new_api_error' } } },
        netfail: { status: 200 }, // 未配置 reject,但通过缺失路由触发 TypeError
    };
    // netfail 单独走"缺失路由"路径;这里删除其配置以触发 TypeError
    delete byModel.netfail;
    byModel.hang = { status: 200 }; // 不会被返回:挂起由替换 fetcher 处理

    // 组合 fetcher:hang 模型挂起(触发超时),其余走脚本
    const scripted = makeChatFetcher(byModel);
    const combined = async function (url, opts) {
        const reqBody = JSON.parse(opts.body);
        if (reqBody.model === 'hang') return makeHangingFetcher()(url, opts);
        return scripted(url, opts);
    };

    const results = new Map();
    await probeAllModels(
        [
            { id: 'ok' },
            { id: 'bad' },
            { id: 'channel' },
            { id: 'netfail' },
            { id: 'hang' },
        ],
        config,
        {
            fetcher: combined,
            timeoutMs: 60,
            onResult: function (m, r) {
                results.set(m.id, r);
            },
        }
    );

    check('分类:HTTP 200 → available', results.get('ok').status === PROBE_STATUS.AVAILABLE);
    check('分类:available 带 200 状态码', results.get('ok').httpCode === 200);
    const bad = results.get('bad');
    check('分类:HTTP 400 → unavailable', bad.status === PROBE_STATUS.UNAVAILABLE && bad.httpCode === 400);
    check('分类:unavailable 提取错误摘要', bad.message === 'unknown provider for model bad');
    const ch = results.get('channel');
    check('分类:HTTP 503 → unavailable(new_api_error 形)', ch.status === PROBE_STATUS.UNAVAILABLE && ch.message === 'No available channel');
    check('分类:网络异常 → unreachable', results.get('netfail').status === PROBE_STATUS.UNREACHABLE);
    const hang = results.get('hang');
    check('分类:挂起请求 → timeout', hang.status === PROBE_STATUS.TIMEOUT);
    check('分类:timeout 标注超时下限', hang.message.indexOf('> ') === 0);
    check('分类:耗时为非负数', [results.get('ok'), bad, ch, hang].every((r) => typeof r.elapsedMs === 'number' && r.elapsedMs >= 0));
}

/* ---- 6. 有界并发 ---- */

async function testConcurrency() {
    const config = { baseUrl: 'http://x/v1', apiKey: 'k' };
    const N = 10;
    const LIMIT = 4;
    let inFlight = 0;
    let peak = 0;
    const models = [];
    for (let i = 0; i < N; i++) models.push({ id: 'm' + i });

    const startedAt = Date.now();
    const fetcher = async function () {
        inFlight++;
        if (inFlight > peak) peak = inFlight;
        await sleep(30);
        inFlight--;
        return makeJsonResp(200, {});
    };
    const results = [];
    await probeAllModels(models, config, {
        fetcher: fetcher,
        concurrency: LIMIT,
        onResult: function (m, r) {
            results.push({ id: m.id, status: r.status });
        },
    });
    const elapsed = Date.now() - startedAt;

    check('并发:全部模型均有结果', results.length === N, 'got ' + results.length);
    check('并发:峰值并发不超过上限', peak <= LIMIT, 'peak=' + peak);
    check('并发:确实并行(峰值≥2)', peak >= 2, 'peak=' + peak);
    check('并发:模型与结果一一对应', results.every((r) => r.status === PROBE_STATUS.AVAILABLE) && new Set(results.map((r) => r.id)).size === N);
    // 串行下限 30ms*10=300ms;并行 4 路理论 ~90ms。给 2.7 倍余量防慢设备误报
    check('并发:总耗时显著低于串行', elapsed < 270, elapsed + 'ms');
}

/* ---- 7. 增量回调顺序 ---- */

async function testIncrementalOrder() {
    const config = { baseUrl: 'http://x/v1', apiKey: 'k' };
    const order = [];
    await probeAllModels([{ id: 'slow' }, { id: 'fast' }], config, {
        fetcher: makeChatFetcher({
            slow: { status: 200, delay: 70 },
            fast: { status: 200, delay: 10 },
        }),
        concurrency: 2,
        onResult: function (m) {
            order.push(m.id);
        },
    });
    check('增量:先完成的先回调(不等全部)', order.join(',') === 'fast,slow', order.join(','));
}

/* ---- 8. 轮次作废竞态 ---- */

async function testRoundAbort() {
    const config = { baseUrl: 'http://x/v1', apiKey: 'k' };
    const ac = new AbortController();
    const delivered = [];

    // fast 10ms 完成;hang 挂起。40ms 时作废 → fast 已交付,hang 被丢弃
    const scripted = makeChatFetcher({ fast: { status: 200, delay: 10 } });
    const combined = async function (url, opts) {
        const reqBody = JSON.parse(opts.body);
        if (reqBody.model === 'hang') return makeHangingFetcher()(url, opts);
        return scripted(url, opts);
    };

    const probePromise = probeAllModels([{ id: 'fast' }, { id: 'hang' }], config, {
        fetcher: combined,
        timeoutMs: 5000,
        signal: ac.signal,
        onResult: function (m) {
            delivered.push(m.id);
        },
    });
    await sleep(40);
    ac.abort();

    let abortErr = null;
    try {
        await probePromise;
    } catch (e) {
        abortErr = e;
    }
    check('作废:Promise 以 AbortError 拒绝', abortErr !== null && abortErr.name === 'AbortError');
    check('作废:作废前完成的模型已交付', delivered.indexOf('fast') !== -1, delivered.join(','));
    check('作废:作废后无新结果回调(不串台)', delivered.length === 1, delivered.join(','));

    // 作废后再启动新一轮:新轮照常工作(上一轮的拒绝已被捕获,无悬挂)
    const again = [];
    await probeAllModels([{ id: 'ok2' }], config, {
        fetcher: makeChatFetcher({ ok2: { status: 200 } }),
        onResult: function (m) {
            again.push(m.id);
        },
    });
    check('作废:新一轮不受旧轮影响', again.length === 1 && again[0] === 'ok2');
}

/* ---- 9. 边界 ---- */

async function testEdges() {
    const config = { baseUrl: 'http://x/v1', apiKey: 'k' };
    let called = false;
    await probeAllModels([], config, {
        fetcher: makeHangingFetcher(),
        onResult: function () {
            called = true;
        },
    });
    check('边界:空模型列表直接完成且无回调', called === false);

    let resolved = false;
    const p = probeAllModels([{ id: 'x' }], config, {
        fetcher: makeChatFetcher({ x: { status: 200 } }),
    });
    await p;
    resolved = true;
    check('边界:未传 onResult 也不抛错', resolved);
}

/* ---- 主流程 ---- */

testParseModelsResponse();
testExtractErrorMessage();
testFormatDuration();
testResolveBaseUrl();
await testFetchModelsList();
await testProbeClassification();
await testConcurrency();
await testIncrementalOrder();
await testRoundAbort();
await testEdges();

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);
