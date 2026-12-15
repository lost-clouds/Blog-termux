/**
 * @module plugins/gallery
 * @description 图库标签页插件：图片网格模板 + 生命周期委托给 gallery.js。
 * @requires module:gallery
 */

('use strict');

import { Gallery } from '../gallery.js';

/**
 * 生成图库区块标记。
 *
 * @returns {string} 区块 HTML
 */
function template() {
    return [
        '<div class="section-search">',
        '    <input type="text" class="search-input" id="gallerySearch" placeholder="搜索图片…" autocomplete="off">',
        '</div>',
        '<div class="gallery-grid" id="galleryGrid">',
        '    <div class="gallery-loading">加载中...</div>',
        '</div>',
    ].join("\n");
}

const plugin = {
    id: 'gallery',
    template: template,

    /** 缓存 DOM 并绑定搜索/卡片点击/键盘事件。 */
    init: function () {
        Gallery.init();
    },

    /**
     * 是否已加载图片列表。
     * @returns {boolean} 已加载返回 true
     */
    hasData: function () {
        return Gallery.hasImages();
    },

    /**
     * 首次进入时拉取图片索引。
     * @returns {Promise<void>} 加载完成的 Promise
     */
    load: function () {
        return Gallery.fetchImages();
    },

    /**
     * 离开标签页时作废在途的图片索引请求，避免把用户主动离开误判为加载失败。
     * @returns {void}
     */
    onLeave: function () {
        Gallery.cancel();
    },
};

export default plugin;
