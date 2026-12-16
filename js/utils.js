/**
 * @module utils
 * @description 通用工具函数（HTML 转义、URL 校验、文件大小格式化、autoindex 解析）
 * @requires none
 *
 * 使用：import { Utils } from './utils.js'
 */

'use strict';

/* ---- HTML 特殊字符转义（防 XSS）---- */
/**
 * HTML 特殊字符转义（防 XSS）。
 * @param {string} str - 原始字符串
 * @returns {string} 转义后的安全字符串
 */
function _escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/* ---- 生成锚点 slug（标题锚点与脚注 id 共用）---- */
/**
 * 把标题/脚注 id 归一为可安全用于 URL 与 DOM id 的 slug。
 * 保留中文（锚点可读性），其余非字母数字统一折叠为短横线。
 *
 * @param {string} text - 原始文本
 * @param {string} [fallback='section'] - 归一后为空时的兜底值
 * @returns {string} 归一化 slug
 */
function _slugify(text, fallback) {
    const slug = String(text || '')
        .trim()
        .toLowerCase()
        .replace(/[^\w\u4e00-\u9fff]+/g, '-')
        .replace(/^-+|-+$/g, '');
    return slug || fallback || 'section';
}

/* ---- 配置 URL 白名单：允许 http/https/mailto 与站内相对路径 ---- */
/**
 * 校验 URL 是否在白名单内（http/https/mailto/站内相对路径）。
 * @param {string} url - 原始 URL
 * @returns {string} 安全的 URL，无效时返回空字符串
 */
function _getSafeUrl(url) {
    const raw = String(url || '').trim();
    if (!raw || /[\u0000-\u001f\u007f]/.test(raw)) return '';

    if (/^(https?:|mailto:)/i.test(raw)) {
        try {
            const parsed = new URL(raw, window.location.origin);
            return /^(https?:|mailto:)$/i.test(parsed.protocol) ? raw : '';
        } catch (e) {
            return '';
        }
    }

    // 浏览器会把 `\` 规范化为 `/`，因此 `/\evil.com` 等价于协议相对外链 `//evil.com`。
    // 含反斜杠的路径一律拒绝，避免开放跳转。
    if (raw.indexOf('\\') !== -1) return '';
    if (/^(#|\/(?!\/)|\.\/|\.\.\/)/.test(raw)) return raw;
    return '';
}

/* ---- 格式化文件大小为可读字符串 ---- */
/**
 * 将字节数格式化为可读字符串（B/KB/MB/GB/TB）。
 * @param {number|string} bytes - 文件大小（字节）
 * @returns {string} 格式化后的字符串，如 "1.5 MB"
 */
function _formatSize(bytes) {
    if (bytes === null || bytes === undefined || bytes === '' || bytes === '?') return '?';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0,
        val = parseFloat(bytes);
    if (isNaN(val)) return String(bytes);
    while (val >= 1024 && i < units.length - 1) {
        val /= 1024;
        i++;
    }
    return val.toFixed(i === 0 ? 0 : 1) + ' ' + units[i];
}

/* ---- 取节点标签名（统一大写，便于与 <pre> 比较）---- */
/**
 * 取元素节点的标签名并统一为大写；非元素节点返回空串。
 * @param {Node} node - DOM 节点
 * @returns {string} 大写标签名，如 'PRE' / 'A' / 'BR'
 */
function _tagName(node) {
    return node && node.nodeType === 1 && node.tagName ? String(node.tagName).toUpperCase() : '';
}

/* ---- 收集 autoindex 中锚点之后的尾随文本（本行日期与大小）---- */
/**
 * 收集 <a> 之后的「尾随文本」，即该行（该文件）自己的日期与大小。
 *
 * 真实 nginx 会把目录里的所有 <a> 放进同一个 <pre>，行尾的日期/大小是紧跟在
 * 该 <a> 后面的文本节点。因此 link.parentElement.textContent 拿到的是整段列表
 * 文本：若直接用它解析，每条记录都会命中第一行的日期与大小（存量缺陷）。
 * 这里沿 nextSibling 向后遍历，只收集本行内容，遇到下一个元素节点（<a> 或
 * <br>）即停止；途经的文本节点，以及 <span>/<i> 等非 a/br 内联元素的
 * textContent 一并拼入。
 *
 * @param {Node} link - 当前 <a> 元素
 * @returns {string} 本行尾随文本；行尾即列表末尾时为空串
 */
function _collectTrailingText(link) {
    const parts = [];
    let node = link.nextSibling;
    while (node) {
        if (node.nodeType === 1) {
            const tag = _tagName(node);
            if (tag === 'A' || tag === 'BR') break;
            parts.push(node.textContent || '');
        } else if (node.nodeType === 3) {
            parts.push(node.nodeValue || '');
        }
        node = node.nextSibling;
    }
    // 用空格拼接：多个文本节点/内联元素之间缺少分隔时，日期会被截断
    return parts.join(' ');
}

/* ---- 解析 nginx autoindex HTML 目录列表 ---- */
/**
 * 解析 nginx autoindex HTML 目录列表。
 * @param {Response} resp - fetch 响应对象
 * @param {RegExp} extPattern - 文件扩展名匹配模式
 * @returns {Promise<Array<{name:string, size:string, modified:string}>>}
 */ async function _parseAutoindex(resp, extPattern) {
    const text = await resp.text();
    const parser = new DOMParser();
    const doc = parser.parseFromString(text, 'text/html');
    const links = doc.querySelectorAll('a');
    const results = [];

    for (let i = 0; i < links.length; i++) {
        const link = links[i];
        const href = link.getAttribute('href');
        if (!href || href === '../' || href === '/') continue;

        let name;
        try {
            name = decodeURIComponent(href);
        } catch (e) {
            name = href;
        }
        if (!extPattern.test(name)) continue;

        let size = '?',
            modified = '?';
        const parent = link.parentElement;
        // 两种 autoindex 布局都要兼容：
        //  - 真实 nginx：所有 <a> 同处一个 <pre>，parentElement.textContent 是整段
        //    列表文本，必须沿 nextSibling 只取本行尾随文本，否则每条记录都拿到首行
        //    的日期/大小；
        //  - 行级/表格布局（Apache 等，每行一个父元素）：parentElement 即本行，
        //    回退取它的 textContent。
        const rowText =
            parent && _tagName(parent) !== 'PRE'
                ? parent.textContent || ''
                : _collectTrailingText(link);
        // nginx autoindex 默认日期为 "12-Nov-2026 09:23"（英文月份），
        // 部分构建可能是 ISO "2026-11-12 09:23"；两种都识别，否则日期恒为 '?'
        const dm =
            rowText.match(/(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})/) ||
            rowText.match(/(\d{1,2}-[A-Za-z]{3}-\d{4}\s+\d{2}:\d{2})/);
        if (dm) modified = dm[1];
        // 大小只在日期之后找：既避免把日期里的年份/时间误当字节数，也让真实 nginx
        // 默认输出的纯字节数（如 1536）能被识别；无日期时退回整行匹配（保持原行为）。
        const sizeText = dm ? rowText.slice(dm.index + dm[0].length) : rowText;
        const sm =
            sizeText.match(/(\d+(?:\.\d+)?)\s*(K|M|G|bytes?)/i) ||
            (dm ? sizeText.match(/(\d+)\s*$/) : null);
        if (sm) size = sm[1] + ' ' + (sm[2] || 'bytes');

        results.push({ name: name, size: size, modified: modified });
    }

    return results;
}

/* ---- index.json 优先，autoindex 降级的通用加载器 ---- */
/**
 * 通用加载器：优先 fetch index.json，404 时降级为 autoindex 解析。
 * @param {string} indexUrl - /index.json 路径
 * @param {string} autoindexUrl - 目录列表路径
 * @param {RegExp} extPattern - 文件扩展名匹配模式
 * @param {Function} [itemMapper] - 可选的数据项转换函数
 * @returns {Promise<Array>}
 */ async function fetchIndexOrAutoindex(indexUrl, autoindexUrl, extPattern, itemMapper) {
    try {
        const resp = await fetch(indexUrl);
        if (resp.ok) {
            const json = await resp.json();
            return json.map(function (item) {
                if (typeof item.size === 'number') item.size = _formatSize(item.size);
                if (itemMapper) itemMapper(item);
                return item;
            });
        }
    } catch (e) {
        /* index.json 不存在，降级 */
    }

    const resp = await fetch(autoindexUrl);
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const items = await _parseAutoindex(resp, extPattern);
    // autoindex 分支同样应用 mapper：blog 依赖它写入 item.type，
    // 否则降级时侧栏按 type 分组会得到空列表（详见 blog.js）。
    if (itemMapper) items.forEach(itemMapper);
    return items;
}

const Utils = {
    escapeHtml: _escapeHtml,
    slugify: _slugify,
    getSafeUrl: _getSafeUrl,
    // 注：_formatSize/_parseAutoindex 仅在模块内被 fetchIndexOrAutoindex 使用，
    // 对外无引用，故不再导出（死代码清理）。
    fetchIndexOrAutoindex: fetchIndexOrAutoindex,
};

export { Utils };
