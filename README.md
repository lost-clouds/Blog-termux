# Blog-termux — Personal Dashboard + Blog Console

[简体中文](README_ZH.md) | [English](README.md)

> Pure static single-page application powered by Nginx. **Zero backend runtime** (no PHP/Node.js/Python).
> Integrates system dashboard, service navigation, Markdown blog reader, image gallery, and LLM model availability checker — responsive across PC, tablet, and mobile.

![Dashboard + Navigation](example/example.png)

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
| 🔌 **Plugin tabs** | Each tab is a self-contained plugin loaded on first visit; add/remove one entry in the manifest to plug/unplug a feature |
| 🧹 **Code quality** | ES Modules + JSDoc + ESLint + Prettier + Stylelint + node test suites + CI gate |

> Originally forked from [bastienwirtz/homer](https://github.com/bastienwirtz/homer), extensively rewritten into its current form.
> Every tab is a self-contained plugin (see [js/plugins/manifest.js](js/plugins/manifest.js)).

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
curl -sSLO https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js

# 3. Configure Nginx
cp example/Blog.conf $PREFIX/etc/nginx/conf.d/Blog.conf
# Edit: replace /path/to/Blog-termux with the actual absolute path,
#       and replace the CSP connect-src placeholder with your CLIProxyAPI origin
#       (see "Security notes" in the Deployment Guide below)

# 4. Setup dashboard cron (every 30s)
# Add to crontab (both entries together make it once per 30s: minute 0s + 30s):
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
  ├─ #pluginSections (5 plugin sections, 1 visible; injected by template())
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
index.html
  ├─ theme-boot.js (head, synchronous, anti-FOUC theme bootstrap; no imports)
  └─ marked.min.js (global) + main.js
        └─ app.js — plugin host (tab bar, hash routing, lifecycle, SW)
              ├─ theme.js / lightbox.js            always loaded
              ├─ core/plugin-host.js               pure logic (Node-testable)
              └─ plugins/manifest.js               ordered feature list
                    ├─ ./dashboard.js → dashboard.js (constants.js)
                    ├─ ./nav.js       → navigation.js (utils.js, constants.js)
                    ├─ ./blog.js      → blog.js → md-viewer.js → sanitizer / footnotes / katex-loader
                    │                            (+ utils / lightbox / constants)
                    │                            → mermaid-renderer.js (lazy mermaid lib)
                    │                            → tikz-renderer.js   (lazy; only if a tikz block exists)
                    ├─ ./gallery.js   → gallery.js (utils.js, lightbox.js)
                    └─ ./models.js    → models.js (models-core.js — pure logic)
```

All business JS uses **ES Modules** with explicit `import`/`export`. `main.js` is a single line `import './app.js'`. The only regular `<script>` tags are `lib/marked.min.js` (global Markdown parser) and `js/theme-boot.js` (head-synchronous theme bootstrap that prevents a light/dark flash before CSS loads; it imports nothing and is not an ES Module).

Each plugin module is imported **the first time its tab is activated** (`import('./plugins/' + file)`); plugins that were never visited are never fetched, parsed or executed. Adding a feature = new file in `js/plugins/` + one manifest entry.

**What is (and is not) a plugin**

| Layer | Examples | Plugin? | Reason |
|-------|----------|---------|--------|
| Tab-level feature | `plugins/dashboard.js`, `plugins/blog.js` | ✅ | Owns a section template, lifecycle and data loading; can be plugged/unplugged by editing one manifest line |
| Feature logic | `dashboard.js`, `blog.js`, `models.js` | ❌ | Imported by exactly one plugin; kept separate so the plugin stays a thin adapter and logic stays Node-testable |
| Shared renderers | `md-viewer.js`, `tikz/*`, `mermaid-renderer.js` | ❌ | Used by the blog plugin; the TikZ engine is itself lazy-imported only when an article contains a tikz block |
| Pure logic | `models-core.js`, `core/plugin-host.js` | ❌ | DOM-free, unit-tested; a plugin wraps them |

The manifest is deliberately **static** (no remote install): the site is offline-first and the Service Worker precaches every plugin module and the whole TikZ engine, so the list must be known at build time. The only exception is the 3.4MB Mermaid bundle, which is cached on first use instead (see `sw.js` in the module table below).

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
├── index.html                  # Plugin host mount points (tab bar / sections / bottom nav)
├── config.json                 # Service navigation + CLIProxyAPI (proxyApi) config
├── cron.sh                     # System metrics collector (no root)
├── gen_index.sh                # Static index generator
├── sw.js                       # Service Worker (offline cache)
├── build.sh                    # CSS build + content-hash cache version (sw.js / ?v=)
├── styleguide.md               # Coding standards (naming/comments/module boundaries/toolchain)
│
├── css/
│   ├── style.css               # Build output (generated by build.sh, do not edit)
│   ├── build.sh                # Merge script
│   └── src/                    # Only editable CSS source
│       ├── _header.css         #   Table-of-contents header (comment only)
│       ├── variables.css       #   CSS custom properties
│       ├── base.css            #   Reset + typography
│       ├── layout.css          #   Page layout
│       ├── responsive.css      #   Responsive breakpoints
│       ├── components/         #   13 component stylesheets (incl. plugins.css)
│       └── themes/dark.css     #   Dark mode overrides
│
├── js/                         # ES Modules (entry + business + tikz/ subsystem)
│   ├── main.js                 #   Entry (import './app.js')
│   ├── theme-boot.js           #   Anti-FOUC theme bootstrap (head, classic script, not an ES Module)
│   ├── app.js                  #   Plugin host: boot, tab bar, hash routing, lifecycle, SW
│   ├── core/plugin-host.js     #   Manifest validation + routing helpers (pure, Node-tested)
│   ├── plugins/                #   One self-contained plugin per tab
│   │   ├── manifest.js         #     Ordered feature list (add/remove = plug/unplug)
│   │   ├── dashboard.js        #     Dashboard tab template + lifecycle
│   │   ├── nav.js              #     Navigation tab template + lifecycle
│   │   ├── blog.js             #     Blog tab template + lifecycle
│   │   ├── gallery.js          #     Gallery tab template + lifecycle
│   │   └── models.js           #     Models tab template + lifecycle
│   ├── theme.js                #   Theme manager
│   ├── utils.js                #   Utilities + URL safelist validation
│   ├── constants.js            #   Path constants
│   ├── katex-loader.js         #   Shared KaTeX core + auto-render loader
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
│   ├── *.test.mjs              #   Node suites (plugin host + contract, app smoke, sanitizer, models,
│   │                           #   tikz, md-viewer pure logic, utils, footnotes)
│   └── tikz/                   #   TikZ → SVG engine (16 modules, split from a monolith)
│       ├── render.js           #     Orchestration: prepareTikzBlocks / renderTikz
│       ├── script.js           #     Preprocess, statement split, foreach / macro expansion
│       ├── context.js          #     Named coords, node boxes, loop vars, bounding box
│       ├── expr.js             #     Math expression evaluation + coordinate parsing (anchors / calc)
│       ├── options.js          #     Option parsing → stroke / dash / font / scale / relative positioning
│       ├── styles.js           #     Style-definition parsing (X/.style, node distance)
│       ├── units.js            #     Length-unit conversion (cm/mm/pt/px → TikZ units)
│       ├── node.js             #     \node rendering (shape + text/math + relative positioning)
│       ├── path.js             #     \draw / \fill path tokenization
│       ├── path-tokenizer.js   #     Path token scanner (coords / operators / options)
│       ├── shapes.js           #     circle / rectangle / grid / plot / arrowhead
│       ├── shape-transform.js  #     Shape sampling under rotate/scale transforms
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
│   ├── mermaid.min.js          # 3.4MB — cached on first use, not precached by the SW
│   └── github-markdown.min.css
│
├── example/
│   ├── Blog.conf               # Nginx config template
│   ├── resume.conf             # Optional /resume/ server block
│   └── example.png             # Screenshot
│
├── resume/                     # Self-contained resume sub-project
│   ├── index.html
│   ├── config.json             # Placeholder content — fill in before publishing
│   ├── css/resume.css
│   └── js/resume.js
│
└── .github/workflows/
    ├── lint.yml                # PR/push gate: README sync + JS/CSS/Shell lint + node tests
    └── release.yml             # Tag release: lint + tests + build + package + Release
```

---

## 📦 Module Reference

### Overview

| Module | Role | Dependencies | Key Implementation |
|--------|------|-------------|-------------------|
| `app.js` | Plugin host: tab bar/sections, routing, lifecycle, SW | `core/plugin-host.js`, `plugins/manifest.js`, `theme.js`, `lightbox.js` | Builds tabs from the manifest, imports each plugin **on first visit**, discards late activations, renders load/error states |
| `theme-boot.js` | Anti-FOUC theme bootstrap | — | Classic (non-module) script executed synchronously in `<head>`: reads `localStorage`/`prefers-color-scheme` and sets the theme before the first paint, so the page never flashes light before turning dark |
| `core/plugin-host.js` | Manifest + routing logic (pure) | — | `normalizeManifest` (id/file validation, freeze), `resolveInitialTab`, `stepTab`; Node-tested |
| `plugins/manifest.js` | Ordered plugin registry | — | Add/remove one entry to plug/unplug a whole tab |
| `plugins/*.js` | One file per tab | business module of that tab | `id` + `template()` + optional `init/onEnter/onLeave/hasData/load`; the only place tab markup lives |
| `theme.js` | Light/dark toggle | — | `localStorage` persistence, `prefers-color-scheme` fallback |
| `utils.js` | Shared utilities | — | `escapeHtml`, `slugify`, `getSafeUrl` (whitelist), `fetchIndexOrAutoindex` (dual-source) |
| `constants.js` | Path registry | — | All API routes + lib paths centralized |
| `sanitizer.js` | HTML sanitizer | — | Whitelist tags/attrs/URLs/classes/styles; unknown tags are **unwrapped** (content kept), dangerous tags dropped with their subtree; task-list checkboxes forced `disabled` |
| `footnotes.js` | Footnote preprocessor | `utils.js` | `[^id]` definitions → numbered footnotes with backlinks |
| `katex-loader.js` | Shared KaTeX loader | `constants.js` | Single promise for core + auto-render; shared by `md-viewer` and TikZ math (no duplicate script tags) |
| `lightbox.js` | Image lightbox | — | Click/ESC/backdrop close, focus restoration |
| `dashboard.js` | System dashboard | `constants.js` | 8 cards, 30s polling + 8s timeout, visibility pause, progressive degradation |
| `navigation.js` | Service navigation | `utils.js`, `constants.js` | `config.json` grouped rendering, 250ms debounced search |
| `blog.js` | Article reader | `utils.js`, `md-viewer.js`, `constants.js` | 3-column layout, `Promise.allSettled` dual-directory, request ID race protection |
| `gallery.js` | Image gallery | `utils.js`, `lightbox.js`, `constants.js` | Thumbnail grid, lazy loading, 250ms debounced search |
| `models.js` | Model availability probe (tab plugin) | `constants.js`, `models-core.js` | Button-triggered only, live row updates, 250ms debounced search + status filter, request-ID race protection |
| `models-core.js` | Probe logic (pure, DOM-free) | — | `parseModelsResponse` / `extractErrorMessage` / `formatDuration` / bounded-concurrency `probeAllModels`, injectable fetcher |
| `md-viewer.js` | Markdown renderer | `utils.js`, `sanitizer.js`, `footnotes.js`, `lightbox.js`, `katex-loader.js`, `constants.js`, `mermaid-renderer.js` | Full pipeline: footnotes → math → marked → sanitize → image paths → anchors → KaTeX |
| `mermaid-renderer.js` | Mermaid chart renderer | `constants.js` | Lazy-loaded Mermaid → SVG, syntax error graceful degradation |
| `tikz-renderer.js` | TikZ → SVG renderer (entry) | `tikz/*` (16 modules) | Zero-dependency client-side TikZ parser, supports nodes, edges with arrows, circles, rectangles, grids (corner endpoints, `step=N`, `\fill … grid`), Bézier curves, arc, function plots, `\foreach` loops (including `{a,b,...,z}` mid-dot step lists and string loop vars over `\coordinate` names), `\pgfmathsetmacro`, colors (`red!40!blue`), math labels via KaTeX, inline `node[...]` labels on draw/fill paths (`node[midway]` / `node[above right]` / `at (x,y)`), **relative positioning** (`below=of X` / `right=2.5cm of X` / `xshift` / `yshift`), **style definitions** (`X/.style={…}`), **node-anchor references** (`at (X.south west)`) and `$...$` coordinate arithmetic, min sizes (`minimum width/height`). Fixed scale: 1 TikZ unit = 32px. Logic split into `js/tikz/` for modularity |
| `sw.js` | Service Worker | — | Cache-first (static), SWR (articles / images / HTML pages / fonts), Network-first (entry), Network-only (realtime, incl. `/api/summary` — reserved, no frontend caller yet). The app shell (`/`, `index.html`, `config.json`, `css/`, all of `js/` incl. every plugin and `tikz/`, `lib/` except Mermaid, favicon) is precached on install; `/lib/mermaid.min.js` is **not** precached and is cached on first use by the cache-first fallback |
| `md-viewer.test.mjs` | md-viewer pure-logic suite (`node`) | `md-viewer.js` | Math-block extraction (`$$` / `\[` / `\(`), code-fence protection, inline-math detection (`$5 and $10` false-positive guard), image-path resolution |
| `utils.test.mjs` | utils suite (`node`) | `utils.js` | `escapeHtml`, `slugify`, `getSafeUrl` whitelist, `fetchIndexOrAutoindex` dual-source (index.json → autoindex fallback → `HTTP 404`) |
| `footnotes.test.mjs` | footnotes suite (`node`) | `footnotes.js` | `[^id]` definitions → numbered backlinks, ordering, code-fence protection, undefined refs left untouched |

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

**Collection cost.** `cron.sh` used to take about 7.9 s per run (roughly 26% of wall time on a
phone); it now takes about 1.2 s. Device brand/model, Android and kernel versions, CPU model and
the `lscpu` cluster-name map are cached in `${TMPDIR:-/tmp}/.cron_static_cache` (TTL 3600 s), the
public IPv6 address has its own cache (TTL 300 s; the field stays `"-"` and nothing is cached when
`curl` is missing or fails), battery and IPv6 are collected in the background in parallel, and CPU
cluster aggregation, service scanning and JSON field cleaning no longer fork per item. The output
schema is unchanged and dynamic metrics (CPU/memory/disk/battery/uptime/services) are still
refreshed every run. Caches are updated with temp file + atomic `mv`, so concurrent cron runs are
safe. The remaining time is dominated by the external `termux-battery-status` call (0.5-2.9 s in
testing), so collapsing the two crontab lines into one per-minute run is a reasonable power-saving
choice; the cost is that the dashboard may lag up to 60 s instead of 30 s.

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
| 10. Chart rendering | Mermaid lazy render first, then TikZ → SVG (zero-dependency client-side: nodes, edges with arrows, circles, rectangles, grids, Bézier, **arc**, function plots, `\foreach` incl. `{a,b,...,z}` step lists & named-coordinate string vars, `\pgfmathsetmacro`, inline `node[...]` labels, math labels via KaTeX, **relative positioning `below=of X` / `right of X` / `xshift` / `yshift`**, **styles `X/.style`**, **anchor references & `$...$` coordinate arithmetic**, **polar `(a:r)` / `(a:b:r)`**, **orthogonal `-|` / `|-` connectors**, **`\path[draw/fill]` visible per its options while a bare `\path` (no options) stays invisible**, **trig functions use TikZ degree convention (default degrees)**, **styles apply to `\draw` paths too**, **`--` segments before a shape (circle/rectangle/grid) are no longer swallowed**); picture-level `[scale=]`/`node distance=` apply; fixed scale 1 unit = 32px |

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

A list entry does not guarantee usability, which is why every model is actually called. Bounded concurrency of 6 plus a 30s per-request timeout keeps a 50+ model sweep to a couple of minutes; rows update incrementally as each probe settles. Re-clicking the button aborts the in-flight round and starts a new one; leaving the tab aborts everything. Parsing, classification and scheduling live in `models-core.js` (zero DOM access), covered by `node js/models-core.test.mjs`.

---

## 📋 Deployment Guide

### 1. Requirements

| Component | Purpose | Install |
|-----------|---------|---------|
| Nginx | Web server | `pkg install nginx` |
| cron / crond | Schedule cron.sh | `pkg install cronie termux-services` |
| curl | Download dependencies (one-time) | Pre-installed |
| Node.js + npm | Code linting (optional) | `pkg install nodejs-lts` |
| termux-api | Battery info (optional) | `pkg install termux-api` |

> **NOT required**: PHP, Node.js, Python, MySQL, Docker.

### 2. Download Dependencies

Place these 6 files (plus KaTeX's `fonts/`) in `lib/`. **Download once, then fully offline.**

```bash
mkdir -p ~/Blog-termux/lib && cd ~/Blog-termux/lib

curl -sSLO https://cdn.jsdelivr.net/npm/marked/marked.min.js
curl -sSLO https://cdn.jsdelivr.net/npm/katex/dist/katex.min.js
curl -sSLO https://cdn.jsdelivr.net/npm/katex/dist/katex.min.css
curl -sSLO https://cdn.jsdelivr.net/npm/katex/dist/contrib/auto-render.min.js
curl -sSLO https://cdn.jsdelivr.net/npm/github-markdown-css/github-markdown.min.css
curl -sSLO https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js

ls -lh lib/   # 6 files + fonts/, ~5MB total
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
| `apiKey` | Sent as an `Authorization: Bearer` header (CLIProxyAPI's CORS preflight allows it, so the key never appears in the URL or access logs) |

> ⚠️ **`proxyApi.apiKey` is stored in plaintext and served as a static file.** Anyone who can open
> the site can read `config.json` (browser devtools, `curl http://host/config.json`) and lift the
> key. See [Security notes](#7-security-notes) below for the two supported mitigations.

**Cross-device access is handled automatically.** When the page is opened from another device
(say `http://otserver.local:7443`), the browser would resolve a configured `127.0.0.1` to *its own*
machine and fail with `NetworkError`. The page therefore rewrites a loopback host
(`127.0.0.1` / `localhost` / `::1`) to the host it was loaded from, keeping the port and path —
the toolbar shows the address actually in use. Explicit non-loopback addresses are never rewritten,
so an API on a different machine still works. Requires CLIProxyAPI to listen on the LAN
(`0.0.0.0`, not just loopback) and to allow the page origin in CORS (it returns
`Access-Control-Allow-Origin: *` by default).

### 6. Add Content

| Content type | Directory | Discovery |
|-------------|-----------|-----------|
| Markdown | `Markdown/` | `index.json` → autoindex fallback |
| HTML | `Html/` | `index.json` → autoindex fallback, opens in new tab |
| Images | `Image/` | `index.json` → autoindex fallback |

> `gen_index.sh` automatically skips `thumbnails/` and `archive/` directories. Run `bash gen_index.sh ~/Blog-termux` to build indexes, optionally add to cron: `*/5 * * * * bash ~/Blog-termux/gen_index.sh ~/Blog-termux`

### 7. Security notes

The bundled `example/Blog.conf` enables a Content-Security-Policy and gzip. Read this section before
exposing the site.

**CSP (`connect-src`) — must be edited on deploy.** The server block sends

```text
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data: https: http:; font-src 'self' data:;
connect-src 'self' http://127.0.0.1:8317; object-src 'none';
base-uri 'self'; form-action 'self'; frame-ancestors 'self'
```

`http://127.0.0.1:8317` is a **placeholder**. Replace it with the real origin of your CLIProxyAPI
(the scheme + host + port of `proxyApi.baseUrl`; a same-origin path such as `/proxy-api/v1` needs
nothing extra). If you forget, the browser blocks every probe request and the "Models" tab fails
with a CSP violation. Keep `style-src 'unsafe-inline'` — KaTeX, Mermaid and the TikZ engine write
inline `style` attributes and would lose all styling without it. If you add `add_header` to a new
location, repeat the full security-header set there: nginx discards inherited headers for that
location.

`img-src` allows `https: http:` on purpose: the HTML sanitizer already whitelists external
http(s) image URLs, so restricting CSP to `'self'` would create a two-layer mismatch ("image
passes the sanitizer but the browser blocks it"). To forbid external images (fewer tracking
pixels), delete `https: http:` from `img-src`.

**gzip is on.** `gzip on` with `gzip_types` for JS/CSS/JSON/SVG is already configured; the 3.4MB
Mermaid bundle shrinks dramatically. If `nginx -t` reports `unknown directive: gzip`, your nginx
was built without `ngx_http_gzip_module` — reinstall it instead of deleting the block.

**`proxyApi.apiKey` is public.** `config.json` is a static file, so its key is visible to anyone
who can load the site (it is only "hidden" from URLs and access logs, not from the client). Two
workable options:

1. **Keep it on a trusted network.** Serve the site only on a LAN / VPN, or put access control in
   front of it (nginx `auth_basic`, an allowlist, or a reverse-proxy login). Treat the key as
   low-privilege.
2. **Inject the key at the reverse proxy.** Remove `apiKey` from `config.json` and have the proxy
   add `Authorization: Bearer <key>` to `/proxy-api/` requests, forwarding to CLIProxyAPI. The key
   then never ships to the browser.

**Mermaid is cached on demand.** `/lib/mermaid.min.js` (3.4MB) is no longer precached on the first
visit; the Service Worker fetches and caches it the first time an article actually contains a
Mermaid block (cache-first from then on). Offline reading of already-rendered pages is unaffected.

**`resume/` is a standalone sub-site.** `resume/index.html` is its own page (own CSS/JS/config), and
`resume/config.json` ships with **placeholder content** (name, title, bio, social links, projects,
contact). Fill it in before publishing, or leave it unpublished. It is served by the optional
`example/resume.conf` server block and is not part of the SPA's Service Worker cache.

**Known limitation: Mermaid + CSP.** The Mermaid bundle contains an expression-evaluation path
(`(0,eval)`). Articles using advanced Mermaid directives that depend on it (for example
`%%{init}%%`) will throw a CSP violation with the policy above. Adding `'unsafe-eval'` to
`script-src` would make it work but noticeably weakens the policy — prefer rewriting the diagram
syntax instead.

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
npm run lint    # JS/CSS/Shell code check (eslint js/ sw.js --ext .js,.mjs)
npm run format  # Auto-format
npm test        # 11 Node suites: plugin host + contract + app smoke + sanitizer + models + tikz
                #               + md-viewer + utils + footnotes
                # (the suites are plain Node scripts; only lint/format need npm install)
bash build.sh   # rebuild CSS + rewrite SW cache version (run before release)
```

### Adding a tab plugin

1. Create `js/plugins/<id>.js` exporting `{ id, template(), init?, onEnter?, onLeave?, hasData?, load? }`.
2. Add `{ id, label, icon, file: '<id>.js' }` to [js/plugins/manifest.js](js/plugins/manifest.js).
3. Add the file to `sw.js` `SHELL` (enforced by `build.sh`), register any new CSS in `css/build.sh`.

`npm test` includes a contract test that fails if any of the above is out of sync.

### CI Workflows

| Workflow | Trigger | Checks |
|----------|---------|--------|
| `lint.yml` | PR / push to main | Symlink guard + README.md/README_ZH.md sync (H2 headings + code fences) + ESLint + Stylelint + ShellCheck **+ `npm test`** |
| `release.yml` | Tag push | Lint + tests (blocking) then build + package + release |

---

## 📄 Technical Highlights

| Feature | Implementation |
|---------|---------------|
| 🔌 Zero backend | nginx autoindex + `DOMParser` fallback parsing |
| 📦 Zero external deps | All libraries vendored in `lib/`, fully offline after first download |
| 🔒 No root | `cron.sh` uses `/proc/stat` / `free` / `df` / `ps` / `getprop` |
| 🛡️ Security | 5-layer HTML sanitizer + URL whitelist + `escapeHtml` on user content; nginx CSP + gzip; API key injection documented for reverse-proxy deployments |
| 📡 Offline | Service Worker 4 strategies: cache-first, SWR, network-first, network-only |
| 🌙 Theming | CSS custom properties + `body.dark` toggle, system preference auto-detect |
| 📱 Responsive | 4 breakpoints (1199px / 1023px / 639px / 400px), top tabs → bottom nav on mobile |
| ⚡ Performance | Only the active tab's plugin is loaded; KaTeX/mermaid/TikZ lazy-loaded; dashboard visibility pause |
| 🔌 Pluginisation | Tabs are manifest-driven plugins with `init/onEnter/onLeave/hasData/load`; `index.html` holds mount points only |
| 🤖 Model probe | Button-triggered only, bounded concurrency 6, 30s per-request timeout, incremental rows |
| 🛡️ Race protection | `AbortController` + request ID counter, `Promise.allSettled` multi-source |
| 🧹 Code quality | JSDoc coverage, ES Modules, ESLint + Prettier + Stylelint + CI gate |

---

## 🔗 Links

[linux.do](https://linux.do)
