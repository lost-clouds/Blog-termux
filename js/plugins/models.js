/**
 * @module plugins/models
 * @description 模型可用性检测标签页插件：工具栏/筛选/列表模板 + 生命周期委托给 models.js。
 *              data-status 集合必须覆盖 PROBE_STATUS 的全部值（models.integration.test 校验）。
 * @requires module:models
 */

('use strict');

import { Models } from '../models.js';

/**
 * 生成模型检测区块标记。
 *
 * @returns {string} 区块 HTML
 */
function template() {
    return [
        '<div class="models-toolbar">',
        '    <div class="models-toolbar-actions">',
        '        <button class="models-btn" id="modelsRefreshBtn" type="button">🔄 刷新列表</button>',
        '        <button class="models-btn models-btn-primary" id="modelsProbeBtn" type="button">▶ 检测可用性</button>',
        '    </div>',
        '    <span class="models-toolbar-meta" id="modelsApiLabel"></span>',
        '    <div class="models-progress" id="modelsProgress" hidden>',
        '        <div class="models-progress-bar"><div class="models-progress-fill" id="modelsProgressFill"></div></div>',
        '        <span class="models-progress-label" id="modelsProgressLabel"></span>',
        '    </div>',
        '    <div class="models-summary" id="modelsSummary"></div>',
        '</div>',
        '<div class="section-search">',
        '    <input type="text" class="search-input" id="modelsSearch" placeholder="搜索模型…" autocomplete="off">',
        '</div>',
        '<div class="models-filter" id="modelsFilter">',
        '    <button class="models-filter-btn active" type="button" data-status="all">全部</button>',
        '    <button class="models-filter-btn" type="button" data-status="available">可用</button>',
        '    <button class="models-filter-btn" type="button" data-status="unavailable">不可用</button>',
        '    <button class="models-filter-btn" type="button" data-status="timeout">超时</button>',
        '    <button class="models-filter-btn" type="button" data-status="unreachable">不可达</button>',
        '    <button class="models-filter-btn" type="button" data-status="pending">未检测</button>',
        '</div>',
        '<div class="models-list" id="modelsList">',
        '    <div class="models-empty">加载中...</div>',
        '</div>',
    ].join("\n");
}

const plugin = {
    id: 'models',
    template: template,

    /** 缓存 DOM 并把按钮/搜索/筛选事件绑定好（不自动探测）。 */
    init: function () {
        Models.init();
    },

    /**
     * 是否已持有模型列表。
     * @returns {boolean} 已加载返回 true
     */
    hasData: function () {
        return Models.hasModels();
    },

    /**
     * 首次进入时拉取 /v1/models。
     * @returns {Promise<void>} 加载完成的 Promise
     */
    load: function () {
        return Models.fetchModels();
    },

    /** 离开标签页：中止列表请求与在途探测轮次。 */
    onLeave: function () {
        Models.onTabLeave();
    },
};

export default plugin;
