/**
 * @module core/plugin-host
 * @description 插件宿主的纯逻辑层（不触碰 DOM）：清单校验/归一化、初始标签页解析、
 *              键盘导航步进。浏览器侧的挂载与生命周期调度在 app.js，二者分离后
 *              本模块可在 Node 中直接单测（与 models-core / tikz 的"逻辑与 DOM 分离"同一套路）。
 * @requires none
 *
 * 使用：import { normalizeManifest, resolveInitialTab, stepTab } from './core/plugin-host.js'
 */

('use strict');

// 插件 id 作为 DOM id（sec-<id>）、hash 与 CSS 选择器的一部分，必须是小写安全串。
const ID_RE = /^[a-z][a-z0-9-]*$/;
// 插件入口只允许 js/plugins/ 下的单文件名：既避免动态 import 拼出任意地址，
// 也让 build.sh 的 SHELL 校验与静态集成测试有确定的匹配口径。
const FILE_RE = /^[a-z0-9-]+\.js$/i;

/**
 * 校验并冻结插件清单。任何一项不合法都直接抛错（启动期失败优于运行期静默半残）。
 *
 * @param {Array<{id: string, label: string, icon?: string, file: string}>} entries - 原始清单
 * @returns {Array<{id: string, label: string, icon: string, file: string}>} 归一化后的冻结数组
 * @throws {Error} 清单为空、id 非法/重复、缺少 label/file 或文件名不合法时抛出
 */
function normalizeManifest(entries) {
    if (!Array.isArray(entries) || entries.length === 0) {
        throw new Error('插件清单为空');
    }
    const seen = new Set();
    const out = [];
    for (let i = 0; i < entries.length; i++) {
        const raw = entries[i] || {};
        const id = String(raw.id || '').trim();
        const label = String(raw.label || '').trim();
        const icon = String(raw.icon || '').trim();
        const file = String(raw.file || '').trim();
        if (!ID_RE.test(id)) throw new Error('插件 id 非法: ' + id);
        if (seen.has(id)) throw new Error('插件 id 重复: ' + id);
        if (!label) throw new Error('插件 ' + id + ' 缺少 label');
        if (!FILE_RE.test(file)) {
            throw new Error('插件 ' + id + ' 的 file 必须是 js/plugins/ 下的单文件名');
        }
        seen.add(id);
        out.push(Object.freeze({ id: id, label: label, icon: icon, file: file }));
    }
    return Object.freeze(out);
}

/**
 * 解析初始标签页：hash 命中清单优先 → 指定 fallback → 清单首项。
 * 非法/空 hash 一律回退，保证首屏永远有可激活的插件。
 *
 * @param {string} hash - 原始 hash（可带 #）
 * @param {Array<string>} ids - 可用插件 id 列表
 * @param {string} [fallback] - 首选回退 id
 * @returns {string} 初始插件 id
 */
function resolveInitialTab(hash, ids, fallback) {
    const list = Array.isArray(ids) ? ids : [];
    const clean = String(hash || '').replace(/^#/, '');
    if (clean && list.indexOf(clean) !== -1) return clean;
    if (fallback && list.indexOf(fallback) !== -1) return fallback;
    return list[0] || '';
}

/**
 * 键盘导航：在 id 序列中按方向步进并处理首尾环绕。
 *
 * @param {Array<string>} ids - 有序插件 id 列表
 * @param {string} current - 当前 id
 * @param {number} delta - +1 下一个 / -1 上一个
 * @returns {string} 目标 id；列表为空时返回空串
 */
function stepTab(ids, current, delta) {
    const list = Array.isArray(ids) ? ids : [];
    if (list.length === 0) return '';
    const idx = list.indexOf(current);
    const start = idx === -1 ? 0 : idx;
    const next = (start + delta + list.length) % list.length;
    return list[next];
}

export { normalizeManifest, resolveInitialTab, stepTab };
