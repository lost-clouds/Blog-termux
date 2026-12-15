/**
 * @module plugins/nav
 * @description 服务导航标签页插件：模板 + 生命周期委托给 navigation.js。
 * @requires module:navigation
 */

('use strict');

import { Navigation } from '../navigation.js';

/**
 * 生成导航区块标记（搜索框 + 卡片网格占位）。
 *
 * @returns {string} 区块 HTML
 */
function template() {
    return [
        '<div class="section-search">',
        '    <input type="text" class="search-input" id="navSearch" placeholder="搜索服务…" autocomplete="off">',
        '</div>',
        '<div class="nav-grid" id="navGrid">',
        '    <div class="nav-empty">加载中...</div>',
        '</div>',
    ].join("\n");
}

const plugin = {
    id: 'nav',
    template: template,

    /** 绑定搜索事件；配置在首次进入时按需加载。 */
    init: function () {
        Navigation.init();
    },

    /**
     * 是否已加载到服务配置。
     * @returns {boolean} 已加载返回 true
     */
    hasData: function () {
        return Navigation.hasServices();
    },

    /**
     * 首次进入时拉取 config.json 并渲染。
     * @returns {Promise<void>} 加载完成的 Promise
     */
    load: function () {
        return Navigation.load();
    },

    /**
     * 离开标签页时中止在途配置请求，避免把用户主动离开误判为加载失败。
     * @returns {void}
     */
    onLeave: function () {
        Navigation.cancel();
    },
};

export default plugin;
