/**
 * @module core/plugin-host.test
 * @description 插件宿主纯逻辑的单元测试：清单校验、初始标签页解析、键盘步进。
 *              不依赖 DOM，直接 node 运行。
 *              运行：node js/core/plugin-host.test.mjs
 */

('use strict');

import { normalizeManifest, resolveInitialTab, stepTab } from './plugin-host.js';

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
 * 断言某段代码必须抛错。
 * @param {string} name - 用例名
 * @param {Function} fn - 待执行函数
 * @returns {void}
 */
function checkThrow(name, fn) {
    let threw = false;
    try {
        fn();
    } catch (e) {
        threw = true;
    }
    check(name, threw, '应当抛错但没有');
}

/* ---- normalizeManifest ---- */

const ok = normalizeManifest([
    { id: 'a', label: 'A', icon: '🅰', file: 'a.js' },
    { id: 'b-2', label: 'B', file: 'b.js' },
]);
check('清单:保留顺序与字段', ok.length === 2 && ok[0].id === 'a' && ok[1].id === 'b-2');
check('清单:缺省 icon 归一为空串', ok[1].icon === '');
check('清单:结果冻结（不可被运行时改写）', Object.isFrozen(ok) && Object.isFrozen(ok[0]));

checkThrow('清单:空数组抛错', function () { return normalizeManifest([]); });
checkThrow('清单:非数组抛错', function () { return normalizeManifest(null); });
checkThrow('清单:id 非法抛错', function () {
    return normalizeManifest([{ id: 'Bad_Id', label: 'x', file: 'x.js' }]);
});
checkThrow('清单:id 重复抛错', function () {
    return normalizeManifest([
        { id: 'a', label: 'A', file: 'a.js' },
        { id: 'a', label: 'B', file: 'b.js' },
    ]);
});
checkThrow('清单:缺 label 抛错', function () {
    return normalizeManifest([{ id: 'a', file: 'a.js' }]);
});
checkThrow('清单:file 必须是 js/plugins 下的单文件名', function () {
    return normalizeManifest([{ id: 'a', label: 'A', file: '../a.js' }]);
});

/* ---- resolveInitialTab ---- */

const ids = ['dashboard', 'nav', 'blog'];
check('路由:合法 hash 优先', resolveInitialTab('#blog', ids, 'dashboard') === 'blog');
check('路由:hash 不带 # 也识别', resolveInitialTab('nav', ids) === 'nav');
check('路由:非法 hash 回退 fallback', resolveInitialTab('#nope', ids, 'nav') === 'nav');
check('路由:无 fallback 回退首项', resolveInitialTab('', ids) === 'dashboard');
check('路由:空清单返回空串', resolveInitialTab('#a', [], 'a') === '');
check('路由:空 hash 且无 fallback', resolveInitialTab(null, ids) === 'dashboard');

/* ---- stepTab ---- */

check('键盘:右移一位', stepTab(ids, 'dashboard', 1) === 'nav');
check('键盘:左移一位', stepTab(ids, 'dashboard', -1) === 'blog');
check('键盘:右移环绕', stepTab(ids, 'blog', 1) === 'dashboard');
check('键盘:未知当前项从首项步进', stepTab(ids, 'ghost', 1) === 'nav');
check('键盘:空列表返回空串', stepTab([], 'a', 1) === '');

console.log(failures === 0 ? '\nALL CHECKS PASSED' : '\n' + failures + ' CHECK(S) FAILED');
process.exit(failures === 0 ? 0 : 1);
