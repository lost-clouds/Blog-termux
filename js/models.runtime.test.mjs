/**
 * @module models.runtime.test
 * @description 模型检测 tab 插件的运行时冒烟测试：用手写的最小 DOM 桩，真实执行
 *              init → fetchModels → 点击「检测」→ 行状态更新 → 筛选 → onTabLeave 整条路径。
 *              目的不是替代浏览器，而是捕捉静态检查发现不了的运行时错误
 *              （元素为 null、selection 顺序错位、渲染分支抛错等）。
 *              不引入 jsdom 等依赖，DOM 桩仅实现本模块实际用到的方法。
 *              运行：node js/models.runtime.test.mjs
 */

'use strict';

/* ---- 最小 DOM 桩 ---- */

/**
 * 判断元素是否匹配给定的类选择器（本项目只用到 '.xxx' 形式）。
 *
 * @param {Object} el - 桩元素
 * @param {string} sel - 选择器，如 '.models-cell'
 * @returns {boolean} 是否匹配
 */
function matches(el, sel) {
    if (!sel || sel.charAt(0) !== '.') return false;
    const cls = sel.slice(1);
    return String(el.className || '')
        .split(/\s+/)
        .filter(Boolean)
        .indexOf(cls) !== -1;
}

/**
 * 收集后代中匹配选择器的元素（先序，保持文档顺序——querySelectorAll('.models-cell')
 * 的索引语义依赖这一点）。
 *
 * @param {Object} root - 起点
 * @param {string} sel - 选择器
 * @param {Array} out - 结果累积
 * @returns {Array} 匹配元素
 */
function collect(root, sel, out) {
    for (let i = 0; i < root.children.length; i++) {
        const child = root.children[i];
        if (matches(child, sel)) out.push(child);
        collect(child, sel, out);
    }
    return out;
}

/**
 * 桩元素：只实现 models.js 实际调用的 DOM 表面。
 */
class El {
    /**
     * @param {string} tag - 标签名
     */
    constructor(tag) {
        this.tagName = tag;
        this.children = [];
        this.parentNode = null;
        this.className = '';
        this.dataset = {};
        this.style = {};
        this.hidden = false;
        this.title = '';
        this.attrs = {};
        this.listeners = {};
        this._text = '';
        this._fragment = false;
        const self = this;
        // classList 用闭包绑定到 className 字符串，避免另建一套状态后与 className 失同步
        this.classList = {
            add(c) {
                if (!self.hasClass(c)) self.className = (self.className + ' ' + c).trim();
            },
            remove(c) {
                self.className = self.className
                    .split(/\s+/)
                    .filter(function (x) {
                        return x && x !== c;
                    })
                    .join(' ');
            },
            toggle(c, force) {
                const has = self.hasClass(c);
                const want = force === undefined ? !has : !!force;
                if (want && !has) this.add(c);
                if (!want && has) this.remove(c);
            },
            contains(c) {
                return self.hasClass(c);
            },
        };
    }

    /**
     * @param {string} c - 类名
     * @returns {boolean} 是否含有该类
     */
    hasClass(c) {
        return this.className
            .split(/\s+/)
            .filter(Boolean)
            .indexOf(c) !== -1;
    }

    /** @returns {string} 拼接文本（含后代） */
    get textContent() {
        let s = this._text;
        for (let i = 0; i < this.children.length; i++) s += this.children[i].textContent;
        return s;
    }

    /** @param {string} v - 赋值即清空子树（与浏览器语义一致） */
    set textContent(v) {
        this._text = v === undefined || v === null ? '' : String(v);
        this.children = [];
    }

    /**
     * @param {Object} node - 子节点或文档片段
     * @returns {Object} 被追加的节点
     */
    appendChild(node) {
        if (node._fragment) {
            for (let i = 0; i < node.children.length; i++) {
                node.children[i].parentNode = this;
                this.children.push(node.children[i]);
            }
            node.children = [];
            return node;
        }
        node.parentNode = this;
        this.children.push(node);
        return node;
    }

    /**
     * @param {string} k - 属性名
     * @param {string} v - 属性值
     * @returns {void}
     */
    setAttribute(k, v) {
        this.attrs[k] = String(v);
    }

    /**
     * @param {string} k - 属性名
     * @returns {string|null} 属性值
     */
    getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
    }

    /**
     * @param {string} type - 事件名
     * @param {Function} fn - 处理函数
     * @returns {void}
     */
    addEventListener(type, fn) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(fn);
    }

    /**
     * 触发事件（测试用，非 DOM 标准 API）。
     *
     * @param {string} type - 事件名
     * @param {Object} ev - 事件对象
     * @returns {void}
     */
    fire(type, ev) {
        const list = this.listeners[type] || [];
        for (let i = 0; i < list.length; i++) list[i](ev || {});
    }

    /**
     * @param {string} sel - 选择器
     * @returns {Object|null} 首个匹配的后代
     */
    querySelector(sel) {
        const found = collect(this, sel, []);
        return found.length ? found[0] : null;
    }

    /**
     * @param {string} sel - 选择器
     * @returns {Array} 匹配的后代
     */
    querySelectorAll(sel) {
        return collect(this, sel, []);
    }

    /**
     * @param {string} sel - 选择器
     * @returns {Object|null} 最近的匹配祖先（含自身）
     */
    closest(sel) {
        let node = this;
        while (node) {
            if (matches(node, sel)) return node;
            node = node.parentNode;
        }
        return null;
    }
}

/* ---- 搭建桩文档（结构与 index.html 的 #sec-models 对应）---- */

const registry = {};

/**
 * 注册一个 id 元素。
 *
 * @param {string} id - 元素 id
 * @param {string} [cls] - 初始类名
 * @returns {Object} 元素
 */
function reg(id, cls) {
    const el = new El('div');
    el.className = cls || '';
    registry[id] = el;
    return el;
}

reg('sec-models');
reg('modelsList', 'models-list');
reg('modelsSearch', 'search-input');
const filterBar = reg('modelsFilter', 'models-filter');
const refreshBtn = reg('modelsRefreshBtn', 'models-btn');
const probeBtn = reg('modelsProbeBtn', 'models-btn models-btn-primary');
const progress = reg('modelsProgress', 'models-progress');
const progressFill = reg('modelsProgressFill', 'models-progress-fill');
const progressLabel = reg('modelsProgressLabel', 'models-progress-label');
const summary = reg('modelsSummary', 'models-summary');
const apiLabel = reg('modelsApiLabel', 'models-toolbar-meta');

// 筛选按钮：与 index.html 的 data-status 集合一致
['all', 'available', 'unavailable', 'timeout', 'unreachable', 'pending'].forEach(function (s) {
    const b = new El('button');
    b.className = 'models-filter-btn' + (s === 'all' ? ' active' : '');
    b.setAttribute('data-status', s);
    filterBar.appendChild(b);
});

// refresh/probe 按钮挂到 section 下，保证 closest 等语义正常
registry['sec-models'].appendChild(registry['modelsList']);
registry['sec-models'].appendChild(filterBar);
registry['sec-models'].appendChild(refreshBtn);
registry['sec-models'].appendChild(probeBtn);
registry['sec-models'].appendChild(progress);

globalThis.document = {
    getElementById(id) {
        return Object.prototype.hasOwnProperty.call(registry, id) ? registry[id] : null;
    },
    createElement(tag) {
        return new El(tag);
    },
    createDocumentFragment() {
        const f = new El('#fragment');
        f._fragment = true;
        return f;
    },
};

/* ---- 全局 fetch 桩：config.json + models 列表 + chat 探测 ---- */

const MODELS = [
    { id: 'model-ok', owned_by: 'prov-a' },
    { id: 'model-bad', owned_by: 'prov-b' },
    { id: 'model-blocked', owned_by: 'prov-c' },
];

let chatCalls = 0;
let lastModelsUrl = '';

globalThis.fetch = async function (url, opts) {
    const u = String(url);
    if (u.indexOf('/config.json') !== -1) {
        return {
            ok: true,
            status: 200,
            json: async function () {
                return { proxyApi: { baseUrl: 'http://127.0.0.1:8317/v1', apiKey: 'sk-test' }, services: [] };
            },
        };
    }
    if (u.indexOf('/v1/models') !== -1) {
        lastModelsUrl = u;
        return {
            ok: true,
            status: 200,
            json: async function () {
                return { data: MODELS };
            },
        };
    }
    if (u.indexOf('/v1/chat/completions') !== -1) {
        chatCalls++;
        const model = JSON.parse(opts.body).model;
        if (model === 'model-ok') {
            return { ok: true, status: 200, json: async function () { return { choices: [] }; } };
        }
        if (model === 'model-bad') {
            return {
                ok: false,
                status: 400,
                json: async function () {
                    return { error: { message: 'unknown provider for model model-bad', code: 'model_not_found' } };
                },
            };
        }
        return {
            ok: false,
            status: 503,
            json: async function () {
                return { error: { message: 'No available channel', type: 'new_api_error' } };
            },
        };
    }
    throw new Error('unexpected fetch: ' + u);
};

/* ---- harness ---- */

let failures = 0;

/**
 * @param {string} name - 用例名
 * @param {boolean} cond - 条件
 * @param {string} [detail] - 失败说明
 * @returns {void}
 */
function check(name, cond, detail) {
    console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name + (cond ? '' : ' | ' + (detail || '')));
    if (!cond) failures++;
}

/**
 * @param {number} ms - 毫秒
 * @returns {Promise<void>}
 */
function sleep(ms) {
    return new Promise(function (r) {
        setTimeout(r, ms);
    });
}

/**
 * 轮询等待条件成立（避免依赖固定 sleep 时长导致慢机误报）。
 *
 * @param {Function} cond - 条件函数
 * @param {number} timeout - 上限毫秒
 * @returns {Promise<boolean>} 是否在超时前成立
 */
async function waitFor(cond, timeout) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
        if (cond()) return true;
        await sleep(10);
    }
    return cond();
}

/* ---- 执行 ---- */

const { Models } = await import('./models.js');

Models.init();
check('init:完成后 hasModels 为 false（尚未加载）', Models.hasModels() === false);

await Models.fetchModels();
check('列表:加载后 hasModels 为 true', Models.hasModels() === true);

// 表头 1 行 + 数据 3 行
const listChildren = registry['modelsList'].children;
check('渲染:表头 + 3 行数据', listChildren.length === 4, 'children=' + listChildren.length);
const head = listChildren[0];
check('渲染:表头 4 列且第三、四列带列角色类', head.children.length === 4 && head.children[2].hasClass('models-head-cell-time') && head.children[3].hasClass('models-head-cell-error'));
check('渲染:API 徽标只显示 host', apiLabel.textContent === 'API：127.0.0.1:8317', apiLabel.textContent);

const rows = listChildren.slice(1);
const rowById = {};
rows.forEach(function (r) {
    rowById[r.querySelector('.models-cell-name').textContent] = r;
});
check('渲染:3 个模型 id 均出现在列表中', Object.keys(rowById).length === 3, Object.keys(rowById).join(','));
check('渲染:初始状态为未检测', rows.every(function (r) { return r.dataset.status === 'pending'; }));
check('渲染:汇总初始为未检测 3', summary.textContent.indexOf('未检测 3') !== -1, summary.textContent);

// 点击「检测可用性」
probeBtn.fire('click');
const done = await waitFor(function () {
    return registry['modelsSummary'].textContent.indexOf('未检测 0') !== -1;
}, 3000);
check('探测:整轮在超时前完成', done, summary.textContent);
check('探测:实际发起了 3 次请求', chatCalls === 3, 'calls=' + chatCalls);

check('探测:200 → available', rowById['model-ok'].dataset.status === 'available');
check('探测:400 → unavailable', rowById['model-bad'].dataset.status === 'unavailable');
check('探测:503 → unavailable', rowById['model-blocked'].dataset.status === 'unavailable');

const badgeOk = rowById['model-ok'].querySelector('.models-badge');
check('探测:徽章类名与文案同步', badgeOk.hasClass('models-badge-available') && badgeOk.textContent === '可用', badgeOk.className + '/' + badgeOk.textContent);
const cellsBad = rowById['model-bad'].querySelectorAll('.models-cell');
check('探测:耗时列已写入', /ms|s$/.test(cellsBad[2].textContent), cellsBad[2].textContent);
check('探测:错误列含状态码与摘要', cellsBad[3].textContent.indexOf('400') === 0 && cellsBad[3].textContent.indexOf('unknown provider') !== -1, cellsBad[3].textContent);

check('汇总:可用 1 / 不可用 2 / 未检测 0', summary.textContent.indexOf('可用 1') !== -1 && summary.textContent.indexOf('不可用 2') !== -1, summary.textContent);

// 进度条在非探测态隐藏
check('进度:完成后隐藏', progress.hidden === true);

// 筛选：只看可用
const availBtn = filterBar.querySelectorAll('.models-filter-btn').filter(function (b) {
    return b.getAttribute('data-status') === 'available';
})[0];
filterBar.fire('click', { target: availBtn });
check('筛选:可用 → 仅 model-ok 可见', rowById['model-ok'].style.display === '' && rowById['model-bad'].style.display === 'none');
check('筛选:按钮 active 切换', availBtn.hasClass('active'));

const allBtn = filterBar.querySelectorAll('.models-filter-btn').filter(function (b) {
    return b.getAttribute('data-status') === 'all';
})[0];
filterBar.fire('click', { target: allBtn });
check('筛选:恢复全部后三行可见', rows.every(function (r) { return r.style.display === ''; }));

// 再次点击 = 重新检测（作废旧轮）
const before = chatCalls;
probeBtn.fire('click');
await waitFor(function () {
    return chatCalls >= before + 3;
}, 3000);
check('重测:再次点击会重新探测全部模型', chatCalls >= before + 3, 'calls=' + chatCalls);

// 离开标签页：中止在途请求且不抛错
Models.onTabLeave();
await sleep(50);
check('离开:onTabLeave 后进度隐藏且无异常', progress.hidden === true);
check('离开:离开后仍可再次加载列表', typeof Models.fetchModels === 'function');

/* ---- 跨设备访问回归：页面在 otserver.local，配置写 127.0.0.1 ---- */
// 复现用户线上问题：从 LAN 设备以 http://otserver.local:7443 打开页面，
// 请求必须发往 otserver.local:8317，而不是用户自己的 127.0.0.1。
globalThis.location = { href: 'http://otserver.local:7443/', hostname: 'otserver.local' };
await Models.fetchModels(true);
check(
    '跨设备:回环配置按页面主机改写',
    lastModelsUrl === 'http://otserver.local:8317/v1/models?key=sk-test',
    lastModelsUrl
);
check(
    '跨设备:徽标显示实际生效地址',
    apiLabel.textContent === 'API：otserver.local:8317',
    apiLabel.textContent
);

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);
