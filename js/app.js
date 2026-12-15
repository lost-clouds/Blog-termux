/**
 * @module app
 * @description 插件宿主：启动流程、标签栏渲染、hash 路由、键盘导航、插件生命周期调度，
 *              以及 Service Worker 注册与更新提示。
 *
 *              设计要点：index.html 只保留三个挂载点（顶部标签栏 / 区块容器 / 底部导航），
 *              所有业务标签页都是 js/plugins/ 下的独立插件，清单见 plugins/manifest.js。
 *              插件模块在**首次进入其标签页时**才动态 import，未访问的功能不加载、不执行。
 * @requires module:theme
 * @requires module:lightbox
 * @requires module:core/plugin-host
 * @requires module:plugins/manifest
 */

('use strict');

import { Theme } from './theme.js';
import { Lightbox } from './lightbox.js';
import { normalizeManifest, resolveInitialTab, stepTab } from './core/plugin-host.js';
import { PLUGIN_MANIFEST } from './plugins/manifest.js';

/* ---- 模块级状态 ---- */

// 归一化后的插件清单（冻结）
let _plugins = [];
// id → 运行时状态：{ id, label, entry, module, promise, el, entered }
const _states = new Map();
// 当前激活的插件 id
let _current = null;
// 激活序号：每次切换自增，用于丢弃"晚归"的插件加载/进入回调
let _activation = 0;

/* ---- DOM 引用（_init 时收集）---- */
let _$tabBar = null;
let _$bottomNav = null;
let _$sections = null;

/* ---- 标签栏渲染 ---- */

/**
 * 按清单顺序把标签按钮写入顶部栏与底部导航。
 * 两侧共用同一份 DOM 结构，点击/键盘事件分别绑定（见 _bindEvents）。
 * @returns {void}
 */
function _buildTabs() {
    const bars = [_$tabBar, _$bottomNav];
    for (let i = 0; i < bars.length; i++) {
        const bar = bars[i];
        if (!bar) continue;
        bar.textContent = '';
        for (let j = 0; j < _plugins.length; j++) {
            const plugin = _plugins[j];
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'tab-btn';
            btn.setAttribute('data-tab', plugin.id);
            const icon = document.createElement('span');
            icon.className = 'tab-icon';
            icon.textContent = plugin.icon;
            const label = document.createElement('span');
            label.textContent = plugin.label;
            btn.appendChild(icon);
            btn.appendChild(document.createTextNode(' '));
            btn.appendChild(label);
            bar.appendChild(btn);
        }
    }
}

/**
 * 同步激活态：按钮高亮 + 区块显隐。只操作已挂载的区块，未加载的插件没有 DOM。
 * @param {string} id - 目标插件 id
 * @returns {void}
 */
function _applyActive(id) {
    const bars = [_$tabBar, _$bottomNav];
    for (let i = 0; i < bars.length; i++) {
        const bar = bars[i];
        if (!bar) continue;
        const btns = bar.querySelectorAll('.tab-btn');
        for (let j = 0; j < btns.length; j++) {
            btns[j].classList.toggle('active', btns[j].getAttribute('data-tab') === id);
        }
    }
    if (!_$sections) return;
    const sections = _$sections.querySelectorAll('.content-section');
    for (let k = 0; k < sections.length; k++) {
        sections[k].classList.toggle('active', sections[k].id === 'sec-' + id);
    }
}

/* ---- 插件加载与生命周期 ---- */

/**
 * 为插件创建区块容器（首次加载时），先放一个加载占位，避免切换瞬间白屏。
 * @param {Object} state - 插件运行时状态
 * @returns {HTMLElement} 区块元素
 */
function _mountSection(state) {
    if (state.el && state.el.isConnected) return state.el;
    const el = document.createElement('section');
    // 若正在挂载的就是当前激活标签，直接带上 active：否则 .content-section{display:none}
    // 会把"加载中…"占位和插件错误提示一起藏住，用户只看到白屏。
    el.className = 'content-section' + (state.id === _current ? ' active' : '');
    el.id = 'sec-' + state.id;
    el.setAttribute('aria-label', state.label);
    const loading = document.createElement('div');
    loading.className = 'plugin-loading';
    loading.textContent = '加载中…';
    el.appendChild(loading);
    _$sections.appendChild(el);
    state.el = el;
    return el;
}

/**
 * 把插件加载失败的原始错误渲染成可读提示（不吞错，便于定位）。
 * @param {Object} state - 插件运行时状态
 * @param {*} err - 捕获到的异常
 * @returns {void}
 */
function _renderPluginError(state, err) {
    const el = _mountSection(state);
    el.textContent = '';
    const box = document.createElement('div');
    box.className = 'plugin-error';
    box.textContent = '插件加载失败（' + state.id + '）：' + ((err && err.message) || err);
    el.appendChild(box);
    // 错误可能来自失败后的重试挂载（此时 section 不是首次创建、未带 active），
    // 显式同步一次激活态，保证错误提示可见。
    _applyActive(state.id);
}

/**
 * 动态加载插件模块并首次挂载：import → 校验契约 → 写入模板 → init()。
 * 同一插件只加载一次；失败后清空 promise 允许下次重试。
 * @param {Object} state - 插件运行时状态
 * @returns {Promise<Object>} 插件对象
 */
function _loadPlugin(state) {
    if (state.module) return Promise.resolve(state.module);
    if (state.promise) return state.promise;

    // 先挂载带"加载中…"占位的区块：动态 import 期间用户至少能看到进度而非白屏
    const el = _mountSection(state);
    state.promise = import('./plugins/' + state.entry.file)
        .then(function (mod) {
            const plugin = mod && mod.default;
            if (!plugin || plugin.id !== state.id) {
                throw new Error('插件 id 与清单不一致（期望 ' + state.id + '，实际 ' + (plugin && plugin.id) + '）');
            }
            if (typeof plugin.template !== 'function') {
                throw new Error('插件缺少 template() 函数');
            }
            el.innerHTML = plugin.template();
            if (typeof plugin.init === 'function') plugin.init();
            state.module = plugin;
            return plugin;
        })
        .catch(function (err) {
            state.promise = null;
            throw err;
        });

    return state.promise;
}

/**
 * 激活指定插件：确保模块已加载，按需触发 onEnter 与首次数据加载。
 * 用 _activation 序号保证快速连续切换时只有最后一次的 onEnter/load 生效。
 * @param {string} id - 插件 id
 * @returns {Promise<void>}
 */
async function _ensureActive(id) {
    const state = _states.get(id);
    if (!state) return;

    const seq = ++_activation;
    let plugin;
    try {
        plugin = await _loadPlugin(state);
    } catch (err) {
        if (seq === _activation && _current === id) _renderPluginError(state, err);
        return;
    }
    // 加载期间用户已切走 / 又点了别的插件：本次结果作废
    if (seq !== _activation || _current !== id) return;
    // 区块是加载成功后才挂载的，首帧的 _applyActive 找不到它，需在挂载后补一次
    _applyActive(id);

    if (!state.entered) {
        state.entered = true;
        if (typeof plugin.onEnter === 'function') plugin.onEnter();
    }

    // 首次进入才拉数据；hasData 已为真时跳过（与旧版 _loadTabData 语义一致）
    if (typeof plugin.load === 'function' && typeof plugin.hasData === 'function') {
        let hasData = false;
        try {
            hasData = !!plugin.hasData();
        } catch (e) {
            hasData = false;
        }
        if (!hasData) {
            Promise.resolve(plugin.load()).catch(function (err) {
                // 用户切走标签触发的 onLeave 会 abort 在途请求（AbortError）：
                // 这是主动取消而非失败，不应刷警告误导排查。
                if (err && err.name === 'AbortError') return;
                console.warn('插件 ' + id + ' 数据加载失败:', err);
            });
        }
    }
}

/**
 * 停用插件：只有真正进入过的插件才回调 onLeave（避免对未初始化模块调用）。
 * @param {Object} state - 插件运行时状态
 * @returns {void}
 */
function _deactivate(state) {
    if (!state || !state.entered) return;
    state.entered = false;
    const plugin = state.module;
    if (plugin && typeof plugin.onLeave === 'function') plugin.onLeave();
}

/**
 * 切换到指定插件。
 * @param {string} id - 插件 id
 * @param {boolean} updateHash - 是否同步写入 location.hash（用户点击为 true，初始化为 false）
 * @returns {void}
 */
function _navigate(id, updateHash) {
    if (!_states.has(id)) return;

    if (_current !== id) {
        if (_current) _deactivate(_states.get(_current));
        _current = id;
        _applyActive(id);
    }
    // 同一标签页重复点击时也走一次，确保首次数据加载不被漏掉；
    // 同时补齐可能为空的 hash（首屏/返回后点当前 tab）。
    if (updateHash && window.location.hash !== '#' + id) {
        window.location.hash = '#' + id;
    }
    _ensureActive(id);
}

/* ---- 事件绑定 ---- */

/**
 * 标签栏点击（事件委托，顶部/底部共用）。
 * @param {Event} e - 点击事件
 * @returns {void}
 */
function _onTabClick(e) {
    const btn = e.target.closest('.tab-btn');
    if (!btn) return;
    const tabId = btn.getAttribute('data-tab');
    if (tabId) _navigate(tabId, true);
}

/**
 * 标签栏键盘导航：左右方向键循环、Home/End 跳首尾。
 * @param {Event} e - 键盘事件
 * @returns {void}
 */
function _onTabKeydown(e) {
    const btn = e.target.closest('.tab-btn');
    if (!btn) return;
    const bar = btn.closest('.tab-bar, .bottom-nav');
    if (!bar) return;

    const ids = _plugins.map(function (p) {
        return p.id;
    });
    const current = btn.getAttribute('data-tab');
    let target = null;

    if (e.key === 'ArrowRight') target = stepTab(ids, current, 1);
    else if (e.key === 'ArrowLeft') target = stepTab(ids, current, -1);
    else if (e.key === 'Home') target = ids[0];
    else if (e.key === 'End') target = ids[ids.length - 1];
    if (!target) return;

    e.preventDefault();
    const next = bar.querySelector('.tab-btn[data-tab="' + target + '"]');
    if (next) {
        next.focus();
        next.click();
    }
}

/**
 * hash 路由：仅处理外部的后退/前进或手改地址，自身写入的 hash 会被跳过。
 * @returns {void}
 */
function _onHashChange() {
    const raw = window.location.hash.replace('#', '');
    const ids = _plugins.map(function (p) {
        return p.id;
    });
    // 非插件 hash（文章标题锚点 #heading、脚注 #fn-*/#fnref-*）一律忽略：
    // 这些是页内导航，不应触发标签页切换。旧版即此语义；若一律回退首项，
    // 阅读博客时点标题"#"或脚注会被踢回仪表盘。
    if (raw && !_states.has(raw)) return;
    // 浏览器返回到空 hash 时回退到默认标签页，避免"URL 是 /、界面却停在导航"的脱节。
    const id = raw ? raw : resolveInitialTab('', ids, ids[0]);
    if (!id || !_states.has(id)) return;
    if (id === _current) {
        // 状态已在该 tab，但地址栏可能仍是空 hash：补写一次，保持 URL 可复制
        if (window.location.hash !== '#' + id) window.location.hash = '#' + id;
        return;
    }
    _navigate(id, false);
}

/**
 * 显示"站点已更新"提示条（SW 新版本进入 waiting 时）。
 * 使用 DOM API 构建静态文本，无可信用户内容注入。
 * @returns {void}
 */
function _showUpdateToast() {
    if (document.getElementById('sw-update-toast')) return;
    const toast = document.createElement('div');
    toast.id = 'sw-update-toast';
    toast.className = 'sw-update-toast';
    toast.setAttribute('role', 'status');

    const msg = document.createElement('span');
    msg.textContent = '站点已更新';
    const reloadBtn = document.createElement('button');
    reloadBtn.className = 'sw-update-toast-btn';
    reloadBtn.type = 'button';
    reloadBtn.textContent = '刷新';
    reloadBtn.addEventListener('click', function () {
        window.location.reload();
    });
    const closeBtn = document.createElement('button');
    closeBtn.className = 'sw-update-toast-close';
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', function () {
        toast.remove();
    });

    toast.appendChild(msg);
    toast.appendChild(reloadBtn);
    toast.appendChild(closeBtn);
    document.body.appendChild(toast);
}

/**
 * 注册 Service Worker，并在新版本进入 waiting 时提示刷新。
 * @returns {void}
 */
function _registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker
        .register('/sw.js')
        .then(function (reg) {
            reg.addEventListener('updatefound', function () {
                const newWorker = reg.installing;
                if (!newWorker) return;
                newWorker.addEventListener('statechange', function () {
                    if (
                        newWorker.state === 'installed' &&
                        navigator.serviceWorker.controller
                    ) {
                        _showUpdateToast();
                    }
                });
            });
        })
        .catch(function (err) {
            console.warn('Service Worker 注册失败:', err);
        });
}

/* ---- 初始化 ---- */

/**
 * 启动：校验清单、渲染标签栏、绑定事件、按 hash 激活初始插件。
 * 清单非法时直接在页面展示错误（启动期失败必须显性）。
 * @returns {void}
 */
function _init() {
    _$tabBar = document.getElementById('tabBar');
    _$bottomNav = document.getElementById('bottomNav');
    _$sections = document.getElementById('pluginSections');
    if (!_$sections) return;

    try {
        _plugins = normalizeManifest(PLUGIN_MANIFEST);
    } catch (err) {
        const box = document.createElement('div');
        box.className = 'plugin-error';
        box.textContent = '插件清单无效：' + ((err && err.message) || err);
        _$sections.appendChild(box);
        return;
    }

    for (let i = 0; i < _plugins.length; i++) {
        const p = _plugins[i];
        _states.set(p.id, {
            id: p.id,
            label: p.label,
            entry: p,
            module: null,
            promise: null,
            el: null,
            entered: false,
        });
    }

    _buildTabs();
    Theme.initTheme();
    // 主题切换按钮：initTheme 只应用已存主题，点击切换必须单独绑定。
    // 718b857 插件化重构时漏掉了这行，导致按钮失效（仅剩 initTheme 的初始应用）。
    const themeBtn = document.getElementById('themeToggleBtn');
    if (themeBtn) {
        themeBtn.addEventListener('click', function () {
            Theme.toggleTheme();
        });
    }
    Lightbox.init();

    const ids = _plugins.map(function (p) {
        return p.id;
    });
    const initial = resolveInitialTab(window.location.hash, ids, ids[0]);
    // 首屏无 hash 时用 replaceState 补默认值：不新增历史记录，但地址栏可分享
    if (!window.location.hash && window.history && window.history.replaceState) {
        try {
            window.history.replaceState(null, '', '#' + initial);
        } catch (e) {
            /* file:// 等环境可能禁止 replaceState，忽略即可 */
        }
    }
    _navigate(initial, false);

    if (_$tabBar) {
        _$tabBar.addEventListener('click', _onTabClick);
        _$tabBar.addEventListener('keydown', _onTabKeydown);
    }
    if (_$bottomNav) {
        _$bottomNav.addEventListener('click', _onTabClick);
        _$bottomNav.addEventListener('keydown', _onTabKeydown);
    }

    window.addEventListener('hashchange', _onHashChange);
    _registerServiceWorker();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _init);
} else {
    _init();
}
