# 易修下载器桌面端 - 构建说明

Electron 桌面端（主进程 JS + 原生 HTML/CSS/JS 渲染进程，无框架）。
全部原创代码；aria2 / yt-dlp / ffmpeg 只作为独立进程调用，首次需要时
从官方渠道下载到用户数据目录并校验 SHA256，不随安装包分发。

## 目录结构

```
desktop/
  main.js            Electron 主进程（窗口、托盘、IPC、API 启动）
  preload.js         渲染进程白名单桥
  renderer/          界面（index.html / style.css / app.js）
  lib/
    util.js          分类、文件名、下载、校验和等通用工具
    server.js        本机 API（端口 37652，严格按 docs/API-CONTRACT.md）
    tasks.js         任务管理器（持久化、续传、降连接重试）
    aria2.js         aria2 JSON-RPC 引擎
    ytdlp.js         yt-dlp 引擎（进度解析、暂停/继续）
    kernels.js       内核下载与 SHA256 校验
    update.js        检查 GitHub Releases 更新（只提示不自动替换）
  assets/            图标（icon.svg 原图 + PNG 多尺寸 + icon.ico）
  tools/             make-icon.js（纯 Node 生成图标）、check-syntax.js
  test/api-smoke.js  无 Electron 冒烟测试（API 鉴权 + 单元断言）
```

## 开发运行

需要 Node.js LTS（>= 18）。

```powershell
cd desktop
npm install
npm start
```

自检（不需要装 Electron 也能跑）：

```powershell
node tools/check-syntax.js   # 全部 JS 文件 node --check
node test/api-smoke.js       # 本机 API 冒烟 + 单元断言
node tools/make-icon.js      # 重新生成图标 PNG/ICO
```

## Windows 打包（portable zip）

在 Windows 机器上执行（electron-builder 需要下载 Electron Windows 运行时）：

```powershell
cd desktop
npm install
npm run dist
```

产物在 `desktop/dist/`：

- `易修下载器-0.1.0-win-x64.zip` —— 解压即用的 portable 包
  （`package.json` 里 build.win.target = zip，appId `com.yixiulab.downloader`，
  productName「易修下载器」，图标 `assets/icon.ico`）

只想看未打包目录结构时：

```powershell
npm run dist:dir   # 产物 dist/win-unpacked/易修下载器.exe
```

说明：

- 包未做代码签名，首次运行 Windows SmartScreen 可能提示「未知发布者」，
  点「更多信息 → 仍要运行」即可；正式发布建议补签名。
- 内核不在包里：首次启动后台预下载 aria2（约 2.5 MB）、yt-dlp（约 23 MB）、
  ffmpeg lgpl 构建（约 100 MB 级），存到
  `%APPDATA%\易修下载器\kernels\`（Electron userData）。没网时界面会提示，
  设置页可重试；建任务时也会自动补下载。
- 任务、设置、API 令牌分别在 userData 的 `tasks.json`、`settings.json`、
  `api-token.txt`。换机迁移拷走整个 userData 目录即可（内核可不拷，会重下）。

## 内核来源与校验

| 内核 | 来源（官方渠道） | 校验方式 |
| --- | --- | --- |
| aria2 1.37.0（GPL-2.0-or-later） | github.com/aria2/aria2 releases 的 `aria2-1.37.0-win-64bit-build1.zip` | 代码内固定 SHA256，解压保留 COPYING 许可文件 |
| yt-dlp（Unlicense） | github.com/yt-dlp/yt-dlp releases 最新版 `yt-dlp.exe` | 先用 GitHub API 锁定版本号，再用同版本 `SHA2-256SUMS` 校验 |
| ffmpeg（LGPL 构建） | github.com/BtbN/FFmpeg-Builds `latest` 发布的 `ffmpeg-master-latest-win64-lgpl.zip` | 同发布 `checksums.sha256` 校验；选 lgpl 变体是因为不含 libx264 等 GPL 组件，合并/转封装够用且许可宽松 |

校验失败立即删包拒绝运行；已安装副本若被改动（哈希对不上）也拒绝运行，
自动重新下载官方包。设置页有「检查 / 更新 yt-dlp」。

Linux 开发机说明：yt-dlp 用官方 `yt-dlp_linux`，ffmpeg 用 BtbN linux64 lgpl
包；aria2 官方无 Linux 二进制包，需系统预装 `aria2c`（如 `apt install aria2`），
程序会复制一份到 kernels 目录统一管理。

## 未完成文件与续传方案

普通文件下载中文件名为「正式名.part」，aria2 控制文件为「正式名.part.aria2」，
下完才改名为正式名——目录里看到正式名即代表下完，不会误判。
续传靠同一 dir/out + 控制文件 + `continue=true`：重启后任务从
`tasks.json` 恢复并用相同参数重新添加，aria2 自动接着下；
`allow-overwrite=true` 只在控制文件丢失时生效（从头下），不影响正常续传。
视频任务靠 yt-dlp 自己的 `.part`/`.ytdl` 续传，暂停杀进程保留残片，
继续同命令重跑。

## 本机 API

只绑 `127.0.0.1:37652`，契约见 `../docs/API-CONTRACT.md`：

- `GET /api/health` 无需鉴权
- `POST /api/capture` 需请求头 `X-YD-Client: extension`
- 其余 `/api/*` 需 `Authorization: Bearer <token>`，令牌在设置页查看/复制
