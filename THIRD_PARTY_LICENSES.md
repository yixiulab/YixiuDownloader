# 第三方组件与许可证 / Third-Party Licenses

易修下载器（YixiuDownloader）本身以 MIT 许可证开源（见 [LICENSE](LICENSE)）。

发布包中随附以下开源组件的可执行文件。它们均为**独立进程**：易修下载器通过命令行调用它们，不与它们链接、不包含它们的源代码，也**未对它们做任何修改**。各组件的版权与许可证归其各自作者所有；使用与再分发须遵守其各自的许可证条款。

The YixiuDownloader application itself is MIT-licensed (see [LICENSE](LICENSE)). Release packages bundle the following open-source components as **separate, unmodified executables** invoked via their command-line interfaces. They are not linked into, and their source code is not part of, this project. Each component remains under its own license.

---

## aria2

- 用途 / Role：多连接分段下载引擎 / multi-connection segmented download engine
- 许可证 / License：GNU General Public License v2.0 or later（GPL-2.0-or-later）
- 官网 / Website：https://aria2.github.io/
- 源码 / Source code：https://github.com/aria2/aria2
- 许可证文本 / License text：https://www.gnu.org/licenses/old-licenses/gpl-2.0.html

说明：随包分发的是未经修改的上游 aria2 二进制文件，其对应版本的完整源代码可在上方源码仓库按发布说明中标注的版本号获取。

Note: the bundled aria2 binary is an unmodified upstream build; the corresponding source code for the exact bundled version (stated in each release's notes) is available from the source repository above.

## yt-dlp

- 用途 / Role：视频页面解析与流媒体分片下载 / video page extraction and stream downloading
- 许可证 / License：The Unlicense（公共领域奉献）
- 官网 / 源码 / Website & source code：https://github.com/yt-dlp/yt-dlp
- 许可证文本 / License text：https://github.com/yt-dlp/yt-dlp/blob/master/LICENSE （Unlicense 全文见 https://unlicense.org/ ）

说明：随包分发的是未经修改的上游 yt-dlp 可执行文件。

Note: the bundled yt-dlp executable is an unmodified upstream build.

## FFmpeg

- 用途 / Role：音视频合并与转封装（如 HLS 分片合并为 MP4）/ audio/video merging and remuxing (e.g. merging HLS segments into MP4)
- 许可证 / License：GNU Lesser General Public License v2.1 or later（LGPL-2.1-or-later）
- 官网 / Website：https://ffmpeg.org/
- 源码 / Source code：https://git.ffmpeg.org/ffmpeg.git （镜像：https://github.com/FFmpeg/FFmpeg ）
- 许可证说明 / License notes：https://ffmpeg.org/legal.html
- 许可证文本 / License text：https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html

说明：FFmpeg 的许可证取决于构建选项。本项目**只选用 LGPL 构建**（未启用 `--enable-gpl` 及其他 GPL 组件的构建），随包分发的是未经修改的上游构建产物；对应源代码可在上方地址按发布说明中标注的版本号获取。

Note: FFmpeg's license depends on build options. This project bundles **only an LGPL build** (built without `--enable-gpl` or other GPL components), unmodified; the corresponding source is available from the addresses above for the version stated in each release's notes.

---

## 致谢 / Acknowledgements

感谢 aria2、yt-dlp、FFmpeg 及其全部贡献者。没有这些成熟的开源组件，就没有易修下载器。

Thanks to the aria2, yt-dlp and FFmpeg projects and all of their contributors.
