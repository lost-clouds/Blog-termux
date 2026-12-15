/**
 * @module app.smoke.test
 * @description 插件宿主的运行时冒烟测试：用手写最小 DOM 桩真实执行 app.js 的启动、
 *              标签栏渲染、区块挂载与切换路径，捕捉静态检查发现不了的运行时错误
 *              （元素为 null、生命周期顺序错误、动态 import 失败等）。
 *              运行：node js/app.smoke.test.mjs
 */

('use strict');

/* ---- 最小 DOM 桩（只实现本项目实际用到的方法）---- */

/**
 * 简易元素。
 */
class El {
    /**
     * @param {string} tag - 标签名
     */
    constructor(tag) {
        this.tagName = String(tag || 'div').toUpperCase();
        this.children = [];
        this.attributes = {};
        this.className = '';
        this.id = '';
        this.style = {};
        this.dataset = {};
        this.listeners = {};
        this._text = '';
        this._html = '';
        this.parentNode = null;
        // input 元素的 value：blog/gallery/models 的搜索框都会读它（真实 DOM 默认空串）
        this.value = '';
        const self = this;
        this.classList = {
            /**
             * 切换类名。
             * @param {string} name - 类名
             * @param {boolean} [force] - 强制值
             * @returns {void}
             */
            toggle: function (name, force) {
                const has = self.className.split(/\s+/).indexOf(name) !== -1;
                const on = force === undefined ? !has : !!force;
                if (on && !has) self.className = (self.className + ' ' + name).trim();
                if (!on && has) {
                    self.className = self.className
                        .split(/\s+/)
                        .filter(function (c) {
                            return c && c !== name;
                        })
                        .join(' ');
                }
            },
            /**
             * 是否包含类名。
             * @param {string} name - 类名
             * @returns {boolean}
             */
            contains: function (name) {
                return self.className.split(/\s+/).indexOf(name) !== -1;
            },
            /**
             * 添加类名。
             * @param {string} name - 类名
             * @returns {void}
             */
            add: function (name) {
                self.classList.toggle(name, true);
            },
            /**
             * 移除类名。
             * @param {string} name - 类名
             * @returns {void}
             */
            remove: function (name) {
                self.classList.toggle(name, false);
            },
        };
    }

    /** @returns {string} 文本内容 */
    get textContent() {
        return this._text;
    }

    /** @param {string} v - 文本 */
    set textContent(v) {
        this._text = String(v);
        this.children = [];
    }

    /** @returns {string} HTML 字符串 */
    get innerHTML() {
        return this._html;
    }

    /** @param {string} v - HTML */
    set innerHTML(v) {
        this._html = String(v);
    }

    /** @returns {El|null} 第一个子节点 */
    get firstChild() {
        return this.children[0] || null;
    }

    /** @returns {boolean} 是否仍挂在文档树上（宿主用它判断区块是否已挂载） */
    get isConnected() {
        return this.parentNode !== null;
    }

    /**
     * 追加子节点。
     * @param {El} child - 子元素
     * @returns {El} 子元素
     */
    appendChild(child) {
        this.children.push(child);
        child.parentNode = this;
        return child;
    }

    /**
     * 插入子节点。
     * @param {El} child - 子元素
     * @param {El|null} ref - 参考节点
     * @returns {El} 子元素
     */
    insertBefore(child, ref) {
        const i = this.children.indexOf(ref);
        if (i === -1) this.children.push(child);
        else this.children.splice(i, 0, child);
        child.parentNode = this;
        return child;
    }

    /**
     * 移除自身。
     * @returns {void}
     */
    remove() {
        if (!this.parentNode) return;
        const i = this.parentNode.children.indexOf(this);
        if (i !== -1) this.parentNode.children.splice(i, 1);
        this.parentNode = null;
    }

    /**
     * 设置属性。
     * @param {string} k - 属性名
     * @param {string} v - 属性值
     * @returns {void}
     */
    setAttribute(k, v) {
        this.attributes[k] = String(v);
        if (k === 'id') this.id = String(v);
        if (k === 'class') this.className = String(v);
    }

    /**
     * 读取属性。
     * @param {string} k - 属性名
     * @returns {string|null}
     */
    getAttribute(k) {
        if (k === 'id') return this.id || null;
        if (k === 'class') return this.className || null;
        return Object.prototype.hasOwnProperty.call(this.attributes, k)
            ? this.attributes[k]
            : null;
    }

    /**
     * 注册事件。
     * @param {string} type - 事件名
     * @param {Function} fn - 处理函数
     * @returns {void}
     */
    addEventListener(type, fn) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(fn);
    }

    /**
     * 触发事件。
     * @param {string} type - 事件名
     * @param {Object} ev - 事件对象
     * @returns {void}
     */
    dispatch(type, ev) {
        const list = this.listeners[type] || [];
        for (let i = 0; i < list.length; i++) list[i](ev);
    }

    /**
     * 收集后代元素。
     * @param {Array<El>} out - 结果
     * @returns {Array<El>}
     */
    collect(out) {
        for (let i = 0; i < this.children.length; i++) {
            out.push(this.children[i]);
            if (this.children[i].collect) this.children[i].collect(out);
        }
        return out;
    }

    /**
     * 选择器查询（只支持 .class / #id / tag）。
     * @param {string} sel - 选择器
     * @returns {Array<El>}
     */
    querySelectorAll(sel) {
        const all = this.collect([]);
        if (sel.charAt(0) === '.') {
            return all.filter(function (el) {
                return String(el.className || '').split(/\s+/).indexOf(sel.slice(1)) !== -1;
            });
        }
        if (sel.charAt(0) === '#') {
            return all.filter(function (el) {
                return el.id === sel.slice(1);
            });
        }
        return all.filter(function (el) {
            return el.tagName === sel.toUpperCase();
        });
    }

    /**
     * 选择器查询首个。
     * @param {string} sel - 选择器
     * @returns {El|null}
     */
    querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
    }

    /**
     * 向上查找匹配选择器的祖先（含自身）。
     * @param {string} sel - 选择器
     * @returns {El|null}
     */
    closest(sel) {
        let node = this;
        while (node) {
            if (node.matches && node.matches(sel)) return node;
            node = node.parentNode;
        }
        return null;
    }

    /**
     * 是否匹配选择器（.class / #id / tag）。
     * @param {string} sel - 选择器
     * @returns {boolean}
     */
    matches(sel) {
        if (sel.charAt(0) === '.') return this.className.split(/\s+/).indexOf(sel.slice(1)) !== -1;
        if (sel.charAt(0) === '#') return this.id === sel.slice(1);
        return this.tagName === sel.toUpperCase();
    }

    /** @returns {void} */
    focus() {}
}

const byId = new Map();
const body = new El('body');
const docEl = new El('html');

/**
 * 按 id 惰性创建元素（模板 innerHTML 不被解析，直接供给模块所需的引用）。
 * @param {string} id - 元素 id
 * @returns {El}
 */
function getEl(id) {
    if (!byId.has(id)) {
        const el = new El('div');
        el.id = id;
        byId.set(id, el);
    }
    return byId.get(id);
}

globalThis.document = {
    readyState: 'complete',
    body: body,
    documentElement: docEl,
    /**
     * 按 id 取元素。
     * @param {string} id - 元素 id
     * @returns {El}
     */
    getElementById: function (id) {
        return getEl(id);
    },
    /**
     * 创建元素。
     * @param {string} tag - 标签名
     * @returns {El}
     */
    createElement: function (tag) {
        return new El(tag);
    },
    /**
     * 创建文本节点（宿主只用于按钮间的空格）。
     * @param {string} text - 文本
     * @returns {Object} 文本节点桩
     */
    createTextNode: function (text) {
        return { nodeType: 3, textContent: text };
    },
    /** @param {string} sel - 选择器 @returns {El|null} */
    querySelector: function () {
        return null;
    },
    /** @param {Function} fn - 处理函数 @returns {void} */
    addEventListener: function () {},
};

const winListeners = {};
globalThis.window = {
    location: { hash: '#blog', reload: function () {} },
    // 记录 window 级监听器，供测试手动触发 hashchange
    addEventListener: function (type, fn) {
        if (!winListeners[type]) winListeners[type] = [];
        winListeners[type].push(fn);
    },
    matchMedia: function () {
        return { matches: false };
    },
};

/* 网络一律返回 404：本测试只验证宿主装配，不依赖后端数据 */
globalThis.fetch = async function () {
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
};

/* ---- 执行 ---- */

let failures = 0;

/**
 * 断言辅助。
 * @param {string} name - 用例名
 * @param {boolean} cond - 断言条件
 * @param {string} [detail] - 失败说明
 * @returns {void}
 */
function check(name, cond, detail) {
    console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name + (cond ? '' : ' | ' + (detail || '')));
    if (!cond) failures++;
}

/**
 * 等待微任务/动态 import 完成。
 * @param {number} ms - 等待毫秒数
 * @returns {Promise<void>}
 */
function tick(ms) {
    return new Promise(function (resolve) {
        setTimeout(resolve, ms);
    });
}

await import('./app.js');
await tick(80);

const tabBar = byId.get('tabBar');
const bottomNav = byId.get('bottomNav');
const sections = byId.get('pluginSections');

check('宿主:创建顶部 5 个标签', tabBar.children.length === 5, 'count=' + tabBar.children.length);
check('宿主:创建底部 5 个标签', bottomNav.children.length === 5, 'count=' + bottomNav.children.length);
check('宿主:标签文案来自清单', tabBar.children[2].querySelectorAll('span')[1].textContent === '博客');
check('路由:初始 hash=#blog 挂载博客区块', sections.children.length === 1 && sections.children[0].id === 'sec-blog');
check('路由:博客区块为激活态', sections.children[0].className.indexOf('active') !== -1);
check('路由:动态加载的模板已写入', sections.children[0].innerHTML.indexOf('blogSidebar') !== -1);
check('路由:顶部博客按钮高亮', tabBar.children[2].className.indexOf('active') !== -1);

// 点击"模型"标签：应挂载第二个区块并切换激活态
const modelsBtn = tabBar.children[4];
tabBar.dispatch('click', { target: modelsBtn });
await tick(80);

check('切换:挂载模型区块', !!sections.children.find(function (el) { return el.id === 'sec-models'; }));
const modelsSection = sections.children.find(function (el) {
    return el.id === 'sec-models';
});
check('切换:模型模板已写入', modelsSection && modelsSection.innerHTML.indexOf('modelsList') !== -1);
check('切换:模型区块为激活态', modelsSection && modelsSection.className.indexOf('active') !== -1);
check('切换:博客区块退激活', sections.children[0].className.indexOf('active') === -1);
check('切换:location.hash 同步', globalThis.window.location.hash === '#models');

// 主题切换按钮：启动后点击应翻转 body.dark（718b857 重构曾漏掉绑定）
const themeBtn = byId.get('themeToggleBtn');
const beforeDark = body.className.indexOf('dark') !== -1;
themeBtn.dispatch('click', {});
const afterDark = body.className.indexOf('dark') !== -1;
check('主题:点击按钮切换 body.dark', beforeDark !== afterDark, 'before=' + beforeDark + ' after=' + afterDark);

// 非插件 hash（文章标题锚点 / 脚注）不应触发标签页切换：模拟 hashchange
function fireHashChange(h) {
    globalThis.window.location.hash = h;
    (winListeners.hashchange || []).forEach(function (fn) {
        fn({});
    });
}
const modelsActiveBefore = modelsSection.className.indexOf('active') !== -1;
fireHashChange('#fn-note-1');
check(
    '路由:非插件 hash 不切标签',
    modelsSection.className.indexOf('active') !== -1 && modelsActiveBefore,
    'stillModels=' + (modelsSection.className.indexOf('active') !== -1)
);
fireHashChange('#blog');
check('路由:插件 hash 正常切标签', sections.children[0].className.indexOf('active') !== -1);

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);
