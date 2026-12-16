# Blog-termux — 个人控制台 + 博客系统

[简体中文](README_ZH.md) | [English](README.md)

> 纯静态单页面应用，Nginx 驱动，**零后端运行时**（无 PHP/Node.js/Python）。
> 集成仪表盘、服务导航、Markdown 博客、图片画廊、模型可用性检测五大模块，自适应 PC/平板/手机。

![仪表盘 + 导航](example/example.png)

---

## ✨ 特性一览

| 特性 | 说明 |
|------|------|
| 🔋 **零后端** | 纯静态文件，仅依赖 Nginx 的 autoindex 模块 |
| 📊 **系统仪表盘** | CPU/内存/存储/网络/电池/服务/运行时间，30 秒轮询 |
| 🧭 **服务导航** | 可配置的分组服务卡片，一键跳转 |
| 📝 **Markdown 博客** | 三栏 Hugo Book 风格阅读器，内联渲染 + ToC + KaTeX 数学公式 + TikZ 图表 + Mermaid 图表 |
| 🖼️ **图片画廊** | 网格展示 + 搜索 + 灯箱 |
| 🤖 **模型可用性** | CLIProxyAPI `/v1/models` 列表，按钮触发可用性 + 响应时间探测 |
| 🌙 **深色模式** | 一键切换，自动保存偏好 |
| 📡 **离线可用** | Service Worker 缓存策略，文章/图片离线可读 |
| 🛡️ **安全** | 五层 HTML 白名单、URL 安全验证、用户内容转义 |
| 🔧 **零 root** | 所有系统指标采集无需 root 权限 |
| 🔌 **插件化标签页** | 每个标签页都是独立插件，首次进入才加载；清单增删一条即可装载/卸载功能 |
| 🧹 **代码质量** | ES Modules + JSDoc + ESLint + Prettier + Stylelint + Node 测试套件 + CI 门禁 |

> 项目最初 fork 自 [bastienwirtz/homer](https://github.com/bastienwirtz/homer)，经长期使用持续改造，最终演变为独立形态。
> 每个标签页都是独立插件（清单见 [js/plugins/manifest.js](js/plugins/manifest.js)）。

---

## 🚀 快速开始

```bash
# 1. 克隆
git clone https://github.com/lost-clouds/Blog-termux.git ~/Blog-termux

# 2. 下载前端依赖（一次性，后续完全离线）
cd ~/Blog-termux/lib
curl -sSLO https://cdn.jsdelivr.net/npm/marked/marked.min.js
curl -sSLO https://cdn.jsdelivr.net/npm/katex/dist/katex.min.js
curl -sSLO https://cdn.jsdelivr.net/npm/katex/dist/katex.min.css
curl -sSLO https://cdn.jsdelivr.net/npm/katex/dist/contrib/auto-render.min.js
curl -sSLO https://cdn.jsdelivr.net/npm/github-markdown-css/github-markdown.min.css
curl -sSLO https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js

# 3. 配置 Nginx
cp example/Blog.conf $PREFIX/etc/nginx/conf.d/Blog.conf
# 编辑：将所有 /path/to/Blog-termux 替换为实际路径
# 并把 CSP 的 connect-src 占位地址替换为自己 CLIProxyAPI 的实际源
# （见下文「部署教程」第 7 节「安全说明」）

# 4. 配置仪表盘定时采集（每 30 秒）
# crontab 添加（两条合起来才是 30 秒一次：每分钟 0 秒 + 30 秒）：
#   * * * * * bash ~/Blog-termux/cron.sh ~/Blog-termux/dashboard.json
#   * * * * * sleep 30; bash ~/Blog-termux/cron.sh ~/Blog-termux/dashboard.json

# 5. （可选）生成静态索引，加速加载
bash ~/Blog-termux/gen_index.sh ~/Blog-termux
# 可加入 cron：*/5 * * * * bash ~/Blog-termux/gen_index.sh ~/Blog-termux

# 6. 重载 Nginx 并访问
nginx -s reload
# 浏览器打开 http://127.0.0.1:7443
```

---

## 🏗️ 架构设计

### 整体布局

```
index.html (SPA 唯一入口)
  │
  ├─ header ─── 品牌标题 + 主题切换按钮
  │
  ├─ tab-bar ── [仪表盘] [导航] [博客] [图库] [模型]
  │             PC/平板顶部 | 手机底部固定
  │
  ├─ #pluginSections（5 个插件区块，同时显示 1 个；由 template() 运行时注入）
  │   ├── #sec-dashboard    8 张卡片：设备 / CPU / 内存 / 储存 / 网络 / 电池 / 服务 / 运行时间
  │   ├── #sec-nav          服务分组卡片 + 搜索过滤
  │   ├── #sec-blog         三栏：文章目录 | 内联渲染 | ToC，HTML 文章新标签页打开
  │   ├── #sec-gallery      图片网格 + 搜索 + 灯箱
  │   └── #sec-models       模型列表 + 按钮触发的可用性/响应时间探测
  │
  └─ lightbox ─── Markdown 图片 + 画廊共享
```

### 脚本加载链

```
index.html
  ├─ theme-boot.js（<head> 同步执行，主题防 FOUC 引导；不 import 任何模块）
  └─ marked.min.js（全局）+ main.js
        └─ app.js — 插件宿主（标签栏、hash 路由、生命周期、SW）
              ├─ theme.js / lightbox.js            常驻加载
              ├─ core/plugin-host.js               纯逻辑（Node 可测）
              └─ plugins/manifest.js               有序功能清单
                    ├─ ./dashboard.js → dashboard.js (constants.js)
                    ├─ ./nav.js       → navigation.js (utils.js, constants.js)
                    ├─ ./blog.js      → blog.js → md-viewer.js → sanitizer / footnotes / katex-loader
                    │                            （+ utils / lightbox / constants）
                    │                            → mermaid-renderer.js（懒加载 mermaid 库）
                    │                            → tikz-renderer.js   （懒加载；仅含 tikz 块时）
                    ├─ ./gallery.js   → gallery.js (utils.js, lightbox.js)
                    └─ ./models.js    → models.js (models-core.js — 纯逻辑)
```

所有业务 JS 使用 **ES Modules**（`import`/`export` 显式声明依赖）。`main.js` 仅一行 `import './app.js'`。仅有的两个常规 `<script>` 是 `lib/marked.min.js`（全局 Markdown 解析器）与 `js/theme-boot.js`（`<head>` 中同步执行的主题引导脚本，防止 CSS 加载前闪白/闪暗；不 import 任何模块，不是 ES Module）。

每个插件模块**首次进入其标签页时才 import**（`import('./plugins/' + file)`）；从未访问的插件不会被请求、解析或执行。新增功能 = 在 `js/plugins/` 加一个文件 + 清单加一条。

**什么算插件、什么不算**

| 层级 | 例子 | 是否插件 | 原因 |
|------|------|----------|------|
| 标签页级功能 | `plugins/dashboard.js`、`plugins/blog.js` | ✅ | 自带区块模板、生命周期与数据加载；清单删一行即可卸载 |
| 功能逻辑 | `dashboard.js`、`blog.js`、`models.js` | ❌ | 只被一个插件引用；独立成模块让插件保持"薄适配层"，逻辑仍可 Node 测试 |
| 共享渲染器 | `md-viewer.js`、`tikz/*`、`mermaid-renderer.js` | ❌ | 供博客插件复用；TikZ 引擎还被进一步按文章内容懒加载 |
| 纯逻辑 | `models-core.js`、`core/plugin-host.js` | ❌ | 无 DOM、可单测；由插件包裹 |

清单刻意保持**静态**（不做远程安装）：站点是离线优先的，Service Worker 会预缓存每个插件模块与整个 TikZ 引擎，因此清单必须在构建期确定。唯一例外是 3.4MB 的 Mermaid 库——它改为首次使用时按需缓存（见下文模块表的 `sw.js` 行）。

### 数据流

```
                    gen_index.sh (可选定时)
                    ──────────────────────→  Markdown/index.json
                                              Html/index.json
                    cron.sh (cron 每30s)       Image/index.json
                    ──────────────────────→  dashboard.json
                                               │
                                               │ 优先: fetch index.json
                                               │ 降级: DOMParser 解析 nginx autoindex HTML
                                               ↓
Markdown/Html/Image/ ── nginx autoindex ──→  /api/md/ | /api/html/ | /api/images/
                                               │
GET /api/dashboard ───────────────────────────┘
                                               ↓
dashboard.js (30s 轮询)         blog.js / gallery.js
→ 更新 8 张仪表盘卡片             → 渲染文章列表 / 图片网格
```

**核心设计**：`index.json` 优先 → nginx autoindex 降级。前端先 fetch 结构化 JSON（快速可靠），若索引未生成（404）则降级为 `DOMParser` 解析 autoindex HTML，实现零后端的文件发现。

**模型探测是唯一访问外部服务的功能**：`config.json` → `proxyApi` 提供 CLIProxyAPI 的基地址与密钥，
`models.js` 直接在浏览器中调用（该服务返回 `Access-Control-Allow-Origin: *`，无需反向代理）。

---

## 📁 目录结构

```
Blog-termux/
├── index.html                  # 插件宿主挂载点（标签栏 / 区块容器 / 底部导航）
├── config.json                 # 服务导航 + CLIProxyAPI（proxyApi）配置
├── cron.sh                     # 系统指标采集脚本（零 root）
├── gen_index.sh                # 静态索引生成器
├── sw.js                       # Service Worker（离线缓存）
├── build.sh                    # CSS 构建 + 内容指纹回写缓存版本（sw.js / ?v=）
├── styleguide.md               # 代码规范（命名/注释/模块边界/工具链）
│
├── css/
│   ├── style.css               # 构建产物（由 build.sh 合并生成，禁止手改）
│   ├── build.sh                # 合并脚本
│   └── src/                    # 唯一可编辑的 CSS 源
│       ├── _header.css         #   构建产物目录头（纯注释）
│       ├── variables.css       #   CSS 自定义属性
│       ├── base.css            #   重置 + 排版
│       ├── layout.css          #   页面布局
│       ├── responsive.css      #   响应式断点
│       ├── components/         #   13 个组件样式（含 plugins.css）
│       └── themes/dark.css     #   深色模式覆盖
│
├── js/                         # ES Modules（入口 + 业务 + tikz/ 子模块）
│   ├── main.js                 #   入口（import './app.js'）
│   ├── theme-boot.js           #   主题防 FOUC 引导（<head> 同步执行，经典脚本非 ES Module）
│   ├── app.js                  #   插件宿主（引导、标签栏、hash 路由、生命周期、SW）
│   ├── core/plugin-host.js     #   清单校验 + 路由纯逻辑（Node 可测）
│   ├── plugins/                #   一标签页一插件
│   │   ├── manifest.js         #     有序清单（增删一条即装载/卸载）
│   │   ├── dashboard.js        #     仪表盘插件模板 + 生命周期
│   │   ├── nav.js              #     导航插件模板 + 生命周期
│   │   ├── blog.js             #     博客插件模板 + 生命周期
│   │   ├── gallery.js          #     图库插件模板 + 生命周期
│   │   └── models.js           #     模型插件模板 + 生命周期
│   ├── theme.js                #   主题管理
│   ├── utils.js                #   工具函数 + URL 安全验证
│   ├── constants.js            #   路径常量
│   ├── katex-loader.js         #   KaTeX 核心库 + auto-render 共享加载器
│   ├── sanitizer.js            #   HTML 白名单清理器
│   ├── footnotes.js            #   脚注预处理器
│   ├── lightbox.js             #   图片灯箱
│   ├── dashboard.js            #   系统仪表盘
│   ├── navigation.js           #   服务导航
│   ├── blog.js                 #   文章列表 + 内联渲染
│   ├── gallery.js              #   图片画廊
│   ├── models.js               #   模型可用性检测（tab 插件）
│   ├── models-core.js          #   探测逻辑：解析/分类/有界并发
│   ├── mermaid-renderer.js      #   Mermaid 图表渲染
│   ├── md-viewer.js            #   Markdown 渲染引擎
│   ├── tikz-renderer.js         #   TikZ → SVG 入口（转发到 js/tikz/*）
│   ├── *.test.mjs              #   Node 测试（插件宿主+契约、app 冒烟、sanitizer、模型、tikz、
│   │                           #   md-viewer 纯逻辑、utils、footnotes）
│   └── tikz/                   #   TikZ → SVG 引擎（16 个模块）
│       ├── render.js           #    编排入口：prepareTikzBlocks / renderTikz
│       ├── script.js           #    预处理、语句切分、foreach/宏展开
│       ├── context.js          #    命名坐标、节点盒、循环变量、包围盒
│       ├── expr.js             #    数学表达式求值与坐标解析（含锚点/坐标运算）
│       ├── options.js          #    选项解析 → 描边/虚线/字号/缩放/相对定位
│       ├── styles.js           #    样式定义解析（X/.style 与 node distance）
│       ├── units.js            #    长度单位换算（cm/mm/pt/px → TikZ 单位）
│       ├── node.js             #    \node 渲染（形状 + 文本/数学 + 相对定位）
│       ├── path.js             #    \draw / \fill 路径 token 化
│       ├── path-tokenizer.js   #    路径扫描器（坐标 / 运算符 / 选项）
│       ├── shapes.js           #    圆/矩形/网格/plot/箭头
│       ├── shape-transform.js  #    rotate/scale 变换下的形状采样
│       ├── text.js             #    有效显示长度估算、转义、数学切分
│       ├── math.js             #    KaTeX 懒加载 + <foreignObject> 数学填充
│       ├── color.js            #    命名/hex/TikZ 颜色混合（red!40!blue）
│       └── constants.js        #    单位、调色板、正则、忽略命令
│
├── Html/                       # HTML 页面（由 gen_index.sh 索引）
├── Image/                      # 图片资源（posts / gallery / thumbnails）
├── Markdown/                   # .md 文章
│
├── lib/                        # 第三方库（本地化，零 CDN 运行时依赖）
│   ├── marked.min.js
│   ├── katex.min.js + .css
│   ├── auto-render.min.js
│   ├── mermaid.min.js          # 3.4MB —— 首次使用时才缓存，SW 不再预缓存
│   └── github-markdown.min.css
│
├── example/
│   ├── Blog.conf               # Nginx 配置模板
│   ├── resume.conf             # 可选 /resume/ 站点配置
│   └── example.png             # 界面截图
│
├── resume/                     # 独立简历子站点（自含入口）
│   ├── index.html
│   ├── config.json             # 占位内容，使用前请自行填写
│   ├── css/resume.css
│   └── js/resume.js
│
└── .github/workflows/
    ├── lint.yml                # PR/push 门禁：README 同步校验 + JS/CSS/Shell + Node 测试
    └── release.yml             # tag 发布：lint + 测试 + 构建 + 打包 + Release
```

---

## 📦 模块详解

### 总览

| 模块 | 职责 | 依赖 | 关键实现 |
|------|------|------|----------|
| `app.js` | 插件宿主：标签栏/区块、路由、生命周期、SW | `core/plugin-host.js`、`plugins/manifest.js`、`theme.js`、`lightbox.js` | 按清单生成标签栏，**首次进入才 import** 对应插件，丢弃晚归的激活，渲染加载/错误态 |
| `theme-boot.js` | 主题防 FOUC 引导 | — | 经典脚本（非 ES Module），在 `<head>` 中同步执行：读取 `localStorage` / `prefers-color-scheme` 并在首帧前设好主题，避免先亮后暗的闪烁 |
| `core/plugin-host.js` | 清单与路由纯逻辑 | — | `normalizeManifest`（校验 id/file、冻结）、`resolveInitialTab`、`stepTab`；有 Node 单测 |
| `plugins/manifest.js` | 有序插件清单 | — | 增删一条即装载/卸载整个标签页 |
| `plugins/*.js` | 一标签页一文件 | 该标签页的业务模块 | `id` + `template()` + 可选 `init/onEnter/onLeave/hasData/load`；标签页标记的唯一来源 |
| `theme.js` | 浅色/深色切换 | — | `localStorage` 持久化，`prefers-color-scheme` 回退 |
| `utils.js` | 共享工具 | — | `escapeHtml`、`slugify`、`getSafeUrl`（白名单）、`fetchIndexOrAutoindex`（双源加载） |
| `constants.js` | 路径注册 | — | 所有 API 路由 + 库路径集中管理 |
| `sanitizer.js` | HTML 清理 | — | 标签/属性/URL/class/style 白名单；未知标签**解包保留内容**，危险标签连子树删除；任务列表复选框强制 `disabled` |
| `footnotes.js` | 脚注预处理 | `utils.js` | `[^id]` 定义 → 编号脚注 + 返回链接 |
| `katex-loader.js` | 共享 KaTeX 加载器 | `constants.js` | 核心库 + auto-render 单一 Promise，`md-viewer` 与 TikZ 数学共用（不重复插脚本） |
| `lightbox.js` | 图片灯箱 | — | 点击/ESC/背景关闭，焦点恢复 |
| `dashboard.js` | 系统仪表盘 | `constants.js` | 8 卡片，30s 轮询 + 8s 超时，页面可见性暂停，渐进错误降级 |
| `navigation.js` | 服务导航 | `utils.js`, `constants.js` | `config.json` 分组渲染，250ms 防抖搜索 |
| `blog.js` | 博客阅读器 | `utils.js`, `md-viewer.js`, `constants.js` | 三栏布局，`Promise.allSettled` 双目录，请求 ID 竞态防护 |
| `gallery.js` | 图片画廊 | `utils.js`, `lightbox.js`, `constants.js` | 缩略图网格，懒加载，250ms 防抖搜索 |
| `models.js` | 模型可用性检测（tab 插件） | `constants.js`, `models-core.js` | 仅按钮触发，行状态实时更新，250ms 防抖搜索 + 状态筛选，请求 ID 竞态防护 |
| `models-core.js` | 探测逻辑（纯函数，无 DOM） | — | `parseModelsResponse` / `extractErrorMessage` / `formatDuration` / 有界并发 `probeAllModels`，fetcher 可注入 |
| `md-viewer.js` | Markdown 渲染引擎 | `utils.js`, `sanitizer.js`, `footnotes.js`, `lightbox.js`, `katex-loader.js`, `constants.js`, `mermaid-renderer.js` | 完整管道：脚注 → 数学 → marked → 清理 → 图片路径 → 锚点 → Mermaid → TikZ → KaTeX |
| `mermaid-renderer.js` | Mermaid 图表渲染 | `constants.js` | 懒加载 Mermaid → SVG，语法错误优雅降级 |
| `tikz-renderer.js` | TikZ → SVG 渲染（入口） | `tikz/*`（16 个模块） | 零依赖客户端 TikZ 解析，支持节点、带箭头连线、圆、矩形、网格（对角端点、`step=N`、`\fill … grid`）、贝塞尔曲线、圆弧、函数曲线、`\foreach` 循环（含 `{a,b,...,z}` 中置省略号步长、遍历 `\coordinate` 名称的字符串循环变量）、`\pgfmathsetmacro`、颜色混合（`red!40!blue`）、KaTeX 数学节点、路径行内 `node[...]` 标签（`node[midway]` / `node[above right]` / `at (x,y)`）、**相对定位**（`below=of X` / `right=2.5cm of X` / `xshift` / `yshift`）、**样式定义**（`X/.style={…}`）、**节点锚点引用**（`at (X.south west)`）与 `$...$ 坐标运算`、最小尺寸（`minimum width/height`）。固定缩放：1 TikZ 单位 = 32px。逻辑已拆分到 `js/tikz/`，便于维护 |
| `sw.js` | Service Worker | — | Cache-first（静态）、SWR（文章 / 图片 / HTML 页面 / 字体）、Network-first（入口）、Network-only（实时，含 `/api/summary` — 预留分支，当前无前端调用方）。安装时预缓存 App Shell（`/`、`index.html`、`config.json`、`css/`、`js/` 全部含插件与 `tikz/`、`lib/` 中除 Mermaid 外的资源、favicon）；`/lib/mermaid.min.js` **不**预缓存，首次使用时由 cache-first 回源缓存 |
| `md-viewer.test.mjs` | md-viewer 纯逻辑测试套件（`node`） | `md-viewer.js` | 数学块提取（`$$` / `\[` / `\(` 三种定界符）、代码围栏保护、行内公式探测（`$5 and $10` 货币误判防护）、图片路径解析 |
| `utils.test.mjs` | utils 测试套件（`node`） | `utils.js` | `escapeHtml`、`slugify`、`getSafeUrl` 白名单、`fetchIndexOrAutoindex` 双源（index.json → autoindex 降级 → `HTTP 404`） |
| `footnotes.test.mjs` | footnotes 测试套件（`node`） | `footnotes.js` | `[^id]` 定义 → 编号返回链接、编号顺序、代码围栏保护、无定义时原样保留 |

### 核心模块详解

#### dashboard.js — 系统仪表盘

每 **30 秒** 轮询 `GET /api/dashboard`，带 **8 秒 AbortController 超时**。离开标签页或页面不可见时暂停轮询。错误降级：1 次失败 → 提示，2–5 次 → 过期指示，6 次及以上 → 全部重置。

**8 张卡片：**

| 卡片 | 内容 | 进度条 |
|------|------|:---:|
| 📱 设备 | 品牌型号 · Android 版本 · 内核版本 | — |
| 🧠 CPU | 使用率% · 核心数 · 型号 · 集群负载 | 蓝色 |
| 💾 内存 | used / total + SWAP（SWAP=0 时隐藏） | 蓝色 |
| 🗄️ 储存 | used / total | 蓝色 |
| 🌐 网络 | 局域网 IP · 接口 · IPv6 | — |
| 🔋 电池 | 电量% · 充电状态 · 温度 | 绿色 |
| ⚙️ 服务 | N 个运行中 · 进程名列表 | — |
| ⏱️ 运行时间 | 如 "3d 12h 30m" | — |

`dashboard.json` 由 `cron.sh` 生成，格式示例：

```json
{
  "timestamp": "2026-06-12T14:30:00+08:00",
  "device": {"model": "OnePlus KB2000", "android": "14", "kernel": "4.19"},
  "cpu": {
    "usage": 46.6, "cores": 8, "model": "kona",
    "clusters": {
      "Cortex-A73": {"cores": 4, "usage": 95.5, "freq_max": 2400, "freq_min": 300},
      "Cortex-A53": {"cores": 4, "usage": 0.0,  "freq_max": 1901, "freq_min": 300}
    }
  },
  "memory": {"used": 4.3, "total": 11.2, "unit": "GB", "swap_used": 2.0, "swap_total": 8.0},
  "disk": {"used": 64.8, "total": 224.5, "unit": "GB"},
  "network": {"ip": "192.168.1.5", "ipv6": "240e:...", "iface": "wlan0"},
  "battery": {"level": 85, "status": "FULL", "temp": 40.0},
  "services": {"running": ["nginx", "crond", "sshd", "vaultwarden"], "count": 4},
  "uptime": "2 weeks, 1 day, 4h"
}
```

> `cpu.clusters` 为可选字段（无 cpufreq/lscpu 时不出现）。集群名优先从 `lscpu` Model name 获取，其次 `/proc/cpuinfo` CPU part → ARM Cortex/X 映射。

**采集开销。** `cron.sh` 原先单次约 7.9 秒（相当于手机上约 26% 的时间在采集），现优化为约
1.2 秒：设备型号/品牌、Android/内核版本、CPU 型号与 `lscpu` 集群名映射缓存到
`${TMPDIR:-/tmp}/.cron_static_cache`（TTL 3600 秒，过期才重算）；公网 IPv6 单独缓存
（TTL 300 秒，`curl` 不存在或失败时字段仍为 `"-"` 且不写缓存）；电池与 IPv6 改后台并行采集；
CPU 集群聚合、服务扫描与 JSON 字段清洗不再逐项 fork。输出 JSON 字段名与结构完全不变，动态指标
（CPU/内存/磁盘/电池/运行时长/服务）仍每轮刷新；缓存以「临时文件 + 原子 mv」更新，cron
并发安全。剩余的耗时主要来自 `termux-battery-status` 外部调用（本机实测 0.5~2.9 秒波动），
因此把两条 crontab 合成一条每分钟执行（60 秒粒度）是合理的省电选择，代价是仪表盘刷新延迟从
≤30 秒变为 ≤60 秒。

#### blog.js — 博客阅读器

Hugo Book 风格三栏布局。`Promise.allSettled` 同时获取 Markdown + HTML 双目录（一个失败不影响另一个）。`AbortController` + 请求 ID 计数器双重竞态防护。

| 特性 | 说明 |
|------|------|
| 数据源 | `index.json` 优先 → nginx autoindex 降级（Markdown + HTML 双目录） |
| 过滤 | 全部 / Markdown / HTML 类型切换 |
| 搜索 | 250ms 防抖，匹配文件名 |
| Markdown | 内联渲染 + 自动生成 ToC |
| HTML | 新标签页打开 |

#### md-viewer.js — Markdown 渲染引擎

纯渲染模块，不管理 DOM 生命周期。完整 10 步管道：

| 步骤 | 实现 |
|------|------|
| 1. 脚注 | 预处理 `[^id]` 定义 → 编号脚注 + 返回链接（跳过围栏/行内代码） |
| 2. 数学提取 | 三阶段：`$$` → `\[` → `\(`，split→aligned 标准化（跳过围栏/行内代码） |
| 3. Markdown 解析 | `marked.parse()` + 数学占位符 |
| 4. XSS 清理 | 五层白名单（标签、属性、URL、class、style） |
| 5. 块转换 | `<pre><code>` → Mermaid/TikZ `<div>`（sanitize 后、DOM 操作前） |
| 6. 图片路径 | 相对路径重写为 `/api/images/` |
| 7. 标题锚点 | 自动注入 `#` 链接，支持中文 slug |
| 8. 图片绑定 | 委托点击 → 共享 `Lightbox` |
| 9. 数学恢复 | 恢复占位符 + KaTeX 懒加载（检测到块级或行内 `$...$` 才加载） |
| 10. 图表渲染 | 先 Mermaid 懒渲染，后 TikZ → SVG（零依赖客户端，支持节点、带箭头连线、圆、矩形、网格、贝塞尔、圆弧、函数曲线、`\foreach` 循环（含 `{a,b,...,z}` 步长与命名坐标字符串变量）、`\pgfmathsetmacro`、行内 `node[...]` 标签、数学节点、**相对定位 `below=of X` / `right of X` / `xshift` / `yshift`**、**样式 `X/.style`**、**锚点引用与 `$...$` 坐标运算**、**极坐标 `(a:r)` / `(a:b:r)`**、**直角连线 `-|` / `|-`**、**`\path[draw/fill]` 按选项可见，无选项的 `\path` 不可见**、**三角函数按 TikZ 角度制（默认角度）**、**样式对 `\draw` 路径同样生效**、**形状（circle/rectangle/grid）前的 `--` 线段不再被吞**）；整图 `[scale=]` 与 `node distance=` 生效，固定缩放 1 单位 = 32px |

#### navigation.js — 服务导航

读取 `config.json`，按分组渲染服务卡片。搜索匹配 `name`、`subtitle`、`tag`，250ms 防抖。URL 经 `Utils.getSafeUrl()` 安全验证 — 不安全 URL 渲染为不可点击的 `<div>`。外部链接使用 `target="_blank" rel="noopener"`。

#### models.js — 模型可用性检测

在第 5 个标签页渲染 CLIProxyAPI（OpenAI 兼容）的模型列表，**仅在点击按钮时**探测可用性 — 无轮询、无 cron。凭据取自 `config.json` → `proxyApi.baseUrl` / `proxyApi.apiKey`。

每次探测发起 `POST /v1/chat/completions`（`max_tokens: 1`），按结果分类：

| 结果 | 判定条件 | 行内展示 |
|------|---------|---------|
| ✅ 可用 | HTTP 200 | 响应时间，如 `312ms` / `6.7s` |
| ❌ 不可用 | HTTP 4xx/5xx | 状态码 + 错误摘要 |
| 🟡 超时 | 30 秒内无响应 | `> 30000ms` |
| ⚪ 不可达 | 网络层失败 | 错误信息 |

列表中存在不等于可用，因此每个模型都会被真实调用一次。并发上限 6 + 单请求 30 秒超时，使 50 余个模型的整轮检测控制在数分钟内，且每完成一个即增量刷新该行。再次点击按钮会中止在途轮次并重新开始；离开标签页则全部中止。解析、分类与调度位于 `models-core.js`（零 DOM 访问），由 `node js/models-core.test.mjs` 覆盖。

---

## 📋 部署教程

### 1. 环境要求

| 组件 | 用途 | 安装 |
|------|------|------|
| Nginx | Web 服务器 | `pkg install nginx` |
| cron / crond | 定时执行 cron.sh | `pkg install cronie termux-services` |
| curl | 下载依赖库（一次性） | 已有 |
| Node.js + npm | 代码检查（可选） | `pkg install nodejs-lts` |
| termux-api | 电池信息（可选） | `pkg install termux-api` |

> **无需**：PHP、Node.js、Python、MySQL、Docker。

### 2. 下载依赖库

以下 6 个文件（外加 KaTeX 的 `fonts/` 目录）放入 `lib/`。**下载一次，后续完全离线。**

```bash
mkdir -p ~/Blog-termux/lib && cd ~/Blog-termux/lib

curl -sSLO https://cdn.jsdelivr.net/npm/marked/marked.min.js
curl -sSLO https://cdn.jsdelivr.net/npm/katex/dist/katex.min.js
curl -sSLO https://cdn.jsdelivr.net/npm/katex/dist/katex.min.css
curl -sSLO https://cdn.jsdelivr.net/npm/katex/dist/contrib/auto-render.min.js
curl -sSLO https://cdn.jsdelivr.net/npm/github-markdown-css/github-markdown.min.css
curl -sSLO https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js

ls -lh lib/   # 6 个文件 + fonts/，约 5MB
```

### 3. 配置 Nginx

```bash
cp ~/Blog-termux/example/Blog.conf $PREFIX/etc/nginx/conf.d/Blog.conf
sed -i 's|/path/to/Blog-termux|/实际/路径|g' $PREFIX/etc/nginx/conf.d/Blog.conf

# 确保 nginx.conf 引入站点配置：
#   http { include conf.d/*.conf; }

nginx -t && nginx -s reload
```

### 4. 配置服务导航

编辑 `config.json`：

```json
{
  "services": [
    {
      "name": "Server",
      "icon": "🖥️",
      "items": [
        {
          "name": "示例服务",
          "icon": "🤖",
          "subtitle": "简短描述",
          "tag": "AI",
          "url": "https://your-server.local:8443/"
        }
      ]
    }
  ]
}
```

| 字段 | 说明 |
|------|------|
| `name` | 显示名称 |
| `icon` | emoji 图标（无需图标字体） |
| `subtitle` | 卡片描述 |
| `tag` | 右上角标签 |
| `url` | 跳转地址 |

修改后刷新页面即可生效。

### 5. 配置模型检测（可选）

在同一个 `config.json` 中增加 `proxyApi` 节点：

```json
{
  "proxyApi": {
    "baseUrl": "http://127.0.0.1:8317/v1",
    "apiKey": "sk-cli-proxy-api-01"
  }
}
```

| 字段 | 说明 |
|------|------|
| `baseUrl` | CLIProxyAPI 根地址（以 `/v1` 结尾），也可写同源路径如 `/proxy-api/v1` |
| `apiKey` | 以 `Authorization: Bearer` 请求头传递（CLIProxyAPI 的 CORS 预检已允许该头，密钥不再进入 URL/访问日志） |

> ⚠️ **`proxyApi.apiKey` 是明文，且随静态文件一起公开。** 任何能打开站点的人都能读到
> `config.json`（浏览器开发者工具，或 `curl http://host/config.json`）并取走密钥。
> 两条可行的缓解方式见下文[「安全说明」](#7-安全说明)。

**跨设备访问已自动处理。** 从其他设备打开页面时（例如 `http://otserver.local:7443`），浏览器会把
配置里的 `127.0.0.1` 解析成**用户自己那台设备**并报 `NetworkError`。因此页面会把回环地址
（`127.0.0.1` / `localhost` / `::1`）自动改写为页面所在的 host，端口与路径保持不变，工具栏会显示
实际生效的地址。显式配置的非回环地址不会被改写，所以「API 部署在另一台机器」依然可用。
前提是 CLIProxyAPI 监听在局域网（`0.0.0.0` 而非仅 loopback），且 CORS 允许页面来源
（其默认返回 `Access-Control-Allow-Origin: *`）。

### 6. 添加内容

| 内容类型 | 放入目录 | 发现方式 |
|----------|----------|----------|
| Markdown | `Markdown/` | `index.json` → autoindex 降级 |
| HTML | `Html/` | `index.json` → autoindex 降级，新标签页打开 |
| 图片 | `Image/` | `index.json` → autoindex 降级 |

> `gen_index.sh` 自动跳过 `thumbnails/` 和 `archive/` 目录。运行 `bash gen_index.sh ~/Blog-termux` 生成静态索引，可选加入 cron：`*/5 * * * * bash ~/Blog-termux/gen_index.sh ~/Blog-termux`

### 7. 安全说明

自带的 `example/Blog.conf` 已启用 Content-Security-Policy 与 gzip。对外暴露站点前请先读这一节。

**CSP（`connect-src`）——部署时必须改。** server 块下发的策略是：

```text
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data: https: http:; font-src 'self' data:;
connect-src 'self' http://127.0.0.1:8317; object-src 'none';
base-uri 'self'; form-action 'self'; frame-ancestors 'self'
```

其中 `http://127.0.0.1:8317` 是**占位地址**，必须替换成自己 CLIProxyAPI 的实际源（即
`proxyApi.baseUrl` 的协议 + 主机 + 端口；若用同源路径如 `/proxy-api/v1` 则无需额外配置）。
忘了改的话，浏览器会拦截所有探测请求，「模型」标签页直接失败并报 CSP 违规。
`style-src 'unsafe-inline'` 必须保留：KaTeX、Mermaid 与 TikZ 引擎都会写入行内 `style`，
去掉后公式与图表会全部丢失样式。如果给某个 location 单独加了 `add_header`，必须在该
location 里重复完整的整套安全头——nginx 不会从 server 层继承。

`img-src` 允许 `https: http:` 是刻意的：HTML 清理器的白名单本来就放行 http(s) 外链图片，
若 CSP 只允许站内，就会出现「文章图片过了清理器却被浏览器拦下」的两层策略不一致。
若要禁止外链图片（减少追踪像素），删掉 `img-src` 里的 `https: http:` 即可。

**gzip 已开启。** 已配置 `gzip on` 与覆盖 JS/CSS/JSON/SVG 的 `gzip_types`，3.4MB 的 Mermaid
库压缩后体积大幅下降。如果 `nginx -t` 报 `unknown directive: gzip`，说明你的 nginx 未编译
`ngx_http_gzip_module`，请重装带该模块的包，而不是删掉这段配置。

**`proxyApi.apiKey` 是公开的。** `config.json` 是静态文件，密钥对任何能访问站点的人可见
（只是不进 URL 和访问日志，并没有从客户端隐藏）。两条可行方案：

1. **只在可信网络内使用。** 站点仅在内网 / VPN 提供，或在前置一层访问控制（nginx
   `auth_basic`、IP 白名单、反向代理登录页）；把该密钥视为低权限凭据。
2. **由反向代理注入密钥。** 从 `config.json` 中删掉 `apiKey`，让反向代理对 `/proxy-api/`
   请求补上 `Authorization: Bearer <密钥>` 再转发给 CLIProxyAPI；密钥因此完全不下发到浏览器。

**Mermaid 改为按需缓存。** `/lib/mermaid.min.js`（3.4MB）不再首访预缓存；Service Worker 在
文章里真正出现 Mermaid 图表时才回源并缓存（之后走 cache-first）。已渲染页面的离线阅读不受影响。

**`resume/` 是独立子站。** `resume/index.html` 自带一套 CSS/JS/配置，`resume/config.json`
目前是**占位内容**（姓名、职位、简介、社交链接、项目、联系方式）。使用前请自行填写，或直接
不发布。它由可选的 `example/resume.conf` 站点块提供，不进入主站 SPA 的 Service Worker 缓存。

**已知限制：Mermaid + CSP。** Mermaid 打包产物内含一条 `(0,eval)` 表达式求值路径；文章里用到
依赖它的高级指令（例如 `%%{init}%%`）时，浏览器会报 CSP 违规。往 `script-src` 加
`'unsafe-eval'` 可以让它工作，但会明显削弱策略——优先改写图表语法。

---

## 🎮 使用指南

| 操作 | 方式 |
|------|------|
| 切换标签 | PC/平板：点击顶部标签栏。手机：点击底部导航栏 |
| 深色模式 | 点击右上角 ☀/☾ 按钮，偏好自动保存 |
| 搜索服务 | 「导航」标签 → 搜索框输入（匹配名称/描述/标签） |
| 搜索文章 | 「博客」标签 → 搜索框输入 → 类型过滤 |
| 阅读文章 | 点击文章 → 正文内联渲染 + 自动生成目录 |
| 浏览图片 | 「图库」标签 → 搜索或滚动 → 点击灯箱放大 |
| 检测模型可用性 | 「模型」标签 → 点击 ▶ 检测可用性 → 行内实时更新状态与响应时间 |
| 快捷键 | `←` `→` 切换标签，`Home` `End` 跳转首/末，`ESC` 关闭灯箱 |

---

## ❓ 常见问题

### 博客/图库/导航显示"加载中"？

```bash
curl http://127.0.0.1:7443/api/md/     # autoindex 是否正常？
ls ~/Blog-termux/Markdown/              # 目录是否为空？
# 检查浏览器控制台 (F12) — 通常是 nginx 路径配置问题
```

### 仪表盘卡片显示 "--"？

```bash
cat ~/Blog-termux/dashboard.json        # 文件存在且为有效 JSON？
bash ~/Blog-termux/cron.sh              # 手动执行一次
ps aux | grep crond                     # cron 是否运行？
```

### 电池卡片显示 "--"？

安装 `termux-api`（Android 还需安装 Termux:API 应用并授权），未安装时不影响其他功能。

### Markdown 图片不显示？

将图片放入 `Image/` 目录，文章中引用文件名即可（阅读器自动重写路径为 `/api/images/<文件名>`）。

### 数学公式显示为原始文本？

确认 `lib/` 中存在 `katex.min.js` 和 `auto-render.min.js`。KaTeX 按需加载，检查浏览器控制台有无 404。

---

## 🔧 开发

### 代码规范

项目提供 [`styleguide.md`](styleguide.md) 定义完整的代码规范，包括：

- **模块边界** — 各目录读写规则（`lib/` 只读、`css/style.css` 构建产物等）
- **JavaScript 规范** — ES Modules、命名约定、JSDoc 注释模板
- **CSS 规范** — 变量命名、组件分区、BEM 命名
- **Shell 脚本规范** — 头部格式、fallback 链注释
- **HTML 规范** — 区块注释格式
- **工具链** — ESLint + Prettier + Stylelint + ShellCheck
- **模块清单** — 所有模块的暴露方式、依赖、职责

```bash
npm install     # 安装开发依赖
npm run lint    # JS/CSS/Shell 代码检查（eslint js/ sw.js --ext .js,.mjs）
npm run format  # 自动格式化
npm test        # 11 个 Node 套件：插件宿主 + 插件契约 + app 冒烟 + sanitizer + 模型 + tikz
                #                  + md-viewer + utils + footnotes
                # （测试本身是纯 Node 脚本；只有 lint/format 需要 npm install）
bash build.sh   # 重建 CSS 并回写 SW 缓存版本（发布前必跑）
```

### 新增标签页插件

1. 新建 `js/plugins/<id>.js`，默认导出 `{ id, template(), init?, onEnter?, onLeave?, hasData?, load? }`；
2. 在 [js/plugins/manifest.js](js/plugins/manifest.js) 增加 `{ id, label, icon, file: '<id>.js' }`；
3. 把该文件加入 `sw.js` 的 `SHELL`（`build.sh` 会强制校验），新 CSS 登记到 `css/build.sh`。

`npm test` 内含契约测试：上述任一处不同步都会直接失败。

### CI 工作流

| Workflow | 触发条件 | 检查内容 |
|----------|----------|----------|
| `lint.yml` | PR / push main | 符号链接校验 + README.md/README_ZH.md 同步校验（二级标题 + 代码围栏）+ ESLint + Stylelint + ShellCheck **+ `npm test`** |
| `release.yml` | tag 推送 | lint + 测试通过后构建打包发布 |

---

## 📄 技术要点

| 特性 | 实现方式 |
|------|----------|
| 🔌 零后端 | nginx autoindex + `DOMParser` 降级解析 |
| 📦 零外部依赖 | 所有库本地化在 `lib/`，一次下载完全离线 |
| 🔒 无 root | `cron.sh` 使用 `/proc/stat` / `free` / `df` / `ps` / `getprop` |
| 🛡️ 安全 | HTML 标签/属性白名单（未知标签解包、危险标签删子树）+ URL 白名单 + `escapeHtml` 转义；nginx 侧 CSP + gzip，并在文档中给出反向代理注入 API 密钥的方案 |
| 📡 离线 | Service Worker 四策略：cache-first、SWR、network-first、network-only |
| 🌙 主题 | CSS 自定义属性 + `body.dark` 切换，系统偏好自动检测 |
| 📱 响应式 | 4 断点（1199px / 1023px / 639px / 400px），顶部标签 → 底部导航 |
| ⚡ 性能 | 仅加载当前标签页插件，KaTeX/Mermaid/TikZ 按需加载，dashboard 可见性暂停 |
| 🔌 插件化 | 标签页由清单驱动的独立插件组成（init/onEnter/onLeave/hasData/load），`index.html` 只留挂载点 |
| 🤖 模型探测 | 仅按钮触发，并发上限 6，单请求 30 秒超时，行状态增量更新 |
| 🛡️ 竞态防护 | `AbortController` + 请求 ID 计数器，`Promise.allSettled` 多源容错 |
| 🧹 代码质量 | JSDoc 全覆盖、ES Modules、ESLint + Prettier + Stylelint + CI 门禁 |

---

## 🔗 友链

[linux.do](https://linux.do)
