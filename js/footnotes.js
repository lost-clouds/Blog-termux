/**
 * @module footnotes
 * @description Markdown 脚注预处理器：将 [^id] 引用和 [^id]: 定义转换为 HTML 上标/脚注区
 * @requires module:utils
 *
 * 使用：import { processFootnotes } from './footnotes.js'
 */

'use strict';

import { Utils } from './utils.js';

/**
 * 生成引用上标的 HTML 片段。
 * 正文引用与脚注内容中的嵌套引用共用同一格式，保证两者编号/锚点一致。
 * @param {{num: number, id: string}} fn - 目标脚注
 * @returns {string}
 */
function _renderRef(fn) {
    return '<sup><a href="#fn-' + fn.id + '" id="fnref-' + fn.id + '">[' + fn.num + ']</a></sup>';
}

/**
 * 判断一行是否为脚注定义的缩进续行。
 * 续行约定：以 1 个制表符或 2 个及以上空格开头。
 * @param {string} line - 单行文本（不含换行符，可能带结尾 \r）
 * @returns {number} 前导空白的字符数；不是续行时返回 -1
 */
function _continuationIndent(line) {
    if (line.charAt(0) === '\t') return 1;
    const m = /^ {2,}/.exec(line);
    return m ? m[0].length : -1;
}

/**
 * 收集脚注定义，并把定义行（含续行）从正文中移除。
 *
 * 续行规则：一条定义从行首 `[^id]: 首行内容` 开始，随后**连续**以
 * 「2 个及以上空格」或「1 个制表符」开头的行并入该定义；空行（含只含
 * 空白的行）终止当前定义。因此这里只支持连续缩进续行，不支持
 * 「空行 + 缩进」的跨段落续接——后者实现成本高，且与紧随其后的列表 /
 * 引用块容易误判，故明确降级为不续接。
 * 续行按所有续行前导空白的最少字符数（公共缩进）统一去掉，再与首行用
 * 换行连接：首行与续行之间不会多出空格，续行之间的相对缩进层级保留。
 * 定义行与续行整段从正文移除，但保留空行以维持原有换行结构。
 * 重复定义保留第一条（编号按定义出现顺序分配）。
 *
 * @param {string} source - 已做代码保护（哨兵替换）的 Markdown 文本
 * @returns {{footnotes: Object<string, {num: number, id: string, content: string}>, body: string}}
 *          脚注定义表与移除定义后的正文
 */
function _collectDefinitions(source) {
    const lines = source.split('\n');
    const footnotes = {};
    const body = [];
    const usedIds = new Set();
    let counter = 0;

    for (let i = 0; i < lines.length; i++) {
        // 逐行去掉结尾 \r（兼容 CRLF）：. 不匹配行终止符，带 \r 时 $ 无法匹配
        const line = lines[i].replace(/\r$/, '');
        const m = /^\[\^([^\]]+)\]:[ \t]*(.*)$/.exec(line);
        if (!m) {
            body.push(lines[i]);
            continue;
        }
        const id = m[1];
        const firstLine = m[2];
        // 收集紧随其后的连续缩进续行
        const conts = [];
        let j = i + 1;
        while (j < lines.length) {
            const contText = lines[j].replace(/\r$/, '');
            if (/^[ \t]*$/.test(contText)) break; // 空行终止定义
            const indent = _continuationIndent(contText);
            if (indent < 0) break;
            conts.push({ indent: indent, text: contText });
            j++;
        }
        // 只有标记、既无内容也无续行的 `[^id]:` 不算定义，按普通文本保留
        // （与旧实现「定义必须有内容」的行为保持一致）
        if (firstLine === '' && conts.length === 0) {
            body.push(lines[i]);
            continue;
        }
        // 定义行与续行整段从正文移除；保留空行以维持原有换行结构
        for (let k = i; k < j; k++) body.push('');
        i = j - 1;

        if (footnotes[id]) continue; // 重复定义保留第一条
        const parts = [firstLine];
        if (conts.length > 0) {
            let common = Infinity;
            for (let c = 0; c < conts.length; c++) {
                common = Math.min(common, conts[c].indent);
            }
            for (let c = 0; c < conts.length; c++) {
                parts.push(conts[c].text.slice(common));
            }
        }
        const base = Utils.slugify(id, 'note');
        let safeId = base;
        let n = 2;
        while (usedIds.has(safeId)) {
            safeId = base + '-' + n;
            n++;
        }
        usedIds.add(safeId);
        counter++;
        footnotes[id] = { num: counter, id: safeId, content: parts.join('\n').trim() };
    }

    return { footnotes: footnotes, body: body.join('\n') };
}

/**
 * 解析脚注内容中的嵌套引用（如脚注 1 的内容里出现 [^2]）。
 * 语义为**单遍**：只在已收集完成的定义内容字符串上做一次正则替换，
 * 替换结果不会被再次扫描，因此不会递归展开目标脚注的内容（脚注 1 里
 * 的 [^2] 只变成指向脚注 2 的链接，不会把脚注 2 的正文也展开进来），
 * 也不存在死循环。自引用（[^1] 出现在 [^1] 自己的定义里）保持字面量；
 * 未知 id 原样保留，与正文引用的降级行为一致。
 * @param {string} content - 脚注内容
 * @param {Object<string, {num: number, id: string}>} footnotes - 全部定义
 * @param {string} selfId - 当前脚注自身的原始 id
 * @returns {string}
 */
function _resolveNestedRefs(content, footnotes, selfId) {
    return content.replace(/\[\^([^\]]+)\]/g, function (m, id) {
        if (id === selfId) return m; // 自引用：保持字面量，避免嵌套自身/死循环
        if (!footnotes[id]) return m; // 未知 id：与正文行为一致，原样保留
        return _renderRef(footnotes[id]);
    });
}

/**
 * 处理 Markdown 脚注：收集定义、替换引用、追加脚注区。
 * 围栏代码块与行内代码先替换为哨兵再处理，避免代码示例中形如
 * `[^1]: xxx` / `[^1]` 的行被误判为脚注定义或被替换成上标链接。
 * @param raw
 * @returns {string}
 */
function _processFootnotes(raw) {
    const fenced = [];
    // 随机哨兵片段：避免与文章原文中的固定 token 撞见导致还原错乱（audit B10）
    const seg = Math.random().toString(36).slice(2, 12);
    const SENTINEL = (i) => '㊤FN' + seg + i + seg + 'FN㊤';
    const FN_RE = new RegExp('㊤FN' + seg + '(\\d+)' + seg + 'FN㊤', 'g');
    const restore = function (m, i) {
        return fenced[parseInt(i, 10)];
    };
    // 保护围栏代码块与行内代码
    let protectedRaw = raw.replace(/```[\s\S]*?```/g, function (m) {
        const i = fenced.length;
        fenced.push(m);
        return SENTINEL(i);
    });
    protectedRaw = protectedRaw.replace(/`[^`\n]*`/g, function (m) {
        const i = fenced.length;
        fenced.push(m);
        return SENTINEL(i);
    });

    // 收集定义（含缩进续行），并把定义整段从正文移除
    const collected = _collectDefinitions(protectedRaw);
    const footnotes = collected.footnotes;
    let body = collected.body;
    const ids = Object.keys(footnotes);

    if (ids.length === 0) {
        // 无脚注时还原代码块原样返回
        return body.replace(FN_RE, restore);
    }

    // 解析脚注内容内的嵌套引用：单遍、不递归（定义已全部收集，可解析前向引用）
    for (let i = 0; i < ids.length; i++) {
        footnotes[ids[i]].content = _resolveNestedRefs(footnotes[ids[i]].content, footnotes, ids[i]);
    }

    // 替换引用 [^id] 为上标链接
    body = body.replace(/\[\^([^\]]+)\]/g, function (m, id) {
        if (footnotes[id]) {
            return _renderRef(footnotes[id]);
        }
        return m;
    });

    // 追加脚注区
    body += '\n\n---\n\n';
    ids.sort(function (a, b) {
        return footnotes[a].num - footnotes[b].num;
    });
    for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        const fn = footnotes[id];
        body +=
            '<p class="footnote" id="fn-' +
            fn.id +
            '"><sup>[' +
            fn.num +
            ']</sup> ' +
            fn.content +
            ' <a href="#fnref-' +
            fn.id +
            '" class="footnote-backref">↩</a></p>\n';
    }

    // 最后统一还原围栏/行内代码：脚注内容里也可能嵌有代码片段哨兵
    return body.replace(FN_RE, restore);
}

export { _processFootnotes as processFootnotes };
