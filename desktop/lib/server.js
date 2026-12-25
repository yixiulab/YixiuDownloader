'use strict';
/*
 * 易修下载器 - 本机 API 服务（原创代码）
 * 严格按 docs/API-CONTRACT.md 实现，可脱离 Electron 单独 require（冒烟测试用）。
 *
 * 鉴权：
 *  - GET  /api/health          无需鉴权
 *  - POST /api/capture         必须带请求头 X-YD-Client: extension，否则 403
 *  - 其余 /api/*               必须带 Authorization: Bearer <token>
 * 只绑 127.0.0.1，默认端口 37652。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ensureDir } = require('./util');
const { t } = require('./i18n');

const DEFAULT_PORT = 37652;
const VERSION = require('../package.json').version;
const MAX_BODY_BYTES = 1024 * 1024;

/*
 * 令牌：首次启动随机生成并存 userData/api-token.txt，之后复用。
 * 文件权限尽量收紧（Windows 上 mode 基本被忽略，靠用户目录 ACL）。
 */
function ensureToken(userDataDir) {
  ensureDir(userDataDir);
  const file = path.join(userDataDir, 'api-token.txt');
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch (_) {
    /* 不存在则生成 */
  }
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, token + '\n', { encoding: 'utf8', mode: 0o600 });
  return token;
}

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    // 浏览器插件从 chrome-extension:// 源访问本机服务需要 CORS；
    // 真正的门槛是 X-YD-Client 头与 Bearer 令牌，放开 Origin 不降低安全性。
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-YD-Client, Authorization',
    // Chrome 私有网络访问（公网/扩展源 -> 127.0.0.1）预检需要这一项
    'Access-Control-Allow-Private-Network': 'true'
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error(t('bodyTooLarge')), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch (_) {
        reject(Object.assign(new Error(t('bodyBadJson')), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

const ALLOWED_URL_PROTOCOLS = ['http:', 'https:', 'ftp:', 'magnet:'];

function validateCreateInput(body) {
  if (!body || typeof body !== 'object') return t('bodyMustObject');
  if (!body.url || typeof body.url !== 'string' || !body.url.trim()) {
    return t('missingUrl');
  }
  const url = body.url.trim();
  let protocol = '';
  try {
    protocol = new URL(url).protocol;
  } catch (_) {
    return t('badUrl');
  }
  if (!ALLOWED_URL_PROTOCOLS.includes(protocol)) {
    return t('badProtocol', { protocol });
  }
  return null;
}

/*
 * createApiServer({ token, version, port, host, handlers })
 * handlers（可为 async，任务创建回调可注入 mock）：
 *   createTask(input)        -> task（公开视图）
 *   listTasks()              -> task[]
 *   getTask(id)              -> task | null
 *   pauseTask(id)            -> task | null
 *   resumeTask(id)           -> task | null
 *   deleteTask(id, options)  -> boolean（options.removeFile）
 * 返回 { server, listen(), close(), port() }
 */
function createApiServer(options) {
  const opts = options || {};
  const token = String(opts.token || '');
  const version = opts.version || VERSION;
  const handlers = opts.handlers || {};
  const host = opts.host || '127.0.0.1';
  const port = opts.port == null ? DEFAULT_PORT : opts.port;

  function hasBearer(req) {
    const auth = String(req.headers.authorization || '');
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (!m || !token) return false;
    return timingSafeEqualStr(m[1].trim(), token);
  }

  async function handleCreate(req, res) {
    const body = await readJsonBody(req);
    const err = validateCreateInput(body);
    if (err) {
      sendJson(res, 400, { ok: false, error: err });
      return;
    }
    const task = await handlers.createTask(body);
    sendJson(res, 201, { ok: true, task });
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method || 'GET';

    if (method === 'OPTIONS') {
      sendJson(res, 204, {});
      return;
    }

    // 健康检查：无需鉴权
    if (pathname === '/api/health') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: t('methodNotAllowed') });
        return;
      }
      sendJson(res, 200, { ok: true, name: 'YixiuDownloader', version });
      return;
    }

    // 插件专用建任务：只认 X-YD-Client: extension
    if (pathname === '/api/capture') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: t('methodNotAllowed') });
        return;
      }
      if (String(req.headers['x-yd-client'] || '') !== 'extension') {
        sendJson(res, 403, { ok: false, error: t('missingClientHeader') });
        return;
      }
      await handleCreate(req, res);
      return;
    }

    if (pathname === '/api/tasks' || pathname.startsWith('/api/tasks/')) {
      if (!hasBearer(req)) {
        sendJson(res, 401, { ok: false, error: t('missingToken') });
        return;
      }
      if (pathname === '/api/tasks') {
        if (method === 'GET') {
          const tasks = await handlers.listTasks();
          sendJson(res, 200, { ok: true, tasks });
          return;
        }
        if (method === 'POST') {
          await handleCreate(req, res);
          return;
        }
        sendJson(res, 405, { ok: false, error: t('methodNotAllowed') });
        return;
      }
      // /api/tasks/:id[/pause|/resume|/delete]
      const parts = pathname.split('/').filter(Boolean); // ['api','tasks',id,action?]
      const id = decodeURIComponent(parts[2] || '');
      const action = parts[3] || '';
      if (!id || parts.length > 4) {
        sendJson(res, 404, { ok: false, error: t('taskNotFound') });
        return;
      }
      if (!action) {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: t('methodNotAllowed') });
          return;
        }
        const task = await handlers.getTask(id);
        if (!task) {
          sendJson(res, 404, { ok: false, error: t('taskNotFound') });
          return;
        }
        sendJson(res, 200, { ok: true, task });
        return;
      }
      if (!['pause', 'resume', 'delete'].includes(action)) {
        sendJson(res, 404, { ok: false, error: t('unknownAction') });
        return;
      }
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: t('methodNotAllowed') });
        return;
      }
      if (action === 'delete') {
        const body = await readJsonBody(req).catch(() => ({}));
        const removed = await handlers.deleteTask(id, {
          removeFile: !!(body && body.removeFile)
        });
        if (!removed) {
          sendJson(res, 404, { ok: false, error: t('taskNotFound') });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }
      const task =
        action === 'pause' ? await handlers.pauseTask(id) : await handlers.resumeTask(id);
      if (!task) {
        sendJson(res, 404, { ok: false, error: t('taskNotFound') });
        return;
      }
      sendJson(res, 200, { ok: true, task });
      return;
    }

    sendJson(res, 404, { ok: false, error: t('apiNotFound') });
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((err) => {
      const status = err && err.status ? err.status : 500;
      if (!res.headersSent) {
        sendJson(res, status, {
          ok: false,
          error: err && err.message ? err.message : t('serverError')
        });
      } else {
        res.end();
      }
    });
  });

  return {
    server,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.removeListener('error', reject);
          resolve(server.address().port);
        });
      });
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
    port() {
      const addr = server.address();
      return addr ? addr.port : port;
    }
  };
}

module.exports = { createApiServer, ensureToken, DEFAULT_PORT, VERSION };
