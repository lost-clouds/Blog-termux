/**
 * @module models
 * @description 模型可用性检测 tab 插件：装配进 app.js 的第 5 个标签页。
 *              纯逻辑（解析/分类/有界并发）在 models-core.js，本模块只负责
 *              DOM 渲染、生命周期与竞态保护。检测一律由按钮触发，无任何定时轮询
 *              （与 dashboard 的自动轮询刻意不同，见产品需求）。
 * @requires module:constants
 * @requires module:models-core
 *
 * 使用：import { Models } from './models.js'
 */

'use strict';

import { API } from './constants.js';
import {
    PROBE_STATUS,
    formatDuration,
    resolveBaseUrl,
    fetchModelsList,
    probeAllModels,
} from './models-core.js';

/* ---- 模块级状态（全部私有，生命周期见各函数注释）---- */

// DOM 引用缓存：init() 时一次性收集（不在模块顶层触碰 document，
// 保证本模块可在 Node 中被 import 做冒烟检查）
const els = {};

// 当前模型列表快照（[{id, ownedBy}]，来自 models-core.parseModelsResponse）
let _models = [];

// 已就绪标记：init() 成功后才允许其它公开方法工作
let _ready = false;

// API 地址与密钥（来自 config.json 的 proxyApi 节点，加载列表时刷新）
let _apiConfig = null;

// 列表加载轮次：请求 ID 竞态保护（blog.js 同思路——新请求作废旧响应）
let _listRequestId = 0;
// 列表加载的在途 AbortController（再次加载/离开 tab 时中止）
let _listController = null;

// 探测轮次：请求 ID + AbortController 双保险
let _probeRequestId = 0;
let _probeController = null;

// 探测进行中标记与进度分子/分母（驱动按钮文案与进度条）
let _probing = false;
let _probeDone = 0;
let _probeTotal = 0;

// 行元素与行状态索引：id → <div class="models-row"> / id → PROBE_STATUS 值。
// 重建于每次列表渲染；刷新列表时整体替换，旧 Map 随引用释放被 GC
let _rowById = new Map();
let _statusById = new Map();

// 当前筛选状态：关键字（250ms 防抖）+ 状态单选。
// 引用恒定、字段可变（const + 字段变更），避免重建对象导致闭包引用失效
const _filter = { query: '', status: 'all' };
// 搜索防抖计时器（输入停止 250ms 才应用筛选，避免每个按键全量重排 56 行）
let _searchTimer = null;

// 状态中文文案：键与 PROBE_STATUS 值一致，改动须同步 models-core.js
const STATUS_LABEL = {
    pending: '未检测',
    available: '可用',
    unavailable: '不可用',
    timeout: '超时',
    unreachable: '不可达',
};

/* ---- 初始化 ---- */

/**
 * 缓存 DOM 引用并绑定事件。由 app.js 启动时调用一次。
 * @returns {void}
 */
function init() {
    els.list = document.getElementById('modelsList');
    els.search = document.getElementById('modelsSearch');
    els.filterBar = document.getElementById('modelsFilter');
    els.refreshBtn = document.getElementById('modelsRefreshBtn');
    els.probeBtn = document.getElementById('modelsProbeBtn');
    els.progress = document.getElementById('modelsProgress');
    els.progressFill = document.getElementById('modelsProgressFill');
    els.progressLabel = document.getElementById('modelsProgressLabel');
    els.summary = document.getElementById('modelsSummary');
    els.apiLabel = document.getElementById('modelsApiLabel');
    if (!els.list) return;

    if (els.refreshBtn) els.refreshBtn.addEventListener('click', function () {
        fetchModels(true);
    });
    if (els.probeBtn) els.probeBtn.addEventListener('click', function () {
        // 不禁用按钮：探测中重复点击 = 作废旧轮、立即重新检测（竞态保护覆盖此场景）
        startProbe();
    });
    if (els.search) {
        els.search.addEventListener('input', function () {
            if (_searchTimer) clearTimeout(_searchTimer);
            _searchTimer = setTimeout(function () {
                _searchTimer = null;
                _filter.query = els.search.value || '';
                applyFilter();
            }, 250);
        });
    }
    if (els.filterBar) {
        // 事件委托：筛选按钮点击即切换单选状态并立即应用
        els.filterBar.addEventListener('click', function (e) {
            const btn = e.target.closest('.models-filter-btn');
            if (!btn) return;
            const status = btn.getAttribute('data-status');
            if (!status) return;
            _filter.status = status;
            els.filterBar.querySelectorAll('.models-filter-btn').forEach(function (b) {
                b.classList.toggle('active', b === btn);
            });
            applyFilter();
        });
    }
    _ready = true;
    _renderPlaceholder();
}

/* ---- 懒加载接口（供 app.js 首次进入 tab 调用）---- */

/**
 * 是否已持有模型列表（供 app.js 判断是否需要懒加载）。
 * @returns {boolean} 已加载且非空返回 true
 */
function hasModels() {
    return _models.length > 0;
}

/**
 * 加载模型列表（GET /v1/models）。
 * 竞态语义：新一轮开始即作废上一轮（请求 ID + AbortController）；
 * 刷新列表会同时作废在途探测轮次——旧行即将被重建，旧轮写入新行会串台。
 *
 * @param {boolean} [force] - true 时强制重新拉取（刷新按钮）；否则已有数据时跳过
 * @returns {Promise<void>}
 */
async function fetchModels(force) {
    if (!_ready) return;
    if (!force && _models.length) return;

    const myId = ++_listRequestId;
    if (_listController) _listController.abort();
    // 作废在途探测：列表重渲染后行对象全换，旧轮结果必须全部丢弃
    _probeRequestId++;
    if (_probeController) {
        _probeController.abort();
        _probeController = null;
    }
    _probing = false;
    // 刷新列表会作废在途探测：进度分子/分母与按钮文案必须同步归零，
    // 否则旧轮的"检测中 x/56"会一直挂在界面上（下一轮探测前都不会复位）。
    _probeDone = 0;
    _probeTotal = 0;
    _updateProbeUi();

    const controller = new AbortController();
    _listController = controller;
    _renderLoading();

    try {
        const config = await _loadApiConfig();
        // 先落地配置：后续请求失败时错误提示才能带上"实际请求的地址"，便于排查
        _apiConfig = config;
        if (myId !== _listRequestId) return;
        const models = await fetchModelsList(config, { signal: controller.signal });
        if (myId !== _listRequestId) return;
        _models = models;
        _renderAll();
    } catch (err) {
        // 作废（新一轮/离开 tab）：静默，UI 归新轮次接管
        if (err && err.name === 'AbortError') return;
        if (myId !== _listRequestId) return;
        // 列表已失败且界面被错误提示替换：必须同时清空内存快照与行索引。
        // 否则 rows 全部失效，点「检测可用性」仍会探测这批"看不见"的旧模型，
        // 进度/汇总照常变化却没有任何行可更新（状态机不一致）。
        _models = [];
        _rowById = new Map();
        _statusById = new Map();
        _probing = false;
        _probeDone = 0;
        _probeTotal = 0;
        _updateProbeUi();
        _updateSummary();
        _renderError(_describeLoadError(err));
    } finally {
        if (_listController === controller) _listController = null;
    }
}

/**
 * 从 /config.json 读取并校验 proxyApi 节点（baseUrl + apiKey）。
 * 每次加载列表都重新读取：密钥/端口变更只需改 config.json，无需改代码。
 *
 * @returns {Promise<{baseUrl: string, apiKey: string}>} 校验通过的 API 配置
 * @throws {Error} config.json 不可达或 proxyApi 配置不完整时抛可读错误
 */
async function _loadApiConfig() {
    const resp = await fetch(API.CONFIG);
    if (!resp.ok) throw new Error('config.json 请求失败：HTTP ' + resp.status);
    const json = await resp.json();
    const cfg = json && json.proxyApi;
    if (!cfg || typeof cfg !== 'object' || !cfg.baseUrl || !cfg.apiKey) {
        throw new Error('config.json 缺少 proxyApi 配置（baseUrl/apiKey）');
    }
    // 按页面实际主机换算基址：页面从其他设备以 otserver.local:7443 打开时，
    // 配置里的 127.0.0.1 必须换成 otserver.local，否则浏览器会请求用户自己的本机
    const baseUrl = resolveBaseUrl(String(cfg.baseUrl), _pageLocation());
    return {
        baseUrl: baseUrl,
        rawBaseUrl: String(cfg.baseUrl),
        apiKey: String(cfg.apiKey),
    };
}

/**
 * 读取当前页面位置（浏览器为 window.location；Node 测试可注入 globalThis.location）。
 * 模块顶层不触碰 location，保证 models.js 在 Node 中可被 import。
 *
 * @returns {{href?: string, hostname?: string}|null} 页面位置，不存在时返回 null
 */
function _pageLocation() {
    const loc = typeof location !== 'undefined' ? location : null;
    return loc || null;
}

/**
 * 把加载失败的错误翻译成可操作提示。
 *
 * 网络层失败（Firefox 的 "NetworkError when attempting to fetch resource."、
 * Chrome 的 "Failed to fetch"）最常见的原因是请求地址在**用户设备**上不可达，
 * 例如配置写死 127.0.0.1 而页面是从另一台设备打开的。此时把浏览器原文直接
 * 抛给用户没有信息量，必须带上"实际请求地址"才能快速定位。
 *
 * @param {*} err - 捕获到的异常
 * @returns {string} 面向用户的错误说明
 */
function _describeLoadError(err) {
    const raw = (err && err.message) || '模型列表加载失败';
    const target = _apiConfig && _apiConfig.baseUrl ? _apiConfig.baseUrl : '';
    const isNetwork =
        (err && err.name === 'TypeError') ||
        /NetworkError|Failed to fetch|Load failed|Network request failed/i.test(raw);
    if (!isNetwork) return raw;
    return (
        '无法连接模型 API' +
        (target ? '（' + target + '）' : '') +
        '：' +
        raw +
        '。请确认 CLIProxyAPI 已启动、且该地址在当前设备可达；' +
        '若 API 与本站不在同一主机，请把 config.json 的 proxyApi.baseUrl 改为可访问地址。'
    );
}

/**
 * 生成工具栏上的 API 徽标文案。
 * 绝对地址只显示 host:port（不展示完整路径与 key）；相对地址说明为同源代理。
 *
 * @param {string} baseUrl - 已解析的 API 基址
 * @returns {string} 徽标文案，空输入返回空字符串
 */
function _formatApiLabel(baseUrl) {
    if (!baseUrl) return '';
    if (baseUrl.charAt(0) === '/') return 'API：同源 ' + baseUrl;
    try {
        return 'API：' + new URL(baseUrl).host;
    } catch (e) {
        // 地址异常时原样展示，不阻塞渲染
        return 'API：' + baseUrl;
    }
}

/* ---- 探测主流程 ---- */

/**
 * 触发整轮可用性检测（唯一入口，由「检测可用性」按钮调用，无定时器）。
 * 列表未加载时先拉列表；探测中重复点击 = 作废旧轮、开启新一轮。
 * @returns {Promise<void>}
 */
async function startProbe() {
    if (!_ready) return;
    // 无列表时先补拉（失败则错误已由 fetchModels 渲染，直接退出）
    if (!_models.length) {
        await fetchModels(true);
        if (!_models.length) return;
    }

    const myId = ++_probeRequestId;
    if (_probeController) _probeController.abort();
    const controller = new AbortController();
    _probeController = controller;
    _probing = true;
    _probeDone = 0;
    _probeTotal = _models.length;

    // 整轮重置：全部行回到"未检测"，进度与汇总归零
    _resetRowsPending();
    _updateProbeUi();

    try {
        await probeAllModels(_models, _apiConfig, {
            signal: controller.signal,
            onResult: function (model, result) {
                if (myId !== _probeRequestId) return; // 旧轮晚归结果丢弃
                _applyResult(model, result);
            },
        });
    } catch (err) {
        if (err && err.name === 'AbortError') {
            // 轮次被作废（重新检测/刷新/离开 tab）：静默，UI 归新轮次
        } else if (myId === _probeRequestId) {
            _renderError('探测失败：' + ((err && err.message) || '未知错误'));
        }
    } finally {
        // 仅当本轮仍持有控制器时才复位 UI；已被新一轮接管时不得越权复位
        if (_probeController === controller) {
            _probeController = null;
            _probing = false;
            _updateProbeUi();
        }
    }
}

/**
 * 应用单个模型的探测结果：更新行、进度、汇总。
 *
 * @param {{id: string}} model - 模型
 * @param {{status: string, httpCode: number|null, elapsedMs: number, message: string}} result - 探测结果
 * @returns {void}
 */
function _applyResult(model, result) {
    _probeDone++;
    _statusById.set(model.id, result.status);
    const row = _rowById.get(model.id);
    if (row) {
        _updateRowCells(row, result);
    }
    _updateProgress();
    _updateSummary();
}

/* ---- 生命周期（供 app.js 切换 tab 调用）---- */

/**
 * 离开模型 tab：中止在途列表请求与探测轮次、清空防抖计时器。
 * 刻意不监听 visibilitychange：整轮检测是用户显式触发的一次性动作，
 * 页面隐藏（如切后台）不应吞掉用户的检测结果；与 dashboard 的自动轮询语义不同。
 * @returns {void}
 */
function onTabLeave() {
    if (_listController) {
        _listController.abort();
        _listController = null;
    }
    if (_probeController) {
        _probeController.abort();
        _probeController = null;
        // 旧轮 finally 因控制器已置空而跳过复位，这里直接复位
        _probing = false;
    }
    if (_searchTimer) {
        clearTimeout(_searchTimer);
        _searchTimer = null;
    }
    _updateProbeUi();
}

/* ---- 渲染 ---- */

/**
 * 整表渲染：表头 + 每模型一行（未检测态），重建行索引，应用当前筛选。
 * 全部用 createElement + textContent 构建，模型 ID/错误文案等外部数据
 * 不经过 innerHTML，天然免疫 XSS（无 sanitizer 依赖）。
 * @returns {void}
 */
function _renderAll() {
    els.list.textContent = '';
    _rowById = new Map();
    _statusById = new Map();

    els.list.appendChild(_buildHeadRow());

    const frag = document.createDocumentFragment();
    for (let i = 0; i < _models.length; i++) {
        const m = _models[i];
        const row = document.createElement('div');
        row.className = 'models-row';
        row.dataset.status = PROBE_STATUS.PENDING;

        const cellId = document.createElement('div');
        cellId.className = 'models-cell models-cell-id';
        const idText = document.createElement('span');
        idText.className = 'models-cell-name';
        idText.textContent = m.id;
        idText.title = m.id; // 长 ID 省略后悬浮可见全文
        const owner = document.createElement('span');
        owner.className = 'models-cell-owner';
        owner.textContent = m.ownedBy;
        cellId.appendChild(idText);
        cellId.appendChild(owner);

        const cellStatus = document.createElement('div');
        cellStatus.className = 'models-cell models-cell-status';
        const badge = document.createElement('span');
        badge.className = 'models-badge models-badge-' + PROBE_STATUS.PENDING;
        badge.textContent = STATUS_LABEL[PROBE_STATUS.PENDING];
        cellStatus.appendChild(badge);

        const cellTime = document.createElement('div');
        cellTime.className = 'models-cell models-cell-time';
        cellTime.textContent = '--';

        const cellError = document.createElement('div');
        cellError.className = 'models-cell models-cell-error';
        cellError.textContent = '--';

        row.appendChild(cellId);
        row.appendChild(cellStatus);
        row.appendChild(cellTime);
        row.appendChild(cellError);
        _rowById.set(m.id, row);
        frag.appendChild(row);
    }
    els.list.appendChild(frag);

    // API 地址徽标：只展示 host，避免把 key 所在完整 URL 长期挂在页面上
    if (els.apiLabel) {
        els.apiLabel.textContent = _formatApiLabel(_apiConfig ? _apiConfig.baseUrl : '');
    }
    _updateSummary();
    applyFilter();
}

/**
 * 构建表头行（与数据行同栅格，保证列对齐）。
 * 列角色带修饰类（--time/--error），与数据列一一对应，
 * 供响应式断点成对隐藏整列——比 nth-child 索引方案抗列序调整。
 * @returns {HTMLElement} 表头行元素
 */
function _buildHeadRow() {
    const head = document.createElement('div');
    head.className = 'models-head';
    // 列定义：[文案, 类名后缀]。后缀直接拼在 'models-head-cell' 之后，
    // 因此写作 '-time' / '-error'（拼出 models-head-cell-time），不可写成 '--time'，
    // 否则与 models.css 的选择器不匹配，响应式隐藏列时表头会与数据列错位。
    const cols = [
        ['模型', ''],
        ['状态', ''],
        ['耗时', '-time'],
        ['详情', '-error'],
    ];
    for (let i = 0; i < cols.length; i++) {
        const c = document.createElement('div');
        c.className = 'models-head-cell' + (cols[i][1] ? ' models-head-cell' + cols[i][1] : '');
        c.textContent = cols[i][0];
        head.appendChild(c);
    }
    return head;
}

/**
 * 用探测结果更新一行（徽章文案/配色、耗时、错误详情）。
 *
 * @param {HTMLElement} row - 行元素
 * @param {{status: string, httpCode: number|null, elapsedMs: number, message: string}} result - 探测结果
 * @returns {void}
 */
function _updateRowCells(row, result) {
    row.dataset.status = result.status;
    const badge = row.querySelector('.models-badge');
    if (badge) {
        badge.className = 'models-badge models-badge-' + result.status;
        badge.textContent = STATUS_LABEL[result.status] || result.status;
    }
    const cells = row.querySelectorAll('.models-cell');
    // cells 顺序与 _renderAll 构建一致：0=模型 1=状态 2=耗时 3=详情
    if (cells[2]) cells[2].textContent = formatDuration(result.elapsedMs);
    if (cells[3]) {
        let detail = '';
        if (result.status === PROBE_STATUS.UNAVAILABLE) {
            detail = (result.httpCode ? result.httpCode + ' · ' : '') + result.message;
        } else if (result.status === PROBE_STATUS.TIMEOUT || result.status === PROBE_STATUS.UNREACHABLE) {
            detail = result.message;
        }
        cells[3].textContent = detail || '--';
        cells[3].title = detail || '';
    }
}

/**
 * 整轮重置：全部行回到未检测态（重新检测时清空旧结果，避免新旧混杂）。
 * @returns {void}
 */
function _resetRowsPending() {
    _probeDone = 0;
    _statusById = new Map();
    _rowById.forEach(function (row, id) {
        row.dataset.status = PROBE_STATUS.PENDING;
        const badge = row.querySelector('.models-badge');
        if (badge) {
            badge.className = 'models-badge models-badge-' + PROBE_STATUS.PENDING;
            badge.textContent = STATUS_LABEL[PROBE_STATUS.PENDING];
        }
        const cells = row.querySelectorAll('.models-cell');
        if (cells[2]) cells[2].textContent = '--';
        if (cells[3]) {
            cells[3].textContent = '--';
            cells[3].title = '';
        }
        _statusById.set(id, PROBE_STATUS.PENDING);
    });
    _updateProgress();
    _updateSummary();
}

/**
 * 占位态渲染（init 后、首次加载前）。
 * @returns {void}
 */
function _renderPlaceholder() {
    if (!els.list) return;
    els.list.textContent = '';
    const tip = document.createElement('div');
    tip.className = 'models-empty';
    tip.textContent = '首次进入自动加载列表；点击「检测可用性」开始查询';
    els.list.appendChild(tip);
}

/**
 * 加载态渲染。
 * @returns {void}
 */
function _renderLoading() {
    if (!els.list) return;
    els.list.textContent = '';
    const tip = document.createElement('div');
    tip.className = 'models-empty';
    tip.textContent = '加载中...';
    els.list.appendChild(tip);
    if (els.summary) els.summary.textContent = '';
}

/**
 * 错误态渲染（列表/配置/探测的整轮失败，可读文案直接展示）。
 *
 * @param {string} message - 可读错误信息
 * @returns {void}
 */
function _renderError(message) {
    if (!els.list) return;
    els.list.textContent = '';
    const tip = document.createElement('div');
    tip.className = 'models-empty models-empty-error';
    tip.textContent = message;
    els.list.appendChild(tip);
}

/* ---- 进度/汇总/筛选 ---- */

/**
 * 更新进度条与文案（探测中显示 x/y；未探测时整体隐藏）。
 * @returns {void}
 */
function _updateProgress() {
    if (!els.progress) return;
    if (_probing) {
        els.progress.hidden = false;
        const pct = _probeTotal > 0 ? Math.round((_probeDone / _probeTotal) * 100) : 0;
        if (els.progressFill) els.progressFill.style.width = pct + '%';
        if (els.progressLabel) {
            els.progressLabel.textContent = '检测中 ' + _probeDone + '/' + _probeTotal;
        }
    } else {
        els.progress.hidden = true;
    }
}

/**
 * 更新汇总条（五种状态的计数徽标，零计数淡化显示）。
 * @returns {void}
 */
function _updateSummary() {
    if (!els.summary) return;
    const counts = {
        available: 0,
        unavailable: 0,
        timeout: 0,
        unreachable: 0,
        pending: 0,
    };
    for (let i = 0; i < _models.length; i++) {
        const s = _statusById.get(_models[i].id) || PROBE_STATUS.PENDING;
        if (counts[s] !== undefined) counts[s]++;
    }
    els.summary.textContent = '';
    const order = ['available', 'unavailable', 'timeout', 'unreachable', 'pending'];
    for (let i = 0; i < order.length; i++) {
        const key = order[i];
        const chip = document.createElement('span');
        chip.className = 'models-summary-chip models-summary-chip-' + key;
        chip.textContent = STATUS_LABEL[key] + ' ' + counts[key];
        // 无数据时淡化而非隐藏：保持五格布局稳定，避免加载中跳动
        if (counts[key] === 0) chip.classList.add('models-summary-chip-zero');
        els.summary.appendChild(chip);
    }
}

/**
 * 更新按钮文案（探测中改为"重新检测"，提示可中断重来）。
 * @returns {void}
 */
function _updateProbeUi() {
    if (els.probeBtn) {
        els.probeBtn.textContent = _probing ? '↻ 重新检测' : '▶ 检测可用性';
    }
    _updateProgress();
}

/**
 * 应用当前筛选（关键字 + 状态单选）到全部行。
 * @returns {void}
 */
function applyFilter() {
    const q = (_filter.query || '').trim().toLowerCase();
    const status = _filter.status || 'all';
    for (let i = 0; i < _models.length; i++) {
        const m = _models[i];
        const row = _rowById.get(m.id);
        if (!row) continue;
        const rowStatus = _statusById.get(m.id) || PROBE_STATUS.PENDING;
        const okStatus = status === 'all' || rowStatus === status;
        const okQuery =
            !q ||
            m.id.toLowerCase().indexOf(q) !== -1 ||
            m.ownedBy.toLowerCase().indexOf(q) !== -1;
        row.style.display = okStatus && okQuery ? '' : 'none';
    }
}

/* ---- 导出（对 app.js 的最小公开面）---- */

const Models = {
    init: init,
    hasModels: hasModels,
    fetchModels: fetchModels,
    onTabLeave: onTabLeave,
};

export { Models };
