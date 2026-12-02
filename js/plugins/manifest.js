/**
 * @module plugins/manifest
 * @description 标签页插件的唯一清单。增删条目即可"热拔插"一个功能：
 *              条目顺序 = 标签栏顺序 = 键盘左右导航顺序；entry.file 为 js/plugins/ 下的
 *              入口文件名，首次进入其标签页时才动态 import，未访问的功能不加载。
 * @requires none
 *
 * 新增插件三步：
 *   1. 新建 js/plugins/<id>.js，默认导出一个符合 app.js 约定的插件对象；
 *   2. 在下方数组登记 { id, label, icon, file }；
 *   3. 把该文件加入 sw.js 的 SHELL（build.sh 会校验，漏加直接构建失败）。
 */

('use strict');

const PLUGIN_MANIFEST = [
    { id: 'dashboard', label: '仪表盘', icon: '📊', file: 'dashboard.js' },
    { id: 'nav', label: '导航', icon: '🧭', file: 'nav.js' },
    { id: 'blog', label: '博客', icon: '📝', file: 'blog.js' },
    { id: 'gallery', label: '图库', icon: '🖼️', file: 'gallery.js' },
    { id: 'models', label: '模型', icon: '🤖', file: 'models.js' },
];

export { PLUGIN_MANIFEST };
