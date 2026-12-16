/**
 * @module theme-boot
 * @description 防 FOUC 的主题引导脚本（经典脚本，非 ES Module）
 * @requires none
 *
 * 为什么必须是外部文件：主站启用严格 CSP（script-src 'self'，禁止内联脚本），
 * 不能照搬 resume/index.html 的内联 <script> 做法；本文件在 <head> 中同步加载、
 * 位于第一个 <link rel="stylesheet"> 之前，保证首屏绘制前 <html> 上已有 data-theme。
 *
 * 与 js/theme.js 的关系：读取同一个 localStorage 键 'app-theme'、使用同一组颜色常量。
 * theme.js 是 ES Module，加载较晚，初始化时会再次执行 _applyTheme（body.dark、
 * 切换按钮图标等）；本脚本只负责首帧的 html 属性与 theme-color，两者幂等。
 */

'use strict';

(function() {
    const STORAGE_KEY = 'app-theme';
    const THEME_COLOR_DARK = '#1c1c1e';
    const THEME_COLOR_LIGHT = '#f5f5f7';

    /**
     * 安全读取 localStorage：隐私模式/禁用存储会抛 SecurityError，静默降级返回 null，
     * 由系统偏好兜底（与 js/theme.js 的 _storageGet 写法一致）。
     * @param {string} key - 存储键
     * @returns {string|null} 存储值，异常返回 null
     */
    function storageGet(key) {
        try {
            return window.localStorage.getItem(key);
        } catch (e) {
            return null;
        }
    }

    /**
     * 解析初始主题：合法的存储值优先，否则跟随系统 prefers-color-scheme。
     * @returns {string} "dark" | "light"
     */
    function resolveTheme() {
        const stored = storageGet(STORAGE_KEY);
        if (stored === 'dark' || stored === 'light') return stored;
        return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }

    const theme = resolveTheme();

    // <head> 阶段直接写 <html data-theme>：dark.css 的 html[data-theme="dark"]
    // 变量块立即生效，此时 body 还没解析出来也不会先闪一帧浅色。
    document.documentElement.setAttribute('data-theme', theme);

    // 同步 <meta name="theme-color">（影响移动端地址栏/状态栏颜色）
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
        meta.setAttribute('content', theme === 'dark' ? THEME_COLOR_DARK : THEME_COLOR_LIGHT);
    }
})();
