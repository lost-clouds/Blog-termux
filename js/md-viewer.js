import { Utils } from './utils.js';
import { Lightbox } from './lightbox.js';
import { sanitizeHtml } from './sanitizer.js';
import { processFootnotes } from './footnotes.js';
import { prepareMermaidBlocks, ensureMermaid, renderMermaid } from './mermaid-renderer.js';
import { ensureKatex } from './katex-loader.js';
import { API } from './constants.js';

/**
 * @module md-viewer
 * @description Markdown 渲染引擎：解析 → 安全 HTML → 锚点/ToC/KaTeX/TikZ/图片灯箱
 * @requires module:utils
 * @requires module:sanitizer
 * @requires module:footnotes
 * @requires module:constants
 * @requires module:lightbox
 * @requires module:tikz-renderer
 *
 * 使用：import { MarkdownRenderer } from './md-viewer.js'
 */

('use strict');

// TikZ 引擎（16 个模块、约 3 千行）只在文章真的含 ```tikz 块时才加载：
// 博客首页/普通文章不再为它付出解析成本（插件化后"按需加载"的延续）。
let _tikzModule = null;
const _tocBound = new WeakSet();
const _imageBound = new WeakSet();

/**
 * 提取 markdown 中的 $$ 数学块（暂时替换，防止被其他渲染破坏）。
 * 围栏代码块（```...``` 与 ~~~...~~~）、行内代码 `...` 与缩进代码块（4 空格 / 制表符）
 * 整体先替换为哨兵，数学提取后原样还原，避免代码示例里的 $$ 被误提取成占位符
 * （marked 会转义它，导致代码块显示占位字样）。
 * @param {string} text
 * @returns {{blocks: Array, text: string, hasInlineMath: boolean}} 其中 hasInlineMath
 *          在"数学已替换、代码仍是哨兵"的中间态计算：代码里的 $x$ 不会被当成行内公式，
 *          供 _render 决定是否加载 KaTeX。
 */
function _extractMathBlocks(text) {
    const blocks = [];
    // 围栏代码块哨兵：以不会出现在普通文本中的 token 标记
    const fenced = [];

    /**
     * 处理实际内容（递归处理嵌套代码块）。
     * @param {string} content
     * @returns {string}
     */
    function processContent(content) {
        // 数学块在 marked 解析前已被哨兵替换，不会再经过 Markdown 的 `\\` 转义，
        // 因此这里不能把 `\\` 再加倍——否则矩阵/aligned 的换行会变成两个换行。
        return content
            .replace(/\\begin\{split\}/g, '\\begin{aligned}')
            .replace(/\\end\{split\}/g, '\\end{aligned}');
    }

    // Phase 0: 提取围栏代码块 → 哨兵
    // 随机哨兵片段避免与文章原文中的固定 token 撞见导致还原错乱（audit B10）
    const codeSeg = Math.random().toString(36).slice(2, 12);
    const SENTINEL = (i) => '㊤CODE' + codeSeg + i + codeSeg + 'CODE㊤';
    const CODE_RE = new RegExp('㊤CODE' + codeSeg + '(\\d+)' + codeSeg + 'CODE㊤', 'g');
    // ``` 与 ~~~ 用同一条正则、靠反向引用要求开闭围栏字符相同：
    // 若分成两次 replace，嵌套写法（如 ~~~ 里含 ```）会先生成内层哨兵，
    // 外层再把它当普通文本吞掉，导致还原后残留字面哨兵。
    let protectedText = text.replace(/(`{3,}|~{3,})[\s\S]*?\1/g, function (match) {
        const idx = fenced.length;
        fenced.push(match);
        return SENTINEL(idx);
    });
    // 行内代码 `...` 同理保护，避免 $$ 出现在行内代码中被误提取
    protectedText = protectedText.replace(/`[^`\n]*`/g, function (match) {
        const idx = fenced.length;
        fenced.push(match);
        return SENTINEL(idx);
    });
    // 缩进代码块（每行以 4 个空格或 1 个制表符开头）同理保护。
    // 前提：块前必须是空行或文本开头——这是常见 Markdown 实现的分界。
    // 列表项续行（如 "- item\n    $$x$$"）前面没有空行，属于列表内容而不是代码块，
    // 若放宽匹配会把真实公式误保护掉，所以这里坚持"前面是空行"这一前提。
    // 块在遇到第一个非缩进行（含空行）时结束，整块（含末尾换行）存入 fenced 原样还原。
    // 行尾兼容 \r\n：缩进块内容逐字保存，还原后与原文一致。
    protectedText = protectedText.replace(
        /(^|\r?\n[ \t]*\r?\n)((?:(?: {4}|\t)[^\n]*(?:\r?\n|$))+)/g,
        function (match, lead, block) {
            const idx = fenced.length;
            fenced.push(block);
            return lead + SENTINEL(idx);
        }
    );

    // Phase 1: $$...$$
    let result = protectedText.replace(/\$\$([\s\S]*?)\$\$/g, function (match, content) {
        const idx = blocks.length;
        blocks.push('$$' + processContent(content) + '$$');
        return '<span class="math-' + idx + '"></span>';
    });

    // Phase 2: \[...\]
    result = result.replace(/\\\[([\s\S]*?)\\\]/g, function (match, content) {
        const idx = blocks.length;
        blocks.push('\\[' + processContent(content) + '\\]');
        return '<span class="math-' + idx + '"></span>';
    });

    // Phase 3: \(...\)
    result = result.replace(/\\\(([\s\S]*?)\\\)/g, function (match, content) {
        const idx = blocks.length;
        blocks.push('\\(' + processContent(content) + '\\)');
        return '<span class="math-' + idx + '"></span>';
    });

    // Phase 3.5: 行内公式探测必须在还原代码之前做：
    // 此时代码仍是哨兵，代码示例里的 $x$ 不会误触发 KaTeX 加载（约 300KB）。
    const hasInlineMath = _hasInlineMath(result);

    // Phase 4: 还原围栏/行内/缩进代码。
    // 循环还原直到无哨兵：缩进代码块的内容可能包含先一步被保护的围栏/行内代码哨兵
    // （例如缩进块里写着 `$$x$$`），replace 不会重扫替换结果，单次还原会残留字面哨兵。
    // 哨兵索引严格递增、每项只可能包含更小索引，因此循环必然收敛。
    let previous;
    do {
        previous = result;
        result = result.replace(CODE_RE, function (match, i) {
            return fenced[parseInt(i, 10)];
        });
    } while (result !== previous);

    return { text: result, blocks: blocks, hasInlineMath: hasInlineMath };
}

/**
 * 将提取的数学块恢复到 DOM 中的 code/katex 元素。
 * @param {HTMLElement} container
 * @param {Array} blocks
 */
function _restoreMathBlocks(container, blocks) {
    if (!blocks.length) return;
    container.querySelectorAll('span[class^="math-"]').forEach(function (span) {
        const m = span.className.match(/^math-(\d+)$/);
        if (m) {
            const idx = parseInt(m[1], 10);
            if (blocks[idx] !== undefined) {
                span.parentNode.replaceChild(document.createTextNode(blocks[idx]), span);
            }
        }
    });
}

/**
 * 生成不重复的 slug（追加编号）。
 * @param {string} base
 * @param {Set<string>} used
 * @returns {string}
 */
function _uniqueSlug(base, used) {
    let slug = base;
    let i = 2;
    while (used.has(slug)) {
        slug = base + '-' + i;
        i++;
    }
    used.add(slug);
    return slug;
}

/**
 * 获取 heading 元素的纯文本。
 * @param {HTMLElement} heading
 * @returns {string}
 */
function _getHeadingText(heading) {
    const clone = heading.cloneNode(true);
    clone.querySelectorAll('.anchor').forEach(function (anchor) {
        anchor.remove();
    });
    return (clone.textContent || '').trim();
}

/**
 * 从 src 中提取常规图片 URL。
 * 查询串/哈希（`?...`、`#...`）原样保留、不做编码：它们是资源版本/片段标识，
 * 一旦被 encodeURIComponent 编码（`?x=1` → `%3Fx%3D1`），带版本参数的图片就会 404。
 * 只对路径段编码。
 * @param {string} src
 * @returns {string|boolean}
 */
function _getImageUrl(src) {
    if (!src || /^(https?:|\/\/|data:|\/api\/)/i.test(src)) return src;

    // 先在第一个 ? 或 # 处切出后缀（原样保留），只处理它前面的路径部分
    const suffixAt = src.search(/[?#]/);
    const pathPart = suffixAt === -1 ? src : src.slice(0, suffixAt);
    const suffix = suffixAt === -1 ? '' : src.slice(suffixAt);

    const cleanPath = pathPart.replace(/^\.\/|^\/?Image\//i, '');
    const segments = cleanPath.split('/').filter(Boolean);
    if (!segments.length || segments.indexOf('..') !== -1) return src;

    const filename = segments[segments.length - 1];
    if (!/\.(png|jpg|jpeg|gif|svg|webp|bmp|ico)$/i.test(filename)) return src;

    return (
        API.IMAGES_LIST +
        segments
            .map(function (segment) {
                return encodeURIComponent(segment);
            })
            .join('/') +
        suffix
    );
}

/**
 * 修复容器内图片路径（加上前缀等）。
 * @param {HTMLElement} container
 */
function _fixImagePaths(container) {
    if (!container) return;
    container.querySelectorAll('img').forEach(function (img) {
        const src = img.getAttribute('src') || '';
        const fixed = _getImageUrl(src);
        if (fixed && fixed !== src) img.setAttribute('src', fixed);
    });
}

/**
 * 给 heading 元素注入锚点链接。
 * @param {HTMLElement} container
 */
function _injectAnchors(container) {
    if (!container) return;
    const used = new Set();
    container.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach(function (heading) {
        const text = _getHeadingText(heading);
        heading.id = _uniqueSlug(Utils.slugify(text, 'section'), used);

        if (!heading.querySelector('.anchor')) {
            const anchor = document.createElement('a');
            anchor.href = '#' + heading.id;
            anchor.className = 'anchor';
            anchor.setAttribute('aria-label', '链接到 ' + text);
            anchor.textContent = '#';
            heading.style.position = 'relative';
            heading.insertBefore(anchor, heading.firstChild);
        }
    });
}

/**
 * 探测是否存在行内公式 $...$（单美元符分隔）。
 * 排除 $$ 块级（已由 _extractMathBlocks 提取）、被 \ 转义的 \$、
 * 以及代码围栏/行内代码内的内容（提取阶段已被哨兵替换，不再含 $）。
 * @param {string} text
 * @returns {boolean}
 */
function _hasInlineMath(text) {
    // 行内公式：非 $$ 分隔，内容不含换行与 $，两侧不是 $（避免把 $$ 的边当行内）。
    // 额外要求内容"像公式"：含数学符号/命令/数字/括号，或首尾不是空格——
    // 否则 "costs $5 and $10" 这类货币文本会被误判，KaTeX 会把 "5 and " 当公式吞掉。
    // 不做长度上限，超长 $...$ 也应触发 KaTeX（audit B9）
    const re = /(^|[^$\\])\$([^$\n]+)\$([^$]|$)/g;
    let m;
    while ((m = re.exec(text))) {
        const body = m[2];
        // 货币区间（如 "costs $5-$10" 里被 $ 夹出的 "5-"、"10–"）：
        // 形如「数字 + 可选小数点 + 可选空白 + 连字符 + 可选空白」且以连字符收尾，
        // 是价格区间的悬空连字符，不是公式；先排除，避免 "-" 被当作数学符号。
        if (/^\d+(?:\.\d+)?\s*[-–—]\s*$/.test(body)) continue;
        // 判定为公式：无空格（如 x、\\alpha）或含数学符号（+ - * / ^ _ = { } < >）。
        // "5 and " 有空格且无符号 → 视为货币文本，不算公式。
        if (!/\s/.test(body) || /[\\^_{}=<>+\-*/]/.test(body)) return true;
    }
    return false;
}

/**
 * 渲染容器内的 katex 公式。
 * @param {HTMLElement} container
 */
function _renderKatex(container) {
    if (typeof renderMathInElement !== 'function') return;

    renderMathInElement(container, {
        delimiters: [
            { left: '$$', right: '$$', display: true },
            { left: '$', right: '$', display: false },
            { left: '\\[', right: '\\]', display: true },
            { left: '\\(', right: '\\)', display: false },
        ],
        throwOnError: false,
        strict: false,
        trust: false,
    });
}

/**
 * 绑定 Markdown 图片点击事件（灯箱）。
 * @param {HTMLElement} container
 */
function _bindMarkdownImages(container) {
    if (!container || _imageBound.has(container)) return;
    _imageBound.add(container);

    container.addEventListener('click', function (e) {
        const img = e.target.closest('img');
        if (!img || !container.contains(img)) return;

        const src = img.getAttribute('src');
        if (!src) return;
        Lightbox.open(src, img.getAttribute('alt') || '');
    });
}

/**
 * 从已渲染的 DOM 生成目录 HTML。
 * @param {HTMLElement} container - 已渲染的 Markdown 容器
 * @returns {string} 目录 HTML 字符串
 */
function _buildTocFromDom(container) {
    if (!container) return '<div class="toc-empty">无标题</div>';

    const headings = container.querySelectorAll('h1, h2, h3, h4, h5, h6');
    if (!headings.length) return '<div class="toc-empty">无标题</div>';

    let html = '<ul>';
    headings.forEach(function (heading) {
        const level = parseInt(heading.tagName[1], 10);
        const text = _getHeadingText(heading);
        const title = text.length > 40 ? text.slice(0, 37) + '...' : text;

        html += '<li class="toc-level-' + level + '">';
        html +=
            '<a href="#' +
            heading.id +
            '" data-toc-id="' +
            heading.id +
            '">' +
            Utils.escapeHtml(title) +
            '</a></li>';
    });
    html += '</ul>';
    return html;
}

/**
 * 滚动到指定标题（带偏移补偿）。
 * @param {string} target
 * @param {HTMLElement} [scrollEl]
 */
function _scrollToHeading(target, scrollEl) {
    if (!target) return;

    if (scrollEl) {
        const targetBox = target.getBoundingClientRect();
        const scrollBox = scrollEl.getBoundingClientRect();
        const top = targetBox.top - scrollBox.top + scrollEl.scrollTop - 12;
        scrollEl.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
        return;
    }

    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/**
 * 绑定目录点击滚动事件。
 * @param {HTMLElement} container - ToC 容器
 * @param {HTMLElement} scrollEl - 滚动容器元素
 * @param {HTMLElement} [closeCtrlEl] - 移动端关闭控制元素
 * @returns {void}
 */
function _bindTocLinks(container, scrollEl, closeCtrlEl) {
    if (!container || _tocBound.has(container)) return;
    _tocBound.add(container);

    container.addEventListener('click', function (e) {
        const link = e.target.closest('a[data-toc-id]');
        if (!link || !container.contains(link)) return;

        e.preventDefault();
        const id = link.getAttribute('data-toc-id');
        if (id) _scrollToHeading(document.getElementById(id), scrollEl);
        if (closeCtrlEl) closeCtrlEl.checked = false;
    });
}

/**
 * 按需加载 TikZ 引擎并把 `<pre><code class="language-tikz">` 转成占位 div。
 * 没有 tikz 块时直接返回 false，不触发 16 个模块的网络请求与解析。
 * 失败时只警告并返回 false：文章其余内容仍应正常渲染。
 *
 * @param {HTMLElement} container - 已 sanitize 的渲染容器
 * @returns {Promise<boolean>} 是否检测到并准备好 tikz 块
 */
async function _prepareTikz(container) {
    if (!container) return false;
    const blocks = container.querySelectorAll('pre code[class*="language-tikz"]');
    if (!blocks.length) return false;
    try {
        if (!_tikzModule) _tikzModule = await import('./tikz-renderer.js');
        _tikzModule.prepareTikzBlocks(container);
        return true;
    } catch (err) {
        console.warn('TikZ 模块加载失败:', err.message);
        return false;
    }
}

/**
 * 渲染 Markdown 原始文本到目标元素：解析 → sanitize → 锚点 → KaTeX → 图片绑定。
 * @param {string} rawMarkdown - Markdown 原始文本
 * @param {HTMLElement} target - 目标渲染容器
 * @returns {Promise<HTMLElement>}
 */
async function _render(rawMarkdown, target) {
    if (!target) throw new Error('目标元素缺失');
    if (typeof marked === 'undefined') {
        throw new Error('Markdown 解析组件 (marked) 未加载');
    }

    const processed = processFootnotes(rawMarkdown);
    // hasInlineMath 来自"数学已替换、代码仍是哨兵"的中间态：
    // 代码示例里的 $x$ 不会误触发 KaTeX 加载（约 300KB）
    const { text: protectedText, blocks: mathBlocks, hasInlineMath } = _extractMathBlocks(processed);
    const html = marked.parse(protectedText);

    target.innerHTML = sanitizeHtml(html);
    // 将 marked 生成的 <pre><code class="language-mermaid"> 转换为
    // <div class="mermaid">，供 mermaid.run() 渲染
    // 必须在 sanitize 之后、其他 DOM 操作之前执行
    const hasMermaid = prepareMermaidBlocks(target);

    // 将 <pre><code class="language-tikz"> 转换为 <div class="tikz">，
    // 供本地 TikZ → SVG 渲染器直接消费（与 Mermaid 同一步骤出场）
    const hasTikz = await _prepareTikz(target);

    _fixImagePaths(target);
    _injectAnchors(target);
    _bindMarkdownImages(target);

    _restoreMathBlocks(target, mathBlocks);

    // Mermaid 图表渲染（懒加载，检测到图表才加载库）
    if (hasMermaid) {
        try {
            await ensureMermaid();
            await renderMermaid(target);
        } catch (err) {
            console.warn('Mermaid 渲染失败:', err.message);
        }
    }

    // TikZ 图片渲染（本地解析 → SVG，无需外部库）
    if (hasTikz && _tikzModule) {
        _tikzModule.renderTikz(target);
    }

    // KaTeX 数学公式渲染（懒加载，检测到公式才加载库并渲染，避免无公式时全 DOM 扫描）
    // 门控条件：块级公式（mathBlocks）或行内 $...$ 公式。行内探测在提取阶段完成
    // （此时代码仍是哨兵），不能拿还原后的 protectedText 再探测，否则代码示例里的 $x$
    // 会让无公式文章也加载 KaTeX。
    if (mathBlocks.length > 0 || hasInlineMath) {
        const katexOk = await ensureKatex();
        if (!katexOk) console.warn('KaTeX 加载失败，公式降级为纯文本');
        _renderKatex(target);
    }

    return target;
}

const MarkdownRenderer = {
    render: _render,
    buildTocFromDom: _buildTocFromDom,
    bindTocLinks: _bindTocLinks,
};

/**
 * 具名导出供 Node 单测使用；渲染入口仍是 MarkdownRenderer。
 * 这三个函数都是纯字符串函数（不读写 DOM / 全局状态），导出别名只是让测试
 * 能直接验证渲染管线的数学提取、行内公式探测与图片路径解析，不改变任何运行时行为。
 */
export {
    MarkdownRenderer,
    _extractMathBlocks as extractMathBlocks,
    _hasInlineMath as hasInlineMath,
    _getImageUrl as resolveImageUrl,
};
