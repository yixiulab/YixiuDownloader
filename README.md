# 易修下载器 YixiuDownloader

开源免费的 Windows 下载器：多连接分段加速、浏览器插件资源嗅探、视频页面解析、断点续传，全部在本机运行，不收集任何数据。

[下载最新版](https://github.com/yixiulab/YixiuDownloader/releases/latest) · [官方页面](https://yixiulab.com/downloader/) · [反馈问题](https://github.com/yixiulab/YixiuDownloader/issues) · [English](#english)

## 功能

- **多连接分段加速**：一个文件多段同时下载（aria2 引擎），充分用满带宽。
- **Google Drive 直下**：粘贴公开共享的 Drive 文件/文件夹链接直接下载，不用打开浏览器；文档/表格/幻灯片自动导出为 docx/xlsx/pptx，文件夹递归展开批量下载（v0.1.7 起，仅支持「知道链接的任何人可查看」的公开文件）。
- **浏览器资源嗅探**：配套插件自动发现网页里的视频、音频与文件，一键送到下载器保存。
- **视频页面解析**：粘贴视频页面链接即可下载，可选清晰度（yt-dlp）；HLS/DASH 流媒体分片自动合并为 MP4（ffmpeg）。
- **断点续传**：暂停、断网、关机后都能从上次进度继续。
- **本机 API**：只监听 `127.0.0.1` 的本地接口，自己的脚本也能提交和管理下载任务。
- **自动更新**：启动时自动检查新版，设置里也可手动检查；一键下载、校验并自动替换重启，任务和设置不受影响（v0.1.1 起；v0.1.0 需手动下载新版一次）。
- **三语界面**：中文 / English / Italiano，默认跟随系统（插件跟随浏览器）语言，设置里可手动切换。
- **开源免费**：MIT 许可证，无广告、无账号、无统计上报。

> 仅下载你有权保存的内容。

![主界面](docs/screenshots/09-main-with-tasks.png)

![插件嗅探](docs/screenshots/07-popup.png)

## 下载与安装

系统要求：Windows 10 / 11（64 位）。

1. 到 [Releases](https://github.com/yixiulab/YixiuDownloader/releases/latest) 下载 Windows 便携版压缩包。
2. 解压到任意文件夹（建议不要放在需要管理员权限的目录）。
3. 双击运行易修下载器即可，免安装。任务与设置保存在用户数据目录，删除程序文件夹不会误删已下载的文件。

> 首次运行时 Windows SmartScreen 可能弹出「已保护你的电脑」——这是对未购买代码签名证书的新软件的常规提示。确认下载来源为本仓库 Releases 后，点「更多信息」→「仍要运行」即可。杀毒软件偶有启发式误报，可先核对发布页的 SHA-256 校验值再决定是否加入信任区。

## 浏览器插件安装

插件随便携版压缩包附带（`extension` 文件夹），支持 Chrome、Edge 等 Chromium 内核浏览器：

1. 先运行一次易修下载器桌面端（插件通过本机接口与它通信）。
2. 浏览器地址栏打开 `chrome://extensions`（Edge 为 `edge://extensions`），开启「开发者模式」。
3. 点「加载已解压的扩展程序」，选择压缩包里的 `extension` 文件夹。
4. 打开任意网页，点工具栏的插件图标即可查看嗅探到的资源并一键下载。

## 从源码构建

目录结构：

```
YixiuDownloader/
├── desktop/     # Windows 桌面端（界面 + 本机 API 服务 + 引擎调度）
├── extension/   # 浏览器插件（资源嗅探，Manifest V3）
├── site/        # 官方单页落地页（纯静态，无外部资源）
├── docs/        # 开发文档（含本机 API 契约）
└── scripts/     # 构建与打包脚本
```

前置条件：Node.js 20 或更高版本；Windows 上打包发布版。

```bash
# 桌面端：安装依赖并以开发模式运行
cd desktop
npm install
npm start

# 构建便携版发布包（具体脚本以 desktop/package.json 为准）
npm run dist
```

浏览器插件无需构建：按上文「加载已解压的扩展程序」直接选择仓库的 `extension/` 文件夹即可调试。

注意：aria2、yt-dlp、ffmpeg 的可执行文件不存放在仓库中，打包时由脚本下载/放入（见 `.gitignore` 与 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)）。

## 本机 API 简介

桌面端在本机启动 HTTP 服务，默认端口 `37652`，**只绑定 `127.0.0.1`**，外部网络无法访问。

| 接口 | 说明 | 鉴权 |
| --- | --- | --- |
| `GET /api/health` | 健康检查，返回名称与版本 | 无 |
| `POST /api/capture` | 插件提交嗅探到的资源 | 请求头 `X-YD-Client: extension` |
| `POST /api/tasks` | 新建下载任务 | Bearer 令牌 |
| `GET /api/tasks` / `GET /api/tasks/:id` | 查询任务列表 / 单个任务 | Bearer 令牌 |
| `POST /api/tasks/:id/pause` · `/resume` · `/delete` | 暂停 / 继续 / 删除任务 | Bearer 令牌 |

令牌由桌面端首次启动时随机生成，保存在用户数据目录的 `api-token.txt`，也可在界面设置页查看/复制。

新建任务示例（只有 `url` 必填；视频页面与 `.m3u8`/`.mpd` 链接会自动走解析与合并流程）：

```bash
curl -X POST http://127.0.0.1:37652/api/tasks \
  -H "Authorization: Bearer <你的令牌>" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://example.com/file.zip","filename":"file.zip"}'
```

完整字段与任务对象定义见 [docs/API-CONTRACT.md](docs/API-CONTRACT.md)。

## 隐私说明

- 没有账号系统，没有广告，没有统计、遥测或崩溃上报。
- 插件与桌面端只通过本机回环地址（`127.0.0.1`）通信，不经过任何服务器。
- 任务列表、设置与令牌只保存在你自己电脑的用户数据目录中。
- 下载请求只发往你提交的目标地址本身。
- 源代码全部公开，欢迎审查。

## 第三方组件

下载引擎由成熟的开源组件提供，它们以独立进程方式被调用、未经修改：aria2（GPL-2.0-or-later）、yt-dlp（Unlicense）、ffmpeg（LGPL 构建）。详情与许可证文本链接见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)。

## 免责声明

易修下载器只是一个通用下载工具。请仅下载你有权保存的内容，并遵守所在地区的法律法规与内容提供方/站点的使用条款；请勿用于侵犯版权、绕过付费或 DRM 保护等用途。因使用本软件产生的任何后果由使用者自行承担。

## 许可证

[MIT](LICENSE) © 2026 YixiuLab

---

<a id="english"></a>

# YixiuDownloader (English)

A free and open-source download manager for Windows: multi-connection segmented downloads, browser-extension resource sniffing, video page extraction, and resumable transfers — all running locally, collecting no data.

[Download the latest release](https://github.com/yixiulab/YixiuDownloader/releases/latest) · [Website](https://yixiulab.com/downloader/) · [Report an issue](https://github.com/yixiulab/YixiuDownloader/issues)

## Features

- **Multi-connection acceleration** — one file, many segments at once (aria2 engine), to make full use of your bandwidth.
- **Google Drive direct download** — paste a publicly shared Drive file/folder link and download directly, no browser needed; Docs/Sheets/Slides export to docx/xlsx/pptx, folders expand recursively (v0.1.7+, public "anyone with the link" files only).
- **Browser resource sniffing** — the companion extension finds videos, audio and files on the page you're viewing and sends them to the downloader in one click.
- **Video page extraction** — paste a video page URL and pick a quality (yt-dlp); HLS/DASH streams are merged into a single MP4 automatically (ffmpeg).
- **Resumable downloads** — pause, lose your connection, or shut down; transfers continue where they left off.
- **Local API** — a loopback-only (`127.0.0.1`) HTTP API so your own scripts can submit and manage tasks.
- **Auto-update** — checks for new releases at startup (or manually in Settings); one click downloads, verifies (SHA-256) and swaps in the new version, then restarts. Tasks and settings are preserved (since v0.1.1; v0.1.0 needs one manual download).
- **Trilingual UI** — 中文 / English / Italiano, following the system language (browser language for the extension) by default, switchable in Settings.
- **Free & open source** — MIT-licensed, no ads, no accounts, no telemetry.

> Only download content you have the right to save.

## Download & install

Requirements: Windows 10 / 11 (64-bit).

1. Download the Windows portable package from [Releases](https://github.com/yixiulab/YixiuDownloader/releases/latest).
2. Unzip it anywhere (preferably a folder that doesn't need admin rights).
3. Run YixiuDownloader — no installation needed. Tasks and settings live in your user data folder; deleting the program folder won't delete your downloads.

> On first launch, Windows SmartScreen may show "Windows protected your PC". This is the standard prompt for new software without a paid code-signing certificate. If you downloaded it from this repository's Releases, click "More info" → "Run anyway". Antivirus heuristics may also flag it occasionally; verify the SHA-256 checksum on the release page before adding it to your trust list.

## Browser extension

The extension ships inside the portable package (the `extension` folder) and works in Chrome, Edge and other Chromium-based browsers:

1. Run the YixiuDownloader desktop app once (the extension talks to it over the local API).
2. Open `chrome://extensions` (Edge: `edge://extensions`) and enable "Developer mode".
3. Click "Load unpacked" and select the `extension` folder from the package.
4. On any web page, click the extension icon to see sniffed resources and download them in one click.

## Build from source

Repository layout:

```
YixiuDownloader/
├── desktop/     # Windows desktop app (UI + local API server + engine orchestration)
├── extension/   # Browser extension (resource sniffing, Manifest V3)
├── site/        # Official one-page landing site (static, no external assets)
├── docs/        # Development docs (incl. the local API contract)
└── scripts/     # Build & packaging scripts
```

Prerequisites: Node.js 20 or later; package release builds on Windows.

```bash
# Desktop app: install dependencies and run in dev mode
cd desktop
npm install
npm start

# Build the portable release package (see desktop/package.json for exact scripts)
npm run dist
```

The extension needs no build step: load the repository's `extension/` folder via "Load unpacked" as described above.

Note: the aria2, yt-dlp and ffmpeg executables are not stored in this repository; packaging scripts fetch/place them at build time (see `.gitignore` and [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)).

## Local API

The desktop app serves HTTP on port `37652`, **bound to `127.0.0.1` only** — unreachable from the network.

| Endpoint | Description | Auth |
| --- | --- | --- |
| `GET /api/health` | Health check (name & version) | none |
| `POST /api/capture` | Extension submits a sniffed resource | header `X-YD-Client: extension` |
| `POST /api/tasks` | Create a download task | Bearer token |
| `GET /api/tasks` / `GET /api/tasks/:id` | List tasks / get one task | Bearer token |
| `POST /api/tasks/:id/pause` · `/resume` · `/delete` | Pause / resume / delete a task | Bearer token |

The token is generated randomly on first launch and stored as `api-token.txt` in the user data folder; it can also be viewed/copied in the app's settings page.

Create a task (only `url` is required; video page URLs and `.m3u8`/`.mpd` links are routed to extraction/merging automatically):

```bash
curl -X POST http://127.0.0.1:37652/api/tasks \
  -H "Authorization: Bearer <your-token>" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://example.com/file.zip","filename":"file.zip"}'
```

See [docs/API-CONTRACT.md](docs/API-CONTRACT.md) for the full field and task-object definitions.

## Privacy

- No accounts, no ads, no analytics, telemetry or crash reporting.
- The extension and desktop app communicate only over loopback (`127.0.0.1`), never through a server.
- Task lists, settings and the API token stay in your own user data folder.
- Download requests go only to the target URLs you submit.
- All source code is public — audit away.

## Third-party components

The download engines are mature open-source components, invoked as separate, unmodified processes: aria2 (GPL-2.0-or-later), yt-dlp (Unlicense) and ffmpeg (LGPL build). See [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) for details and license texts.

## Disclaimer

YixiuDownloader is a general-purpose download tool. Only download content you have the right to save, and comply with the laws of your region and the terms of the content provider/site. Do not use it to infringe copyright or to bypass paywalls or DRM. You are solely responsible for how you use this software.

## License

[MIT](LICENSE) © 2026 YixiuLab
