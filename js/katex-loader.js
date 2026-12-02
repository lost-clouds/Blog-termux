/**
 * @module katex-loader
 * @description KaTeX 的唯一加载入口：核心库 + auto-render 扩展按需、去重地插入页面。
 *              此前 md-viewer 与 tikz/math 各有一套加载器，含数学的 TikZ 文章会重复插入
 *              两次 <script>（核心库被求值两遍）。集中到本模块后只加载一次，
 *              失败也不会污染后续重试（Promise 归零）。
 * @requires module:constants
 *
 * 使用：const ok = await ensureKatex();
 */

('use strict');

import { LIBS } from './constants.js';

let _ready = false;
let _promise = null;

/**
 * 动态插入一个脚本并等待其 onload/onerror。
 * @param {string} src - 脚本地址
 * @returns {Promise<void>}
 */
function _loadScript(src) {
    return new Promise(function (resolve, reject) {
        const script = document.createElement('script');
        script.src = src;
        script.onload = function () {
            resolve();
        };
        script.onerror = function () {
            reject(new Error('脚本加载失败: ' + src));
        };
        document.head.appendChild(script);
    });
}

/**
 * 确保 KaTeX 核心库与 auto-render 扩展可用。
 * 非浏览器环境（Node 测试）直接返回 false，由调用方降级为纯文本。
 * @returns {Promise<boolean>} 是否可用
 */
function ensureKatex() {
    if (_ready) return Promise.resolve(true);
    if (_promise) return _promise;
    if (typeof document === 'undefined') return Promise.resolve(false);

    // 已由页面其他方式加载过：直接复用，避免重复求值
    if (typeof window !== 'undefined' && window.katex && typeof renderMathInElement === 'function') {
        _ready = true;
        return Promise.resolve(true);
    }

    _promise = (async function () {
        try {
            if (!(typeof window !== 'undefined' && window.katex)) {
                await _loadScript(LIBS.KATEX_JS);
            }
            if (typeof renderMathInElement !== 'function') {
                await _loadScript(LIBS.KATEX_AUTORENDER);
            }
            _ready = true;
            return true;
        } catch (err) {
            // 清空在途 Promise：网络恢复后重试可以重新加载
            _promise = null;
            return false;
        }
    })();

    return _promise;
}

/**
 * 当前是否已就绪（同步判断，供渲染前快速跳过）。
 * @returns {boolean}
 */
function isKatexReady() {
    return _ready;
}

export { ensureKatex, isKatexReady };
