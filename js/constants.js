/**
 * @module constants
 * @description 全局路径常量（API + 静态资源）
 * @requires none
 *
 * 用法：import { API, LIBS } from './constants.js'
 */

'use strict';

const API = {
    DASHBOARD: '/api/dashboard',
    MARKDOWN_LIST: '/api/md/',
    MARKDOWN_FILE: '/Markdown/',
    HTML_FILE: '/Html/',
    IMAGES_LIST: '/api/images/',
    HTML_LIST: '/api/html/',
    IMAGE_INDEX: '/Image/index.json',
    MARKDOWN_INDEX: '/Markdown/index.json',
    HTML_INDEX: '/Html/index.json',
    CONFIG: '/config.json',
};

// 运行时按需加载的库：一律写站点根绝对路径（与 API 常量的 /api/...、/config.json、
// /sw.js 同一口径），并与 sw.js SHELL 的缓存键完全一致（如 '/lib/katex.min.js'）。
// 站点按根路径部署（nginx location /），因此不要写成相对路径 'lib/...'：
// 相对路径会按「当前文档 URL」解析，一旦页面从子路径访问就会把库解析到错误位置，
// 且与 SW 缓存键对不上，导致离线时重复回源。
// 均无 ?v= 查询串（SHELL 中的同名键也没有），构建时不需要回写版本号。
// 注：marked.min.js（index.html 全局 <script>）、katex.min.css、github-markdown.min.css（<link>）
// 均由 index.html 静态加载，不在此列。
const LIBS = {
    KATEX_JS: '/lib/katex.min.js',
    KATEX_AUTORENDER: '/lib/auto-render.min.js',
    MERMAID_JS: '/lib/mermaid.min.js',
};

export { API, LIBS };
