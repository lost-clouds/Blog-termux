/**
 * @module models.integration.test
 * @description 模型检测功能的静态集成契约测试：不启动浏览器，用文件交叉校验
 *              捕捉"改了一处忘改另一处"的接线错误（DOM ID、CSS 类名、状态枚举、
 *              插件装配、SW 预缓存条目）。这类错误单元测试和 lint 都发现不了，
 *              却会在浏览器里表现为静默失败（元素拿到 null 就不渲染）。
 *              运行：node js/models.integration.test.mjs
 */

('use strict');

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROBE_STATUS } from './models-core.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ---- harness ---- */

let failures = 0;

/**
 * 断言辅助：通过打印 PASS，失败打印 FAIL 并计数。
 *
 * @param {string} name - 用例名
 * @param {boolean} cond - 断言条件
 * @param {string} [detail] - 失败补充说明
 * @returns {void}
 */
function check(name, cond, detail) {
    console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name + (cond ? '' : ' | ' + (detail || '')));
    if (!cond) failures++;
}

/**
 * 读取仓库内文本文件。
 *
 * @param {string} rel - 相对仓库根的路径
 * @returns {string} 文件内容
 */
function read(rel) {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

const modelsJs = read('js/models.js');
const modelsTemplate = read('js/plugins/models.js');
const manifestJs = read('js/plugins/manifest.js');
const appJs = read('js/app.js');
const modelsCss = read('css/src/components/models.css');
const swJs = read('sw.js');

/* ---- 1. DOM 契约：models.js 取的每个 id 都必须在插件模板中存在 ---- */

const idRefs = [...modelsJs.matchAll(/getElementById\('([^']+)'\)/g)].map(function (m) {
    return m[1];
});
const templateIds = new Set([...modelsTemplate.matchAll(/id="([^"]+)"/g)].map(function (m) {
    return m[1];
}));

const missingIds = idRefs.filter(function (id) {
    return !templateIds.has(id);
});
check(
    'DOM:models.js 引用的 ' + idRefs.length + ' 个元素 id 全部存在于 plugins/models.js 模板',
    idRefs.length > 0 && missingIds.length === 0,
    'missing: ' + missingIds.join(', ')
);

/* ---- 2. CSS 契约：models.js 动态拼的每个类名都必须有样式 ---- */

// 状态徽章类由 'models-badge-' + status 拼成，逐个状态验证
const missingBadge = Object.keys(PROBE_STATUS)
    .map(function (k) {
        return PROBE_STATUS[k];
    })
    .filter(function (status) {
        return modelsCss.indexOf('.models-badge-' + status) === -1;
    });
check('CSS:每个探测状态都有对应徽章样式', missingBadge.length === 0, 'missing: ' + missingBadge.join(', '));

// 汇总 chip 类同理（键集合与 PROBE_STATUS 相同）
const missingChip = Object.keys(PROBE_STATUS)
    .map(function (k) {
        return PROBE_STATUS[k];
    })
    .filter(function (status) {
        return modelsCss.indexOf('.models-summary-chip-' + status) === -1;
    });
check('CSS:每个探测状态都有对应汇总样式', missingChip.length === 0, 'missing: ' + missingChip.join(', '));

// 其余静态类名：抓取 models.js 中所有 'models-xxx' 字面量，确认 CSS 有定义
const jsClasses = [...modelsJs.matchAll(/'(models-[a-z0-9-]+)'/g)].map(function (m) {
    return m[1];
});
const uniqueClasses = [...new Set(jsClasses)];
const missingClasses = uniqueClasses.filter(function (cls) {
    // 动态前缀类（如 models-badge-）单独比对：以 - 结尾的跳过，已由上面的循环覆盖
    if (cls.endsWith('-')) return false;
    return modelsCss.indexOf('.' + cls) === -1;
});
check(
    'CSS:models.js 使用的静态类名（' + uniqueClasses.length + ' 个）均有样式定义',
    missingClasses.length === 0,
    'missing: ' + missingClasses.join(', ')
);

/* ---- 3. 状态枚举与筛选按钮一致 ---- */

// 筛选栏 data-status 必须覆盖 all + 全部状态值（否则该状态无法单独筛选）
const filterStatuses = [...modelsTemplate.matchAll(/data-status="([^"]+)"/g)].map(function (m) {
    return m[1];
});
const expectedStatuses = ['all'].concat(
    Object.keys(PROBE_STATUS).map(function (k) {
        return PROBE_STATUS[k];
    })
);
const missingFilter = expectedStatuses.filter(function (s) {
    return filterStatuses.indexOf(s) === -1;
});
check('筛选:data-status 覆盖 all + 全部状态', missingFilter.length === 0, 'missing: ' + missingFilter.join(', '));

/* ---- 4. 插件装配契约（index.html 不再含业务标记）---- */

check('装配:清单登记 models 插件', /id: 'models'/.test(manifestJs) && /file: 'models\.js'/.test(manifestJs));
check('装配:插件模板含 #modelsList', modelsTemplate.indexOf('id="modelsList"') !== -1);
check('装配:宿主创建 #sec-<id> 区块', appJs.indexOf("'sec-' + state.id") !== -1);
check('装配:插件 init 调用 Models.init()', modelsTemplate.indexOf('Models.init()') !== -1);
check('装配:插件懒加载钩子接入 Models.hasModels', modelsTemplate.indexOf('Models.hasModels()') !== -1);
check('装配:插件离开 tab 调用 Models.onTabLeave', modelsTemplate.indexOf('Models.onTabLeave()') !== -1);
check('装配:app.js 为通用插件宿主（不再直接 import models）', appJs.indexOf('models.js') === -1 && appJs.indexOf('plugin-host') !== -1);

/* ---- 5. 严格生命周期：无定时轮询，仅有 250ms 搜索防抖 ---- */

// setInterval 会引入隐性轮询，本功能明确要求"仅按钮触发"，必须为零
check('生命周期:models.js 不含 setInterval（无定时轮询）', modelsJs.indexOf('setInterval') === -1);
const setTimeoutCount = (modelsJs.match(/setTimeout\(/g) || []).length;
check('生命周期:仅搜索防抖使用 setTimeout', setTimeoutCount === 1, 'count=' + setTimeoutCount);
check('生命周期:存在 onTabLeave 中止在途请求', modelsJs.indexOf('_probeController.abort()') !== -1 && modelsJs.indexOf('_listController.abort()') !== -1);

/* ---- 6. Service Worker 预缓存条目 ---- */

check('SW:models.js 已列入 SHELL', swJs.indexOf("'/js/models.js'") !== -1);
check('SW:models-core.js 已列入 SHELL', swJs.indexOf("'/js/models-core.js'") !== -1);
check('SW:plugins/models.js 已列入 SHELL', swJs.indexOf("'/js/plugins/models.js'") !== -1);

/* ---- 7. CSS 构建登记 ---- */

const buildSh = read('css/build.sh');
check('构建:css/build.sh 已合并 models.css', buildSh.indexOf('components/models.css') !== -1);

/* ---- 8. 配置契约 ---- */

const config = JSON.parse(read('config.json'));
check(
    '配置:config.json 含 proxyApi.baseUrl 与 proxyApi.apiKey',
    !!(config.proxyApi && config.proxyApi.baseUrl && config.proxyApi.apiKey),
    JSON.stringify(config.proxyApi || null)
);
// 导航模块只读 services，新增兄弟键不得破坏其结构
check('配置:services 数组未被破坏', Array.isArray(config.services));

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);
