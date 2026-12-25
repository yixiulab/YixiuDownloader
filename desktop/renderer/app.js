'use strict';
/*
 * 易修下载器 - 渲染进程（原创代码，原生 JS 无框架）
 * 通过 preload 暴露的 window.yd 与主进程通信。
 */

const $ = (id) => document.getElementById(id);

/* 界面语言：文案表由主进程经 settings:get 下发（lib/i18n.js 单一来源）。
   拿到文案表前 t() 回落 key 本身；初始化先 loadSettings 再渲染任务。 */
let dict = {};
let currentLocale = 'zh';
function t(key, params) {
  let text = dict[key] || key;
  if (params) {
    text = text.replace(/\{(\w+)\}/g, (m, k) =>
      params[k] == null ? m : String(params[k])
    );
  }
  return text;
}

/* 把文案表应用到静态界面（data-i18n / data-i18n-placeholder） */
function applyI18n() {
  document.documentElement.lang =
    currentLocale === 'zh' ? 'zh-CN' : currentLocale;
  document.title = t('appName');
  for (const el of document.querySelectorAll('[data-i18n]')) {
    el.textContent = t(el.dataset.i18n);
  }
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  }
  // 动态文案随语言刷新：更新状态行、更新按钮、任务列表、内核列表
  $('update-status').textContent = t(updateStatusKey, updateStatusParams);
  $('btn-update-apply').textContent = t(applyBtnKey);
  $('btn-apply-update').textContent = t(applyBtnKey);
  if (updateInfo && !$('update-banner').hidden) showUpdate(updateInfo);
  renderTasks(currentTasks);
  refreshKernels();
}

const KERNEL_LABELS = {
  aria2: 'aria2',
  'yt-dlp': 'yt-dlp',
  ffmpeg: 'ffmpeg'
};

let currentTasks = [];
let pendingDeleteId = null;
let updateInfo = null;
let updateStatusKey = 'updateStatusDefault';
let updateStatusParams = null;
let applyBtnKey = 'updateNow';

function setUpdateStatus(key, params) {
  updateStatusKey = key;
  updateStatusParams = params || null;
  $('update-status').textContent = t(key, params);
}

/* ---------- 格式化 ---------- */

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(v) / Math.log(1024)));
  const value = v / Math.pow(1024, i);
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[i]}`;
}

function formatSpeed(n) {
  return n > 0 ? `${formatBytes(n)}/s` : '—';
}

function formatEta(sec) {
  if (sec == null || !Number.isFinite(sec)) return '—';
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return t('etaSeconds', { s });
  if (s < 3600) return t('etaMinutes', { m: Math.floor(s / 60), s: s % 60 });
  return t('etaHours', { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60) });
}

function escapeHtml(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ---------- 提示条 ---------- */

let noticeTimer = null;
function showNotice(text, level) {
  const banner = $('notice-banner');
  banner.textContent = text;
  banner.className = 'banner' + (level === 'error' ? ' banner-error' : '');
  banner.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    banner.hidden = true;
  }, 8000);
}

/* ---------- 任务列表 ---------- */

function taskPercent(task) {
  if (task.status === 'done') return 100;
  if (!task.total) return 0;
  return Math.min(100, Math.floor((task.downloaded / task.total) * 100));
}

function renderTasks(tasks) {
  currentTasks = tasks;
  const list = $('task-list');
  $('task-empty').style.display = tasks.length ? 'none' : '';
  const active = tasks.filter((t) =>
    ['downloading', 'waiting', 'merging'].includes(t.status)
  ).length;
  const done = tasks.filter((t) => t.status === 'done').length;
  $('task-summary').textContent = tasks.length
    ? t('taskSummary', { total: tasks.length, active, done })
    : '';

  list.innerHTML = tasks
    .map((task) => {
      const percent = taskPercent(task);
      const sizeText = task.total
        ? `${formatBytes(task.downloaded)} / ${formatBytes(task.total)}（${percent}%）`
        : task.downloaded
          ? t('downloadedOnly', { size: formatBytes(task.downloaded) })
          : t('sizeUnknown');
      const engineText =
        task.engine === 'aria2'
          ? t('engineAria', { connections: task.connections })
          : t('engineVideo', {
              quality:
                task.quality === 'audio'
                  ? t('qualityAudioShort')
                  : task.quality === 'best'
                    ? t('qualityBestShort')
                    : task.quality + 'p'
            });
      const canPause = ['downloading', 'waiting', 'merging'].includes(task.status);
      const canResume = ['paused', 'error'].includes(task.status);
      return `
      <div class="task-item" data-id="${escapeHtml(task.id)}">
        <div class="task-main">
          <div class="task-info">
            <div class="task-name" title="${escapeHtml(task.filename)}">${escapeHtml(task.filename)}</div>
            <div class="task-meta">
              <span>${sizeText}</span>
              <span>${t('speed', { speed: formatSpeed(task.speed) })}</span>
              <span>${t('remaining', { eta: formatEta(task.eta) })}</span>
              <span>${engineText}</span>
            </div>
            ${task.error ? `<div class="task-error">${escapeHtml(task.error)}</div>` : ''}
            ${task.note ? `<div class="task-note">${escapeHtml(task.note)}</div>` : ''}
          </div>
          <span class="status-badge status-${escapeHtml(task.status)}">${escapeHtml(t('status_' + task.status) === 'status_' + task.status ? task.status : t('status_' + task.status))}</span>
          <div class="task-actions">
            ${canPause ? `<button class="btn btn-small" data-action="pause">${t('pause')}</button>` : ''}
            ${canResume ? `<button class="btn btn-small" data-action="resume">${t('resume')}</button>` : ''}
            <button class="btn btn-small" data-action="folder">${t('openFolder')}</button>
            <button class="btn btn-small" data-action="delete">${t('delete')}</button>
          </div>
        </div>
        <div class="progress-track">
          <div class="progress-bar ${task.status === 'done' ? 'done' : ''} ${task.status === 'error' ? 'error' : ''}" style="width:${percent}%"></div>
        </div>
      </div>`;
    })
    .join('');
}

async function refreshTasks() {
  try {
    renderTasks(await window.yd.listTasks());
  } catch (err) {
    showNotice(t('readTasksFailed', { error: err.message }), 'error');
  }
}

$('task-list').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const item = event.target.closest('.task-item');
  const id = item && item.dataset.id;
  if (!id) return;
  const action = button.dataset.action;
  try {
    if (action === 'pause') await window.yd.pauseTask(id);
    else if (action === 'resume') await window.yd.resumeTask(id);
    else if (action === 'folder') await window.yd.openFolder(id);
    else if (action === 'delete') {
      const task = currentTasks.find((t) => t.id === id);
      pendingDeleteId = id;
      $('delete-modal-text').textContent = task
        ? t('deleteConfirm', { filename: task.filename })
        : t('deleteConfirmGeneric');
      $('delete-modal').hidden = false;
      return;
    }
    await refreshTasks();
  } catch (err) {
    showNotice(t('actionFailed', { error: err.message }), 'error');
  }
});

/* 删除确认弹窗 */
function closeDeleteModal() {
  $('delete-modal').hidden = true;
  pendingDeleteId = null;
}
$('btn-delete-cancel').addEventListener('click', closeDeleteModal);
$('btn-delete-task-only').addEventListener('click', async () => {
  if (pendingDeleteId) await window.yd.deleteTask(pendingDeleteId, false);
  closeDeleteModal();
  refreshTasks();
});
$('btn-delete-with-file').addEventListener('click', async () => {
  if (pendingDeleteId) await window.yd.deleteTask(pendingDeleteId, true);
  closeDeleteModal();
  refreshTasks();
});

/* ---------- 新建任务 ---------- */

async function createTask() {
  const url = $('input-url').value.trim();
  if (!url) {
    showNotice(t('pasteLinkFirst'), 'error');
    $('input-url').focus();
    return;
  }
  const button = $('btn-create');
  button.disabled = true;
  try {
    await window.yd.createTask({
      url,
      type: $('select-type').value,
      quality: $('select-quality').value
    });
    $('input-url').value = '';
    showNotice(t('taskCreated'));
    await refreshTasks();
  } catch (err) {
    showNotice(t('createFailed', { error: err.message }), 'error');
  } finally {
    button.disabled = false;
  }
}
$('btn-create').addEventListener('click', createTask);
$('input-url').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') createTask();
});

/* ---------- 设置 ---------- */

async function loadSettings() {
  const settings = await window.yd.getSettings();
  if (settings.dict) dict = settings.dict;
  if (settings.locale) currentLocale = settings.locale;
  $('version-label').textContent = `v${settings.version}`;
  $('setting-dir').value = settings.downloadDir;
  $('setting-connections').value = String(settings.connections);
  $('setting-tray').checked = settings.closeToTray;
  $('setting-language').value = settings.language || 'auto';
  $('api-address').textContent = t('apiAddress', { port: settings.apiPort });
  $('setting-token').value = await window.yd.getToken();
  applyI18n();
}

$('setting-language').addEventListener('change', async (event) => {
  await window.yd.setSettings({ language: event.target.value });
  await loadSettings();
});

$('btn-settings').addEventListener('click', async () => {
  const panel = $('settings-panel');
  panel.hidden = !panel.hidden;
  if (!panel.hidden) {
    await loadSettings();
    await refreshKernels();
    panel.scrollIntoView({ behavior: 'smooth' });
  }
});

$('btn-choose-dir').addEventListener('click', async () => {
  const dir = await window.yd.chooseDir();
  if (dir) {
    $('setting-dir').value = dir;
    showNotice(t('dirUpdated'));
  }
});

$('setting-connections').addEventListener('change', async (event) => {
  await window.yd.setSettings({ connections: Number(event.target.value) });
  showNotice(t('connectionsUpdated'));
});

$('setting-tray').addEventListener('change', async (event) => {
  await window.yd.setSettings({ closeToTray: event.target.checked });
});

$('btn-copy-token').addEventListener('click', async () => {
  const token = $('setting-token').value;
  try {
    await navigator.clipboard.writeText(token);
    showNotice(t('tokenCopied'));
  } catch (_) {
    $('setting-token').select();
    document.execCommand('copy');
    showNotice(t('tokenCopied'));
  }
});

/* ---------- 内核 ---------- */

async function refreshKernels() {
  try {
    const status = await window.yd.kernelStatus();
    $('kernel-list').innerHTML = Object.values(status)
      .map((k) => {
        const text = k.installing
          ? t('kernelDownloading')
          : k.installed
            ? `${t('kernelReady')}${k.version ? ' · ' + escapeHtml(k.version) : ''}`
            : t('kernelNotDownloaded');
        return `<li><span class="kernel-name">${KERNEL_LABELS[k.name] || k.name}</span><span class="kernel-state ${k.installed ? 'ok' : ''}">${text}</span></li>`;
      })
      .join('');
  } catch (err) {
    showNotice(t('kernelReadFailed', { error: err.message }), 'error');
  }
}

$('btn-kernels-ensure').addEventListener('click', async (event) => {
  const button = event.target;
  button.disabled = true;
  try {
    const results = await window.yd.ensureKernels();
    const failed = Object.entries(results).filter(([, r]) => !r.ok);
    if (failed.length) {
      showNotice(
        t('kernelDownloadFailed', {
          detail: failed.map(([n, r]) => `${n} (${r.error})`).join('; ')
        }),
        'error'
      );
    } else {
      showNotice(t('kernelsReady'));
    }
  } catch (err) {
    showNotice(t('kernelFailed', { error: err.message }), 'error');
  } finally {
    button.disabled = false;
    refreshKernels();
  }
});

$('btn-ytdlp-update').addEventListener('click', async (event) => {
  const button = event.target;
  button.disabled = true;
  try {
    const check = await window.yd.checkYtDlpUpdate();
    if (!check.hasUpdate && check.current) {
      showNotice(t('ytdlpLatest', { version: check.current }));
      return;
    }
    showNotice(
      check.current
        ? t('ytdlpFound', { version: check.latest })
        : t('ytdlpDownloading')
    );
    const result = await window.yd.updateYtDlp();
    showNotice(t('ytdlpUpdated', { version: result.after || check.latest }));
  } catch (err) {
    showNotice(t('ytdlpUpdateFailed', { error: err.message }), 'error');
  } finally {
    button.disabled = false;
    refreshKernels();
  }
});

window.yd.onKernelProgress((progress) => {
  const wrap = $('kernel-progress');
  if (progress.phase === 'done' && progress.name === 'all') {
    wrap.hidden = true;
    refreshKernels();
    return;
  }
  if (progress.phase === 'done') {
    refreshKernels();
    return;
  }
  const phaseText =
    t('phase_' + progress.phase) === 'phase_' + progress.phase
      ? progress.phase
      : t('phase_' + progress.phase);
  wrap.hidden = false;
  $('kernel-progress-bar').style.width = `${progress.percent || 0}%`;
  const sizeText = progress.total
    ? ` ${formatBytes(progress.received)} / ${formatBytes(progress.total)}`
    : '';
  $('kernel-progress-text').textContent =
    `${KERNEL_LABELS[progress.name] || progress.name} ${phaseText}${sizeText}`;
});

/* ---------- 更新 ---------- */

/* 更新错误兜底：主进程已按界面语言翻译，这里再挡一层原始技术报错 */
function friendlyUpdateMessage(err) {
  const raw = String((err && err.message) || err || '')
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim();
  if (raw && !/ENOTEMPTY|EPERM|EBUSY|EACCES|ENOENT/i.test(raw)) {
    return raw;
  }
  return t('updateFailedGeneric');
}

function showUpdate(info) {
  updateInfo = info;
  applyBtnKey = 'updateNow';
  $('btn-update-apply').textContent = t('updateNow');
  $('btn-apply-update').textContent = t('updateNow');
  const notes = info.notes
    ? t('updateNotes', {
        notes: info.notes.split('\n').filter(Boolean).slice(0, 3).join(' ')
      })
    : '';
  $('update-text').textContent = t('updateAvailable', {
    latest: info.latest,
    current: info.current,
    notes
  });
  $('update-banner').hidden = false;
  setUpdateStatus('updateAvailableStatus', { latest: info.latest });
  $('btn-apply-update').hidden = false;
}

/* 一键更新：主进程下载校验解压后自动替换重启，这里只显示进度 */
async function applyUpdate() {
  const buttons = [$('btn-update-apply'), $('btn-apply-update'), $('btn-check-update')];
  buttons.forEach((b) => { b.disabled = true; });
  $('update-banner').hidden = false;
  $('update-text').textContent = t('updatePreparing');
  try {
    const result = await window.yd.applyUpdate();
    if (result && result.updated) {
      $('update-text').textContent = t('updateReadyRestart', {
        version: result.version
      });
      setUpdateStatus('restartingToNew');
    } else {
      showNotice((result && result.message) || t('alreadyLatest'));
      buttons.forEach((b) => { b.disabled = false; });
    }
  } catch (err) {
    // 只显示一条中文横幅，不再重复弹提示；按钮变「重试更新」
    const message = friendlyUpdateMessage(err);
    $('update-banner').hidden = false;
    $('update-text').textContent = message;
    setUpdateStatus('updateFailedStatus');
    applyBtnKey = 'retryUpdate';
    $('btn-update-apply').textContent = t('retryUpdate');
    $('btn-apply-update').textContent = t('retryUpdate');
    buttons.forEach((b) => { b.disabled = false; });
  }
}

$('btn-update-apply').addEventListener('click', applyUpdate);
$('btn-apply-update').addEventListener('click', applyUpdate);
$('btn-update-open').addEventListener('click', () => {
  if (updateInfo) window.yd.openDownloadPage(updateInfo.url);
});
$('btn-update-dismiss').addEventListener('click', () => {
  $('update-banner').hidden = true;
});

window.yd.onUpdateProgress((progress) => {
  const phaseText =
    progress.phase === 'downloading'
      ? progress.total
        ? t('updateDownloadingSize', {
            percent: progress.percent || 0,
            received: formatBytes(progress.received),
            total: formatBytes(progress.total)
          })
        : t('updateDownloading', { percent: progress.percent || 0 })
      : progress.phase === 'verifying'
        ? t('updateVerifying')
        : progress.phase === 'extracting'
          ? t('updateExtracting')
          : progress.phase === 'restarting'
            ? t('updateRestarting')
            : t('updateWorking');
  $('update-banner').hidden = false;
  $('update-text').textContent = phaseText;
  $('update-status').textContent = phaseText;
});
$('btn-check-update').addEventListener('click', async (event) => {
  const button = event.target;
  button.disabled = true;
  try {
    const info = await window.yd.checkUpdate();
    if (!info.ok) {
      showNotice(friendlyUpdateMessage(new Error(info.error)), 'error');
    } else if (info.hasUpdate) {
      showUpdate(info);
    } else {
      setUpdateStatus('latestVersionStatus', { version: info.current });
      showNotice(t('alreadyLatest'));
    }
  } finally {
    button.disabled = false;
  }
});

window.yd.onUpdateAvailable(showUpdate);
window.yd.onNotice((notice) => showNotice(notice.text, notice.level));
window.yd.onTasksChanged(renderTasks);

/* ---------- 初始化 ---------- */

loadSettings().catch(() => {});
refreshTasks();
refreshKernels();
/* 兜底轮询：即使推送漏了，界面每 2 秒自愈一次 */
setInterval(refreshTasks, 2000);
