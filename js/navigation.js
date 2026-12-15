import { Utils } from './utils.js';
import { API } from './constants.js';

/**
 * @module navigation
 * @description 服务导航模块：加载 config.json 并渲染服务卡片分组，支持搜索过滤
 * @requires module:utils
 * @requires module:constants
 *
 * 使用：import { Navigation } from './navigation.js'
 */

('use strict');

let _config = null;
let _debounceTimer = null;
// 在途加载标记：搜索/重复进入不会叠加请求
let _loading = false;
// 配置加载失败标记：区分"没有服务"与"配置文件拿不到"
let _loadError = false;
// 当前这一轮加载的控制器：供 onLeave 外部中止在途请求
let _abortController = null;

// 单次配置请求超时：避免请求悬挂时 _loading 永远为 true、重试永不触发。
const CONFIG_TIMEOUT_MS = 8000;

/* ---- DOM 引用缓存 ---- */
let $navGrid, $navSearch;

/* ---- 加载配置文件（带指数退避重试）---- */
/**
 * 构造一个 name 为 AbortError 的错误，用于向调用方传达"主动取消"。
 * @returns {Error}
 */
function _abortError() {
    const err = new Error('Navigation: 请求已取消');
    err.name = 'AbortError';
    return err;
}

/**
 * 加载服务配置（带指数退避重试，最多 3 次）。
 *
 * 外部 signal（来自 onLeave 的 cancel）与单次超时共用同一个 AbortController：
 * - 超时 abort 按普通失败参与退避重试；
 * - 外部 abort 则立即以 AbortError 结束本轮，不再重试，
 *   避免用户离开标签页后后台继续请求、并把主动离开渲染成"配置加载失败"。
 * @param {AbortSignal} [signal] - 外部中止信号（插件 onLeave 时触发）
 * @param {number} [retries=3] - 重试次数
 * @returns {Promise<boolean>} 成功返回 true，重试耗尽返回 false；外部中止时 reject AbortError
 */
async function _loadConfig(signal, retries) {
    retries = retries || 3;
    for (let attempt = 0; attempt <= retries; attempt++) {
        // 退避等待期间被取消：直接结束，不再发起下一次尝试
        if (signal && signal.aborted) throw _abortError();

        // 每次尝试独立计时：用 AbortController 给单次请求设上限，
        // 超时抛出的 AbortError 落入 catch，按普通失败参与退避重试。
        const controller = new AbortController();
        const onExternalAbort = signal
            ? function () {
                  controller.abort();
              }
            : null;
        if (onExternalAbort) signal.addEventListener('abort', onExternalAbort);
        const timer = setTimeout(function () {
            controller.abort();
        }, CONFIG_TIMEOUT_MS);
        try {
            const resp = await fetch(API.CONFIG, { signal: controller.signal });
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            _config = await resp.json();
            return true;
        } catch (err) {
            // 外部主动取消：不重试、不打印"配置加载失败"，把 AbortError 交给 _load 静默处理
            if (signal && signal.aborted) throw _abortError();
            if (attempt === retries) {
                console.error('Navigation: 配置加载失败', err);
                _config = null;
                return false;
            }
            await new Promise(function (r) {
                setTimeout(r, 1000 * Math.pow(2, attempt));
            });
        } finally {
            clearTimeout(timer);
            if (onExternalAbort) signal.removeEventListener('abort', onExternalAbort);
        }
    }
    return false;
}

/* ---- 渲染服务分组 ---- */
/**
 * 渲染服务卡片分组，支持搜索过滤。
 * @returns {void}
 */
function _render() {
    if (!$navGrid) return;

    // 加载中优先于"暂无服务配置"：首次进入时 /config.json 可能较慢，
    // 用户此时在搜索框输入会触发防抖重渲染，不能把占位文案改成"暂无"。
    if (_loading) {
        $navGrid.innerHTML = '<div class="nav-empty">加载中...</div>';
        return;
    }

    if (_loadError) {
        $navGrid.innerHTML = '<div class="nav-empty">配置加载失败，请检查 /config.json</div>';
        return;
    }
    // services 必须是非空数组：非数组（误配置）时按"暂无配置"处理，
    // 而不是让 .forEach/.length 在 .then 回调里抛错形成 unhandled rejection。
    if (!_config || !Array.isArray(_config.services) || _config.services.length === 0) {
        $navGrid.innerHTML = '<div class="nav-empty">暂无服务配置</div>';
        return;
    }

    const query = $navSearch ? $navSearch.value.trim().toLowerCase() : '';

    let html = '';
    _config.services.forEach(function (group) {
        // 分组条目本身也可能非对象；兜底为 {} 让后续字段读取走默认值
        if (!group || typeof group !== 'object') return;
        // config 里可能缺 items 字段（误配置），兜底为空数组避免 .filter 抛 TypeError
        const items = Array.isArray(group.items) ? group.items : [];
        // 过滤该分组下的服务项；name 缺失时按空串处理，避免 .toLowerCase() 抛错
        const filtered = query
            ? items.filter(function (item) {
                  const name = String(item.name || '').toLowerCase();
                  return (
                      name.includes(query) ||
                      (item.subtitle &&
                          String(item.subtitle).toLowerCase().includes(query)) ||
                      (item.tag && String(item.tag).toLowerCase().includes(query))
                  );
              })
            : items;

        if (filtered.length === 0) return;

        html += '<div class="nav-group">';
        html += '<div class="nav-group-header">';
        html += '<span class="nav-group-icon">' + Utils.escapeHtml(group.icon || '📦') + '</span>';
        html += '<span class="nav-group-name">' + Utils.escapeHtml(group.name || '未命名分组') + '</span>';
        html += '<span class="nav-group-count">' + filtered.length + '</span>';
        html += '</div>';
        html += '<div class="nav-items">';

        filtered.forEach(function (item) {
            const safeUrl = Utils.getSafeUrl(item.url);
            const tag = safeUrl ? 'a' : 'div';
            html += '<' + tag;
            if (safeUrl) {
                html += ' href="' + Utils.escapeHtml(safeUrl) + '" target="_blank" rel="noopener"';
            }
            html +=
                ' class="nav-card" title="' + Utils.escapeHtml(item.subtitle || item.name || '') + '">';
            html +=
                '<span class="nav-card-icon">' + Utils.escapeHtml(item.icon || '🔗') + '</span>';
            html += '<span class="nav-card-body">';
            html +=
                '<span class="nav-card-name">' + Utils.escapeHtml(item.name || '未命名服务') + '</span>';
            if (item.subtitle) {
                html += '<span class="nav-card-sub">' + Utils.escapeHtml(item.subtitle) + '</span>';
            }
            html += '</span>';
            if (item.tag) {
                html += '<span class="nav-card-tag">' + Utils.escapeHtml(item.tag) + '</span>';
            }
            html += '</' + tag + '>';
        });

        html += '</div></div>';
    });

    if (!html) {
        $navGrid.innerHTML = '<div class="nav-empty">未找到匹配的服务</div>';
    } else {
        $navGrid.innerHTML = html;
    }
}

/* ---- 搜索过滤（debounce 250ms）---- */
/**
 * 搜索过滤服务卡片（250ms 防抖）。
 * @returns {void}
 */
function _search() {
    clearTimeout(_debounceTimer);
    _debounceTimer = setTimeout(_render, 250);
}

/* ---- 初始化（只绑定事件，不拉数据）---- */
/**
 * 初始化导航模块：缓存 DOM 并绑定搜索事件。
 * 配置加载延迟到首次进入标签页（Navigation.load），与插件懒加载语义一致。
 * @returns {void}
 */
function _init() {
    $navGrid = document.getElementById('navGrid');
    $navSearch = document.getElementById('navSearch');

    if ($navSearch) {
        $navSearch.addEventListener('input', _search);
    }
}

/**
 * 按需加载服务配置并渲染（重复调用只发一次请求）。
 * @returns {Promise<void>}
 */
function _load() {
    if (_config || _loading) return Promise.resolve();
    _loading = true;
    // 重试前清掉上一轮失败标记，并在网格上立刻显示加载态（而非旧的错误文案）
    _loadError = false;
    if ($navGrid) $navGrid.innerHTML = '<div class="nav-empty">加载中...</div>';

    // 本轮请求的控制器；cancel() 通过 abort 它来中止在途 fetch
    const controller = new AbortController();
    _abortController = controller;

    return _loadConfig(controller.signal).then(
        function (ok) {
            // 本轮已被 cancel() 作废（用户已离开）：丢弃结果，不回写状态
            if (_abortController !== controller) return;
            _abortController = null;
            _loading = false;
            _loadError = !ok;
            _render();
        },
        function (err) {
            // 用户主动离开导致的 AbortError：静默返回，不显示"配置加载失败"
            if (err && err.name === 'AbortError') return;
            if (_abortController !== controller) return;
            _abortController = null;
            _loading = false;
            _loadError = true;
            _render();
        }
    );
}

/**
 * 中止在途的配置加载（供插件 onLeave 调用）。
 *
 * 用户主动离开标签页时，不应让在途请求继续跑完、更不能把这次主动离开
 * 误判为"配置加载失败"。abort 后复位 _loading，使返回标签页时可以重新加载。
 * 已缓存的 _config 保持不变。
 * @returns {void}
 */
function _cancel() {
    if (_abortController) {
        _abortController.abort();
        _abortController = null;
    }
    _loading = false;
}

/**
 * 是否已拿到可渲染的服务配置。
 * @returns {boolean}
 */
function _hasServices() {
    return !!(_config && Array.isArray(_config.services) && _config.services.length > 0);
}

const Navigation = {
    init: _init,
    load: _load,
    hasServices: _hasServices,
    cancel: _cancel,
};

export { Navigation };
