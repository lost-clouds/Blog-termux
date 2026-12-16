/**
 * @module sanitizer
 * @description 白名单 HTML 清理器（零依赖 XSS 防护）。
 *              策略：白名单外的"普通"标签解包保留子内容（Markdown 扩展如 details/figure
 *              不会静默丢字）；已知危险标签连同子树整体删除；属性按标签白名单过滤。
 * @requires none
 *
 * 使用：import { sanitizeHtml } from './sanitizer.js'
 */

('use strict');

// 允许保留的标签。新增标签前先确认它不能执行脚本、不能加载任意资源。
const ALLOWED_TAGS = {
    h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1,
    p: 1, div: 1, span: 1, br: 1, hr: 1,
    strong: 1, em: 1, b: 1, i: 1, u: 1, s: 1, del: 1, ins: 1, mark: 1,
    sub: 1, sup: 1, small: 1, abbr: 1, cite: 1, q: 1, var: 1, samp: 1, kbd: 1,
    code: 1, pre: 1,
    a: 1, img: 1,
    ul: 1, ol: 1, li: 1,
    table: 1, caption: 1, thead: 1, tbody: 1, tfoot: 1, tr: 1, th: 1, td: 1,
    blockquote: 1,
    // 折叠块与定义列表：marked 扩展/手写 HTML 常用，内容纯文本+结构，无脚本能力
    details: 1, summary: 1, dl: 1, dt: 1, dd: 1,
    figure: 1, figcaption: 1,
    // 仅放行复选框（任务列表），且强制 disabled（见 walk）
    input: 1,
};

// 必须连同子树一起删除的标签：保留其文本会造成误导，保留其属性/子元素会引入执行面。
const BLOCKED_TAGS = {
    script: 1, style: 1, iframe: 1, object: 1, embed: 1, applet: 1,
    svg: 1, math: 1, template: 1, form: 1, button: 1, select: 1, textarea: 1,
    video: 1, audio: 1, canvas: 1, link: 1, meta: 1, base: 1,
};

const ALLOWED_ATTRS = {
    a: { href: 1, id: 1, class: 1, title: 1, 'data-toc-id': 1 },
    img: { src: 1, alt: 1, title: 1, class: 1 },
    p: { id: 1, class: 1 },
    span: { class: 1 },
    div: { class: 1 },
    pre: { class: 1 },
    code: { class: 1 },
    details: { open: 1 },
    th: { style: 1, colspan: 1, rowspan: 1 },
    td: { style: 1, colspan: 1, rowspan: 1 },
    input: { type: 1, disabled: 1, checked: 1 },
};

// 反斜杠与 C0 控制字符（\u0000-\u001f、\u007f）必须在匹配白名单前拒绝：
// 浏览器解析 URL 时会把 `\` 规范化为 `/`（`/\evil.com` 等价于 `//evil.com`），
// 并会先剥掉制表符/换行等控制字符（`java\tscript:alert(1)` 变成 `javascript:`）。
// 若只依赖前缀正则，这两类写法都能绕过白名单直达外站或执行脚本。
const UNSAFE_URL_CHARS = /[\\\u0000-\u001f\u007f]/;
// 协议相对地址 `//evil.com` 会沿用页面协议直达外站（开放跳转），因此 `/` 分支
// 用负向前瞻排除 `//`；单斜杠的站内绝对路径 `/path` 仍然放行。
const SAFE_HREF = /^(https?:|mailto:|#|\/(?!\/)|\.\/|\.\.\/)/i;
const UNSAFE_SRC = /^(javascript:|data:|vbscript:)/i;
const PROTOCOL_RELATIVE = /^\/\//;
// class 只放行渲染管线自己产生的语义类，避免外部样式覆盖站内 UI。
const SAFE_CLASS = /^(language-|katex|footnote|toc-|anchor|markdown-body|math)/;

/**
 * 清理 HTML 字符串（白名单过滤）。
 * @param {string} html
 * @returns {string}
 */
function _sanitizeHtml(html) {
    const div = document.createElement('div');
    div.innerHTML = html;
    walk(div);
    return div.innerHTML;

    /**
     * 深度优先清理：危险标签删子树，白名单外标签解包，白名单内标签过滤属性。
     * @param {Node} node
     */
    function walk(node) {
        // 先快照子节点：处理过程中会插入/删除节点，边遍历边改会漏项
        const children = Array.prototype.slice.call(node.childNodes);
        for (let i = 0; i < children.length; i++) {
            const child = children[i];
            if (child.nodeType !== 1) continue;
            const tag = child.tagName.toLowerCase();

            if (BLOCKED_TAGS[tag]) {
                if (child.parentNode) child.parentNode.removeChild(child);
                continue;
            }

            // 任务列表复选框：只允许 checkbox，且一律 disabled（不可交互提交）
            if (tag === 'input') {
                const type = String(child.getAttribute('type') || '').toLowerCase();
                if (type !== 'checkbox') {
                    if (child.parentNode) child.parentNode.removeChild(child);
                    continue;
                }
                child.setAttribute('disabled', '');
            }

            if (!ALLOWED_TAGS[tag]) {
                // 未知标签：先清理其子树，再解包（保留文字/链接，丢弃外壳）
                walk(child);
                unwrap(child);
                continue;
            }

            sanitizeAttrs(child, tag);
            walk(child);
        }
    }

    /**
     * 用子节点替换元素本身（保留内容，丢弃未知标签）。
     * @param {Element} el
     */
    function unwrap(el) {
        const parent = el.parentNode;
        if (!parent) return;
        while (el.firstChild) parent.insertBefore(el.firstChild, el);
        parent.removeChild(el);
    }

    /**
     * 清理单个元素：移除白名单外属性、校验 URL、过滤 class/style。
     * @param {Element} el
     * @param {string} tag
     */
    function sanitizeAttrs(el, tag) {
        const attrs = ALLOWED_ATTRS[tag] || {};
        const removeAttrs = [];
        // 必须先快照：el.attributes 是活的 NamedNodeMap，循环中 removeAttribute
        // 会让后续属性左移一位，导致紧邻的属性被跳过、完全不做白名单校验（XSS 绕过）。
        // 因此循环内只做校验与收集，所有删除统一在循环后执行。
        const snapshot = Array.prototype.slice.call(el.attributes);
        for (let i = 0; i < snapshot.length; i++) {
            const name = snapshot[i].name;
            if (!attrs[name]) {
                removeAttrs.push(name);
                continue;
            }
            const val = el.getAttribute(name);
            // id 只放行脚注锚点（fn-/fnref-）：文章里的任意 id 会与宿主元素撞名，
            // 造成 document.getElementById 拿到错误节点（DOM clobbering）。
            if (name === 'id' && !/^(fn|fnref)-[\w\u4e00-\u9fff-]+$/.test(val || '')) {
                removeAttrs.push(name);
                continue;
            }
            if (name === 'href' && val && !isSafeHref(val)) {
                el.setAttribute(name, '#');
            }
            if (name === 'src' && val && !isSafeSrc(val)) {
                removeAttrs.push(name);
            }
            if (name === 'class' && val) {
                const safeClass = val
                    .split(/\s+/)
                    .filter(function (c) {
                        return SAFE_CLASS.test(c);
                    })
                    .join(' ');
                if (safeClass) {
                    el.setAttribute('class', safeClass);
                } else {
                    removeAttrs.push(name);
                }
            }
            if (name === 'style' && val) {
                const safeStyle = sanitizeStyle(val);
                if (safeStyle) {
                    el.setAttribute('style', safeStyle);
                } else {
                    removeAttrs.push(name);
                }
            }
        }
        for (let j = 0; j < removeAttrs.length; j++) {
            // setAttribute 已改写过的 class/style 若也在移除列表，直接删除即可（最终态一致）
            el.removeAttribute(removeAttrs[j]);
        }
    }

    /**
     * 校验 href：拒绝协议相对 `//`、反斜杠与控制字符，其余按协议/站内路径白名单放行。
     * 口径与 utils.getSafeUrl 保持一致（浏览器规范化造成的绕过不留给正则前缀兜底）。
     * @param {string} val
     * @returns {boolean}
     */
    function isSafeHref(val) {
        const raw = String(val).trim();
        if (!raw || UNSAFE_URL_CHARS.test(raw)) return false;
        return SAFE_HREF.test(raw);
    }

    /**
     * 校验 img src：拒绝协议相对 `//`、反斜杠、控制字符与可执行/内联协议；
     * http(s) 外链、站内相对路径与 /api/images/... 继续放行。
     * @param {string} val
     * @returns {boolean}
     */
    function isSafeSrc(val) {
        const raw = String(val).trim();
        if (!raw || UNSAFE_URL_CHARS.test(raw)) return false;
        if (PROTOCOL_RELATIVE.test(raw)) return false;
        return !UNSAFE_SRC.test(raw);
    }

    /**
     * 过滤 CSS 样式（仅允许安全的表格对齐属性）。
     * @param {string} style
     * @returns {string}
     */
    function sanitizeStyle(style) {
        const safe = [];
        String(style)
            .split(';')
            .forEach(function (rule) {
                const parts = rule.split(':');
                if (parts.length !== 2) return;
                const prop = parts[0].trim().toLowerCase();
                const value = parts[1].trim().toLowerCase();
                if (prop === 'text-align' && /^(left|right|center|justify)$/.test(value)) {
                    safe.push('text-align: ' + value);
                }
            });
        return safe.join('; ');
    }
}

// _sanitizeHtml is the only export; callers use import { sanitizeHtml }
export { _sanitizeHtml as sanitizeHtml };
