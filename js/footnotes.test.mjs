/**
 * @module footnotes.test
 * @description 脚注预处理器（js/footnotes.js）的单元测试：验证 [^id] 引用与
 *              [^id]: 定义 → 编号上标链接 + 脚注区，编号按定义顺序，以及围栏代码块 /
 *              行内代码保护与"无定义时原样保留"的降级行为；另覆盖缩进续行（多行定义）
 *              与脚注内容内的嵌套引用（单遍、自引用不递归）。
 *              processFootnotes 是纯字符串函数（不碰 DOM），因此本文件只做字符串断言。
 *              运行：node js/footnotes.test.mjs
 */

('use strict');

const { processFootnotes } = await import('./footnotes.js');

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

/* ---- 基本引用 + 定义 ---- */

const basic = processFootnotes('正文[^1]\n\n[^1]: 脚注内容');
check(
    '引用替换为编号上标链接',
    basic.indexOf('<sup><a href="#fn-1" id="fnref-1">[1]</a></sup>') !== -1,
    basic
);
check('定义行从正文移除（不残留 [^1]:）', basic.indexOf('[^1]:') === -1, basic);
check(
    '追加脚注区含编号与内容',
    basic.indexOf('<p class="footnote" id="fn-1"><sup>[1]</sup> 脚注内容') !== -1,
    basic
);
check(
    '脚注区含返回链接（footnote-backref）',
    basic.indexOf('href="#fnref-1" class="footnote-backref">↩</a>') !== -1,
    basic
);
check('正文与脚注区之间有分隔线 ---', basic.indexOf('\n---\n') !== -1, basic);

/* ---- 多条定义：编号按定义出现顺序，脚注区同序 ---- */

const multi = processFootnotes('引用 b[^b] 与 a[^a]\n\n[^a]: A 内容\n[^b]: B 内容');
check(
    '编号按定义顺序（a=1, b=2），与引用顺序无关',
    multi.indexOf('href="#fn-a" id="fnref-a">[1]</a>') !== -1 &&
        multi.indexOf('href="#fn-b" id="fnref-b">[2]</a>') !== -1,
    multi
);
check(
    '脚注区按编号升序排列',
    multi.indexOf('<p class="footnote" id="fn-a">') < multi.indexOf('<p class="footnote" id="fn-b">'),
    multi
);

/* ---- 代码保护 ---- */

const fencedOnly = processFootnotes('```\n[^1]: 代码里的定义\n```');
check('围栏代码块中的脚注定义不被处理', fencedOnly.indexOf('[^1]: 代码里的定义') !== -1, fencedOnly);
check('围栏代码块不触发脚注区生成', fencedOnly.indexOf('class="footnote"') === -1, fencedOnly);

const fencedRef = processFootnotes('```\n[^1]\n```\n\n围栏外引用[^1]\n\n[^1]: 真定义');
check(
    '围栏代码块中的引用不被替换（保留 [^1]）',
    fencedRef.indexOf('```\n[^1]\n```') !== -1,
    fencedRef
);
check(
    '围栏外的引用仍正常替换',
    fencedRef.indexOf('围栏外引用<sup><a href="#fn-1" id="fnref-1">[1]</a></sup>') !== -1,
    fencedRef
);

const inlineCode = processFootnotes('行内 `[^1]` 与真引用[^1]\n\n[^1]: 定义');
check(
    '行内代码中的引用不被替换',
    inlineCode.indexOf('行内 `[^1]`') !== -1,
    inlineCode
);
check(
    '行内代码外的引用正常替换',
    inlineCode.indexOf('真引用<sup><a href="#fn-1" id="fnref-1">[1]</a></sup>') !== -1,
    inlineCode
);

/* ---- 无定义时的降级行为（以实际实现为准：原样保留，不生成脚注区） ---- */

const noDef = processFootnotes('正文[^missing] 没有对应定义');
check('无定义时引用原样保留', noDef === '正文[^missing] 没有对应定义', noDef);
check('无定义时不生成脚注区', noDef.indexOf('class="footnote"') === -1, noDef);

const noFootnote = processFootnotes('普通段落，没有任何脚注');
check('无脚注的文档原样返回', noFootnote === '普通段落，没有任何脚注', noFootnote);

/* ---- 同一脚注被多次引用 ---- */

const twice = processFootnotes('一[^1] 二[^1]\n\n[^1]: 内容');
check(
    '同一脚注多次引用均指向同一编号',
    (twice.match(/href="#fn-1" id="fnref-1">\[1\]<\/a>/g) || []).length === 2,
    twice
);
check('多次引用只生成一个脚注条目', (twice.match(/class="footnote"/g) || []).length === 1, twice);

/* ---- 重复定义：保留第一条 ---- */

const dup = processFootnotes('r[^1]\n\n[^1]: 第一条\n[^1]: 第二条');
check(
    '重复定义只保留第一条',
    dup.indexOf('第一条') !== -1 && dup.indexOf('第二条') === -1,
    dup
);

/* ---- 定义内容两端空白被 trim ---- */

const trimmed = processFootnotes('r[^1]\n\n[^1]:    带空格的脚注    ');
check(
    '定义内容两端空白被 trim',
    trimmed.indexOf('<sup>[1]</sup> 带空格的脚注 <a') !== -1,
    trimmed
);

/* ---- 特殊 id 归一为 slug ---- */

const slugId = processFootnotes('r[^a b]\n\n[^a b]: 内容');
check(
    '含空格的定义 id 归一为 slug（fn-a-b）',
    slugId.indexOf('href="#fn-a-b" id="fnref-a-b"') !== -1,
    slugId
);

/* ---- 多行定义：2 空格缩进续行并入脚注内容 ---- */

const multiline = processFootnotes('正文[^1]\n\n[^1]: first\n  second');
check(
    '多行定义：2 空格续行并入脚注内容（first\\nsecond）',
    multiline.indexOf('<p class="footnote" id="fn-1"><sup>[1]</sup> first\nsecond') !== -1,
    multiline
);
check(
    '多行定义：续行不再残留在正文',
    multiline.split('\n---\n')[0].indexOf('second') === -1,
    multiline
);

const indent4 = processFootnotes('正文[^1]\n\n[^1]: first\n    second');
check(
    '4 空格缩进续行并入并去掉公共缩进',
    indent4.indexOf('<sup>[1]</sup> first\nsecond') !== -1,
    indent4
);

const tabIndent = processFootnotes('正文[^1]\n\n[^1]: first\n\tsecond');
check(
    '制表符缩进续行并入并去掉制表符',
    tabIndent.indexOf('<sup>[1]</sup> first\nsecond') !== -1,
    tabIndent
);

const crlf = processFootnotes('正文[^1]\r\n\r\n[^1]: first\r\n  second\r\n');
check(
    'CRLF 换行的多行定义同样并入续行',
    crlf.indexOf('<sup>[1]</sup> first\nsecond') !== -1,
    crlf
);

const commonIndent = processFootnotes('正文[^1]\n\n[^1]: a\n  b\n    c');
check(
    '续行按公共缩进去除，保留续行之间的相对缩进',
    commonIndent.indexOf('<sup>[1]</sup> a\nb\n  c') !== -1,
    commonIndent
);

/* ---- 空行终止定义：只支持连续缩进续行（明确的降级边界） ---- */

const blankBreak = processFootnotes('正文[^1]\n\n[^1]: a\n\n  b');
check(
    '空行后的缩进行不续接（只支持连续缩进续行）',
    blankBreak.indexOf('<sup>[1]</sup> a ') !== -1 &&
        blankBreak.split('\n---\n')[0].indexOf('  b') !== -1,
    blankBreak
);

/* ---- 脚注内容内的嵌套引用：单遍解析 ---- */

const nested = processFootnotes('正文[^1]\n\n[^1]: 见 [^2]\n[^2]: 详情');
const fn1Html = nested.slice(
    nested.indexOf('<p class="footnote" id="fn-1">'),
    nested.indexOf('<p class="footnote" id="fn-2">')
);
check('嵌套引用：脚注内容里的 [^2] 变成 #fn-2 链接', fn1Html.indexOf('href="#fn-2"') !== -1, fn1Html);
check('嵌套引用：链接编号取目标脚注编号 [2]', fn1Html.indexOf('>[2]</a></sup>') !== -1, fn1Html);
check('嵌套引用只解析一遍（不展开脚注 2 的正文）', fn1Html.indexOf('详情') === -1, fn1Html);

/* ---- 自引用：保持字面量，不死循环、不嵌套自身 ---- */

const selfRef = processFootnotes('正文[^1]\n\n[^1]: 自引用 [^1]');
const selfFn = selfRef.slice(selfRef.indexOf('<p class="footnote" id="fn-1">'));
check('自引用：脚注内容里保持字面量 [^1]', selfFn.indexOf('[^1]') !== -1, selfFn);
check('自引用：不产生指向自身的嵌套链接', selfFn.indexOf('href="#fn-1"') === -1, selfFn);

/* ---- 定义内容里的未知 id 原样保留（与正文行为一致） ---- */

const unknownNested = processFootnotes('正文[^1]\n\n[^1]: 见 [^unknown]');
const unknownFn = unknownNested.slice(unknownNested.indexOf('<p class="footnote" id="fn-1">'));
check('定义内容里的未知 id 原样保留', unknownFn.indexOf('[^unknown]') !== -1, unknownFn);

/* ---- 围栏代码块保护仍生效：多行定义不被收集 ---- */

const fencedMulti = processFootnotes('```\n[^1]: 第一行\n  第二行\n```\n\n正文[^1]\n\n[^1]: 真定义');
check(
    '围栏代码块中的多行 [^1]: 定义原样保留',
    fencedMulti.indexOf('```\n[^1]: 第一行\n  第二行\n```') !== -1,
    fencedMulti
);
check(
    '围栏代码块中的多行定义不参与收集（脚注内容仍为真定义）',
    fencedMulti.indexOf('<p class="footnote" id="fn-1"><sup>[1]</sup> 真定义') !== -1,
    fencedMulti
);

/* ---- 空定义行（只有 [^id]: 标记）不算定义，按普通文本保留 ---- */

const emptyDef = processFootnotes('正文[^1]\n\n[^1]:');
check('只有标记没有内容的 [^id]: 不算定义，原样保留', emptyDef === '正文[^1]\n\n[^1]:', emptyDef);

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);
