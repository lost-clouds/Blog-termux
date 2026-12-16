/**
 * @module utils.test
 * @description 通用工具（js/utils.js）的单元测试：HTML 转义、slug 归一化、
 *              URL 白名单校验，以及 index.json / nginx autoindex 双源加载器
 *              （用注入的 globalThis.fetch 与 globalThis.DOMParser 桩驱动多条路径；
 *              autoindex 桩忠实模拟真实 nginx「所有 <a> 同处一个 <pre>」的形状，
 *              另保留行级/表格布局桩用于验证 parentElement.textContent 回退分支）。
 *              运行：node js/utils.test.mjs
 */

('use strict');

// getSafeUrl 用 window.location.origin 解析绝对 URL，Node 环境先注入最小桩。
globalThis.window = { location: { origin: 'https://example.com' } };

const { Utils } = await import('./utils.js');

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

/* ---- escapeHtml ---- */

check('escapeHtml: & 转义', Utils.escapeHtml('a&b') === 'a&amp;b', Utils.escapeHtml('a&b'));
check('escapeHtml: < 转义', Utils.escapeHtml('<a>') === '&lt;a&gt;', Utils.escapeHtml('<a>'));
check('escapeHtml: > 转义', Utils.escapeHtml('1 > 0') === '1 &gt; 0', Utils.escapeHtml('1 > 0'));
check(
    'escapeHtml: " 转义',
    Utils.escapeHtml('say "hi"') === 'say &quot;hi&quot;',
    Utils.escapeHtml('say "hi"')
);
check(
    'escapeHtml: 四种字符混合转义',
    Utils.escapeHtml('<a href="x">&</a>') === '&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;',
    Utils.escapeHtml('<a href="x">&</a>')
);

/* ---- slugify ---- */

check('slugify: 中文保留', Utils.slugify('中文 标题') === '中文-标题', Utils.slugify('中文 标题'));
check('slugify: 空格与标点折叠为 -', Utils.slugify('Hello, World!') === 'hello-world', Utils.slugify('Hello, World!'));
check('slugify: 连续分隔符折叠', Utils.slugify('a   b---c') === 'a-b-c', Utils.slugify('a   b---c'));
check('slugify: 大小写归一为小写', Utils.slugify('ABC') === 'abc', Utils.slugify('ABC'));
check('slugify: 空串走默认 fallback', Utils.slugify('') === 'section', Utils.slugify(''));
check('slugify: 纯标点走自定义 fallback', Utils.slugify('!!!', 'note') === 'note', Utils.slugify('!!!', 'note'));

/* ---- getSafeUrl ---- */

const SAFE_CASES = [
    ['https 通过', 'https://example.com/a'],
    ['http 通过', 'http://example.com/a'],
    ['mailto 通过', 'mailto:a@b.c'],
    ['锚点 #x 通过', '#x'],
    ['站内绝对路径 /a/b 通过', '/a/b'],
    ['相对路径 ./a 通过', './a'],
    ['上级相对路径 ../a 通过', '../a'],
];
for (let i = 0; i < SAFE_CASES.length; i++) {
    const label = SAFE_CASES[i][0];
    const url = SAFE_CASES[i][1];
    check('getSafeUrl: ' + label, Utils.getSafeUrl(url) === url, Utils.getSafeUrl(url));
}

const UNSAFE_CASES = [
    ['javascript: 拒绝', 'javascript:alert(1)'],
    ['协议相对外链 //evil.com 拒绝', '//evil.com'],
    ['反斜杠绕过 /\\evil.com 拒绝', '/\\evil.com'],
    ['控制字符拒绝', '/a\u0000b'],
    ['空串拒绝', ''],
    ['裸相对路径 a 拒绝', 'a'],
    ['vbscript: 拒绝', 'vbscript:msgbox(1)'],
];
for (let i = 0; i < UNSAFE_CASES.length; i++) {
    const label = UNSAFE_CASES[i][0];
    const url = UNSAFE_CASES[i][1];
    check('getSafeUrl: ' + label, Utils.getSafeUrl(url) === '', Utils.getSafeUrl(url));
}

/* ---- fetchIndexOrAutoindex 的 fetch / DOMParser 桩 ---- */

/**
 * 构造文本节点桩（nodeType 3）。
 * @param {string} text - 文本内容
 * @returns {Object} 文本节点
 */
function makeTextNode(text) {
    return { nodeType: 3, nodeValue: text, nextSibling: null };
}

/**
 * 构造元素节点桩（nodeType 1），用于 <a>、<br> 与 <span>/<i> 等内联元素。
 * @param {string} tagName - 标签名
 * @param {string} textContent - 元素文本
 * @returns {Object} 元素节点
 */
function makeElementNode(tagName, textContent) {
    return {
        nodeType: 1,
        tagName: tagName.toUpperCase(),
        textContent: textContent || '',
        nextSibling: null,
    };
}

/**
 * 把一组节点串成 nextSibling 链，返回链头。
 * @param {Array<Object>} nodes - 节点数组
 * @returns {Object|null} 链头节点
 */
function chainNodes(nodes) {
    for (let i = 0; i < nodes.length - 1; i++) nodes[i].nextSibling = nodes[i + 1];
    return nodes.length ? nodes[0] : null;
}

/**
 * 把「<a> 之后的原始 HTML」解析成兄弟节点链：<br> 成元素节点；
 * <span>/<i> 等内联元素成带 textContent 的元素节点；其余成文本节点
 * （nodeType 3，保留原始空白，与浏览器解析一致）。
 * @param {string} raw - 原始 HTML 片段
 * @returns {Object|null} 链头节点
 */
function buildTailNodes(raw) {
    const nodes = [];
    const chunks = String(raw).split(/(<br\s*\/?>)/i);
    for (let c = 0; c < chunks.length; c++) {
        const chunk = chunks[c];
        if (/^<br/i.test(chunk)) {
            nodes.push(makeElementNode('br', ''));
            continue;
        }
        const inlineRe = /<([a-z][a-z0-9]*)\b[^>]*>([\s\S]*?)<\/\1>/gi;
        let last = 0;
        let m;
        while ((m = inlineRe.exec(chunk))) {
            if (m.index > last) nodes.push(makeTextNode(chunk.slice(last, m.index)));
            nodes.push(makeElementNode(m[1], m[2].replace(/<[^>]*>/g, '')));
            last = inlineRe.lastIndex;
        }
        if (last < chunk.length) nodes.push(makeTextNode(chunk.slice(last)));
    }
    return chainNodes(nodes);
}

/**
 * 真实 nginx autoindex 形状的 DOM 桩：所有 <a> 同处一个 <pre>，每个 <a> 之后
 * 紧跟本行的尾随文本节点（日期与大小），下一个 <a> 才开始新行。
 * 因此每个 link 的 parentElement 都是同一个 <pre>（其 textContent 是整段列表
 * 文本），行归属只能靠 nextSibling 链判断——这正是 _parseAutoindex 里
 * _collectTrailingText 的依据；直接取 parentElement.textContent 会让每条记录
 * 都拿到首行的日期/大小（即已修复的存量缺陷）。
 *
 * 只覆盖 _parseAutoindex 用到的 API：querySelectorAll('a')、getAttribute('href')、
 * parentElement，以及 nextSibling/nodeType/nodeValue/textContent。
 * @param {string} html - autoindex HTML
 * @returns {{querySelectorAll: Function}} 文档桩
 */
function makeAutoindexDoc(html) {
    const preMatch = /<pre>([\s\S]*)<\/pre>/i.exec(html);
    const inner = preMatch ? preMatch[1] : html;
    const pre = makeElementNode('pre', inner.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
    const matches = [];
    const re = /<a\s+[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(inner))) {
        matches.push({
            href: m[1],
            label: m[2].replace(/<[^>]*>/g, ''),
            start: m.index,
            end: re.lastIndex,
        });
    }
    const links = [];
    for (let i = 0; i < matches.length; i++) {
        const cur = matches[i];
        const nextStart = i + 1 < matches.length ? matches[i + 1].start : inner.length;
        links.push({
            nodeType: 1,
            tagName: 'A',
            textContent: cur.label,
            parentElement: pre,
            nextSibling: buildTailNodes(inner.slice(cur.end, nextStart)),
            getAttribute: function (name) {
                return name === 'href' ? cur.href : null;
            },
        });
    }
    // 本行链尾接到下一个 <a>：遍历时遇到元素节点即停，故 <a> 本身就是行界
    for (let i = 0; i < links.length; i++) {
        let tail = links[i].nextSibling;
        if (!tail) continue;
        while (tail.nextSibling) tail = tail.nextSibling;
        tail.nextSibling = i + 1 < links.length ? links[i + 1] : null;
    }
    return {
        querySelectorAll: function (sel) {
            return sel === 'a' ? links : [];
        },
    };
}

/**
 * 行级/表格布局的 autoindex DOM 桩（Apache 等）：每行一个父元素，
 * 父元素的 textContent 就是整行文本，_parseAutoindex 走
 * parentElement.textContent 回退分支；此类链接没有 nextSibling。
 * @param {string} html - autoindex HTML
 * @returns {{querySelectorAll: Function}} 文档桩
 */
function makeLineLayoutDoc(html) {
    const links = [];
    const lines = html.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const rowText = line.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        const re = /<a href="([^"]*)">([^<]*)<\/a>/g;
        let m;
        while ((m = re.exec(line))) {
            const href = m[1];
            links.push({
                nodeType: 1,
                tagName: 'A',
                parentElement: makeElementNode('tr', rowText),
                nextSibling: null,
                getAttribute: function (name) {
                    return name === 'href' ? href : null;
                },
            });
        }
    }
    return {
        querySelectorAll: function (sel) {
            return sel === 'a' ? links : [];
        },
    };
}

/**
 * 安装 fetch 桩：按 URL 返回预设响应，并记录调用顺序。
 * @param {Object} routes - URL → 响应对象或响应工厂
 * @param {Array<string>} calls - 调用记录数组
 * @returns {void}
 */
function installFetch(routes, calls) {
    globalThis.fetch = async function (url) {
        calls.push(url);
        const route = routes[url];
        if (!route) throw new Error('unexpected fetch: ' + url);
        return typeof route === 'function' ? route() : route;
    };
}

/**
 * 安装 DOMParser 桩。
 * @param {Function} [factory] - HTML → 文档桩的构造函数；默认真实 nginx 形状
 * @returns {void}
 */
function installDomParser(factory) {
    const build = factory || makeAutoindexDoc;
    globalThis.DOMParser = class {
        /**
         * @param {string} html - HTML 文本
         * @returns {Object} 文档桩
         */
        parseFromString(html) {
            return build(html);
        }
    };
}

/* 路径 1：index.json 200，size 为数字被格式化，mapper 被调用 */
{
    const calls = [];
    installFetch(
        {
            '/api/md/index.json': {
                ok: true,
                status: 200,
                json: async function () {
                    return [
                        { name: 'a.md', size: 1536 },
                        { name: 'b.md', size: '?' },
                    ];
                },
            },
        },
        calls
    );
    installDomParser();
    const mapped = [];
    const items = await Utils.fetchIndexOrAutoindex(
        '/api/md/index.json',
        '/api/md/',
        /\.(md|markdown)$/i,
        function (item) {
            mapped.push(item.name);
            item.type = 'markdown';
        }
    );
    check('index.json: 只请求 index.json（命中即不降级）', calls.length === 1 && calls[0] === '/api/md/index.json');
    check('index.json: size 数字格式化为 "1.5 KB"', items[0].size === '1.5 KB', items[0].size);
    check('index.json: size 为 ? 时保持 ?', items[1].size === '?', items[1].size);
    check('index.json: itemMapper 被调用', mapped.length === 2 && mapped[0] === 'a.md');
    check('index.json: mapper 写入的字段保留', items[0].type === 'markdown' && items[1].type === 'markdown');
}

/* 路径 2：index.json 404 → 降级解析 autoindex，且 mapper 同样被应用 */
{
    const AUTOINDEX_HTML = [
        '<html><body><pre>',
        '<a href="../">../</a>',
        '<a href="/">/</a>',
        '<a href="post.md">post.md</a>   12-Nov-2026 09:23   1.5K',
        '<a href="draft%20one.md">draft one.md</a>   2026-11-12 09:23   2.0M',
        '<a href="image.png">image.png</a>   12-Nov-2026 09:23   3K',
        '</pre></body></html>',
    ].join('\n');
    const calls = [];
    installFetch(
        {
            '/api/md/index.json': { ok: false, status: 404 },
            '/api/md/': {
                ok: true,
                status: 200,
                text: async function () {
                    return AUTOINDEX_HTML;
                },
            },
        },
        calls
    );
    installDomParser();
    const items = await Utils.fetchIndexOrAutoindex(
        '/api/md/index.json',
        '/api/md/',
        /\.(md|markdown)$/i,
        function (item) {
            item.type = 'markdown';
        }
    );
    const names = items.map(function (it) {
        return it.name;
    });
    check('autoindex: index.json 失败后请求目录 URL', calls.length === 2 && calls[1] === '/api/md/');
    check('autoindex: 扩展名过滤生效（png 被排除）', names.indexOf('image.png') === -1, JSON.stringify(names));
    check('autoindex: 跳过 ../ 链接', names.indexOf('../') === -1, JSON.stringify(names));
    check('autoindex: 跳过 / 链接', names.indexOf('/') === -1, JSON.stringify(names));
    check('autoindex: href 被 decodeURIComponent', names.indexOf('draft one.md') !== -1, JSON.stringify(names));
    check('autoindex: 英文月份日期 "12-Nov-2026 09:23" 被解析', items[0].modified === '12-Nov-2026 09:23', items[0].modified);
    check('autoindex: ISO 日期 "2026-11-12 09:23" 被解析', items[1].modified === '2026-11-12 09:23', items[1].modified);
    check('autoindex: size "1.5K" 被解析为 "1.5 K"', items[0].size === '1.5 K', items[0].size);
    check('autoindex: size "2.0M" 被解析为 "2.0 M"', items[1].size === '2.0 M', items[1].size);
    check('autoindex: 降级分支同样应用 itemMapper（历史 bug 点）', items[0].type === 'markdown' && items[1].type === 'markdown');
}

/* 路径 2b：真实 nginx 形状（所有 <a> 同处一个 <pre>）→ 每行拿到自己的日期/大小 */
{
    const NGINX_HTML = [
        '<html>',
        '<head><title>Index of /Markdown</title></head>',
        '<body>',
        '<h1>Index of /Markdown</h1><hr><pre><a href="../">../</a>                     01-Jan-2020 00:00                   -',
        '<a href="post.md">post.md</a>                     12-Nov-2026 09:23   1536',
        '<a href="draft%20one.md">draft one.md</a>            2026-11-12 09:23   2.0M',
        '<a href="old.md">old.md</a>                     05-Mar-2025 18:07   1.5K',
        '<a href="image.png">image.png</a>                12-Nov-2026 09:23   3K',
        '</pre><hr></body>',
        '</html>',
    ].join('\n');

    // 桩自检：确认桩复现的是真实 nginx 形状（否则下面的用例证明不了任何事）
    const stubDoc = makeAutoindexDoc(NGINX_HTML);
    const stubLinks = stubDoc.querySelectorAll('a');
    const stubPre = stubLinks[0].parentElement;
    check(
        'nginx 桩: 所有 <a> 共享同一个 <pre> 父元素',
        stubLinks.length > 0 &&
            stubLinks.every(function (l) {
                return l.parentElement === stubPre && stubPre.tagName === 'PRE';
            })
    );
    check(
        'nginx 桩: <pre>.textContent 覆盖整段列表（旧实现必然串行取值）',
        stubPre.textContent.indexOf('01-Jan-2020') !== -1 &&
            stubPre.textContent.indexOf('05-Mar-2025') !== -1,
        stubPre.textContent
    );
    check(
        'nginx 桩: 每个 <a> 的 nextSibling 是本行尾随文本节点',
        stubLinks[1].nextSibling !== null && stubLinks[1].nextSibling.nodeType === 3
    );

    const calls = [];
    installFetch(
        {
            '/api/md/index.json': { ok: false, status: 404 },
            '/api/md/': {
                ok: true,
                status: 200,
                text: async function () {
                    return NGINX_HTML;
                },
            },
        },
        calls
    );
    installDomParser();
    const items = await Utils.fetchIndexOrAutoindex(
        '/api/md/index.json',
        '/api/md/',
        /\.(md|markdown)$/i
    );
    const names = items.map(function (it) {
        return it.name;
    });
    const modifieds = items.map(function (it) {
        return it.modified;
    });
    check(
        'nginx 形状: 只保留 3 个 md（跳过 ../、过滤 png）',
        names.join(',') === 'post.md,draft one.md,old.md',
        JSON.stringify(names)
    );
    check(
        'nginx 形状: post.md 拿到自己的日期（不是 ../ 行的 01-Jan-2020）',
        items[0].modified === '12-Nov-2026 09:23',
        items[0].modified
    );
    check(
        'nginx 形状: post.md 的纯字节数 1536 解析为 "1536 bytes"',
        items[0].size === '1536 bytes',
        items[0].size
    );
    check(
        'nginx 形状: draft one.md 的 ISO 日期 "2026-11-12 09:23"',
        items[1].modified === '2026-11-12 09:23',
        items[1].modified
    );
    check('nginx 形状: draft one.md 的 size "2.0M"', items[1].size === '2.0 M', items[1].size);
    check(
        'nginx 形状: old.md 的英文月份日期 "05-Mar-2025 18:07"',
        items[2].modified === '05-Mar-2025 18:07',
        items[2].modified
    );
    check('nginx 形状: old.md 的 size "1.5K"', items[2].size === '1.5 K', items[2].size);
    check(
        'nginx 形状: 三条记录日期互不相同（不再恒为首条）',
        new Set(modifieds).size === 3,
        JSON.stringify(modifieds)
    );
}

/* 路径 2c：<br> 分行 + <span> 包裹日期/大小（沿 nextSibling 收集内联元素文本） */
{
    const HTML = [
        '<html><body><pre><a href="a.md">a.md</a>   <span>07-Apr-2024 10:11</span>   <span>12 bytes</span><br>',
        '<a href="b.md">b.md</a>   08-Apr-2024 11:22   4.0G',
        '</pre></body></html>',
    ].join('\n');
    const calls = [];
    installFetch(
        {
            '/api/md/index.json': { ok: false, status: 404 },
            '/api/md/': {
                ok: true,
                status: 200,
                text: async function () {
                    return HTML;
                },
            },
        },
        calls
    );
    installDomParser();
    const items = await Utils.fetchIndexOrAutoindex('/api/md/index.json', '/api/md/', /\.md$/i);
    check(
        'nginx 形状: <span> 包裹的日期被收集（a.md）',
        items.length === 2 && items[0].modified === '07-Apr-2024 10:11',
        items[0] && items[0].modified
    );
    check('nginx 形状: size "12 bytes" 被解析（a.md）', items[0].size === '12 bytes', items[0].size);
    check(
        'nginx 形状: <br> 之后的 b.md 仍拿到自己的日期/大小',
        items[1].modified === '08-Apr-2024 11:22' && items[1].size === '4.0 G',
        items[1].modified + ' / ' + items[1].size
    );
}

/* 路径 2d：行级/表格布局（每行一个父元素）→ 回退 parentElement.textContent */
{
    const TABLE_HTML = [
        '<html><body><table>',
        '<tr><td><a href="../">../</a></td><td>01-Jan-2020 00:00</td><td>-</td></tr>',
        '<tr><td><a href="post.md">post.md</a></td><td>12-Nov-2026 09:23</td><td>1.5K</td></tr>',
        '<tr><td><a href="draft%20one.md">draft one.md</a></td><td>2026-11-12 09:23</td><td>2.0M</td></tr>',
        '<tr><td><a href="image.png">image.png</a></td><td>12-Nov-2026 09:23</td><td>3K</td></tr>',
        '</table></body></html>',
    ].join('\n');
    const calls = [];
    installFetch(
        {
            '/api/md/index.json': { ok: false, status: 404 },
            '/api/md/': {
                ok: true,
                status: 200,
                text: async function () {
                    return TABLE_HTML;
                },
            },
        },
        calls
    );
    installDomParser(makeLineLayoutDoc);
    const items = await Utils.fetchIndexOrAutoindex(
        '/api/md/index.json',
        '/api/md/',
        /\.(md|markdown)$/i
    );
    const names = items.map(function (it) {
        return it.name;
    });
    check(
        '行级布局: 回退分支同样跳过 ../、过滤 png',
        names.join(',') === 'post.md,draft one.md',
        JSON.stringify(names)
    );
    check(
        '行级布局: post.md 走 parentElement.textContent 得到日期/大小',
        items[0].modified === '12-Nov-2026 09:23' && items[0].size === '1.5 K',
        items[0].modified + ' / ' + items[0].size
    );
    check(
        '行级布局: draft one.md 的 ISO 日期与 2.0M',
        items[1].modified === '2026-11-12 09:23' && items[1].size === '2.0 M',
        items[1].modified + ' / ' + items[1].size
    );
}

/* 路径 3：两个来源都失败 → 抛 HTTP 404 */
{
    const calls = [];
    installFetch(
        {
            '/api/md/index.json': { ok: false, status: 404 },
            '/api/md/': { ok: false, status: 404 },
        },
        calls
    );
    installDomParser();
    let err = null;
    try {
        await Utils.fetchIndexOrAutoindex('/api/md/index.json', '/api/md/', /\.md$/i);
    } catch (e) {
        err = e;
    }
    check('both fail: 抛 Error("HTTP 404")', err !== null && err.message === 'HTTP 404', err && err.message);
}

/* 附加：index.json 抛异常（网络错误）时同样降级 */
{
    const calls = [];
    installFetch(
        {
            '/api/md/index.json': function () {
                throw new Error('network down');
            },
            '/api/md/': {
                ok: true,
                status: 200,
                text: async function () {
                    return '<pre>\n<a href="only.md">only.md</a>   12-Nov-2026 09:23   1.5K\n</pre>';
                },
            },
        },
        calls
    );
    installDomParser();
    const items = await Utils.fetchIndexOrAutoindex('/api/md/index.json', '/api/md/', /\.md$/i);
    check('index.json 网络异常时降级 autoindex', items.length === 1 && items[0].name === 'only.md');
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);
