/**
 * @module md-viewer.test
 * @description Markdown 渲染管线（js/md-viewer.js）核心纯函数的单元测试：
 *              数学块提取（$$ / \[ / \(）、split→aligned 标准化、代码块保护、
 *              行内公式探测（含货币误判防护）与图片路径解析。
 *              这三个函数通过 md-viewer.js 的"仅用于测试的具名导出"暴露，
 *              渲染入口仍是 MarkdownRenderer；本文件不触碰 DOM。
 *              运行：node js/md-viewer.test.mjs
 */

('use strict');

// md-viewer.js 顶层 import 的模块（utils/lightbox/sanitizer/footnotes/mermaid-renderer/
// katex-loader/constants）在 import 阶段都只声明函数与常量，不访问 document/window，
// 因此这里可以直接静态 import，无需预注入 DOM 桩。
import {
    MarkdownRenderer,
    extractMathBlocks,
    hasInlineMath,
    resolveImageUrl,
} from './md-viewer.js';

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
 * 收集文本中全部数学占位符的索引（按出现顺序）。
 * @param {string} text - 提取后的文本
 * @returns {Array<number>} 索引数组
 */
function placeholderIndexes(text) {
    const re = /<span class="math-(\d+)"><\/span>/g;
    const out = [];
    let m;
    while ((m = re.exec(text))) out.push(parseInt(m[1], 10));
    return out;
}

/* ---- 具名导出与渲染入口 ---- */

check('渲染入口 MarkdownRenderer 仍导出且 render 为函数', typeof MarkdownRenderer.render === 'function');
check(
    '测试接缝：extractMathBlocks / hasInlineMath / resolveImageUrl 均为函数',
    typeof extractMathBlocks === 'function' &&
        typeof hasInlineMath === 'function' &&
        typeof resolveImageUrl === 'function'
);

/* ---- 数学块提取：三种定界符 ---- */

const dollars = extractMathBlocks('before $$a+b$$ after');
check('$$...$$ 替换为 math-0 占位', dollars.text === 'before <span class="math-0"></span> after', dollars.text);
check('$$...$$ 进入 blocks 且保留原定界符', dollars.blocks.length === 1 && dollars.blocks[0] === '$$a+b$$');

const brackets = extractMathBlocks(String.raw`before \[a+b\] after`);
check(
    '\\[...\\] 替换为 math-0 占位',
    brackets.text === 'before <span class="math-0"></span> after',
    brackets.text
);
check(
    '\\[...\\] 进入 blocks 且保留原定界符',
    brackets.blocks.length === 1 && brackets.blocks[0] === String.raw`\[a+b\]`
);

const parens = extractMathBlocks(String.raw`before \(a+b\) after`);
check(
    '\\(...\\) 替换为 math-0 占位',
    parens.text === 'before <span class="math-0"></span> after',
    parens.text
);
check(
    '\\(...\\) 进入 blocks 且保留原定界符',
    parens.blocks.length === 1 && parens.blocks[0] === String.raw`\(a+b\)`
);

/* ---- 顺序与索引 ---- */

const mixed = extractMathBlocks(
    String.raw`first $$A$$ then \[B\] then \(C\) then $$D$$ end`
);
// 提取按定界符分三阶段执行（$$ → \[ → \(），因此 blocks 的排列顺序是"先 $$、
// 再 \[、最后 \("，不是纯文本顺序；但每个占位符的索引仍精确指向它自己的 block，
// 还原阶段按 span 的 math-N 取 blocks[N]，所以渲染结果正确。
check(
    '混合定界符占位索引是 0..n-1 的排列（不重复、不越界）',
    JSON.stringify(placeholderIndexes(mixed.text).slice().sort()) === '[0,1,2,3]',
    JSON.stringify(placeholderIndexes(mixed.text))
);
check(
    '每个占位符索引指向它自己的 block（还原映射正确）',
    mixed.blocks[placeholderIndexes(mixed.text)[0]] === '$$A$$' &&
        mixed.blocks[placeholderIndexes(mixed.text)[1]] === String.raw`\[B\]` &&
        mixed.blocks[placeholderIndexes(mixed.text)[2]] === String.raw`\(C\)` &&
        mixed.blocks[placeholderIndexes(mixed.text)[3]] === '$$D$$'
);
check(
    'blocks 按定界符阶段排列：$$ 在前、\\[ 居中、\\( 在后',
    mixed.blocks.length === 4 &&
        mixed.blocks[0] === '$$A$$' &&
        mixed.blocks[1] === '$$D$$' &&
        mixed.blocks[2] === String.raw`\[B\]` &&
        mixed.blocks[3] === String.raw`\(C\)`
);
check(
    '占位符数量 = blocks 数量',
    placeholderIndexes(mixed.text).length === mixed.blocks.length
);

const twoDollars = extractMathBlocks('$$a$$ and $$b$$');
check(
    '同一定界符的多个块索引连续 0..1',
    JSON.stringify(placeholderIndexes(twoDollars.text)) === '[0,1]',
    JSON.stringify(placeholderIndexes(twoDollars.text))
);
check(
    '同一定界符的多个块按原文顺序进入 blocks',
    twoDollars.blocks.length === 2 &&
        twoDollars.blocks[0] === '$$a$$' &&
        twoDollars.blocks[1] === '$$b$$'
);

const threeDollars = extractMathBlocks('$$a$$ $$b$$ $$c$$');
check(
    '三个块占位索引严格连续 0,1,2',
    JSON.stringify(placeholderIndexes(threeDollars.text)) === '[0,1,2]',
    JSON.stringify(placeholderIndexes(threeDollars.text))
);
check(
    '三个块占位数量 = blocks 数量（3）',
    threeDollars.blocks.length === 3 && placeholderIndexes(threeDollars.text).length === 3
);

/* ---- split → aligned 标准化 ---- */

const splitBlock = extractMathBlocks(String.raw`$$\begin{split}a &= b\\c &= d\end{split}$$`);
check(
    '\\begin{split} 被标准化为 \\begin{aligned}',
    splitBlock.blocks[0].indexOf(String.raw`\begin{aligned}`) !== -1,
    splitBlock.blocks[0]
);
check(
    '\\end{split} 被标准化为 \\end{aligned}',
    splitBlock.blocks[0].indexOf(String.raw`\end{aligned}`) !== -1,
    splitBlock.blocks[0]
);
check('标准化后不残留 split', splitBlock.blocks[0].indexOf('split') === -1, splitBlock.blocks[0]);
check(
    'split 标准化后仍保留 $$ 原定界符',
    splitBlock.blocks[0].indexOf('$$') === 0 &&
        splitBlock.blocks[0].lastIndexOf('$$') === splitBlock.blocks[0].length - 2,
    splitBlock.blocks[0]
);

const splitInBracket = extractMathBlocks(String.raw`\[\begin{split}x\end{split}\]`);
check(
    '\\[...\\] 内的 split 同样被标准化',
    splitInBracket.blocks[0].indexOf('aligned') !== -1 &&
        splitInBracket.blocks[0].indexOf('split') === -1,
    splitInBracket.blocks[0]
);

/* ---- 代码保护：围栏代码块与行内代码 ---- */

const fenced = '```\n$$not math$$\n```';
const fencedResult = extractMathBlocks(fenced);
check('围栏代码块中的 $$ 不被提取', fencedResult.blocks.length === 0);
check('围栏代码块原文完整保留', fencedResult.text === fenced, fencedResult.text);

const inlineCode = '`$$not math$$`';
const inlineResult = extractMathBlocks(inlineCode);
check('行内代码中的 $$ 不被提取', inlineResult.blocks.length === 0);
check('行内代码原文完整保留', inlineResult.text === inlineCode, inlineResult.text);

const combined = '```\n$$code$$\n```\n\n$$real$$';
const combinedResult = extractMathBlocks(combined);
check(
    '围栏内 $$ 保留、围栏外 $$ 提取',
    combinedResult.blocks.length === 1 && combinedResult.blocks[0] === '$$real$$'
);
check(
    '围栏内内容在提取后还原一致',
    combinedResult.text.indexOf('```\n$$code$$\n```') === 0,
    combinedResult.text
);
check(
    '围栏外 $$ 变为占位符',
    combinedResult.text.indexOf('<span class="math-0"></span>') !== -1
);

// 还原：把占位符按索引换回 blocks[idx]，应与原文完全一致（等价于 _restoreMathBlocks 的效果）。
const roundTripSource = '```\n$$code$$\n```\n\n$$real$$ 与 `$$inline$$`';
const roundTrip = extractMathBlocks(roundTripSource);
const restored = roundTrip.text.replace(/<span class="math-(\d+)"><\/span>/g, function (m, i) {
    return roundTrip.blocks[parseInt(i, 10)];
});
check('占位符按索引还原后与原文完全一致', restored === roundTripSource, restored);

/* ---- 行内公式探测 hasInlineMath ---- */

check('hasInlineMath: $x$ 命中', hasInlineMath('$x$') === true);
check('hasInlineMath: $\\alpha$ 命中', hasInlineMath(String.raw`$\alpha$`) === true);
check('hasInlineMath: $a+b$ 命中', hasInlineMath('$a+b$') === true);
check('hasInlineMath: 货币文本 costs $5 and $10 不误判', hasInlineMath('costs $5 and $10') === false);
check('hasInlineMath: $$a$$ 不算行内公式', hasInlineMath('$$a$$') === false);
check('hasInlineMath: 转义 \\$ 不算公式', hasInlineMath(String.raw`\$x\$`) === false);
check('hasInlineMath: 跨行 $a\\nb$ 不算公式', hasInlineMath('$a\nb$') === false);
check('hasInlineMath: 普通文本不算公式', hasInlineMath('plain text without math') === false);

/* ---- 图片路径解析 resolveImageUrl ---- */

check(
    "'./a.png' → '/api/images/a.png'",
    resolveImageUrl('./a.png') === '/api/images/a.png',
    resolveImageUrl('./a.png')
);
check(
    "'/Image/posts/a.png' → '/api/images/posts/a.png'",
    resolveImageUrl('/Image/posts/a.png') === '/api/images/posts/a.png',
    resolveImageUrl('/Image/posts/a.png')
);
check(
    "'a b.png' 的段做 encodeURIComponent",
    resolveImageUrl('a b.png') === '/api/images/a%20b.png',
    resolveImageUrl('a b.png')
);
check(
    '含 .. 的路径原样返回（不重写）',
    resolveImageUrl('../a.png') === '../a.png',
    resolveImageUrl('../a.png')
);
check(
    'https 外链原样返回',
    resolveImageUrl('https://x/y.png') === 'https://x/y.png',
    resolveImageUrl('https://x/y.png')
);
check(
    'javascript: 原样返回（交给 sanitizer 处理）',
    resolveImageUrl('javascript:alert(1)') === 'javascript:alert(1)',
    resolveImageUrl('javascript:alert(1)')
);
check(
    '非图片扩展名原样返回',
    resolveImageUrl('a.txt') === 'a.txt',
    resolveImageUrl('a.txt')
);
check(
    '已是 /api/images/ 前缀的路径不重复拼接',
    resolveImageUrl('/api/images/a.png') === '/api/images/a.png',
    resolveImageUrl('/api/images/a.png')
);
check(
    '协议相对外链 //cdn 原样返回',
    resolveImageUrl('//cdn.example.com/a.png') === '//cdn.example.com/a.png',
    resolveImageUrl('//cdn.example.com/a.png')
);

/* ---- bug2: 图片 URL 的查询串/哈希不被编码 ---- */

check(
    'bug2: a.png?x=1 的查询串原样保留（不编码为 %3F）',
    resolveImageUrl('a.png?x=1') === '/api/images/a.png?x=1',
    resolveImageUrl('a.png?x=1')
);
check(
    'bug2: a.png#frag 的哈希原样保留',
    resolveImageUrl('a.png#frag') === '/api/images/a.png#frag',
    resolveImageUrl('a.png#frag')
);
check(
    'bug2: posts/a b.png?v=2 只编码路径段、查询串原样',
    resolveImageUrl('posts/a b.png?v=2') === '/api/images/posts/a%20b.png?v=2',
    resolveImageUrl('posts/a b.png?v=2')
);
check(
    'bug2: /Image/x.png?y=1 前缀剥离后查询串原样',
    resolveImageUrl('/Image/x.png?y=1') === '/api/images/x.png?y=1',
    resolveImageUrl('/Image/x.png?y=1')
);
check(
    'bug2: ./a.png?v=2 相对前缀剥离 + 查询串原样',
    resolveImageUrl('./a.png?v=2') === '/api/images/a.png?v=2',
    resolveImageUrl('./a.png?v=2')
);
check(
    'bug2: 带查询串时 .. / 外部 URL / 已是 /api/images 的路径仍原样返回',
    resolveImageUrl('../a.png?x=1') === '../a.png?x=1' &&
        resolveImageUrl('https://x/y.png?v=1') === 'https://x/y.png?v=1' &&
        resolveImageUrl('/api/images/a.png?x=1') === '/api/images/a.png?x=1',
    [
        resolveImageUrl('../a.png?x=1'),
        resolveImageUrl('https://x/y.png?v=1'),
        resolveImageUrl('/api/images/a.png?x=1'),
    ].join(' | ')
);

/* ---- bug3: ~~~ 围栏与缩进代码块的数学保护 ---- */

const tildeFence = '~~~\n$$not math$$\n~~~';
const tildeResult = extractMathBlocks(tildeFence);
check('bug3: ~~~ 围栏中的 $$ 不被提取', tildeResult.blocks.length === 0, JSON.stringify(tildeResult.blocks));
check('bug3: ~~~ 围栏原文逐字保留', tildeResult.text === tildeFence, tildeResult.text);

const indentedCode = 'before\n\n    $$not math$$\n\nafter';
const indentedResult = extractMathBlocks(indentedCode);
check(
    'bug3: 4 空格缩进代码块中的 $$ 不被提取',
    indentedResult.blocks.length === 0,
    JSON.stringify(indentedResult.blocks)
);
check(
    'bug3: 4 空格缩进代码块逐字保留（含缩进与换行）',
    indentedResult.text === indentedCode,
    indentedResult.text
);

const tabbedCode = 'before\n\n\t$$not math$$\n\nafter';
const tabbedResult = extractMathBlocks(tabbedCode);
check('bug3: 制表符缩进代码块中的 $$ 不被提取', tabbedResult.blocks.length === 0, JSON.stringify(tabbedResult.blocks));
check('bug3: 制表符缩进代码块逐字保留', tabbedResult.text === tabbedCode, tabbedResult.text);

// 列表续行：缩进行前面不是空行 → 属于列表内容，不是代码块，真实公式必须仍被提取
const listContinuation = '- item\n    $$real$$';
const listResult = extractMathBlocks(listContinuation);
check(
    'bug3: 列表续行（前无空行）的 $$ 仍被提取（未过度保护）',
    listResult.blocks.length === 1 && listResult.blocks[0] === '$$real$$',
    JSON.stringify(listResult.blocks)
);

const mixedIndent = '~~~\n$$code$$\n~~~\n\n$$real$$\n\n    $$code2$$\n\n$$real2$$';
const mixedIndentResult = extractMathBlocks(mixedIndent);
check(
    'bug3: 围栏/缩进块内的 $$ 保留、块外 $$ 全部提取',
    mixedIndentResult.blocks.length === 2 &&
        mixedIndentResult.blocks[0] === '$$real$$' &&
        mixedIndentResult.blocks[1] === '$$real2$$',
    JSON.stringify(mixedIndentResult.blocks)
);
const restoredIndent = mixedIndentResult.text.replace(/<span class="math-(\d+)"><\/span>/g, function (m, i) {
    return mixedIndentResult.blocks[parseInt(i, 10)];
});
check('bug3: 围栏/缩进/公式混合时按索引还原逐字一致', restoredIndent === mixedIndent, restoredIndent);

/* ---- bug4: 货币区间不误判为行内公式 ---- */

check('bug4: 货币区间 $5-$10 不误判', hasInlineMath('$5-$10') === false);
check('bug4: 货币区间 $5 - $10 不误判', hasInlineMath('$5 - $10') === false);
check('bug4: 货币区间 $10–$20 不误判', hasInlineMath('$10–$20') === false);
check('bug4: 区间表达式 $x-y$ 仍命中', hasInlineMath('$x-y$') === true);
check('bug4: $5x$ 仍命中', hasInlineMath('$5x$') === true);
check('bug4: $a_1$ 仍命中', hasInlineMath('$a_1$') === true);
check('bug4: $\\alpha$ 仍命中', hasInlineMath(String.raw`$\alpha$`) === true);
check('bug4: 货币区间与真实公式并存时仍命中', hasInlineMath('costs $5-$10 and $x$') === true);

/* ---- bug5: 代码里的 $x$ 不触发 KaTeX 加载 ---- */

const codeOnly = extractMathBlocks('```\n$x$\n```');
check('bug5: 仅代码含 $x$ 时 hasInlineMath 为 false', codeOnly.hasInlineMath === false, String(codeOnly.hasInlineMath));
check('bug5: 正文 $x$ 时 hasInlineMath 为 true', extractMathBlocks('text $x$ text').hasInlineMath === true);
const blockOnly = extractMathBlocks('$$a$$');
check(
    'bug5: $$a$$ 场景 blocks 长度正确且不算行内公式',
    blockOnly.blocks.length === 1 && blockOnly.hasInlineMath === false,
    JSON.stringify({ blocks: blockOnly.blocks, hasInlineMath: blockOnly.hasInlineMath })
);
check(
    'bug5: 行内代码里的 $x$ 不触发 KaTeX',
    extractMathBlocks('`$x$`').hasInlineMath === false,
    String(extractMathBlocks('`$x$`').hasInlineMath)
);
const blockAndInline = extractMathBlocks('$$a$$ 与 $x$');
check(
    'bug5: 块级 + 行内并存时 blocks 长度与 hasInlineMath 均正确',
    blockAndInline.blocks.length === 1 && blockAndInline.hasInlineMath === true,
    JSON.stringify({ blocks: blockAndInline.blocks, hasInlineMath: blockAndInline.hasInlineMath })
);

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);
