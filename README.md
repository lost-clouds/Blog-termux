# Blog-termux — Personal Dashboard + Blog Console

[简体中文](README_ZH.md) | [English](README.md)

> Pure static single-page application powered by Nginx. **Zero backend runtime** (no PHP/Node.js/Python).
> Integrates system dashboard, service navigation, Markdown blog reader, image gallery, and LLM model availability checker — responsive across PC, tablet, and mobile.

![Dashboard + Navigation](example/example.png)
![Blog — light theme](example/example0.png)
![Blog — dark theme](example/example1.png)

---

## ✨ Features

| Feature | Description |
|---------|-------------|
| 🔋 **Zero backend** | Pure static files, relies only on Nginx autoindex |
| 📊 **System dashboard** | CPU/memory/storage/network/battery/services/uptime, 30s polling |
| 🧭 **Service navigation** | Configurable grouped service cards, one-click launch |
| 📝 **Markdown blog** | 3-column Hugo Book-style reader with inline rendering, ToC, KaTeX math, TikZ diagrams, Mermaid charts |
| 🖼️ **Image gallery** | Grid view + search + lightbox |
| 🤖 **Model availability** | CLIProxyAPI `/v1/models` list with button-triggered availability + latency probing |
| 🌙 **Dark mode** | One-click toggle, preference auto-saved |
| 📡 **Offline ready** | Service Worker caching: articles/images available offline |
| 🛡️ **Security** | 5-layer HTML sanitizer, URL whitelist validation, content escaping |
| 🔧 **No root** | All system metrics collected without root privileges |
| 🧹 **Code quality** | ES Modules + JSDoc + ESLint + Prettier + Stylelint + CI gate |

> Originally forked from [bastienwirtz/homer](https://github.com/bastienwirtz/homer), extensively rewritten into its current form.
> See also: [Termux usage notes](Markdown/termux使用总结.md)

---

## 🚀 Quick Start

```bash
# 1. Clone
git clone https://github.com/lost-clouds/Blog-termux.git ~/Blog-termux

# 2. Download frontend dependencies (one-time, fully offline afterwards)
cd ~/Blog-termux/lib
curl -sSLO https://cdn.jsdelivr.net/npm/marked/marked.min.js
curl -sSLO https://cdn.jsdelivr.net/npm/katex/dist/katex.min.js
curl -sSLO https://cdn.jsdelivr.net/npm/katex/dist/katex.min.css
curl -sSLO https://cdn.jsdelivr.net/npm/katex/dist/contrib/auto-render.min.js
curl -sSLO https://cdn.jsdelivr.net/npm/github-markdown-css/github-markdown.min.css

# 3. Configure Nginx
cp example/Blog.conf $PREFIX/etc/nginx/conf.d/Blog.conf
# Edit: replace /path/to/Blog-termux with the actual absolute path

# 4. Setup dashboard cron (every 30s)
# Add to crontab:
#   * * * * * bash ~/Blog-termux/cron.sh ~/Blog-termux/dashboard.json
#   * * * * * sleep 30; bash ~/Blog-termux/cron.sh ~/Blog-termux/dashboard.json

# 5. (Optional) Generate static indexes for faster loading
bash ~/Blog-termux/gen_index.sh ~/Blog-termux
# Add to cron: */5 * * * * bash ~/Blog-termux/gen_index.sh ~/Blog-termux

# 6. Reload Nginx and open
nginx -s reload
# Visit http://127.0.0.1:7443
```

---

## 🏗️ Architecture

### Layout

```
index.html (SPA entry point)
  │
  ├─ header ─── brand title + theme toggle
  │
  ├─ tab-bar ── [Dashboard] [Nav] [Blog] [Gallery] [Models]
  │             top bar on PC/tablet | bottom-fixed on mobile
  │
  ├─ content (5 sections, 1 visible)
  │   ├── #sec-dashboard    8 cards: device / CPU / memory / storage / network / battery / services / uptime
  │   ├── #sec-nav          grouped service cards with search filter
  │   ├── #sec-blog         3-column: sidebar | inline render | ToC, HTML articles open in new tab
  │   ├── #sec-gallery      image grid with search + lightbox
  │   └── #sec-models       model list + button-triggered availability/latency probe
  │
  └─ lightbox ─── shared by Markdown images + gallery
```

### Script Load Chain

```
main.js  →  app.js  →  theme.js, utils.js, lightbox.js
                    →  dashboard.js   (constants.js)
                    →  navigation.js  (utils.js, constants.js)
                    →  blog.js        (utils.js, md-viewer.js, constants.js)
                    →  gallery.js     (utils.js, lightbox.js, constants.js)
                    →  models.js      (constants.js, models-core.js)
                    →  models-core.js (pure logic — parsing/classification/concurrency, no DOM)
                    →  md-viewer.js   (utils.js, sanitizer.js, footnotes.js, lightbox.js, constants.js)
                    →  mermaid-renderer.js (constants.js)
                    →  tikz-renderer.js   (forwards to tikz/* — no external deps)
```

All business JS uses **ES Modules** with explicit `import`/`export`. `main.js` is a single line `import './app.js'`. The only regular `<script>` is `lib/marked.min.js`.

### Data Flow

```
                    gen_index.sh (optional cron)
                    ──────────────────────→  Markdown/index.json
                                              Html/index.json
                    cron.sh (cron 30s)         Image/index.json
                    ──────────────────────→  dashboard.json
                                               │
                                               │ primary: fetch index.json
                                               │ fallback: DOMParser parse nginx autoindex HTML
                                               ↓
Markdown/Html/Image/ ── nginx autoindex ──→  /api/md/ | /api/html/ | /api/images/
                                               │
GET /api/dashboard ───────────────────────────┘
                                               ↓
dashboard.js (30s polling)       blog.js / gallery.js
→ updates 8 dashboard cards      → renders article list / image grid
```

**Core design**: `index.json` as primary data source, nginx autoindex as fallback. Frontend fetches structured JSON first (fast, reliable), falling back to `DOMParser`-based autoindex HTML parsing when the index is missing (404).

**Model probing** is the only feature that talks to an external service: `config.json` → `proxyApi`
supplies the CLIProxyAPI base URL and key, and `models.js` calls it directly from the browser
(the service returns `Access-Control-Allow-Origin: *`, so no reverse proxy is needed).

---

## 📁 Directory Structure

```
Blog-termux/
├── index.html                  # Single entry point — tabbed SPA
├── config.json                 # Service navigation + CLIProxyAPI (proxyApi) config
├── cron.sh                     # System metrics collector (no root)
├── gen_index.sh                # Static index generator
├── sw.js                       # Service Worker (offline cache)
├── styleguide.md               # Coding standards (naming/comments/module boundaries/toolchain)
│
├── css/
│   ├── style.css               # Build output (generated by build.sh, do not edit)
│   ├── build.sh                # Merge script
│   └── src/                    # Only editable CSS source
│       ├── variables.css       #   CSS custom properties
│       ├── base.css            #   Reset + typography
│       ├── layout.css          #   Page layout
│       ├── responsive.css      #   Responsive breakpoints
│       ├── components/         #   12 component stylesheets
│       └── themes/dark.css     #   Dark mode overrides
│
├── js/                         # ES Modules (entry + business + tikz/ subsystem)
│   ├── main.js                 #   Entry (import './app.js')
│   ├── app.js                  #   Main controller (boot, routing, coordination)
│   ├── theme.js                #   Theme manager
│   ├── utils.js                #   Utilities + URL safelist validation
│   ├── constants.js            #   Path constants
│   ├── sanitizer.js            #   HTML whitelist sanitizer
│   ├── footnotes.js            #   Footnote preprocessor
│   ├── lightbox.js             #   Image lightbox
│   ├── dashboard.js            #   System dashboard
│   ├── navigation.js           #   Service navigation
│   ├── blog.js                 #   Article list + inline rendering
│   ├── gallery.js              #   Image gallery
│   ├── models.js               #   Model availability probe (tab plugin)
│   ├── models-core.js          #   Probe logic: parsing/classification/bounded concurrency
│   ├── mermaid-renderer.js      #   Mermaid chart renderer
│   ├── md-viewer.js            #   Markdown rendering engine
│   ├── tikz-renderer.js         #   TikZ → SVG entry (forwards to js/tikz/*)
│   └── tikz/                   #   TikZ → SVG engine (split from a 1200-line monolith)
│       ├── render.js           #     Orchestration: prepareTikzBlocks / renderTikz
│       ├── script.js           #     Preprocess, statement split, foreach / macro expansion
│       ├── context.js          #     Named coords, node boxes, loop vars, bounding box
│       ├── expr.js             #     Math expression evaluation + coordinate parsing (anchors / calc)
│       ├── options.js          #     Option parsing → stroke / dash / font / scale / relative positioning
│       ├── styles.js           #     Style-definition parsing (X/.style, node distance)
│       ├── units.js            #     Length-unit conversion (cm/mm/pt/px → TikZ units)
│       ├── node.js             #     \node rendering (shape + text/math + relative positioning)
│       ├── path.js             #     \draw / \fill path tokenization
│       ├── shapes.js           #     circle / rectangle / grid / plot / arrowhead
│       ├── text.js             #     Display-length estimate, escapes, math split
│       ├── math.js             #     KaTeX lazy-load + <foreignObject> math fill
│       ├── color.js            #     Named / hex / TikZ mixing (red!40!blue)
│       └── constants.js        #     Units, palette, regex, ignored commands
│
├── Html/                       # HTML pages (indexed by gen_index.sh)
├── Image/                      # Image assets (posts / gallery / thumbnails)
├── Markdown/                   # .md articles
│
├── lib/                        # Vendored third-party libraries (zero CDN at runtime)
│   ├── marked.min.js
│   ├── katex.min.js + .css
│   ├── auto-render.min.js
│   └── github-markdown.min.css
│
├── example/
│   ├── Blog.conf               # Nginx config template
│   └── example*.png            # Screenshots
│
├── resume/                     # Self-contained resume sub-project
│   ├── index.html
│   ├── config.json
│   ├── css/resume.css
│   └── js/resume.js
│
└── .github/workflows/
    ├── lint.yml                # PR gate: JS/CSS/Shell checks
    └── release.yml             # Tag release: build + package + Release
```

---

## 📦 Module Reference

### Overview

| Module | Role | Dependencies | Key Implementation |
|--------|------|-------------|-------------------|
| `app.js` | Boot, tab routing, keyboard nav, SW registration | All modules | Ordered init, lazy-loads blog/gallery/models on first visit |
| `theme.js` | Light/dark toggle | — | `localStorage` persistence, `prefers-color-scheme` fallback |
| `utils.js` | Shared utilities | — | `escapeHtml`, `getSafeUrl` (whitelist), `fetchIndexOrAutoindex` (dual-source) |
| `constants.js` | Path registry | — | All API routes + lib paths centralized |
| `sanitizer.js` | HTML sanitizer | — | 5-layer whitelist: tags, attributes, URLs, classes, styles |
| `footnotes.js` | Footnote preprocessor | — | `[^id]` definitions → numbered footnotes with backlinks |
| `lightbox.js` | Image lightbox | — | Click/ESC/backdrop close, focus restoration |
| `dashboard.js` | System dashboard | `constants.js` | 8 cards, 30s polling + 8s timeout, visibility pause, progressive degradation |
| `navigation.js` | Service navigation | `utils.js`, `constants.js` | `config.json` grouped rendering, 250ms debounced search |
| `blog.js` | Article reader | `utils.js`, `md-viewer.js`, `constants.js` | 3-column layout, `Promise.allSettled` dual-directory, request ID race protection |
| `gallery.js` | Image gallery | `utils.js`, `lightbox.js`, `constants.js` | Thumbnail grid, lazy loading, 250ms debounced search |
| `models.js` | Model availability probe (tab plugin) | `constants.js`, `models-core.js` | Button-triggered only, live row updates, 250ms debounced search + status filter, request-ID race protection |
| `models-core.js` | Probe logic (pure, DOM-free) | — | `parseModelsResponse` / `extractErrorMessage` / `formatDuration` / bounded-concurrency `probeAllModels`, injectable fetcher |
| `md-viewer.js` | Markdown renderer | `utils.js`, `sanitizer.js`, `footnotes.js`, `lightbox.js`, `constants.js` | Full pipeline: footnotes → math → marked → sanitize → image paths → anchors → KaTeX |
| `mermaid-renderer.js` | Mermaid chart renderer | `constants.js` | Lazy-loaded Mermaid → SVG, syntax error graceful degradation |
| `tikz-renderer.js` | Basic TikZ → SVG renderer (entry) | `tikz/*` (14 modules) | Zero-dependency client-side TikZ parser, supports nodes, edges with arrows, circles, rectangles, grids (corner endpoints, `step=N`, `\fill … grid`), Bézier curves, arc, function plots, `\foreach` loops (including `{a,b,...,z}` mid-dot step lists and string loop vars over `\coordinate` names), `\pgfmathsetmacro`, colors (`red!40!blue`), math labels via KaTeX, inline `node[...]` labels on draw/fill paths (`node[midway]` / `node[above right]` / `at (x,y)`), **relative positioning** (`below=of X` / `right=2.5cm of X` / `xshift` / `yshift`), **style definitions** (`X/.style={…}`), **node-anchor references** (`at (X.south west)`) and `$...$` coordinate arithmetic, min sizes (`minimum width/height`). Fixed scale: 1 TikZ unit = 32px. Logic split into `js/tikz/` for modularity |
| `sw.js` | Service Worker | — | Cache-first (static), SWR (articles/images), Network-first (entry), Network-only (realtime) |

### Core Modules

#### dashboard.js — System Dashboard

Polls `GET /api/dashboard` every **30 seconds** with an **8-second AbortController timeout**. Polling pauses when tab is inactive or page hidden. Error degradation: 1 error → hint, 2–5 errors → stale indicator, **6+ errors** → full reset.

**8 cards:**

| Card | Content | Progress Bar |
|------|---------|:---:|
| 📱 Device | Brand + model, Android version, kernel | — |
| 🧠 CPU | Usage %, cores, model, per-cluster breakdown | blue |
| 💾 Memory | Used / total + SWAP row (hidden when SWAP = 0) | blue |
| 🗄️ Storage | Used / total | blue |
| 🌐 Network | Local IP, interface, IPv6 | — |
| 🔋 Battery | Level %, charging status, temperature | green |
| ⚙️ Services | Count + process name list | — |
| ⏱️ Uptime | e.g. "3d 12h 30m" | — |

`dashboard.json` schema (generated by `cron.sh`):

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

> `cpu.clusters` is optional (absent on systems without cpufreq/lscpu). Cluster names derived from `lscpu` Model name or `/proc/cpuinfo` CPU part → ARM Cortex/X map.

#### blog.js — Blog Reader

Hugo Book-style 3-column layout. `Promise.allSettled` fetches Markdown + HTML dual directories simultaneously (one failure doesn't block the other). Dual race-condition protection via `AbortController` + request ID counter.

| Feature | Detail |
|---------|--------|
| Data source | `index.json` first → nginx autoindex fallback (Markdown + HTML dual directory) |
| Filter | All / Markdown / HTML type toggle |
| Search | 250ms debounced, matches filename |
| Markdown | Inline render + auto-generated ToC |
| HTML | Opens in new tab |

#### md-viewer.js — Markdown Rendering Engine

Pure rendering module — no DOM lifecycle management. Complete 10-step pipeline:

| Step | Implementation |
|------|---------------|
| 1. Footnotes | Preprocess `[^id]` definitions → numbered footnotes with backlinks (skips fenced/inline code) |
| 2. Math extraction | 3-phase: `$$` → `\[` → `\(`, split→aligned normalization (skips fenced/inline code) |
| 3. Markdown parsing | `marked.parse()` with math placeholders |
| 4. XSS sanitization | 5-layer whitelist (tags, attrs, URLs, classes, styles) |
| 5. Block conversion | `<pre><code>` → Mermaid/TikZ `<div>` (post-sanitize, pre-DOM-op) |
| 6. Image paths | Relative paths rewritten to `/api/images/` |
| 7. Heading anchors | Auto-injected `#` permalinks with CJK slug support |
| 8. Image binding | Delegated click → shared `Lightbox` |
| 9. Math restoration | Restore placeholders + KaTeX lazy-load (gated on blocks or inline `$...$` math) |
| 10. Chart rendering | Mermaid lazy render first, then TikZ → SVG (zero-dependency client-side: nodes, edges with arrows, circles, rectangles, grids, Bézier, **arc**, function plots, `\foreach` incl. `{a,b,...,z}` step lists & named-coordinate string vars, `\pgfmathsetmacro`, inline `node[...]` labels, math labels via KaTeX, **relative positioning `below=of X` / `right of X` / `xshift` / `yshift`**, **styles `X/.style`**, **anchor references & `$...$` coordinate arithmetic**); picture-level `[scale=]`/`node distance=` apply; fixed scale 1 unit = 32px |

#### navigation.js — Service Navigation

Reads `config.json`, renders service cards grouped by category. Search filters by `name`, `subtitle`, and `tag` with 250ms debounce. URLs validated via `Utils.getSafeUrl()` — unsafe URLs render as inert `<div>`. External links use `target="_blank" rel="noopener"`.

#### models.js — Model Availability Probe

Renders the CLIProxyAPI (OpenAI-compatible) model list on the 5th tab and probes availability **only when the button is clicked** — no polling, no cron. Credentials come from `config.json` → `proxyApi.baseUrl` / `proxyApi.apiKey`.

Each probe issues `POST /v1/chat/completions` with `max_tokens: 1` and classifies the outcome:

| Outcome | Condition | Row display |
|---------|-----------|-------------|
| ✅ Available | HTTP 200 | latency, e.g. `312ms` / `6.7s` |
| ❌ Unavailable | HTTP 4xx/5xx | status code + error summary |
| 🟡 Timeout | no response within 30s | `> 30000ms` |
| ⚪ Unreachable | network-level failure | error message |

A list entry does not guarantee usability, which is why every model is actually called. Bounded concurrency of 6 plus a 30s per-request timeout keeps a 56-model sweep to a couple of minutes; rows update incrementally as each probe settles. Re-clicking the button aborts the in-flight round and starts a new one; leaving the tab aborts everything. Parsing, classification and scheduling live in `models-core.js` (zero DOM access), covered by `node js/models-core.test.mjs`.

---

## 📋 Deployment Guide

### Requirements

| Component | Purpose | Install |
|-----------|---------|---------|
| Nginx | Web server | `pkg install nginx` |
| cron / crond | Schedule cron.sh | `pkg install cronie termux-services` |
| curl | Download dependencies (one-time) | Pre-installed |
| Node.js + npm | Code linting (optional) | `pkg install nodejs-lts` |
| termux-api | Battery info (optional) | `pkg install termux-api` |

> **NOT required**: PHP, Node.js, Python, MySQL, Docker.

### 2. Download Dependencies

Place these 5 files in `lib/`. **Download once, then fully offline.**

```bash
mkdir -p ~/Blog-termux/lib && cd ~/Blog-termux/lib

curl -sSLO https://cdn.jsdelivr.net/npm/marked/marked.min.js
curl -sSLO https://cdn.jsdelivr.net/npm/katex/dist/katex.min.js
curl -sSLO https://cdn.jsdelivr.net/npm/katex/dist/katex.min.css
curl -sSLO https://cdn.jsdelivr.net/npm/katex/dist/contrib/auto-render.min.js
curl -sSLO https://cdn.jsdelivr.net/npm/github-markdown-css/github-markdown.min.css
curl -sSLO https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js

ls -lh lib/   # Should show 6 files, ~2.3MB total
```

### 3. Configure Nginx

```bash
cp ~/Blog-termux/example/Blog.conf $PREFIX/etc/nginx/conf.d/Blog.conf
sed -i 's|/path/to/Blog-termux|/your/real/path|g' $PREFIX/etc/nginx/conf.d/Blog.conf

# Ensure nginx.conf includes site configs:
#   http { include conf.d/*.conf; }

nginx -t && nginx -s reload
```

### 4. Configure Service Navigation

Edit `config.json`:

```json
{
  "services": [
    {
      "name": "Server",
      "icon": "🖥️",
      "items": [
        {
          "name": "My Service",
          "icon": "🤖",
          "subtitle": "Short description",
          "tag": "AI",
          "url": "https://your-server.local:8443/"
        }
      ]
    }
  ]
}
```

| Field | Description |
|-------|-------------|
| `name` | Display name |
| `icon` | Emoji (no icon font needed) |
| `subtitle` | Card description |
| `tag` | Corner badge |
| `url` | Target URL |

Refresh the page to apply.

### 5. Configure Model Probing (optional)

Add a `proxyApi` block to the same `config.json`:

```json
{
  "proxyApi": {
    "baseUrl": "http://127.0.0.1:8317/v1",
    "apiKey": "sk-cli-proxy-api-01"
  }
}
```

| Field | Description |
|-------|-------------|
| `baseUrl` | CLIProxyAPI root ending in `/v1`, or a same-origin path such as `/proxy-api/v1` |
| `apiKey` | Key sent as `?key=` (the format this deployment accepts) |

**Cross-device access is handled automatically.** When the page is opened from another device
(say `http://otserver.local:7443`), the browser would resolve a configured `127.0.0.1` to *its own*
machine and fail with `NetworkError`. The page therefore rewrites a loopback host
(`127.0.0.1` / `localhost` / `::1`) to the host it was loaded from, keeping the port and path —
the toolbar shows the address actually in use. Explicit non-loopback addresses are never rewritten,
so an API on a different machine still works. Requires CLIProxyAPI to listen on the LAN
(`0.0.0.0`, not just loopback) and to allow the page origin in CORS (it returns
`Access-Control-Allow-Origin: *` by default).

### Add Content

| Content type | Directory | Discovery |
|-------------|-----------|-----------|
| Markdown | `Markdown/` | `index.json` → autoindex fallback |
| HTML | `Html/` | `index.json` → autoindex fallback, opens in new tab |
| Images | `Image/` | `index.json` → autoindex fallback |

> `gen_index.sh` automatically skips `thumbnails/` and `archive/` directories. Run `bash gen_index.sh ~/Blog-termux` to build indexes, optionally add to cron: `*/5 * * * * bash ~/Blog-termux/gen_index.sh ~/Blog-termux`

---

## 🎮 Usage

| Action | How |
|--------|-----|
| Switch tab | PC/tablet: click top tab bar. Mobile: tap bottom nav |
| Toggle dark mode | Click ☀/☾ button, preference auto-saved |
| Search services | Nav tab → type in search box (matches name/description/tag) |
| Search articles | Blog tab → type keywords → filter by type |
| Read article | Click article → inline render in center panel, auto-generated ToC |
| Browse images | Gallery tab → search or scroll → click for lightbox |
| Check model availability | Models tab → click ▶ 检测可用性 → rows update live with status + latency |
| Shortcuts | `←` `→` cycle tabs, `Home` `End` jump to first/last, `ESC` close lightbox |

---

## ❓ FAQ

### Blog/gallery/nav shows "Loading..." with no data?

```bash
curl http://127.0.0.1:7443/api/md/     # Is autoindex working?
ls ~/Blog-termux/Markdown/              # Are directories empty?
# Check browser console (F12) — usually a path mismatch in nginx config
```

### Dashboard cards show "--"?

```bash
cat ~/Blog-termux/dashboard.json        # Exists and valid JSON?
bash ~/Blog-termux/cron.sh              # Run manually
ps aux | grep crond                     # Is cron running?
```

### Battery card shows "--"?

Install `termux-api` (also install Termux:API app on Android and grant permissions). Other functionality unaffected.

### Images in Markdown not displaying?

Place images in `Image/` directory, reference by filename (reader auto-rewrites paths to `/api/images/<filename>`).

### Math formulas render as raw text?

Verify `katex.min.js` and `auto-render.min.js` exist in `lib/`. KaTeX loads on demand. Check browser console for 404s.

---

## 🔧 Development

### Coding Standards

The project provides [`styleguide.md`](styleguide.md) defining complete code conventions:

- **Module boundaries** — Read/write rules per directory (`lib/` read-only, `css/style.css` is build output, etc.)
- **JavaScript conventions** — ES Modules, naming, JSDoc templates
- **CSS conventions** — Variable naming, component partitioning, BEM
- **Shell script conventions** — Header format, fallback chain comments
- **HTML conventions** — Section comment format
- **Toolchain** — ESLint + Prettier + Stylelint + ShellCheck
- **Module registry** — All modules with exposure method, dependencies, responsibilities

```bash
npm install     # Install dev dependencies
npm run lint    # JS/CSS/Shell code check
npm run format  # Auto-format
npm test        # Node test suites (models probe + integration + runtime + tikz)
```

### CI Workflows

| Workflow | Trigger | Checks |
|----------|---------|--------|
| `lint.yml` | PR push (on JS/CSS/Shell changes) | ESLint + Stylelint + ShellCheck |
| `release.yml` | Tag push | Lint pass (blocking) then build + package + release |

---

## 📄 Technical Highlights

| Feature | Implementation |
|---------|---------------|
| 🔌 Zero backend | nginx autoindex + `DOMParser` fallback parsing |
| 📦 Zero external deps | All libraries vendored in `lib/`, fully offline after first download |
| 🔒 No root | `cron.sh` uses `/proc/stat` / `free` / `df` / `ps` / `getprop` |
| 🛡️ Security | 5-layer HTML sanitizer + URL whitelist + `escapeHtml` on user content |
| 📡 Offline | Service Worker 4 strategies: cache-first, SWR, network-first, network-only |
| 🌙 Theming | CSS custom properties + `body.dark` toggle, system preference auto-detect |
| 📱 Responsive | 3 breakpoints (1024px / 639px / 400px), top tabs → bottom nav on mobile |
| ⚡ Performance | Inactive tabs don't fetch, KaTeX lazy-loaded, dashboard visibility pause |
| 🤖 Model probe | Button-triggered only, bounded concurrency 6, 30s per-request timeout, incremental rows |
| 🛡️ Race protection | `AbortController` + request ID counter, `Promise.allSettled` multi-source |
| 🧹 Code quality | JSDoc coverage, ES Modules, ESLint + Prettier + Stylelint + CI gate |

---

## 🔗 Links

[linux.do](https://linux.do)
