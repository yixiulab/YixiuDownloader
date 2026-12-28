'use strict';
/*
 * 易修下载器 - Google Drive 公开链接解析（原创代码）
 *
 * 只支持「知道链接的任何人可查看」的公开文件/文件夹：
 *  - 文件链接（/file/d/<id>、open?id=、uc?id=、usercontent 直链）
 *    转成 drive.usercontent.google.com 直下地址，交给 aria2
 *    多连接 + 断点续传（该地址支持 Range，实测 206）。
 *  - Google 文档/表格/幻灯片导出为 docx/xlsx/pptx（原格式是
 *    Google 私有格式，无法原样下载，导出是唯一合理选择）。
 *  - 公开文件夹经 embeddedfolderview 解析条目，递归展开为
 *    多个文件任务（有深度与数量上限，防失控）。
 * 私有文件/无效链接返回带 code 的错误，由任务层翻成三语提示；
 * 不索取、不保存 Google 账号凭据，不绕过任何权限。
 */
const https = require('https');
const http = require('http');
const { t } = require('./i18n');
const { fixMojibakeFilename } = require('./util');

const ID_RE = /^[A-Za-z0-9_-]{10,}$/;
const MAX_FOLDER_DEPTH = 5;
const MAX_FOLDER_FILES = 200;
const PROBE_TIMEOUT_MS = 30000;

const DOC_EXPORT = {
  document: 'docx',
  spreadsheets: 'xlsx',
  presentation: 'pptx',
  drawings: 'png'
};

function driveError(code) {
  const err = new Error(t(code));
  err.code = code;
  return err;
}

/*
 * 解析 Drive 链接，返回 { type: 'file'|'folder'|'doc', id, docType? }
 * 不是 Drive 链接返回 null（走原有分类）。
 */
function parseDriveUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || '').trim());
  } catch (_) {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const path = u.pathname;

  if (host === 'docs.google.com') {
    const m = path.match(/^\/(document|spreadsheets|presentation|drawings)\/d\/([A-Za-z0-9_-]+)/);
    if (m && ID_RE.test(m[2])) return { type: 'doc', docType: m[1], id: m[2] };
    return null;
  }
  if (host === 'drive.usercontent.google.com') {
    const id = u.searchParams.get('id') || '';
    if (ID_RE.test(id)) return { type: 'file', id };
    return null;
  }
  if (host !== 'drive.google.com') return null;

  let m = path.match(/^\/file\/d\/([A-Za-z0-9_-]+)/);
  if (m && ID_RE.test(m[1])) return { type: 'file', id: m[1] };
  m = path.match(/^\/(?:drive\/)?(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]+)/);
  if (m && ID_RE.test(m[1])) return { type: 'folder', id: m[1] };
  if (/^\/(open|uc|thumbnail)$/.test(path)) {
    const id = u.searchParams.get('id') || '';
    if (ID_RE.test(id)) return { type: 'file', id };
  }
  // drive.google.com/drive/my-drive 等非文件页：明确报错而非当普通链接下网页
  if (path.startsWith('/drive/')) return { type: 'unsupported', id: '' };
  return null;
}

function directUrl(parsed) {
  if (parsed.type === 'doc') {
    const format = DOC_EXPORT[parsed.docType] || 'pdf';
    return `https://docs.google.com/${parsed.docType}/d/${parsed.id}/export?format=${format}`;
  }
  return (
    'https://drive.usercontent.google.com/download' +
    `?id=${encodeURIComponent(parsed.id)}&export=download&confirm=t`
  );
}

/* ---------- HTTP 探活（手动跟重定向，保留响应头） ---------- */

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
      {
        headers: Object.assign(
          {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
              '(KHTML, like Gecko) Chrome/131.0 Safari/537.36'
          },
          headers || {}
        )
      },
      (res) => resolve(res)
    );
    req.on('error', reject);
    req.setTimeout(PROBE_TIMEOUT_MS, () => req.destroy(driveError('driveTimeout')));
  });
}

function readBodyCapped(res, cap) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    res.on('data', (chunk) => {
      size += chunk.length;
      if (size <= cap) chunks.push(chunk);
    });
    res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    res.on('error', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function filenameFromDisposition(cd) {
  if (!cd) return '';
  const star = cd.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ''));
    } catch (_) {}
  }
  const plain = cd.match(/filename\s*=\s*"?([^";]+)"?/i);
  if (!plain) return '';
  let name = plain[1].trim();
  // 有些服务把 filename= 做百分号编码
  if (/%[0-9a-fA-F]{2}/.test(name)) {
    try {
      name = decodeURIComponent(name);
    } catch (_) {}
  }
  // Drive 在 filename= 里直接放 UTF-8 字节，Node 按 Latin-1 解码
  // 响应头，中文会变成 æ/â 开头的乱码，这里还原（v0.1.8 修复）
  return fixMojibakeFilename(name);
}

/*
 * 大文件病毒扫描确认页：confirm=t 通常已跳过；若仍返回 HTML 表单，
 * 解析 form action + 隐藏字段拼出确认地址（uuid 等一次性参数）。
 */
function confirmUrlFromHtml(html, baseUrl) {
  const form = html.match(/<form[^>]+action="([^"]+)"/i);
  if (!form) return '';
  const action = form[1].replace(/&amp;/g, '&');
  let url;
  try {
    url = new URL(action, baseUrl);
  } catch (_) {
    return '';
  }
  for (const m of html.matchAll(/<input[^>]+type="hidden"[^>]*>/gi)) {
    const name = (m[0].match(/name="([^"]+)"/) || [])[1];
    const value = (m[0].match(/value="([^"]*)"/) || [])[1];
    if (name) url.searchParams.set(name, (value || '').replace(/&amp;/g, '&'));
  }
  if (!url.searchParams.get('confirm')) url.searchParams.set('confirm', 't');
  return url.toString();
}

function classifyHtmlError(status, html) {
  const text = String(html || '');
  if (status === 404) return 'driveNotFound';
  if (status === 401 || status === 403) return 'drivePrivate';
  if (/too many users|download quota|quota.*exceeded/i.test(text)) return 'driveQuota';
  if (/request access|sign in|accounts\.google\.com|you need access/i.test(text)) {
    return 'drivePrivate';
  }
  return 'drivePrivate';
}

/*
 * 探活一个文件直下地址：Range 0-0 只取头，确认公开可下、
 * 拿到真实文件名与大小。返回 { url, filename, size, mime, cookie }
 * url 可能被确认页改写（带 uuid），aria2 用最终地址下载。
 */
async function probeFile(startUrl, depth, noRange) {
  let current = startUrl;
  let cookie = '';
  for (let hop = 0; hop <= 8; hop++) {
    const headers = noRange ? {} : { Range: 'bytes=0-0' };
    if (cookie) headers.Cookie = cookie;
    let res;
    try {
      res = await requestOnce(current, headers);
    } catch (err) {
      if (err && err.code) throw err;
      throw driveError('driveNetwork');
    }
    const setCookie = res.headers['set-cookie'];
    if (Array.isArray(setCookie) && setCookie.length) {
      cookie = setCookie.map((c) => c.split(';')[0]).join('; ');
    }
    const status = res.statusCode || 0;
    const location = res.headers.location || '';
    if ([301, 302, 303, 307, 308].includes(status) && location) {
      res.resume();
      if (/accounts\.google\.com/.test(location)) throw driveError('drivePrivate');
      current = new URL(location, current).toString();
      continue;
    }
    const cd = res.headers['content-disposition'] || '';
    const filename = filenameFromDisposition(cd);
    const contentType = String(res.headers['content-type'] || '');
    if ((status === 200 || status === 206) && (filename || !contentType.includes('text/html'))) {
      let size = 0;
      const range = String(res.headers['content-range'] || '');
      const rm = range.match(/\/(\d+)\s*$/);
      if (rm) size = parseInt(rm[1], 10);
      else if (status === 200) size = parseInt(res.headers['content-length'] || '0', 10) || 0;
      res.destroy(); // 只取头，不下载正文
      return { url: current, filename, size, mime: contentType, cookie };
    }
    // 416：空文件或不支持 Range，改无 Range 重探一次
    if (status === 416 && !noRange) {
      res.resume();
      return probeFile(startUrl, depth, true);
    }
    // HTML 响应：确认页 / 私有 / 配额 / 不存在
    const html = await readBodyCapped(res, 512 * 1024);
    if ((depth || 0) < 2) {
      const confirmUrl = confirmUrlFromHtml(html, current);
      if (confirmUrl && /download|confirm|virus/i.test(html)) {
        const probed = await probeFile(confirmUrl, (depth || 0) + 1);
        if (cookie && !probed.cookie) probed.cookie = cookie;
        return probed;
      }
    }
    throw driveError(classifyHtmlError(status, html));
  }
  throw driveError('driveNetwork');
}

/* ---------- 公开文件夹展开 ---------- */

function decodeHtmlEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)));
}

/* 解析 embeddedfolderview 页面条目：[{ id, name, isFolder }] */
function parseFolderHtml(html) {
  const entries = [];
  const blocks = String(html).split('class="flip-entry"').slice(1);
  for (const block of blocks) {
    const idMatch = block.match(/id="entry-([A-Za-z0-9_-]+)"/);
    const titleMatch = block.match(/class="flip-entry-title">([^<]+)</);
    if (!idMatch || !titleMatch) continue;
    entries.push({
      id: idMatch[1],
      name: decodeHtmlEntities(titleMatch[1]).trim(),
      isFolder: /\/drive\/folders\//.test(block.slice(0, 600))
    });
  }
  return entries;
}

async function fetchFolderEntries(folderId) {
  const url = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}#list`;
  let current = url;
  for (let hop = 0; hop <= 5; hop++) {
    let res;
    try {
      res = await requestOnce(current, {});
    } catch (err) {
      if (err && err.code) throw err;
      throw driveError('driveNetwork');
    }
    const status = res.statusCode || 0;
    const location = res.headers.location || '';
    if ([301, 302, 303, 307, 308].includes(status) && location) {
      res.resume();
      if (/accounts\.google\.com/.test(location)) throw driveError('drivePrivate');
      current = new URL(location, current).toString();
      continue;
    }
    const html = await readBodyCapped(res, 4 * 1024 * 1024);
    if (status === 404) throw driveError('driveNotFound');
    if (status !== 200) throw driveError(classifyHtmlError(status, html));
    const entries = parseFolderHtml(html);
    if (!entries.length && /sign in|request access|you need access/i.test(html)) {
      throw driveError('drivePrivate');
    }
    return entries;
  }
  throw driveError('driveNetwork');
}

/*
 * 递归展开公开文件夹，返回 [{ id, name, subdir }]（subdir 为相对子路径）。
 * 超过数量上限截断并标记 truncated，不假装全部下完。
 */
async function listFolderFiles(folderId) {
  const files = [];
  let truncated = false;
  async function walk(id, subdir, depth) {
    if (depth > MAX_FOLDER_DEPTH) {
      truncated = true;
      return;
    }
    const entries = await fetchFolderEntries(id);
    for (const entry of entries) {
      if (files.length >= MAX_FOLDER_FILES) {
        truncated = true;
        return;
      }
      if (entry.isFolder) {
        await walk(entry.id, subdir ? `${subdir}/${entry.name}` : entry.name, depth + 1);
      } else {
        files.push({ id: entry.id, name: entry.name, subdir });
      }
    }
  }
  await walk(folderId, '', 0);
  return { files, truncated };
}

/*
 * 把 Drive 输入展开成普通 aria2 任务输入数组。
 * 非 Drive 链接返回 null；Drive 链接失败抛带 code 的本地化错误。
 * baseInput: 原始 create 输入（dir/connections 等透传）。
 */
async function expandDriveInput(input) {
  const parsed = parseDriveUrl(input && input.url);
  if (!parsed) return null;
  if (parsed.type === 'unsupported') throw driveError('driveUnsupported');

  if (parsed.type === 'folder') {
    const { files, truncated } = await listFolderFiles(parsed.id);
    if (!files.length) throw driveError('driveFolderEmpty');
    const inputs = new Array(files.length).fill(null);
    let skipped = 0;
    let firstError = null;
    let cursor = 0;
    // 8 并发探活，单个文件不可下（私有/原生文档/配额）跳过计数，不拖垮整批
    async function worker() {
      while (cursor < files.length) {
        const index = cursor++;
        const file = files[index];
        try {
          const probed = await probeFile(directUrl({ type: 'file', id: file.id }));
          inputs[index] = Object.assign({}, input, {
            url: probed.url,
            filename: probed.filename || file.name,
            size: probed.size || 0,
            mime: probed.mime || '',
            type: 'http',
            kind: 'gdrive',
            pageUrl: input.url,
            subdir: file.subdir || '',
            headers: probed.cookie ? { Cookie: probed.cookie } : {}
          });
        } catch (err) {
          skipped++;
          if (!firstError) firstError = err;
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(8, files.length) }, worker));
    const ready = inputs.filter(Boolean);
    inputs.length = 0;
    inputs.push(...ready);
    if (!inputs.length && firstError) throw firstError;
    inputs.truncated = truncated;
    inputs.skipped = skipped;
    return inputs;
  }

  const probed = await probeFile(directUrl(parsed));
  return [
    Object.assign({}, input, {
      url: probed.url,
      filename: input.filename || probed.filename || '',
      size: probed.size || 0,
      mime: probed.mime || '',
      type: 'http',
      kind: 'gdrive',
      pageUrl: input.url,
      headers: probed.cookie ? { Cookie: probed.cookie } : {}
    })
  ];
}

module.exports = {
  parseDriveUrl,
  directUrl,
  probeFile,
  parseFolderHtml,
  listFolderFiles,
  expandDriveInput,
  filenameFromDisposition,
  confirmUrlFromHtml,
  MAX_FOLDER_FILES
};
