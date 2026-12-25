// 易修下载器插件 - 资源分类 / 过滤 / 平台页识别（纯函数，无浏览器 API 依赖，可单测）
// 全部原创实现。

export const CATEGORY_LABELS = {
  video: '视频',
  audio: '音频',
  hls: 'HLS 流',
  dash: 'DASH 流',
  archive: '压缩包',
  document: '文档',
  file: '文件',
  'video-platform': '视频页',
};

// 插件内部 category -> 桌面端契约 kind（见 docs/API-CONTRACT.md）
// 契约 kind 枚举没有 "video"：直链视频文件按 http 任务发（aria2 直下）。
export const CAPTURE_KIND = {
  video: 'http',
  audio: 'audio',
  hls: 'hls',
  dash: 'dash',
  archive: 'archive',
  document: 'document',
  file: 'file',
  'video-platform': 'video-platform',
};

const EXT_CATEGORY = new Map();
function reg(category, exts) {
  for (const e of exts) EXT_CATEGORY.set(e, category);
}
reg('hls', ['m3u8']);
reg('dash', ['mpd']);
reg('video', ['mp4', 'webm', 'mkv', 'mov', 'avi', 'flv', 'wmv', 'm4v', '3gp', '3gpp', 'ogv', 'mpg', 'mpeg', 'ts', 'm4s', 'vob', 'rmvb', 'asf']);
reg('audio', ['mp3', 'wav', 'flac', 'ogg', 'oga', 'm4a', 'aac', 'opus', 'wma', 'aiff', 'ape', 'mid', 'midi']);
reg('archive', ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'lz4', 'iso', 'img', 'dmg', 'cab']);
reg('document', ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'epub', 'mobi', 'rtf', 'csv', 'txt', 'md']);
reg('file', ['exe', 'msi', 'deb', 'rpm', 'pkg', 'apk', 'jar', 'bin', 'appimage', 'crx', 'woff2']);
// woff2 实际是字体，下面 MIME/扩展名噪音过滤会挡掉字体；这里不登记，避免误收
EXT_CATEGORY.delete('woff2');

const MIME_CATEGORY = new Map([
  ['application/vnd.apple.mpegurl', 'hls'],
  ['application/x-mpegurl', 'hls'],
  ['audio/mpegurl', 'hls'],
  ['audio/x-mpegurl', 'hls'],
  ['application/dash+xml', 'dash'],
  ['application/zip', 'archive'],
  ['application/x-zip-compressed', 'archive'],
  ['application/x-rar-compressed', 'archive'],
  ['application/vnd.rar', 'archive'],
  ['application/x-7z-compressed', 'archive'],
  ['application/x-tar', 'archive'],
  ['application/gzip', 'archive'],
  ['application/x-gzip', 'archive'],
  ['application/x-bzip2', 'archive'],
  ['application/x-xz', 'archive'],
  ['application/x-iso9660-image', 'archive'],
  ['application/pdf', 'document'],
  ['application/msword', 'document'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'document'],
  ['application/vnd.ms-excel', 'document'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'document'],
  ['application/vnd.ms-powerpoint', 'document'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'document'],
  ['application/epub+zip', 'document'],
  ['application/x-msdownload', 'file'],
  ['application/x-msi', 'file'],
  ['application/vnd.android.package-archive', 'file'],
  ['application/java-archive', 'file'],
  ['application/x-debian-package', 'file'],
]);

// 明确是噪音的 MIME 前缀/类型（页面、脚本、样式、图片、字体、接口 JSON）
const NOISE_MIME_PREFIXES = ['image/', 'font/'];
const NOISE_MIMES = new Set([
  'text/html', 'text/css', 'text/javascript', 'application/javascript',
  'application/x-javascript', 'application/json', 'text/json',
  'application/xml', 'text/xml', 'image/svg+xml',
  'application/font-woff', 'application/font-woff2', 'application/x-font-ttf',
  'text/plain', // 纯文本接口响应太多；.txt 文件靠扩展名+attachment 判定，见 classify
]);

// 过小媒体直接丢弃（多为预览片、提示音、广告小片段）
export const MIN_VIDEO_BYTES = 256 * 1024;
export const MIN_AUDIO_BYTES = 32 * 1024;

export function parseUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u;
  } catch {
    return null;
  }
}

export function extOf(rawUrl) {
  const u = typeof rawUrl === 'string' ? parseUrl(rawUrl) : rawUrl;
  if (!u) return '';
  const last = u.pathname.split('/').pop() || '';
  const dot = last.lastIndexOf('.');
  if (dot <= 0 || dot === last.length - 1) return '';
  return last.slice(dot + 1).toLowerCase();
}

export function mimeBase(mime) {
  if (!mime) return '';
  return String(mime).split(';')[0].trim().toLowerCase();
}

/**
 * 按扩展名 + MIME 分类。返回 category 或 null（不收）。
 * opts.attachment: Content-Disposition 为 attachment 时放宽（未知扩展名也收为 file）。
 */
export function classify(rawUrl, mime, opts = {}) {
  const u = parseUrl(rawUrl);
  if (!u) return null;
  const ext = extOf(u);
  const m = mimeBase(mime);
  const byExt = EXT_CATEGORY.get(ext) || null;

  // 流清单优先：扩展名或 MIME 任一命中即认定
  if (byExt === 'hls' || MIME_CATEGORY.get(m) === 'hls') return 'hls';
  if (byExt === 'dash' || MIME_CATEGORY.get(m) === 'dash') return 'dash';

  // 噪音 MIME：除非扩展名明确是可下载类型且为 attachment，否则不收
  const isNoise = NOISE_MIMES.has(m) || NOISE_MIME_PREFIXES.some((p) => m.startsWith(p));
  if (isNoise && !opts.attachment) {
    // 例外：服务器把 mp4 标成 text/plain 之类的误标时，扩展名可信
    if (byExt && (byExt === 'video' || byExt === 'audio' || byExt === 'archive')) return byExt;
    return null;
  }

  if (byExt) {
    // .txt/.md/.csv 这类：只有 attachment 或 MIME 像文档时才收，避免收接口文本
    if ((ext === 'txt' || ext === 'md' || ext === 'csv') && !opts.attachment
        && m && !m.startsWith('text/') && m !== 'application/octet-stream') return null;
    return byExt;
  }

  if (MIME_CATEGORY.has(m)) return MIME_CATEGORY.get(m);
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';

  // octet-stream / 无类型：只有 attachment（明确是下载）才收为普通文件
  if ((m === 'application/octet-stream' || m === 'binary/octet-stream' || m === '') && opts.attachment) {
    return 'file';
  }
  return null;
}

/** 是否是流媒体分片/块请求（嗅探时过滤；用户主动下载的分片文件不在此列） */
export function isFragmentUrl(rawUrl) {
  const u = parseUrl(rawUrl);
  if (!u) return false;
  const ext = extOf(u);
  // HLS/DASH 分片扩展名
  if (ext === 'ts' || ext === 'm4s' || ext === 'cmfv' || ext === 'cmfa' || ext === 'cmft') return true;
  const host = u.hostname.toLowerCase();
  const path = u.pathname.toLowerCase();
  // 大型视频站的块式播放接口（整段视频被切成 range 块逐块拉取）
  if (host.endsWith('googlevideo.com') || path.includes('videoplayback')) return true;
  // 带分片定位参数的请求
  for (const key of ['range', 'sq', 'byterange', 'segment', 'frag']) {
    if (u.searchParams.has(key)) return true;
  }
  // 形如 seg-12.mp4 / segment_003.m4v / chunk-5.webm / frag-9.mp4 的分片命名
  const last = path.split('/').pop() || '';
  if (/(^|[-_.])(seg|segment|chunk|frag|fragment|part)[-_.]?\d+\.(mp4|m4v|webm|mov|aac|mp3)$/.test(last)) return true;
  // DASH 初始化段 init.mp4 / initialization-*.mp4
  if (/^(init|initialization)[-_.]/.test(last) && (ext === 'mp4' || ext === 'm4v')) return true;
  return false;
}

/**
 * 嗅探判定：返回 { keep, category, reason }。
 * input: { url, mime, size, attachment }
 */
export function shouldKeepResource(input) {
  const { url, mime, size = 0, attachment = false } = input || {};
  if (!parseUrl(url)) return { keep: false, category: null, reason: 'not-http' };
  if (isFragmentUrl(url)) return { keep: false, category: null, reason: 'fragment' };
  const category = classify(url, mime, { attachment });
  if (!category) return { keep: false, category: null, reason: 'unclassified' };
  if (size > 0) {
    if (category === 'video' && size < MIN_VIDEO_BYTES) return { keep: false, category, reason: 'too-small' };
    if (category === 'audio' && size < MIN_AUDIO_BYTES) return { keep: false, category, reason: 'too-small' };
  }
  return { keep: true, category, reason: 'ok' };
}

// ---------- 已知视频平台页面识别 ----------
// 命中时整页链接交给桌面端解析，且该页不再嗅探碎片资源。
const PLATFORM_RULES = [
  {
    platform: 'youtube', label: '视频页',
    test(u) {
      const h = u.hostname;
      if (h === 'youtu.be') return u.pathname.length > 1;
      if (h.endsWith('youtube.com') || h.endsWith('youtube-nocookie.com')) {
        if (u.pathname === '/watch' && u.searchParams.has('v')) return true;
        return /^\/(shorts|live|embed)\/[\w-]+/.test(u.pathname);
      }
      return false;
    },
  },
  {
    platform: 'bilibili', label: '视频页',
    test(u) {
      const h = u.hostname;
      if (h === 'b23.tv') return u.pathname.length > 1;
      if (h.endsWith('bilibili.com')) {
        return /^\/(video|bangumi\/play|festival)\//.test(u.pathname);
      }
      return false;
    },
  },
  {
    platform: 'tiktok', label: '视频页',
    test(u) {
      const h = u.hostname;
      if (h === 'vm.tiktok.com' || h === 'vt.tiktok.com') return u.pathname.length > 1;
      if (h.endsWith('tiktok.com')) return /^\/@[^/]+\/video\/\d+/.test(u.pathname);
      return false;
    },
  },
  {
    platform: 'x', label: '视频页',
    test(u) {
      const h = u.hostname;
      if (h === 'x.com' || h.endsWith('.x.com') || h.endsWith('twitter.com')) {
        return /^\/[^/]+\/status\/\d+/.test(u.pathname);
      }
      return false;
    },
  },
  {
    platform: 'reddit', label: '视频页',
    test(u) {
      const h = u.hostname;
      if (h === 'redd.it') return u.pathname.length > 1;
      if (h.endsWith('reddit.com')) return /\/comments\/[a-z0-9]+/i.test(u.pathname);
      return false;
    },
  },
  {
    platform: 'vimeo', label: '视频页',
    test(u) {
      const h = u.hostname;
      if (h === 'player.vimeo.com') return /^\/video\/\d+/.test(u.pathname);
      if (h.endsWith('vimeo.com')) return /^\/(\d+|channels\/[^/]+\/\d+|groups\/[^/]+\/videos\/\d+)/.test(u.pathname);
      return false;
    },
  },
  {
    platform: 'twitch', label: '视频页',
    test(u) {
      const h = u.hostname;
      if (h === 'clips.twitch.tv') return u.pathname.length > 1;
      if (h.endsWith('twitch.tv')) {
        if (/^\/videos\/\d+/.test(u.pathname)) return true;
        if (/^\/[^/]+\/clip\//.test(u.pathname)) return true;
        // 直播间：单段路径且不是站内功能页
        const seg = u.pathname.split('/').filter(Boolean);
        const reserved = new Set(['directory', 'settings', 'subscriptions', 'inventory', 'wallet', 'drops', 'search', 'login', 'signup', 'downloads', 'jobs', 'turbo', 'prime']);
        return seg.length === 1 && !reserved.has(seg[0].toLowerCase());
      }
      return false;
    },
  },
  {
    platform: 'instagram', label: '视频页',
    test(u) {
      if (!u.hostname.endsWith('instagram.com')) return false;
      return /^\/(reel|reels|p|tv)\/[\w-]+/.test(u.pathname);
    },
  },
  {
    platform: 'facebook', label: '视频页',
    test(u) {
      const h = u.hostname;
      if (h === 'fb.watch') return u.pathname.length > 1;
      if (h.endsWith('facebook.com')) {
        if (u.pathname === '/watch' || u.pathname.startsWith('/watch/')) return true;
        if (/\/videos\/\d+/.test(u.pathname)) return true;
        if (/^\/(reel|share\/v)\//.test(u.pathname)) return true;
      }
      return false;
    },
  },
  {
    platform: 'dailymotion', label: '视频页',
    test(u) {
      const h = u.hostname;
      if (h === 'dai.ly') return u.pathname.length > 1;
      if (h.endsWith('dailymotion.com')) return /^\/video\/[\w]+/.test(u.pathname);
      return false;
    },
  },
];

/** 返回 { platform, label } 或 null */
export function detectPlatformPage(rawUrl) {
  const u = parseUrl(rawUrl);
  if (!u) return null;
  for (const rule of PLATFORM_RULES) {
    try {
      if (rule.test(u)) return { platform: rule.platform, label: rule.label };
    } catch { /* 单条规则异常不影响其它 */ }
  }
  return null;
}

// ---------- 文件名 / 响应头解析 ----------

export function headerValue(headers, name) {
  if (!Array.isArray(headers)) return '';
  const lower = name.toLowerCase();
  for (const h of headers) {
    if (h && h.name && h.name.toLowerCase() === lower) return h.value || '';
  }
  return '';
}

export function parseDispositionFilename(disposition) {
  if (!disposition) return '';
  // filename*=UTF-8''%E4%B8%AD%E6%96%87.mp4 优先
  const star = /filename\*\s*=\s*(?:[^']*)'[^']*'([^;]+)/i.exec(disposition);
  if (star) {
    try { return decodeURIComponent(star[1].trim().replace(/^"|"$/g, '')); } catch { /* 落到普通 filename */ }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(disposition);
  if (plain) {
    const name = plain[1].trim();
    try { return decodeURIComponent(name); } catch { return name; }
  }
  return '';
}

export function isAttachment(disposition) {
  return /^\s*attachment\b/i.test(disposition || '');
}

/** 从响应头取总大小：Content-Range 的 total 优先，其次 Content-Length */
export function parseSize(headers) {
  const range = headerValue(headers, 'content-range');
  const m = /\/(\d+)\s*$/.exec(range || '');
  if (m) return Number(m[1]);
  const len = Number(headerValue(headers, 'content-length'));
  return Number.isFinite(len) && len > 0 ? len : 0;
}

const CATEGORY_EXT = {
  video: 'mp4', audio: 'mp3', hls: 'm3u8', dash: 'mpd',
  archive: 'zip', document: 'pdf', file: 'bin', 'video-platform': 'mp4',
};

export function sanitizeFilename(name) {
  return String(name || '')
    .replace(/[\\/:*?\"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

/** 推导文件名：Content-Disposition > URL 路径 > 页面标题+默认扩展名 */
export function filenameFrom({ url, disposition = '', title = '', category = 'file' } = {}) {
  const fromDisposition = sanitizeFilename(parseDispositionFilename(disposition));
  if (fromDisposition) return fromDisposition;
  const u = parseUrl(url);
  if (u) {
    const last = u.pathname.split('/').filter(Boolean).pop() || '';
    if (last) {
      let decoded = last;
      try { decoded = decodeURIComponent(last); } catch { /* 保持原样 */ }
      decoded = sanitizeFilename(decoded);
      if (decoded && decoded.includes('.')) return decoded;
      if (decoded && category !== 'video-platform') {
        return `${decoded}.${CATEGORY_EXT[category] || 'bin'}`;
      }
    }
  }
  const base = sanitizeFilename(title) || 'download';
  if (category === 'video-platform') return base;
  return base.includes('.') ? base : `${base}.${CATEGORY_EXT[category] || 'bin'}`;
}

/** 资源去重键：去掉分片定位参数与 hash */
export function normalizeResourceKey(rawUrl) {
  const u = parseUrl(rawUrl);
  if (!u) return String(rawUrl || '');
  for (const key of ['range', 'sq', 'byterange']) u.searchParams.delete(key);
  u.hash = '';
  return u.toString();
}

export function simpleHash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** 黑名单：每行一个域名，命中域名本身或其子域名 */
export function isBlacklisted(rawUrl, blacklist) {
  const u = parseUrl(rawUrl);
  if (!u || !Array.isArray(blacklist)) return false;
  const host = u.hostname.toLowerCase();
  for (const entry of blacklist) {
    const domain = String(entry || '').trim().toLowerCase()
      .replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^\*\./, '');
    if (!domain) continue;
    if (host === domain || host.endsWith(`.${domain}`)) return true;
  }
  return false;
}

export function formatSize(bytes, unknownText) {
  const n = Number(bytes) || 0;
  if (n <= 0) return unknownText || '未知大小';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  const text = v >= 100 || i === 0 || Number.isInteger(v) ? String(Math.round(v)) : v.toFixed(1);
  return `${text} ${units[i]}`;
}
