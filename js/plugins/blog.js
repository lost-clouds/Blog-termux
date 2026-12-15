/**
 * @module plugins/blog
 * @description 博客标签页插件：三栏阅读器模板 + 生命周期委托给 blog.js。
 *              模板内的 checkbox 必须保持为 .blog-layout 的前置兄弟节点，
 *              CSS 依赖 `#blog-menu-ctrl:checked ~ .blog-layout ...` 的兄弟选择器。
 * @requires module:blog
 */

('use strict');

import { Blog } from '../blog.js';

/**
 * 生成博客区块标记。
 *
 * @returns {string} 区块 HTML
 */
function template() {
    return [
        '<input type="checkbox" class="blog-toggle" id="blog-menu-ctrl">',
        '<input type="checkbox" class="blog-toggle" id="blog-toc-ctrl">',
        '<div class="blog-header-mobile">',
        '    <label for="blog-menu-ctrl" class="blog-header-btn" aria-label="菜单">☰</label>',
        '    <span class="blog-header-title" id="blogTitle">博客</span>',
        '    <label for="blog-toc-ctrl" class="blog-header-btn" aria-label="目录">📑</label>',
        '</div>',
        '<div class="blog-layout">',
        '    <aside class="blog-sidebar" id="blogSidebar">',
        '        <div class="blog-sidebar-search">',
        '            <input type="text" class="search-input" id="blogSearch2" placeholder="搜索文章…" autocomplete="off">',
        '        </div>',
        '        <div class="blog-filter-bar" id="blogFilter">',
        '            <button class="blog-filter-btn active" data-type="all">全部</button>',
        '            <button class="blog-filter-btn" data-type="markdown">MD</button>',
        '            <button class="blog-filter-btn" data-type="html">HTML</button>',
        '        </div>',
        '        <nav class="blog-nav" id="blogNav">',
        '            <div class="blog-nav-loading">加载中...</div>',
        '        </nav>',
        '    </aside>',
        '    <div class="blog-content" id="blogContent">',
        '        <div class="blog-content-placeholder">',
        '            <div class="blog-content-placeholder-icon">📝</div>',
        '            <div>从左侧选择一篇文章</div>',
        '        </div>',
        '    </div>',
        '    <aside class="blog-toc" id="blogToc">',
        '        <div class="toc-empty">选择文章后显示目录</div>',
        '    </aside>',
        '</div>',
        '<label class="blog-sidebar-overlay" for="blog-menu-ctrl" id="blogSidebarOverlay"></label>',
    ].join("\n");
}

const plugin = {
    id: 'blog',
    template: template,

    /** 缓存 DOM 并绑定搜索/筛选/列表点击事件。 */
    init: function () {
        Blog.init();
    },

    /**
     * 是否已加载文章列表。
     * @returns {boolean} 已加载返回 true
     */
    hasData: function () {
        return Blog.hasArticles();
    },

    /**
     * 首次进入时拉取文章索引。
     * @returns {Promise<void>} 加载完成的 Promise
     */
    load: function () {
        return Blog.fetchArticles();
    },

    /**
     * 离开标签页时中止在途正文请求，避免把用户主动离开误判为加载失败。
     * 不重置已加载的文章列表，返回时侧栏保持原样。
     * @returns {void}
     */
    onLeave: function () {
        Blog.cancel();
    },
};

export default plugin;
