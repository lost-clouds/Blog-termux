/**
 * @module plugins/dashboard
 * @description 仪表盘标签页插件：提供区块模板，并把生命周期委托给 dashboard.js。
 *              模板在此集中维护（index.html 不再包含任何业务区块标记），
 *              因此"拔掉插件"只需从 manifest 删除条目，无需改 HTML。
 * @requires module:dashboard
 */

('use strict');

import { Dashboard } from '../dashboard.js';

/**
 * 生成 8 张状态卡片的区块标记。
 * 卡片 id 与 dashboard.js 的 DOM 契约一一对应，改名必须同步两边。
 *
 * @returns {string} 区块 HTML
 */
function template() {
    return [
        '<div class="dashboard-status-bar">',
        '    <span class="status-dot" id="statusDot"></span>',
        '    <span class="data-age" id="dataAge"></span>',
        '</div>',
        '<div class="dashboard-grid" id="dashboardGrid">',
        '    <div class="dash-card">',
        '        <div class="dash-icon">📱</div>',
        '        <div class="dash-info">',
        '            <div class="dash-label">设备</div>',
        '            <div class="dash-value" id="deviceValue">--</div>',
        '            <div class="dash-sub" id="deviceSub"></div>',
        '        </div>',
        '    </div>',
        '    <div class="dash-card">',
        '        <div class="dash-icon">🧠</div>',
        '        <div class="dash-info">',
        '            <div class="dash-label">CPU</div>',
        '            <div class="dash-value" id="cpuValue">--</div>',
        '            <div class="dash-sub" id="cpuSub"></div>',
        '        </div>',
        '        <div class="dash-bar"><div class="dash-fill" id="cpuFill"></div></div>',
        '        <div class="dash-clusters" id="cpuClusters"></div>',
        '    </div>',
        '    <div class="dash-card">',
        '        <div class="dash-icon">💾</div>',
        '        <div class="dash-info">',
        '            <div class="dash-label">内存</div>',
        '            <div class="dash-value" id="memValue">--</div>',
        '        </div>',
        '        <div class="dash-bar"><div class="dash-fill" id="memFill"></div></div>',
        '        <div class="dash-sub-row" id="swapRow" style="display:none">',
        '            <span class="sub-label">SWAP</span>',
        '            <span class="sub-fill-wrap"><span class="sub-fill" id="swapFill"></span></span>',
        '            <span class="sub-value" id="swapValue">--</span>',
        '        </div>',
        '    </div>',
        '    <div class="dash-card">',
        '        <div class="dash-icon">🗄️</div>',
        '        <div class="dash-info">',
        '            <div class="dash-label">储存</div>',
        '            <div class="dash-value" id="diskValue">--</div>',
        '        </div>',
        '        <div class="dash-bar"><div class="dash-fill" id="diskFill"></div></div>',
        '    </div>',
        '    <div class="dash-card">',
        '        <div class="dash-icon">🌐</div>',
        '        <div class="dash-info">',
        '            <div class="dash-label">网络</div>',
        '            <div class="dash-value" id="netValue">--</div>',
        '            <div class="dash-sub" id="netSub"></div>',
        '        </div>',
        '    </div>',
        '    <div class="dash-card">',
        '        <div class="dash-icon">🔋</div>',
        '        <div class="dash-info">',
        '            <div class="dash-label">电池</div>',
        '            <div class="dash-value" id="batteryValue">--</div>',
        '            <div class="dash-sub" id="batterySub"></div>',
        '        </div>',
        '        <div class="dash-bar"><div class="dash-fill dash-fill-battery" id="batteryFill"></div></div>',
        '    </div>',
        '    <div class="dash-card">',
        '        <div class="dash-icon">🔧</div>',
        '        <div class="dash-info">',
        '            <div class="dash-label">服务</div>',
        '            <div class="dash-value" id="svcValue">--</div>',
        '            <div class="dash-sub" id="svcSub"></div>',
        '        </div>',
        '    </div>',
        '    <div class="dash-card">',
        '        <div class="dash-icon">⏱️</div>',
        '        <div class="dash-info">',
        '            <div class="dash-label">运行时间</div>',
        '            <div class="dash-value" id="uptimeValue">--</div>',
        '        </div>',
        '    </div>',
        '</div>',
    ].join("\n");
}

const plugin = {
    id: 'dashboard',
    template: template,

    /** 只注册可见性监听，不启动轮询（进入标签页才启动）。 */
    init: function () {
        Dashboard.init();
    },

    /** 进入标签页：页面可见时启动 30s 轮询。 */
    onEnter: function () {
        Dashboard.onTabEnter();
    },

    /** 离开标签页：停止轮询并中止在途请求。 */
    onLeave: function () {
        Dashboard.onTabLeave();
    },
};

export default plugin;
