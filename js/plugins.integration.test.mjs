/**
 * @module plugins.integration.test
 * @description 插件装配契约测试：清单 ↔ 插件模块 ↔ 宿主 ↔ 挂载点 ↔ SW ↔ CSS 构建
 *              五方交叉校验。任何"加了插件忘登记/改了模板忘改 id"都会在这里失败。
 *              运行：node js/plugins.integration.test.mjs
 */

('use strict');

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLUGIN_MANIFEST } from './plugins/manifest.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
 * 读取仓库内文本文件。
 * @param {string} rel - 相对仓库根路径
 * @returns {string} 文件内容
 */
function read(rel) {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

const indexHtml = read('index.html');
const appJs = read('js/app.js');
const swJs = read('sw.js');
const buildSh = read('css/build.sh');

// 每个插件的模板必须包含的核心 DOM 标记：宿主只负责套 section，不生成业务标记。
const MARKERS = {
    dashboard: 'id="dashboardGrid"',
    nav: 'id="navGrid"',
    blog: 'id="blogSidebar"',
    gallery: 'id="galleryGrid"',
    models: 'id="modelsList"',
};

/* ---- 1. 清单自洽 ---- */

check('清单:非空且 id 唯一', PLUGIN_MANIFEST.length >= 5 && new Set(PLUGIN_MANIFEST.map((p) => p.id)).size === PLUGIN_MANIFEST.length);

/* ---- 2. 每个插件模块存在且默认导出契约完整 ---- */

for (const entry of PLUGIN_MANIFEST) {
    const file = path.join(ROOT, 'js/plugins', entry.file);
    check('模块存在:' + entry.id, fs.existsSync(file), file);
    if (!fs.existsSync(file)) continue;

    const mod = await import(file);
    const plugin = mod.default;
    check('默认导出:' + entry.id, !!plugin && typeof plugin === 'object');
    check('id 与清单一致:' + entry.id, plugin && plugin.id === entry.id, plugin && plugin.id);
    check('template() 可调用:' + entry.id, plugin && typeof plugin.template === 'function');

    let html = '';
    try {
        html = String(plugin.template());
    } catch (e) {
        html = '';
    }
    check('template 非空:' + entry.id, html.length > 20);
    check(
        'template 含核心标记:' + entry.id,
        html.indexOf(MARKERS[entry.id] || '__none__') !== -1,
        MARKERS[entry.id]
    );
    // 宿主创建 section 并写 id；模板里重复出现 id="sec-xxx" 会造成重复节点
    check('template 不写 section id:' + entry.id, html.indexOf('id="sec-') === -1);
}

/* ---- 3. 宿主与挂载点 ---- */

check('宿主:index.html 含 #tabBar', indexHtml.indexOf('id="tabBar"') !== -1);
check('宿主:index.html 含 #bottomNav', indexHtml.indexOf('id="bottomNav"') !== -1);
check('宿主:index.html 含 #pluginSections', indexHtml.indexOf('id="pluginSections"') !== -1);
check('宿主:index.html 不再硬编码标签按钮', indexHtml.indexOf('data-tab=') === -1);
check('宿主:index.html 不再硬编码业务区块', indexHtml.indexOf('id="sec-') === -1);

check('宿主:app.js 引入 plugin-host', appJs.indexOf('./core/plugin-host.js') !== -1);
check('宿主:app.js 引入清单', appJs.indexOf('./plugins/manifest.js') !== -1);
check('宿主:app.js 校验清单', appJs.indexOf('normalizeManifest(') !== -1);
check('宿主:app.js 解析初始 tab', appJs.indexOf('resolveInitialTab(') !== -1);
check('宿主:app.js 动态 import 插件模块', appJs.indexOf("import('./plugins/' + state.entry.file)") !== -1);
check('宿主:app.js 不静态依赖业务模块', appJs.indexOf("'./dashboard.js'") === -1 && appJs.indexOf("'./blog.js'") === -1);

/* ---- 4. SW 预缓存覆盖 ---- */

check('SW:宿主已列入 SHELL', swJs.indexOf("'/js/core/plugin-host.js'") !== -1);
for (const entry of PLUGIN_MANIFEST) {
    const swPath = "'/js/plugins/" + entry.file + "'";
    check('SW 已缓存:' + entry.id, swJs.indexOf(swPath) !== -1, swPath);
}

/* ---- 5. CSS 构建登记 ---- */

check('构建:包含 plugins.css', buildSh.indexOf('components/plugins.css') !== -1);

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);
