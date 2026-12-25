'use strict';
/*
 * 易修下载器 - 内核管理（原创代码）
 *
 * 三个内核都只作为独立进程调用，不链接、不嵌入其代码：
 *  - aria2  (GPL-2.0-or-later) 官方 Windows zip，固定版本 + 固定 SHA256
 *  - yt-dlp (Unlicense)         官方 yt-dlp.exe，用同版本 SHA2-256SUMS 校验
 *  - ffmpeg (LGPL 构建)         BtbN FFmpeg-Builds 的 lgpl 变体，
 *                               用同发布 checksums.sha256 校验。
 *                               选 lgpl 变体是因为它不含 libx264 等 GPL 组件，
 *                               只做音视频合并/转封装完全够用，许可更宽松。
 *
 * 首次需要时才从官方渠道下载到 userData/kernels/，校验失败立即删包拒绝运行。
 * 本程序只运行自己下载并校验过的内核副本：state.json 记录校验结果，
 * 文件被改动（大小/mtime 变化且哈希对不上）时拒绝运行，要求重新下载。
 */
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { execFile } = require('child_process');
const {
  ensureDir,
  atomicWriteJson,
  readJsonSafe,
  sha256File,
  downloadFile,
  fetchText,
  fetchJson,
  parseChecksumList
} = require('./util');
const { t } = require('./i18n');

const IS_WIN = process.platform === 'win32';
const IS_LINUX = process.platform === 'linux';
const EXE = IS_WIN ? '.exe' : '';

/* aria2 固定版本与官方包哈希（github.com/aria2/aria2 releases） */
const ARIA2_VERSION = '1.37.0';
const ARIA2_WIN_ZIP = `aria2-${ARIA2_VERSION}-win-64bit-build1.zip`;
const ARIA2_WIN_URL = `https://github.com/aria2/aria2/releases/download/release-${ARIA2_VERSION}/${ARIA2_WIN_ZIP}`;
const ARIA2_WIN_SHA256 =
  '67d015301eef0b612191212d564c5bb0a14b5b9c4796b76454276a4d28d9b288';

const YTDLP_REPO = 'yt-dlp/yt-dlp';
/* BtbN 的 latest 发布每天滚动更新，资产名固定，校验清单同发布内取 */
const FFMPEG_BASE = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest';
const FFMPEG_ASSET = IS_LINUX
  ? 'ffmpeg-master-latest-linux64-lgpl.tar.xz'
  : 'ffmpeg-master-latest-win64-lgpl.zip';

function runCapture(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { timeout: timeoutMs || 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          error: err
        });
      }
    );
  });
}

/* 递归找文件（解压后定位 exe） */
function findFileRecursive(dir, filename) {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFileRecursive(full, filename);
      if (found) return found;
    } else if (entry.name.toLowerCase() === filename.toLowerCase()) {
      return full;
    }
  }
  return null;
}

function copyDirSync(src, dest) {
  ensureDir(dest);
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirSync(s, d);
    else fs.copyFileSync(s, d);
  }
}

/*
 * 解压 zip / tar.xz 到 destDir。
 * Windows 优先用系统自带 tar.exe（Win10 1803+，支持 zip），失败退回
 * PowerShell Expand-Archive；Linux 用 tar / unzip / python3 zipfile。
 * 所有子进程 windowsHide，避免黑框弹窗。
 */
async function extractArchive(archivePath, destDir) {
  ensureDir(destDir);
  const isZip = /\.zip$/i.test(archivePath);
  const attempts = [];
  if (IS_WIN) {
    attempts.push({ cmd: 'tar.exe', args: ['-xf', archivePath, '-C', destDir] });
    if (isZip) {
      const ps = (s) => "'" + String(s).replace(/'/g, "''") + "'";
      attempts.push({
        cmd: 'powershell.exe',
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Expand-Archive -LiteralPath ${ps(archivePath)} -DestinationPath ${ps(destDir)} -Force`
        ]
      });
    }
  } else if (isZip) {
    attempts.push({ cmd: 'unzip', args: ['-o', '-q', archivePath, '-d', destDir] });
    attempts.push({
      cmd: 'python3',
      args: ['-m', 'zipfile', '-e', archivePath, destDir]
    });
  } else {
    attempts.push({ cmd: 'tar', args: ['-xf', archivePath, '-C', destDir] });
  }
  let lastErr = null;
  for (const attempt of attempts) {
    const r = await runCapture(attempt.cmd, attempt.args, 300000);
    if (r.ok) return;
    lastErr = new Error(t('extractFailed', { cmd: attempt.cmd, detail: (r.stderr || r.stdout || '').trim() }));
  }
  throw lastErr || new Error(t('noExtractor'));
}

class KernelManager extends EventEmitter {
  constructor(userDataDir) {
    super();
    this.dir = path.join(userDataDir, 'kernels');
    this.stateFile = path.join(this.dir, 'state.json');
    this._installing = new Map(); // name -> Promise，避免并发重复下载
    ensureDir(this.dir);
  }

  /* 各内核可执行文件路径（约定位置） */
  binaryPath(name) {
    switch (name) {
      case 'aria2':
        return path.join(this.dir, 'aria2', 'aria2c' + EXE);
      case 'yt-dlp':
        return path.join(this.dir, 'yt-dlp' + EXE);
      case 'ffmpeg':
        return path.join(this.dir, 'ffmpeg', 'ffmpeg' + EXE);
      default:
        throw new Error(t('unknownKernel', { name }));
    }
  }

  ffmpegDir() {
    return path.join(this.dir, 'ffmpeg');
  }

  _state() {
    return readJsonSafe(this.stateFile, {});
  }

  _saveState(state) {
    atomicWriteJson(this.stateFile, state);
  }

  /*
   * 校验已安装副本是否还是当初校验过的那个文件。
   * 大小+mtime 没变就快速放行；变了则全量哈希比对，对不上拒绝运行。
   */
  async verifyInstalled(name) {
    const bin = this.binaryPath(name);
    if (!fs.existsSync(bin)) return { ok: false, reason: 'missing' };
    const record = this._state()[name];
    if (!record || !record.binarySha256) {
      // 不是本程序下载校验过的副本，不运行
      return { ok: false, reason: 'unverified' };
    }
    const stat = fs.statSync(bin);
    if (stat.size === record.size && Math.round(stat.mtimeMs) === record.mtimeMs) {
      return { ok: true, record };
    }
    const actual = await sha256File(bin);
    if (actual !== record.binarySha256) {
      return { ok: false, reason: 'tampered' };
    }
    // 哈希一致只是 mtime 变了，刷新记录
    record.size = stat.size;
    record.mtimeMs = Math.round(stat.mtimeMs);
    const state = this._state();
    state[name] = record;
    this._saveState(state);
    return { ok: true, record };
  }

  async _recordInstalled(name, info) {
    const bin = this.binaryPath(name);
    const stat = fs.statSync(bin);
    const state = this._state();
    state[name] = {
      version: info.version || '',
      source: info.source || '',
      packageSha256: info.packageSha256 || '',
      binarySha256: await sha256File(bin),
      size: stat.size,
      mtimeMs: Math.round(stat.mtimeMs),
      installedAt: Date.now()
    };
    this._saveState(state);
    return state[name];
  }

  _progress(name, phase, extra) {
    this.emit('progress', Object.assign({ name, phase }, extra || {}));
  }

  /* 下载并校验，哈希不对删包抛错，绝不留下可运行的坏文件 */
  async _downloadVerified(name, url, expectedSha256, destFile) {
    this._progress(name, 'downloading', { received: 0, total: 0, percent: 0 });
    await downloadFile(url, destFile, (p) => this._progress(name, 'downloading', p));
    this._progress(name, 'verifying', { percent: 100 });
    const actual = await sha256File(destFile);
    if (expectedSha256 && actual !== expectedSha256.toLowerCase()) {
      try {
        fs.unlinkSync(destFile);
      } catch (_) {}
      throw new Error(
        t('kernelChecksumFailed', { name, expected: expectedSha256, actual })
      );
    }
    return actual;
  }

  /* ---------- aria2 ---------- */

  async _installAria2() {
    if (!IS_WIN) {
      // aria2 官方不提供 Linux 二进制包，开发环境用系统包管理器装的 aria2c
      const which = await runCapture(IS_LINUX ? 'which' : 'where', ['aria2c']);
      const systemBin = which.stdout.trim().split(/\r?\n/)[0];
      if (!which.ok || !systemBin) {
        throw new Error(t('aria2NotFound'));
      }
      const destDir = path.join(this.dir, 'aria2');
      ensureDir(destDir);
      fs.copyFileSync(systemBin, this.binaryPath('aria2'));
      fs.chmodSync(this.binaryPath('aria2'), 0o755);
      const version = await this._probeVersion('aria2');
      await this._recordInstalled('aria2', {
        version,
        source: `system:${systemBin}`,
        packageSha256: ''
      });
      return;
    }
    const tmpZip = path.join(this.dir, ARIA2_WIN_ZIP + '.download');
    const extractDir = path.join(this.dir, 'aria2-extract');
    try {
      const pkgSha = await this._downloadVerified(
        'aria2',
        ARIA2_WIN_URL,
        ARIA2_WIN_SHA256,
        tmpZip
      );
      this._progress('aria2', 'extracting', { percent: 100 });
      fs.rmSync(extractDir, { recursive: true, force: true });
      await extractArchive(tmpZip, extractDir);
      const exe = findFileRecursive(extractDir, 'aria2c.exe');
      if (!exe) throw new Error(t('aria2ExeMissing'));
      const destDir = path.join(this.dir, 'aria2');
      fs.rmSync(destDir, { recursive: true, force: true });
      // 连同 COPYING 等许可文件一起保留（GPL 合规）
      copyDirSync(path.dirname(exe), destDir);
      const version = await this._probeVersion('aria2');
      await this._recordInstalled('aria2', {
        version: version || ARIA2_VERSION,
        source: ARIA2_WIN_URL,
        packageSha256: pkgSha
      });
    } finally {
      try {
        fs.unlinkSync(tmpZip);
      } catch (_) {}
      fs.rmSync(extractDir, { recursive: true, force: true });
    }
  }

  /* ---------- yt-dlp ---------- */

  /*
   * 先用 GitHub API 锁定最新版本号，再从同一版本下载 exe 与 SHA2-256SUMS，
   * 避免 latest 滚动时 exe 与校验清单不是同一版。API 不可用时退回 latest 直链。
   */
  async _resolveYtDlpRelease() {
    const assetName = IS_WIN ? 'yt-dlp.exe' : IS_LINUX ? 'yt-dlp_linux' : 'yt-dlp_macos';
    try {
      const release = await fetchJson(
        `https://api.github.com/repos/${YTDLP_REPO}/releases/latest`
      );
      const assets = release.assets || [];
      const bin = assets.find((a) => a.name === assetName);
      const sums = assets.find((a) => a.name === 'SHA2-256SUMS');
      if (bin && sums) {
        return {
          version: release.tag_name || '',
          binUrl: bin.browser_download_url,
          sumsUrl: sums.browser_download_url,
          assetName
        };
      }
    } catch (_) {
      /* 走直链兜底 */
    }
    return {
      version: '',
      binUrl: `https://github.com/${YTDLP_REPO}/releases/latest/download/${assetName}`,
      sumsUrl: `https://github.com/${YTDLP_REPO}/releases/latest/download/SHA2-256SUMS`,
      assetName
    };
  }

  async _installYtDlp() {
    const rel = await this._resolveYtDlpRelease();
    const sumsText = await fetchText(rel.sumsUrl);
    const expected = parseChecksumList(sumsText).get(rel.assetName);
    if (!expected) {
      throw new Error(t('ytdlpSumsMissing', { asset: rel.assetName }));
    }
    const tmpFile = path.join(this.dir, 'yt-dlp' + EXE + '.download');
    try {
      const pkgSha = await this._downloadVerified('yt-dlp', rel.binUrl, expected, tmpFile);
      const dest = this.binaryPath('yt-dlp');
      fs.renameSync(tmpFile, dest);
      if (!IS_WIN) fs.chmodSync(dest, 0o755);
      const version = await this._probeVersion('yt-dlp');
      await this._recordInstalled('yt-dlp', {
        version: version || rel.version,
        source: rel.binUrl,
        packageSha256: pkgSha
      });
    } finally {
      try {
        fs.unlinkSync(tmpFile);
      } catch (_) {}
    }
  }

  /* ---------- ffmpeg（BtbN lgpl 变体） ---------- */

  async _installFfmpeg() {
    // latest 发布每天滚动：清单与包之间若刚好换版会哈希对不上，整体重试一次
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await this._installFfmpegOnce();
        return;
      } catch (err) {
        lastError = err;
        if (!/SHA256/.test(err.message)) throw err; // 校验失败文案三语都含 SHA256
      }
    }
    throw lastError;
  }

  async _installFfmpegOnce() {
    const sumsText = await fetchText(`${FFMPEG_BASE}/checksums.sha256`);
    const expected = parseChecksumList(sumsText).get(FFMPEG_ASSET);
    if (!expected) {
      throw new Error(t('ffmpegSumsMissing', { asset: FFMPEG_ASSET }));
    }
    const tmpArchive = path.join(this.dir, FFMPEG_ASSET + '.download');
    const extractDir = path.join(this.dir, 'ffmpeg-extract');
    try {
      const pkgSha = await this._downloadVerified(
        'ffmpeg',
        `${FFMPEG_BASE}/${FFMPEG_ASSET}`,
        expected,
        tmpArchive
      );
      this._progress('ffmpeg', 'extracting', { percent: 100 });
      fs.rmSync(extractDir, { recursive: true, force: true });
      await extractArchive(tmpArchive, extractDir);
      const exe = findFileRecursive(extractDir, 'ffmpeg' + EXE);
      if (!exe) throw new Error(t('ffmpegExeMissing'));
      const destDir = this.ffmpegDir();
      fs.rmSync(destDir, { recursive: true, force: true });
      ensureDir(destDir);
      // 只保留需要的程序与许可文件，包里其余几百 MB 文档/预设不留
      for (const name of ['ffmpeg' + EXE, 'ffprobe' + EXE]) {
        const src = path.join(path.dirname(exe), name);
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(destDir, name));
      }
      const license = findFileRecursive(extractDir, 'LICENSE.txt');
      if (license) fs.copyFileSync(license, path.join(destDir, 'LICENSE.txt'));
      if (!IS_WIN) {
        for (const name of ['ffmpeg', 'ffprobe']) {
          const p = path.join(destDir, name);
          if (fs.existsSync(p)) fs.chmodSync(p, 0o755);
        }
      }
      const version = await this._probeVersion('ffmpeg');
      await this._recordInstalled('ffmpeg', {
        version,
        source: `${FFMPEG_BASE}/${FFMPEG_ASSET} (lgpl)`,
        packageSha256: pkgSha
      });
    } finally {
      try {
        fs.unlinkSync(tmpArchive);
      } catch (_) {}
      fs.rmSync(extractDir, { recursive: true, force: true });
    }
  }

  /* ---------- 对外接口 ---------- */

  async _probeVersion(name) {
    const bin = this.binaryPath(name);
    if (!fs.existsSync(bin)) return '';
    const args =
      name === 'ffmpeg' ? ['-version'] : name === 'aria2' ? ['--version'] : ['--version'];
    const r = await runCapture(bin, args, 15000);
    const firstLine = (r.stdout || r.stderr || '').trim().split(/\r?\n/)[0] || '';
    if (name === 'aria2') {
      const m = firstLine.match(/aria2 version\s+([\d.]+)/i);
      return m ? m[1] : firstLine;
    }
    if (name === 'ffmpeg') {
      const m = firstLine.match(/ffmpeg version\s+(\S+)/i);
      return m ? m[1] : firstLine;
    }
    return firstLine.trim();
  }

  /*
   * 确保内核可用：已安装且校验通过直接返回路径；
   * 缺失/未校验/被篡改则（重新）下载官方包。force=true 强制重装（更新用）。
   */
  async ensure(name, options) {
    const force = !!(options && options.force);
    if (this._installing.has(name)) return this._installing.get(name);
    const job = (async () => {
      if (!force) {
        const check = await this.verifyInstalled(name);
        if (check.ok) return this.binaryPath(name);
        if (check.reason === 'tampered') {
          this._progress(name, 'tampered', {});
        }
      }
      this._progress(name, 'starting', { percent: 0 });
      if (name === 'aria2') await this._installAria2();
      else if (name === 'yt-dlp') await this._installYtDlp();
      else if (name === 'ffmpeg') await this._installFfmpeg();
      else throw new Error(t('unknownKernel', { name }));
      this._progress(name, 'done', { percent: 100 });
      this.emit('status-changed');
      return this.binaryPath(name);
    })();
    this._installing.set(name, job);
    try {
      return await job;
    } finally {
      this._installing.delete(name);
    }
  }

  async ensureAll() {
    const results = {};
    for (const name of ['aria2', 'yt-dlp', 'ffmpeg']) {
      try {
        results[name] = { ok: true, path: await this.ensure(name) };
      } catch (err) {
        results[name] = { ok: false, error: err.message };
      }
    }
    return results;
  }

  /* 设置页展示用状态 */
  async status() {
    const state = this._state();
    const out = {};
    for (const name of ['aria2', 'yt-dlp', 'ffmpeg']) {
      const bin = this.binaryPath(name);
      const exists = fs.existsSync(bin);
      const record = state[name] || null;
      out[name] = {
        name,
        installed: exists && !!record,
        exists,
        version: record ? record.version || '' : '',
        source: record ? record.source || '' : '',
        installedAt: record ? record.installedAt || 0 : 0,
        installing: this._installing.has(name),
        path: bin
      };
    }
    return out;
  }

  /* 检查 yt-dlp 是否有新版（只查不下） */
  async checkYtDlpUpdate() {
    const current = (this._state()['yt-dlp'] || {}).version || '';
    const release = await fetchJson(
      `https://api.github.com/repos/${YTDLP_REPO}/releases/latest`
    );
    const latest = release.tag_name || '';
    return {
      current,
      latest,
      hasUpdate: !!latest && latest !== current,
      url: release.html_url || `https://github.com/${YTDLP_REPO}/releases`
    };
  }

  /* 更新 yt-dlp 到官方最新版（下载+校验后替换） */
  async updateYtDlp() {
    const before = (this._state()['yt-dlp'] || {}).version || '';
    await this.ensure('yt-dlp', { force: true });
    const after = (this._state()['yt-dlp'] || {}).version || '';
    return { before, after, updated: before !== after };
  }
}

module.exports = { KernelManager, extractArchive, ARIA2_VERSION };
