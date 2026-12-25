'use strict';
/*
 * 易修下载器 - yt-dlp 引擎（原创代码）
 * yt-dlp (Unlicense) 与 ffmpeg (LGPL 构建) 都只作为独立进程调用：
 *  - 视频页 / HLS / DASH 解析，清晰度 best/1080/720/audio
 *  - 分片并发 --concurrent-fragments 8，ffmpeg 合并为 MP4
 *  - 进度用 --progress-template 输出机器可读行再解析
 *  - 暂停 = 杀掉进程树，保留 .part/.ytdl；继续 = 同命令重跑，yt-dlp 自行续传
 * 子进程一律 windowsHide，无黑框弹窗。
 */
const path = require('path');
const { spawn, execFile } = require('child_process');
const { StringDecoder } = require('string_decoder');
const { t } = require('./i18n');

const IS_WIN = process.platform === 'win32';

/* 清晰度 -> yt-dlp 格式选择表达式 */
function formatForQuality(quality) {
  switch (String(quality || 'best').toLowerCase()) {
    case '1080':
      return 'bv*[height<=1080]+ba[acodec^=mp4a]/bv*[height<=1080]+ba/b[height<=1080]/b';
    case '720':
      return 'bv*[height<=720]+ba[acodec^=mp4a]/bv*[height<=720]+ba/b[height<=720]/b';
    case 'audio':
      return 'ba/b';
    case 'best':
    default:
      return 'bv*+ba[acodec^=mp4a]/bv*+ba/b';
  }
}

/*
 * 组装 yt-dlp 参数（纯函数，可单测）。
 * task: {url, dir, filename, kind, quality, referer, headers}
 * ffmpegDir: ffmpeg 所在目录，传给 --ffmpeg-location
 */
function buildArgs(task, ffmpegDir) {
  const quality = String(task.quality || 'best').toLowerCase();
  const args = [
    '--no-playlist',
    // 强制 yt-dlp 输出 UTF-8：中文 Windows 下它默认按 cp936 输出，
    // Node 按 UTF-8 解码会把中文标题变 � 乱码（v0.1.0 实测问题）
    '--encoding',
    'utf-8',
    '--newline',
    '--progress',
    // 机器可读进度行：已下字节|总字节|预估总字节|速度|剩余秒
    '--progress-template',
    'download:YDPROGRESS|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s',
    '-f',
    formatForQuality(quality),
    '--concurrent-fragments',
    '8',
    '--retries',
    '10',
    '--fragment-retries',
    '10',
    '--socket-timeout',
    '30',
    '--continue',
    '--part',
    '--no-mtime',
    '--windows-filenames'
  ];
  if (quality === 'audio') {
    // 仅音频：抽成 MP3（需要 ffmpeg）
    args.push('--extract-audio', '--audio-format', 'mp3', '--audio-quality', '0');
  } else {
    args.push('--merge-output-format', 'mp4');
    // 合并时把音频统一转成 AAC（视频流复制不重编码），
    // 避免 ac3 等编码在部分播放器无声
    args.push('--postprocessor-args', 'Merger:-c:v copy -c:a aac -b:a 192k');
  }
  if (ffmpegDir) args.push('--ffmpeg-location', ffmpegDir);

  // 输出模板：HLS/DASH 直链且已知文件名时用该名；视频页用页面标题
  let template;
  const knownName =
    task.filename && (task.kind === 'hls' || task.kind === 'dash')
      ? task.filename.replace(/\.[^.]+$/, '')
      : '';
  if (knownName) {
    // 文件名里的 % 要转义成 %%，否则会被 yt-dlp 当模板变量
    template = path.join(task.dir, knownName.replace(/%/g, '%%') + '.%(ext)s');
  } else {
    template = path.join(task.dir, '%(title).180s.%(ext)s');
  }
  args.push('-o', template);

  const headers = task.headers || {};
  const referer = task.referer || headers.Referer || headers.referer;
  if (referer) args.push('--referer', referer);
  for (const [key, value] of Object.entries(headers)) {
    if (value && !/^referer$/i.test(key)) {
      args.push('--add-header', `${key}: ${value}`);
    }
  }
  args.push(task.url);
  return args;
}

function parseNumberOrNull(s) {
  if (s == null) return null;
  const t = String(s).trim();
  if (!t || t === 'NA' || t === 'None') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/*
 * 解析一行 yt-dlp 输出，返回事件对象或 null：
 *  {type:'progress', downloaded, total, speed, eta}
 *  {type:'merging'} / {type:'filename', filename} / {type:'already'}
 */
function parseLine(line) {
  const text = String(line || '').trim();
  if (!text) return null;
  if (text.startsWith('YDPROGRESS|')) {
    const parts = text.split('|');
    const downloaded = parseNumberOrNull(parts[1]);
    const total = parseNumberOrNull(parts[2]) || parseNumberOrNull(parts[3]);
    return {
      type: 'progress',
      downloaded: downloaded || 0,
      total: total || 0,
      speed: parseNumberOrNull(parts[4]) || 0,
      eta: parseNumberOrNull(parts[5])
    };
  }
  let m = text.match(/^\[download\]\s+Destination:\s+(.+)$/);
  if (m) return { type: 'filename', filename: path.basename(m[1].trim()) };
  m = text.match(/^\[Merger\]\s+Merging formats into\s+"(.+)"$/);
  if (m) return { type: 'merging', filename: path.basename(m[1].trim()) };
  m = text.match(/^\[(?:ExtractAudio|VideoConvertor)\]\s+Destination:\s+(.+)$/);
  if (m) return { type: 'merging', filename: path.basename(m[1].trim()) };
  if (/has already been downloaded/.test(text)) return { type: 'already' };
  if (/^\[Merger\]|^\[ExtractAudio\]/.test(text)) return { type: 'merging' };
  return null;
}

/* 杀掉整个进程树（yt-dlp 合并时会拉起 ffmpeg，只杀父进程会留孤儿） */
function killTree(proc) {
  if (!proc || proc.exitCode !== null) return;
  if (IS_WIN && proc.pid) {
    execFile(
      'taskkill.exe',
      ['/PID', String(proc.pid), '/T', '/F'],
      { windowsHide: true },
      () => {}
    );
  } else {
    try {
      proc.kill('SIGTERM');
    } catch (_) {}
    setTimeout(() => {
      if (proc.exitCode === null) {
        try {
          proc.kill('SIGKILL');
        } catch (_) {}
      }
    }, 3000).unref();
  }
}

class YtDlpEngine {
  constructor(kernels, options) {
    this.kernels = kernels;
    this.log = (options && options.log) || (() => {});
  }

  /*
   * 启动一个 yt-dlp 任务。callbacks: onProgress / onMerging /
   * onFilename / onDone / onError。返回 { kill() } 句柄。
   * 内核缺失时先下载（进度经 KernelManager 事件上报到界面）。
   */
  async start(task, callbacks) {
    const cb = callbacks || {};
    const bin = await this.kernels.ensure('yt-dlp');
    await this.kernels.ensure('ffmpeg');
    const args = buildArgs(task, this.kernels.ffmpegDir());
    this.log(`yt-dlp 启动：${task.url}（清晰度 ${task.quality || 'best'}）`);
    const proc = spawn(bin, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: task.dir,
      // 双保险：环境变量也强制 Python 子进程 UTF-8 输出，
      // 避免中文 Windows 的 cp936 代码页把标题/文件名弄成乱码
      env: Object.assign({}, process.env, {
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1'
      })
    });
    let killed = false;
    const aggregator = createProgressAggregator();
    let stderrTail = [];
    let stdoutBuf = '';
    let stderrBuf = '';

    const handleLine = (line) => {
      const event = parseLine(line);
      if (!event) return;
      if (event.type === 'progress' && cb.onProgress) {
        cb.onProgress(aggregator.progress(event));
      }
      else if (event.type === 'merging') {
        if (event.filename && cb.onFilename) cb.onFilename(event.filename);
        if (cb.onMerging) cb.onMerging();
      } else if (event.type === 'filename') {
        aggregator.newTrack(event.filename);
        if (cb.onFilename) cb.onFilename(event.filename);
      }
    };
    // StringDecoder 处理多字节字符被 chunk 边界切断的情况，
    // 直接 String(chunk) 会在切断处产生 �
    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    const feed = (buf, chunk, isStderr) => {
      buf += (isStderr ? stderrDecoder : stdoutDecoder).write(chunk);
      const lines = buf.split(/\r?\n/);
      const rest = lines.pop();
      for (const line of lines) {
        if (isStderr && line.trim()) {
          stderrTail.push(line.trim());
          if (stderrTail.length > 20) stderrTail.shift();
        }
        handleLine(line);
      }
      return rest;
    };
    proc.stdout.on('data', (c) => {
      stdoutBuf = feed(stdoutBuf, c, false);
    });
    proc.stderr.on('data', (c) => {
      stderrBuf = feed(stderrBuf, c, true);
    });
    proc.on('error', (err) => {
      if (!killed && cb.onError) cb.onError(new Error(t('ytdlpStartFailed', { error: err.message })));
    });
    proc.on('close', (code) => {
      stdoutBuf += stdoutDecoder.end();
      stderrBuf += stderrDecoder.end();
      if (stdoutBuf) handleLine(stdoutBuf);
      if (stderrBuf) handleLine(stderrBuf);
      if (killed) return; // 暂停/删除主动杀掉，不报完成也不报错
      if (code === 0) {
        if (cb.onDone) cb.onDone();
      } else {
        const detail = stderrTail
          .filter((l) => /error/i.test(l))
          .slice(-3)
          .join('；');
        if (cb.onError) {
          cb.onError(
            new Error(detail || t('ytdlpExit', { code }))
          );
        }
      }
    });

    return {
      proc,
      kill() {
        killed = true;
        killTree(proc);
      },
      get killed() {
        return killed;
      }
    };
  }
}

/*
 * 双轨进度聚合：yt-dlp 分别下载视频轨/音频轨并各自上报进度。
 * 以 Destination 文件名切换作为新轨信号（HLS 并发分片时 downloaded
 * 会多次回退，不能靠数值回退猜新轨，否则总量会被反复累加膨胀）。
 */
function createProgressAggregator() {
  let base = 0; // 已完成轨的总字节
  let curTotal = 0; // 当前轨总字节
  let curFile = '';
  return {
    newTrack(filename) {
      if (filename && curFile && filename !== curFile && curTotal > 0) {
        base += curTotal;
        curTotal = 0;
      }
      if (filename) curFile = filename;
    },
    progress(event) {
      if (event.total > 0) curTotal = event.total;
      return {
        ...event,
        downloaded: base + event.downloaded,
        total: curTotal > 0 ? base + curTotal : event.total
      };
    }
  };
}

module.exports = {
  YtDlpEngine,
  buildArgs,
  parseLine,
  formatForQuality,
  createProgressAggregator
};
