/**
 * @module sanitizer.test
 * @description 白名单清理器的单元测试：用一个极简 HTML 解析/序列化桩替代浏览器 DOM，
 *              验证危险标签删除、未知标签解包、URL/id/class/style 过滤与任务列表复选框降级。
 *              运行：node js/sanitizer.test.mjs
 */

('use strict');

/* ---- 极简 DOM（仅覆盖 sanitizer 用到的 API）---- */

const VOID_TAGS = { br: 1, hr: 1, img: 1, input: 1, meta: 1, link: 1, col: 1 };

/**
 * 文本节点。
 */
class TextNode {
    /**
     * @param {string} text - 文本
     */
    constructor(text) {
        this.nodeType = 3;
        this.textContent = text;
        this.parentNode = null;
    }
}

/**
 * 元素节点。
 */
class ElementNode {
    /**
     * @param {string} tag - 标签名
     */
    constructor(tag) {
        this.nodeType = 1;
        this.tagName = String(tag).toUpperCase();
        this.childNodes = [];
        this.attributes = [];
        this.parentNode = null;
    }

    /** @returns {Object|null} 第一个子节点 */
    get firstChild() {
        return this.childNodes[0] || null;
    }

    /** @returns {string} 序列化后的 HTML */
    get innerHTML() {
        return serializeChildren(this);
    }

    /** @param {string} html - 待解析 HTML */
    set innerHTML(html) {
        this.childNodes = [];
        parseInto(String(html), this);
    }

    /**
     * 追加子节点。
     * @param {Object} node - 子节点
     * @returns {Object} 子节点
     */
    appendChild(node) {
        // 真实 DOM 会把节点从旧父节点摘除；桩必须模拟，否则 firstChild 解包会死循环
        if (node.parentNode && node.parentNode !== this) node.parentNode.removeChild(node);
        node.parentNode = this;
        this.childNodes.push(node);
        return node;
    }

    /**
     * 插入子节点。
     * @param {Object} node - 子节点
     * @param {Object|null} ref - 参考节点
     * @returns {Object} 子节点
     */
    insertBefore(node, ref) {
        if (node.parentNode && node.parentNode !== this) node.parentNode.removeChild(node);
        const i = this.childNodes.indexOf(ref);
        if (i === -1) this.childNodes.push(node);
        else this.childNodes.splice(i, 0, node);
        node.parentNode = this;
        return node;
    }

    /**
     * 移除子节点。
     * @param {Object} node - 子节点
     * @returns {Object} 子节点
     */
    removeChild(node) {
        const i = this.childNodes.indexOf(node);
        if (i !== -1) this.childNodes.splice(i, 1);
        node.parentNode = null;
        return node;
    }

    /**
     * 读取属性。
     * @param {string} name - 属性名
     * @returns {string|null} 属性值
     */
    getAttribute(name) {
        const a = this.attributes.find(function (x) {
            return x.name === name;
        });
        return a ? a.value : null;
    }

    /**
     * 设置属性。
     * @param {string} name - 属性名
     * @param {string} value - 属性值
     * @returns {void}
     */
    setAttribute(name, value) {
        const a = this.attributes.find(function (x) {
            return x.name === name;
        });
        if (a) a.value = String(value);
        else this.attributes.push({ name: name, value: String(value) });
    }

    /**
     * 移除属性。
     * @param {string} name - 属性名
     * @returns {void}
     */
    removeAttribute(name) {
        // 原地 splice，模拟浏览器"活" NamedNodeMap 的索引左移语义；
        // 若实现里边遍历边删除，下一个属性会被跳过（末段回归用例覆盖）。
        const i = this.attributes.findIndex(function (x) {
            return x.name === name;
        });
        if (i !== -1) this.attributes.splice(i, 1);
    }
}

/**
 * 转义文本。
 * @param {string} s - 原始文本
 * @returns {string} 转义结果
 */
function escapeText(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * 序列化子节点。
 * @param {Object} node - 父节点
 * @returns {string} HTML
 */
function serializeChildren(node) {
    return node.childNodes
        .map(function (child) {
            if (child.nodeType === 3) return escapeText(child.textContent);
            const attrs = child.attributes
                .map(function (a) {
                    return (
                        ' ' + a.name + '="' + String(a.value).replace(/"/g, '&quot;') + '"'
                    );
                })
                .join('');
            const tag = child.tagName.toLowerCase();
            if (VOID_TAGS[tag]) return '<' + tag + attrs + '>';
            return '<' + tag + attrs + '>' + serializeChildren(child) + '</' + tag + '>';
        })
        .join('');
}

/**
 * 把 HTML 片段解析进父节点（只支持本项目内容所需的标签/属性/文本）。
 * @param {string} html - HTML 片段
 * @param {Object} parent - 父节点
 * @returns {void}
 */
function parseInto(html, parent) {
    const tagRe =
        /<(\/?)([a-zA-Z][\w:-]*)((?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/g;
    let last = 0;
    let m;
    const stack = [parent];
    while ((m = tagRe.exec(html))) {
        const text = html.slice(last, m.index);
        if (text) stack[stack.length - 1].appendChild(new TextNode(unescapeText(text)));
        last = tagRe.lastIndex;
        const closing = m[1] === '/';
        const tag = m[2];
        const selfClosing = m[4] === '/' || VOID_TAGS[tag.toLowerCase()];
        if (closing) {
            if (stack.length > 1) stack.pop();
            continue;
        }
        const el = new ElementNode(tag);
        const attrRe = /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
        let a;
        while ((a = attrRe.exec(m[3] || ''))) {
            const value =
                a[2] !== undefined ? a[2] : a[3] !== undefined ? a[3] : a[4] !== undefined ? a[4] : '';
            el.setAttribute(a[1], unescapeText(value));
        }
        stack[stack.length - 1].appendChild(el);
        if (!selfClosing) stack.push(el);
    }
    const tail = html.slice(last);
    if (tail) stack[stack.length - 1].appendChild(new TextNode(unescapeText(tail)));
}

/**
 * 解析 HTML 实体（只处理测试用到的几种）。
 * @param {string} s - 含实体的文本
 * @returns {string} 还原后的文本
 */
function unescapeText(s) {
    return String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

globalThis.document = {
    /**
     * 创建元素。
     * @param {string} tag - 标签名
     * @returns {Object} 元素桩
     */
    createElement: function (tag) {
        return new ElementNode(tag);
    },
};

const { sanitizeHtml } = await import('./sanitizer.js');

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
 * 清理并返回结果。
 * @param {string} html - 原始 HTML
 * @returns {string} 清理后的 HTML
 */
function clean(html) {
    return sanitizeHtml(html);
}

/* ---- 危险标签 ---- */

check('script 连同内容删除', clean('<p>a</p><script>alert(1)</script><p>b</p>').indexOf('alert') === -1);
check('style 删除', clean('<style>body{display:none}</style>text').indexOf('display') === -1);
check('iframe 删除', clean('<iframe src="//x"></iframe>ok').indexOf('iframe') === -1);
check('svg 子树删除', clean('<svg><script>alert(1)</script></svg>ok').indexOf('alert') === -1);
check('template 删除', clean('<template><img src=x onerror=alert(1)></template>ok').indexOf('onerror') === -1);

/* ---- 未知标签解包 ---- */

check('未知标签保留文字', clean('<foo>hello</foo>') === 'hello', clean('<foo>hello</foo>'));
check('未知标签保留子链接', clean('<article><a href="/x">x</a></article>').indexOf('<a href="/x">x</a>') !== -1);
check('未知标签丢弃事件属性', clean('<foo onclick="alert(1)">t</foo>').indexOf('onclick') === -1);

/* ---- 新增白名单标签 ---- */

check('details/summary 保留', clean('<details open><summary>t</summary>x</details>').indexOf('<details') !== -1);
check('figure/figcaption 保留', clean('<figure><img src="/a.png"><figcaption>c</figcaption></figure>').indexOf('<figcaption>') !== -1);
check('dl/dt/dd 保留', clean('<dl><dt>a</dt><dd>b</dd></dl>').indexOf('<dd>') !== -1);

/* ---- 任务列表复选框 ---- */

check('checkbox 强制 disabled', clean('<input type="checkbox" checked>').indexOf('disabled') !== -1);
check('非 checkbox 的 input 删除', clean('<input type="text" value="x">') === '');

/* ---- URL / id / class / style ---- */

check('javascript: 链接改为 #', clean('<a href="javascript:alert(1)">x</a>').indexOf('href="#"') !== -1);
check('data: 图片移除 src', clean('<img src="data:image/svg+xml,<svg>">').indexOf('src=') === -1);
check('任意 id 被移除（防 DOM clobbering）', clean('<p id="deviceValue">x</p>').indexOf('id=') === -1);
check('脚注 id 保留', clean('<p id="fn-1">x</p>').indexOf('id="fn-1"') !== -1);
check('非法 class 移除', clean('<span class="evil">x</span>').indexOf('class=') === -1);
check('语言 class 保留', clean('<code class="language-tikz">x</code>').indexOf('language-tikz') !== -1);
check('td 对齐样式保留', clean('<td style="text-align:center">x</td>').indexOf('text-align: center') !== -1);
check('其它样式移除', clean('<td style="background:url(x)">x</td>').indexOf('background') === -1);

/* ---- 回归：协议相对 / 反斜杠 / 控制字符（开放跳转与 XSS 绕过）---- */

const hrefProtoRel = clean('<a href="//evil.com">x</a>');
check('协议相对 href 改为 #', hrefProtoRel === '<a href="#">x</a>', hrefProtoRel);
const hrefBackslash = clean('<a href="/\\evil.com">x</a>');
check('反斜杠 href 改为 #', hrefBackslash === '<a href="#">x</a>', hrefBackslash);
// 真实制表符：浏览器解析 URL 前会剥掉控制字符，java\tscript: 等价 javascript:
const hrefTab = clean('<a href="java\tscript:alert(1)">x</a>');
check('控制字符 href 改为 #', hrefTab === '<a href="#">x</a>', hrefTab);
check('https 外链 href 保留', clean('<a href="https://ok.example/a">x</a>') === '<a href="https://ok.example/a">x</a>');
check('脚注锚点 href 保留', clean('<a href="#fn-1">x</a>') === '<a href="#fn-1">x</a>');
check('站内绝对路径 href 保留', clean('<a href="/Markdown/x.md">x</a>') === '<a href="/Markdown/x.md">x</a>');
const srcProtoRel = clean('<img src="//evil.com/a.png">');
check('协议相对 img src 移除', srcProtoRel === '<img>', srcProtoRel);
check('https 外链 img src 保留', clean('<img src="https://ok.example/a.png">') === '<img src="https://ok.example/a.png">');
check('站内 API 图片 src 保留', clean('<img src="/api/images/posts/example.png">') === '<img src="/api/images/posts/example.png">');

/* ---- 嵌套与大小写 ---- */

check('大小写混用仍按白名单处理', clean('<ScRiPt>alert(1)</ScRiPt><P>x</P>').indexOf('alert') === -1);
check('多层未知标签解包', clean('<x><y><b>bold</b></y></x>').indexOf('<b>bold</b>') !== -1);

/* ---- 回归：活属性表遍历（代码评审发现的 XSS 绕过）---- */

const imgBypass = clean('<img class="x" onerror="alert(1)" src="/ok.png">');
check('活属性表:class 被删后 onerror 仍被剥离', imgBypass.indexOf('onerror') === -1, imgBypass);
check('活属性表:合法 src 保留', imgBypass.indexOf('src="/ok.png"') !== -1, imgBypass);
const aBypass = clean('<a class="x" href="javascript:alert(1)">x</a>');
check('活属性表:href 仍被改写为 #', aBypass.indexOf('href="#"') !== -1, aBypass);
const pBypass = clean('<p class="x" id="deviceValue">x</p>');
check('活属性表:id 仍被剥离', pBypass.indexOf('id=') === -1, pBypass);

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);
