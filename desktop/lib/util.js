'use strict';
/*
 * 易修下载器 - 通用工具（原创代码）
 * 只依赖 Node 内置模块，主进程与测试脚本共用。
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const net = require('net');
const crypto = require('crypto');
const { t } = require('./i18n');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/* 原子写 JSON：先写临时文件再改名，避免中途断电写坏 */
function atomicWriteJson(file, data) {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function readJsonSafe(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

/* ---------------- 文件名处理 ---------------- */

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/*
 * 修复 UTF-8 字节被按 Latin-1 解码的乱码（mojibake）。
 * Google Drive 等服务在 Content-Disposition 的 filename= 里直接放
 * UTF-8 字节，Node http 把响应头按 Latin-1 解码，中文就变成
 * "æœ€æ–°..." 这种形如 æ/â 开头的乱码。判定严格：原串含
 * U+0080–U+00FF 字符、不含已正确的中日韩文字、按 Latin-1 还原
 * 字节后能无损解码为 UTF-8 且解出中日韩文字、往返一致，
 * 四条全满足才改，否则原样返回，绝不误伤正常西文文件名。
 */
function fixMojibakeFilename(name) {
  const s = String(name == null ? '' : name);
  if (!/[\u0080-\u00ff]/.test(s)) return s;
  if (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(s)) return s;
  let decoded;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(
      Buffer.from(s, 'latin1')
    );
  } catch (_) {
    return s;
  }
  if (!/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(decoded)) return s;
  if (Buffer.from(decoded, 'utf8').toString('latin1') !== s) return s;
  return decoded;
}

/* 把任意字符串清洗成 Windows 可用的文件名（保留中文） */
function sanitizeFilename(name, fallback) {
  let s = fixMojibakeFilename(String(name == null ? '' : name)).trim();
  // 去掉路径成分，只留最后一段
  s = s.split(/[\\/]/).pop() || '';
  // Windows 非法字符与控制字符
  s = s.replace(/[<>:"|?*\u0000-\u001f]/g, '_');
  // 结尾的点和空格在 Windows 上会被系统吞掉，提前去掉
  s = s.replace(/[. ]+$/, '');
  if (!s || s === '.' || s === '..') s = fallback || 'download';
  if (WINDOWS_RESERVED.test(s)) s = '_' + s;
  // 限制长度，避免超过路径上限（保留扩展名）
  if (s.length > 180) {
    const ext = path.extname(s);
    const base = ext ? s.slice(0, s.length - ext.length) : s;
    s = base.slice(0, 180 - ext.length) + ext;
  }
  return s;
}

/* 若目标已存在，生成 "名字 (1).ext" 形式的唯一路径 */
function uniquePath(filePath) {
  if (!fs.existsSync(filePath)) return filePath;
  const dir = path.dirname(filePath);
  const ext = path.extname(filePath);
  const base = path.basename(filePath, ext);
  for (let i = 1; i < 10000; i++) {
    const candidate = path.join(dir, `${base} (${i})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  return path.join(dir, `${base}-${Date.now()}${ext}`);
}

const MIME_EXT = {
  'application/zip': '.zip',
  'application/x-zip-compressed': '.zip',
  'application/x-rar-compressed': '.rar',
  'application/x-7z-compressed': '.7z',
  'application/gzip': '.gz',
  'application/x-tar': '.tar',
  'application/pdf': '.pdf',
  'application/octet-stream': '',
  'video/mp4': '.mp4',
  'video/x-matroska': '.mkv',
  'video/webm': '.webm',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'application/vnd.apple.mpegurl': '.m3u8',
  'application/x-mpegurl': '.m3u8',
  'application/dash+xml': '.mpd'
};

function extFromMime(mime) {
  if (!mime) return '';
  return MIME_EXT[String(mime).split(';')[0].trim().toLowerCase()] || '';
}

/* 从 URL 路径猜文件名；猜不出返回空字符串 */
function filenameFromUrl(url) {
  try {
    const u = new URL(url);
    const last = u.pathname.split('/').filter(Boolean).pop() || '';
    const decoded = decodeURIComponent(last);
    if (!decoded) return '';
    // 像 "download" 这种没扩展名的段落也保留，之后按 mime 补扩展名
    return sanitizeFilename(decoded, '');
  } catch (_) {
    return '';
  }
}

/* ---------------- 任务分类（按 API 契约判定引擎） ---------------- */

// 已知视频平台页面域名（命中即走 yt-dlp 解析）
const VIDEO_PLATFORM_HOSTS = [
  'youtube.com', 'youtu.be', 'youtube-nocookie.com',
  'bilibili.com', 'b23.tv',
  'vimeo.com', 'dailymotion.com', 'twitch.tv',
  'tiktok.com', 'twitter.com', 'x.com',
  'instagram.com', 'facebook.com', 'fb.watch',
  'nicovideo.jp', 'youku.com', 'iqiyi.com', 'ixigua.com',
  'weibo.com', 'reddit.com', 'soundcloud.com'
];

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch (_) {
    return '';
  }
}

function isVideoPlatformUrl(url) {
  const host = hostOf(url);
  if (!host) return false;
  return VIDEO_PLATFORM_HOSTS.some((h) => host === h || host.endsWith('.' + h));
}

function urlPathExt(url) {
  try {
    const p = new URL(url).pathname.toLowerCase();
    const m = p.match(/\.([a-z0-9]{2,5})$/);
    return m ? m[1] : '';
  } catch (_) {
    return '';
  }
}

/*
 * 判定引擎，优先级（与 docs/API-CONTRACT.md 一致）：
 * 1. HLS/DASH（kind 或 .m3u8/.mpd）-> yt-dlp（分片并发 + ffmpeg 合并 MP4）
 *    即使 type=http 也优先走 yt-dlp，否则 aria2 只会下到播放列表文本。
 * 2. type=video 或 kind=video-platform/audio -> yt-dlp
 * 3. type=http -> aria2
 * 4. 已知视频平台页面 -> yt-dlp
 * 5. 其余 -> aria2
 */
function classifyTask(input) {
  const url = String(input.url || '');
  const kind = String(input.kind || '').toLowerCase();
  const type = String(input.type || 'auto').toLowerCase();
  const ext = urlPathExt(url);

  if (kind === 'hls' || ext === 'm3u8') return { engine: 'yt-dlp', kind: 'hls' };
  if (kind === 'dash' || ext === 'mpd') return { engine: 'yt-dlp', kind: 'dash' };
  if (type === 'video') return { engine: 'yt-dlp', kind: kind || 'video-platform' };
  if (kind === 'video-platform') return { engine: 'yt-dlp', kind };
  if (kind === 'audio') return { engine: 'yt-dlp', kind };
  if (type === 'http') return { engine: 'aria2', kind: kind || 'http' };
  if (isVideoPlatformUrl(url)) return { engine: 'yt-dlp', kind: 'video-platform' };
  return { engine: 'aria2', kind: kind || 'http' };
}

/* ---------------- 连接数与重试阶梯 ---------------- */

function clampConnections(n, fallback) {
  const v = parseInt(n, 10);
  if (!Number.isFinite(v)) return fallback || 16;
  return Math.min(32, Math.max(1, v));
}

/*
 * 失败降连接阶梯：从起始连接数沿 [16,8,4,1] 往下走。
 * 例：16 -> [16,8,4,1]，8 -> [8,4,1]，6 -> [6,4,1]，1 -> [1]
 */
function connectionLadder(start) {
  const s = clampConnections(start, 16);
  const rungs = [16, 8, 4, 1].filter((r) => r < s);
  return [s, ...rungs];
}

/* 每档重试前的等待（毫秒），逐档递增 */
const RETRY_DELAYS_MS = [5000, 15000, 45000];

/* ---------------- HTTP(S) 下载与请求（跟随重定向） ---------------- */

const USER_AGENT = `YixiuDownloader/${require('../package.json').version}`;

function requestOnce(url, headers) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch (e) {
      reject(e);
      return;
    }
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.get(
      u,
      { headers: Object.assign({ 'User-Agent': USER_AGENT }, headers || {}) },
      (res) => resolve(res)
    );
    req.on('error', reject);
    req.setTimeout(60000, () => req.destroy(new Error(t('requestTimeout'))));
  });
}

/* GET 并跟随最多 8 次重定向，返回最终响应流 */
async function getFollowingRedirects(url, headers) {
  let current = url;
  for (let i = 0; i <= 8; i++) {
    const res = await requestOnce(current, headers);
    const status = res.statusCode || 0;
    if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
      res.resume();
      current = new URL(res.headers.location, current).toString();
      continue;
    }
    if (status < 200 || status >= 300) {
      res.resume();
      throw new Error(`HTTP ${status}：${current}`);
    }
    return res;
  }
  throw new Error(t('tooManyRedirects'));
}

/*
 * 下载文件到 dest（先写 dest.part，完成后改名），带进度回调。
 * onProgress({received, total, percent})，total 未知时为 0。
 */
async function downloadFile(url, dest, onProgress) {
  ensureDir(path.dirname(dest));
  const part = dest + '.part';
  const res = await getFollowingRedirects(url);
  const total = parseInt(res.headers['content-length'] || '0', 10) || 0;
  let received = 0;
  let lastReport = 0;
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(part);
    res.on('data', (chunk) => {
      received += chunk.length;
      const now = Date.now();
      if (onProgress && (now - lastReport > 200 || received === total)) {
        lastReport = now;
        onProgress({
          received,
          total,
          percent: total > 0 ? Math.floor((received / total) * 100) : 0
        });
      }
    });
    res.on('error', (e) => {
      out.destroy();
      reject(e);
    });
    out.on('error', reject);
    out.on('finish', resolve);
    res.pipe(out);
  });
  fs.renameSync(part, dest);
  return { received, total };
}

async function fetchText(url, headers) {
  const res = await getFollowingRedirects(url, headers);
  const chunks = [];
  for await (const chunk of res) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function fetchJson(url, headers) {
  const text = await fetchText(
    url,
    Object.assign({ Accept: 'application/vnd.github+json' }, headers || {})
  );
  return JSON.parse(text);
}

/* 解析 "哈希  文件名" 形式的校验和清单，返回 Map(文件名 -> 小写哈希) */
function parseChecksumList(text) {
  const map = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.trim().match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (m) map.set(m[2].trim(), m[1].toLowerCase());
  }
  return map;
}

function newId() {
  return Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex');
}

module.exports = {
  sleep,
  ensureDir,
  atomicWriteJson,
  readJsonSafe,
  sha256File,
  getFreePort,
  sanitizeFilename,
  fixMojibakeFilename,
  uniquePath,
  extFromMime,
  filenameFromUrl,
  isVideoPlatformUrl,
  classifyTask,
  clampConnections,
  connectionLadder,
  RETRY_DELAYS_MS,
  downloadFile,
  fetchText,
  fetchJson,
  parseChecksumList,
  newId,
  USER_AGENT
};
