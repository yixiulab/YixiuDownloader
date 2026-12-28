'use strict';
/*
 * 易修下载器 - 任务管理器（原创代码）
 *
 * 职责：任务创建/分类、状态机、持久化到 userData/tasks.json、
 * 重启恢复续传、aria2 失败降连接退避重试、yt-dlp 并发排队。
 *
 * 持久化说明：tasks.json 保存任务全部字段，包括插件传来的请求头
 * （可能含 Cookie，续传需要）。该文件只在用户数据目录内，
 * 对外 API 与界面只暴露 publicTask() 白名单字段，绝不回显请求头。
 */
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const {
  ensureDir,
  atomicWriteJson,
  readJsonSafe,
  sanitizeFilename,
  fixMojibakeFilename,
  uniquePath,
  extFromMime,
  filenameFromUrl,
  classifyTask,
  clampConnections,
  connectionLadder,
  RETRY_DELAYS_MS,
  newId
} = require('./util');
const { t } = require('./i18n');
const { expandDriveInput } = require('./gdrive');

const MAX_YTDLP_CONCURRENT = 3;
const POLL_INTERVAL_MS = 500;

const VALID_QUALITIES = ['best', '1080', '720', 'audio'];

class TaskManager extends EventEmitter {
  /*
   * options: { dataDir, getSettings, aria2, ytdlp, log }
   * getSettings() -> { downloadDir, connections }
   */
  constructor(options) {
    super();
    this.dataDir = options.dataDir;
    this.getSettings = options.getSettings;
    this.aria2 = options.aria2;
    this.ytdlp = options.ytdlp;
    this.log = options.log || (() => {});
    this.file = path.join(this.dataDir, 'tasks.json');
    this.tasks = new Map(); // id -> task（内部完整对象）
    this._saveTimer = null;
    this._pollTimer = null;
    this._ytdlpRunning = 0;
    ensureDir(this.dataDir);
  }

  /* ---------- 持久化 ---------- */

  /* 落盘视图：剔除进程句柄/定时器等运行时字段（不可序列化） */
  _serializable() {
    return [...this.tasks.values()].map((task) => {
      const copy = Object.assign({}, task);
      delete copy._handle;
      delete copy._retryTimer;
      return copy;
    });
  }

  save() {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      try {
        atomicWriteJson(this.file, { tasks: this._serializable() });
      } catch (err) {
        this.log(`保存任务失败：${err.message}`);
      }
    }, 300);
    if (this._saveTimer.unref) this._saveTimer.unref();
  }

  saveNow() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    try {
      atomicWriteJson(this.file, { tasks: this._serializable() });
    } catch (err) {
      this.log(`保存任务失败：${err.message}`);
    }
  }

  _changed(task) {
    this.save();
    this.emit('change', task ? this.publicTask(task) : null);
  }

  /* ---------- 公开视图（API/界面共用，白名单字段） ---------- */

  publicTask(task) {
    return {
      id: task.id,
      url: task.url,
      filename: task.filename,
      kind: task.kind,
      engine: task.engine,
      status: task.status,
      total: task.total || 0,
      downloaded: task.downloaded || 0,
      speed: task.speed || 0,
      eta: task.eta == null ? null : task.eta,
      dir: task.dir,
      error: task.error || '',
      note: task.note || '',
      createdAt: task.createdAt,
      connections: task.connections,
      quality: task.quality || 'best'
    };
  }

  list() {
    return [...this.tasks.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((t) => this.publicTask(t));
  }

  get(id) {
    const task = this.tasks.get(id);
    return task ? this.publicTask(task) : null;
  }

  /* ---------- 创建 ---------- */

  /*
   * 创建任务。Google Drive 公开链接先展开（文件->直下地址，
   * 文件夹->多个文件任务），展开失败抛本地化错误给界面；
   * 其余链接走原分类。返回第一个任务的公开视图，
   * 文件夹批量时附 createdCount。
   */
  async create(input) {
    const expanded = await expandDriveInput(input || {});
    if (!expanded) return this._createOne(input);
    const created = expanded.map((item) => this._createOne(item));
    const first = created[0];
    if (created.length > 1) first.createdCount = created.length;
    if (expanded.truncated) first.truncated = true;
    if (expanded.skipped) first.skipped = expanded.skipped;
    return first;
  }

  _createOne(input) {
    const settings = this.getSettings();
    const url = String(input.url || '').trim();
    const { engine, kind } = classifyTask(input);
    // Drive 文件夹展开的子目录：逐段清洗后拼到下载目录下
    const subdir = String(input.subdir || '')
      .split('/')
      .filter((seg) => seg.trim())
      .map((seg) => sanitizeFilename(seg, ''))
      .filter(Boolean)
      .join(path.sep);
    const dir = path.join(input.dir || settings.downloadDir, subdir);
    ensureDir(dir);
    const isMagnet = /^magnet:/i.test(url);

    // 文件名：插件给的 > URL 猜的 > 页面标题 > 兜底名；按 mime 补扩展名
    // 注意 sanitizeFilename 空名会兜底成 'download'，必须先判空，
    // 否则 URL 猜名分支永远走不到（v0.1.1 验收发现）
    let filename = input.filename ? sanitizeFilename(input.filename, '') : '';
    if (!filename && engine === 'aria2' && !isMagnet) {
      filename = filenameFromUrl(url);
    }
    if (!filename && input.title) filename = sanitizeFilename(input.title, '');
    if (!filename) filename = isMagnet ? t('magnetTask') : 'download';
    if (engine === 'aria2' && !isMagnet && !path.extname(filename)) {
      filename += extFromMime(input.mime) || '';
    }

    // aria2 任务预先定好正式名与 .part 名，避免与已有文件撞名
    let finalName = filename;
    let partName = '';
    if (engine === 'aria2' && !isMagnet) {
      const uniqueFinal = uniquePath(path.join(dir, filename));
      finalName = path.basename(uniqueFinal);
      partName = finalName + '.part';
      // 若同名 .part 已被别的任务占用，继续避让
      while (fs.existsSync(path.join(dir, partName + '.aria2'))) {
        const next = uniquePath(path.join(dir, finalName));
        finalName = path.basename(next);
        partName = finalName + '.part';
      }
    }

    const quality = VALID_QUALITIES.includes(String(input.quality || '').toLowerCase())
      ? String(input.quality).toLowerCase()
      : kind === 'audio'
        ? 'audio'
        : 'best';

    const task = {
      id: newId(),
      url,
      filename: finalName,
      partName,
      kind,
      engine,
      status: 'waiting',
      total: Number(input.size) || 0,
      downloaded: 0,
      speed: 0,
      eta: null,
      dir,
      error: '',
      note: '',
      createdAt: Date.now(),
      connections: clampConnections(input.connections, settings.connections || 16),
      quality,
      type: String(input.type || 'auto'),
      referer: input.referer || '',
      pageUrl: input.pageUrl || '',
      title: fixMojibakeFilename(input.title || ''),
      mime: input.mime || '',
      headers: input.headers && typeof input.headers === 'object' ? input.headers : {},
      isMagnet,
      gid: '',
      retryIndex: 0
    };
    this.tasks.set(task.id, task);
    this._changed(task);
    this._start(task).catch((err) =>
      task.engine === 'aria2' ? this._aria2Failed(task, err.message) : this._fail(task, err)
    );
    return this.publicTask(task);
  }

  /* ---------- 启动 / 恢复 ---------- */

  async _start(task) {
    if (task.engine === 'aria2') return this._startAria2(task);
    return this._startYtdlp(task);
  }

  async _startAria2(task) {
    const ladder = connectionLadder(task.connections);
    const conn = ladder[Math.min(task.retryIndex, ladder.length - 1)];
    task.currentConnections = conn;
    task.status = 'waiting';
    task.error = '';
    task.note = task.retryIndex > 0 ? t('retryNote', { n: task.retryIndex, conn }) : '';
    this._changed(task);
    const gid = await this.aria2.add(task, conn);
    task.gid = gid;
    task.status = 'downloading';
    this._changed(task);
    this._ensurePolling();
  }

  async _startYtdlp(task) {
    if (this._ytdlpRunning >= MAX_YTDLP_CONCURRENT) {
      task.status = 'waiting';
      task.note = t('queueNote');
      this._changed(task);
      return;
    }
    this._ytdlpRunning++;
    task.status = 'downloading';
    task.error = '';
    task.note = '';
    task.speed = 0;
    this._changed(task);
    try {
      task._handle = await this.ytdlp.start(task, {
        onProgress: (p) => {
          if (task.status === 'paused') return;
          task.downloaded = p.downloaded;
          if (p.total) task.total = p.total;
          task.speed = p.speed;
          task.eta = p.eta;
          if (task.status !== 'merging') task.status = 'downloading';
          this._changed(task);
        },
        onMerging: () => {
          task.status = 'merging';
          task.speed = 0;
          task.note = t('mergingNote');
          this._changed(task);
        },
        onFilename: (name) => {
          // yt-dlp 实际落盘名（.part 后缀去掉展示）
          task.filename = name.replace(/\.part$/, '');
          this._changed(task);
        },
        onDone: () => {
          this._ytdlpRunning--;
          task.status = 'done';
          this._repairGarbledFilename(task);
          task.speed = 0;
          task.eta = 0;
          task.note = '';
          if (task.total) task.downloaded = task.total;
          task._handle = null;
          this._changed(task);
          this._pumpYtdlpQueue();
        },
        onError: (err) => {
          this._ytdlpRunning--;
          task._handle = null;
          this._fail(task, err);
          this._pumpYtdlpQueue();
        }
      });
    } catch (err) {
      this._ytdlpRunning--;
      throw err;
    }
  }

  _pumpYtdlpQueue() {
    for (const task of this.tasks.values()) {
      if (this._ytdlpRunning >= MAX_YTDLP_CONCURRENT) break;
      if (task.engine === 'yt-dlp' && task.status === 'waiting' && !task._handle) {
        this._startYtdlp(task).catch((err) => this._fail(task, err));
      }
    }
  }

  _fail(task, err) {
    task.status = 'error';
    task.speed = 0;
    task.error = err && err.message ? err.message : String(err);
    task.note = '';
    this.log(`任务失败 ${task.filename}：${task.error}`);
    this._changed(task);
  }

  /* ---------- aria2 状态轮询与重试 ---------- */

  _ensurePolling() {
    if (this._pollTimer) return;
    this._pollTimer = setInterval(() => {
      this._pollAria2().catch((err) => this.log(`aria2 轮询出错：${err.message}`));
    }, POLL_INTERVAL_MS);
    if (this._pollTimer.unref) this._pollTimer.unref();
  }

  async _pollAria2() {
    const active = [...this.tasks.values()].filter(
      (t) =>
        t.engine === 'aria2' &&
        t.gid &&
        ['downloading', 'waiting', 'paused'].includes(t.status)
    );
    if (!active.length) return;
    for (const task of active) {
      let info;
      try {
        info = await this.aria2.tell(task.gid);
      } catch (err) {
        // GID 不存在：aria2 进程重启过，任务还在但引擎忘了它，重新添加续传
        if (/not found/i.test(err.message) && task.status !== 'paused') {
          task.gid = '';
          this.log(`aria2 任务 ${task.filename} 的 GID 失效，重新添加续传`);
          this._startAria2(task).catch((e) => this._fail(task, e));
        }
        continue;
      }
      task.total = Number(info.totalLength) || task.total;
      task.downloaded = Number(info.completedLength) || 0;
      task.speed = Number(info.downloadSpeed) || 0;
      task.eta =
        task.speed > 0 && task.total > task.downloaded
          ? Math.round((task.total - task.downloaded) / task.speed)
          : null;
      if (info.status === 'complete') {
        this._completeAria2(task);
      } else if (info.status === 'error') {
        this._aria2Failed(task, info.errorMessage || t('ariaErrorCode', { code: info.errorCode }));
      } else if (info.status === 'paused') {
        task.status = 'paused';
        task.speed = 0;
        this._changed(task);
      } else if (info.status === 'waiting') {
        if (task.status !== 'paused') task.status = 'waiting';
        this._changed(task);
      } else if (info.status === 'active') {
        if (task.status !== 'paused') task.status = 'downloading';
        task.note = '';
        this._changed(task);
      }
    }
  }

  /* aria2 完成：.part 改名为正式文件名（改名成功才算 done） */
  _completeAria2(task) {
    task.gid = '';
    task.speed = 0;
    task.eta = 0;
    task.retryIndex = 0;
    if (task.partName) {
      const partPath = path.join(task.dir, task.partName);
      let finalPath = path.join(task.dir, task.filename);
      try {
        if (fs.existsSync(partPath)) {
          if (fs.existsSync(finalPath)) finalPath = uniquePath(finalPath);
          fs.renameSync(partPath, finalPath);
          task.filename = path.basename(finalPath);
        }
      } catch (err) {
        this._fail(task, new Error(t('renameFailed', { error: err.message })));
        return;
      }
    }
    if (task.total) task.downloaded = task.total;
    task.status = 'done';
    task.note = '';
    task.error = '';
    this._changed(task);
  }

  /*
   * aria2 失败：降连接退避重试 16->8->4->1，间隔 5s/15s/45s，
   * 阶梯走完仍失败才标记 error。续传靠同一 .part + 控制文件。
   */
  _aria2Failed(task, message) {
    task.gid = '';
    task.speed = 0;
    const ladder = connectionLadder(task.connections);
    if (task.retryIndex < ladder.length - 1) {
      const delay = RETRY_DELAYS_MS[Math.min(task.retryIndex, RETRY_DELAYS_MS.length - 1)];
      task.retryIndex++;
      const nextConn = ladder[task.retryIndex];
      task.status = 'waiting';
      task.error = '';
      task.note = t('retryWaitNote', { message, seconds: Math.round(delay / 1000), conn: nextConn });
      this._changed(task);
      task._retryTimer = setTimeout(() => {
        if (task.status !== 'waiting') return; // 用户已暂停/删除
        this._startAria2(task).catch((err) => this._aria2Failed(task, err.message));
      }, delay);
      if (task._retryTimer.unref) task._retryTimer.unref();
    } else {
      this._fail(
        task,
        new Error(t('retryExhausted', { message, ladder: ladder.join('→') }))
      );
    }
  }

  /* ---------- 暂停 / 继续 / 删除 ---------- */

  async pause(id) {
    const task = this.tasks.get(id);
    if (!task) return null;
    if (task._retryTimer) {
      clearTimeout(task._retryTimer);
      task._retryTimer = null;
    }
    if (task.engine === 'aria2' && task.gid) {
      try {
        await this.aria2.pause(task.gid);
      } catch (_) {
        /* 引擎不在时本地状态为准，继续时重新添加 */
      }
    }
    if (task.engine === 'yt-dlp' && task._handle) {
      // 杀进程保留 .part，继续时同命令重跑续传
      task._handle.kill();
      task._handle = null;
      this._ytdlpRunning = Math.max(0, this._ytdlpRunning - 1);
    }
    if (['downloading', 'waiting', 'merging'].includes(task.status)) {
      task.status = 'paused';
    }
    task.speed = 0;
    task.note = '';
    this._changed(task);
    this._pumpYtdlpQueue();
    return this.publicTask(task);
  }

  async resume(id) {
    const task = this.tasks.get(id);
    if (!task) return null;
    if (task.status === 'done') return this.publicTask(task);
    // 已在运行的任务不重复启动，避免同一任务两个引擎实例
    if (['downloading', 'merging'].includes(task.status)) return this.publicTask(task);
    if (task.status === 'waiting' && (task.gid || task._handle)) {
      return this.publicTask(task);
    }
    if (task.status === 'error') task.retryIndex = 0; // 手动继续从满连接重新走阶梯
    if (task._retryTimer) {
      clearTimeout(task._retryTimer);
      task._retryTimer = null;
    }
    if (task.engine === 'aria2' && task.gid && task.status === 'paused') {
      try {
        await this.aria2.unpause(task.gid);
        task.status = 'downloading';
        this._changed(task);
        this._ensurePolling();
        return this.publicTask(task);
      } catch (_) {
        task.gid = ''; // GID 失效则重新添加
      }
    }
    task.status = 'waiting';
    this._changed(task);
    this._start(task).catch((err) =>
      task.engine === 'aria2' ? this._aria2Failed(task, err.message) : this._fail(task, err)
    );
    return this.publicTask(task);
  }

  async remove(id, options) {
    const task = this.tasks.get(id);
    if (!task) return false;
    const removeFile = !!(options && options.removeFile);
    if (task._retryTimer) clearTimeout(task._retryTimer);
    if (task.engine === 'aria2' && task.gid) {
      await this.aria2.remove(task.gid);
    }
    if (task.engine === 'yt-dlp' && task._handle) {
      task._handle.kill();
      task._handle = null;
      this._ytdlpRunning = Math.max(0, this._ytdlpRunning - 1);
    }
    if (removeFile) this._deleteTaskFiles(task);
    this.tasks.delete(id);
    this._changed(null);
    this._pumpYtdlpQueue();
    return true;
  }

  _deleteTaskFiles(task) {
    const candidates = new Set();
    if (task.filename) candidates.add(path.join(task.dir, task.filename));
    if (task.partName) {
      candidates.add(path.join(task.dir, task.partName));
      candidates.add(path.join(task.dir, task.partName + '.aria2'));
    }
    // yt-dlp 的 .part/.ytdl 残片（按文件名前缀匹配同目录）
    try {
      if (task.filename && fs.existsSync(task.dir)) {
        const base = task.filename.replace(/\.[^.]+$/, '');
        for (const name of fs.readdirSync(task.dir)) {
          if (
            name.startsWith(base) &&
            (name.endsWith('.part') || name.endsWith('.ytdl') || name.includes('.part-Frag'))
          ) {
            candidates.add(path.join(task.dir, name));
          }
        }
      }
    } catch (_) {}
    for (const file of candidates) {
      try {
        if (fs.existsSync(file) && fs.statSync(file).isFile()) fs.unlinkSync(file);
      } catch (err) {
        this.log(`删除文件失败 ${file}：${err.message}`);
      }
    }
  }

  /*
   * 修复 v0.1.0 乱码任务名：yt-dlp 输出编码问题让中文变 �，
   * 但落盘文件名本身是正确的。任务名含 � 且对应文件不存在时，
   * 在下载目录里按扩展名 + 文件大小（与任务总量接近）+ ASCII 骨架
   * 找唯一候选文件，找到就把任务名改回真实文件名。
   * 找不到或有多个候选则不动，宁可保留乱码也不猜错。
   */
  _repairGarbledFilename(task) {
    try {
      if (!task.filename || !task.dir || !fs.existsSync(task.dir)) return false;
      // v0.1.7 及以前 Drive 中文名乱码（UTF-8 被按 Latin-1 解码）：
      // 反解码得到合法中文名时，把落盘文件一并改名；目标已存在
      // （重名冲突）则不动，宁可保留乱码也不覆盖用户文件。
      const unmojibaked = fixMojibakeFilename(task.filename);
      const decoded =
        unmojibaked !== task.filename ? sanitizeFilename(unmojibaked, '') : '';
      if (decoded && decoded !== task.filename) {
        const oldPath = path.join(task.dir, task.filename);
        const newPath = path.join(task.dir, decoded);
        const oldExists = fs.existsSync(oldPath);
        const newExists = fs.existsSync(newPath);
        if (oldExists && newExists) return false;
        if (oldExists) fs.renameSync(oldPath, newPath);
        if (task.partName) {
          const decodedPart = sanitizeFilename(
            fixMojibakeFilename(task.partName),
            ''
          );
          const oldPart = path.join(task.dir, task.partName);
          const newPart = path.join(task.dir, decodedPart);
          if (
            decodedPart &&
            decodedPart !== task.partName &&
            fs.existsSync(oldPart) &&
            !fs.existsSync(newPart)
          ) {
            fs.renameSync(oldPart, newPart);
            if (fs.existsSync(oldPart + '.aria2') && !fs.existsSync(newPart + '.aria2')) {
              fs.renameSync(oldPart + '.aria2', newPart + '.aria2');
            }
            task.partName = decodedPart;
          }
        }
        this.log(`修复乱码文件名：${task.filename} -> ${decoded}`);
        task.filename = decoded;
        return true;
      }
      if (fs.existsSync(path.join(task.dir, task.filename))) return false;
      const hasReplacement = task.filename.includes('\uFFFD');
      // 非中文代码页（如意大利语 cp1252）下中文被直接吞掉、不留 �，
      // 任务名只剩英文部分且对应文件不存在。只对已完成的视频任务做这种修复，
      // 避免用户手动移走文件时误认。
      const swallowed =
        !hasReplacement && task.engine === 'yt-dlp' && task.status === 'done';
      if (!hasReplacement && !swallowed) return false;
      const ext = path.extname(task.filename).toLowerCase();
      // ASCII 骨架：乱码/吞字名里保留下来的英文/数字片段
      const skeleton = task.filename
        .replace(/\uFFFD+/g, '\u0001')
        .split('\u0001')
        .map((s) => s.trim())
        .filter((s) => s.length >= 2);
      const candidates = [];
      for (const name of fs.readdirSync(task.dir)) {
        if (name.includes('\uFFFD')) continue;
        if (ext && path.extname(name).toLowerCase() !== ext) continue;
        if (name.endsWith('.part') || name.endsWith('.ytdl')) continue;
        const full = path.join(task.dir, name);
        let stat;
        try {
          stat = fs.statSync(full);
        } catch (_) {
          continue;
        }
        if (!stat.isFile()) continue;
        // 大小要与任务总量接近（yt-dlp 估算总量有误差，放宽到 15%）
        if (task.total > 0) {
          const diff = Math.abs(stat.size - task.total) / task.total;
          if (diff > 0.15) continue;
        }
        // ASCII 骨架片段要能在真名里找到（至少命中一段；无骨架则只靠大小+扩展名）
        if (skeleton.length && !skeleton.some((s) => name.includes(s))) continue;
        candidates.push(name);
      }
      if (candidates.length === 1) {
        this.log(`修复乱码任务名：${task.filename} -> ${candidates[0]}`);
        task.filename = candidates[0];
        return true;
      }
    } catch (err) {
      this.log(`修复乱码任务名失败：${err.message}`);
    }
    return false;
  }

  /* ---------- 重启恢复 ---------- */

  /*
   * 从 tasks.json 恢复。规则：
   *  - done/error/paused 原样保留
   *  - downloading/waiting/merging 视为被中断，自动续传
   *  - aria2 任务若 .part 已完整且控制文件已消失（崩溃在改名前），
   *    直接改名标记 done，不重复下载
   */
  restore() {
    const data = readJsonSafe(this.file, { tasks: [] });
    const saved = Array.isArray(data.tasks) ? data.tasks : [];
    for (const raw of saved) {
      const task = Object.assign({ headers: {}, gid: '', retryIndex: 0 }, raw);
      task.gid = '';
      task.speed = 0;
      delete task._handle;
      delete task._retryTimer;
      this.tasks.set(task.id, task);
    }
    for (const task of this.tasks.values()) {
      // v0.1.0 遗留的乱码任务名，恢复时按落盘文件找回真名
      this._repairGarbledFilename(task);
      if (task.engine === 'aria2' && task.partName && task.status !== 'done') {
        const partPath = path.join(task.dir, task.partName);
        const controlPath = partPath + '.aria2';
        if (
          fs.existsSync(partPath) &&
          !fs.existsSync(controlPath) &&
          task.total > 0 &&
          fs.statSync(partPath).size >= task.total
        ) {
          this._completeAria2(task);
          continue;
        }
      }
      if (['downloading', 'waiting', 'merging'].includes(task.status)) {
        task.status = 'waiting';
        task.note = t('resumeAfterRestart');
        this._start(task).catch((err) =>
          task.engine === 'aria2'
            ? this._aria2Failed(task, err.message)
            : this._fail(task, err)
        );
      }
    }
    this._ensurePolling();
    this._changed(null);
    return this.tasks.size;
  }

  shutdown() {
    if (this._pollTimer) clearInterval(this._pollTimer);
    for (const task of this.tasks.values()) {
      if (task._retryTimer) clearTimeout(task._retryTimer);
      if (task._handle) task._handle.kill();
      // 下载中任务落盘为 downloading，下次启动自动续传
    }
    this.saveNow();
  }
}

module.exports = { TaskManager };
