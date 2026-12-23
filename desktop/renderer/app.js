'use strict';
/*
 * 易修下载器 - 渲染进程（原创代码，原生 JS 无框架）
 * 通过 preload 暴露的 window.yd 与主进程通信。
 */

const $ = (id) => document.getElementById(id);

const STATUS_TEXT = {
  waiting: '等待中',
  downloading: '下载中',
  paused: '已暂停',
  merging: '合并中',
  done: '已完成',
  error: '失败'
};

const KERNEL_LABELS = {
  aria2: 'aria2',
  'yt-dlp': 'yt-dlp',
  ffmpeg: 'ffmpeg'
};

let currentTasks = [];
let pendingDeleteId = null;
let updateInfo = null;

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
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
  return `${Math.floor(s / 3600)} 小时 ${Math.floor((s % 3600) / 60)} 分`;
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
    ? `共 ${tasks.length} 个 · 进行中 ${active} · 已完成 ${done}`
    : '';

  list.innerHTML = tasks
    .map((task) => {
      const percent = taskPercent(task);
      const sizeText = task.total
        ? `${formatBytes(task.downloaded)} / ${formatBytes(task.total)}（${percent}%）`
        : task.downloaded
          ? `已下载 ${formatBytes(task.downloaded)}`
          : '大小未知';
      const engineText =
        task.engine === 'aria2'
          ? `多连接引擎 · ${task.connections} 连接`
          : `视频引擎 · ${task.quality === 'audio' ? '仅音频' : task.quality === 'best' ? '最佳画质' : task.quality + 'p'}`;
      const canPause = ['downloading', 'waiting', 'merging'].includes(task.status);
      const canResume = ['paused', 'error'].includes(task.status);
      return `
      <div class="task-item" data-id="${escapeHtml(task.id)}">
        <div class="task-main">
          <div class="task-info">
            <div class="task-name" title="${escapeHtml(task.filename)}">${escapeHtml(task.filename)}</div>
            <div class="task-meta">
              <span>${sizeText}</span>
              <span>速度 ${formatSpeed(task.speed)}</span>
              <span>剩余 ${formatEta(task.eta)}</span>
              <span>${engineText}</span>
            </div>
            ${task.error ? `<div class="task-error">${escapeHtml(task.error)}</div>` : ''}
            ${task.note ? `<div class="task-note">${escapeHtml(task.note)}</div>` : ''}
          </div>
          <span class="status-badge status-${escapeHtml(task.status)}">${STATUS_TEXT[task.status] || task.status}</span>
          <div class="task-actions">
            ${canPause ? `<button class="btn btn-small" data-action="pause">暂停</button>` : ''}
            ${canResume ? `<button class="btn btn-small" data-action="resume">继续</button>` : ''}
            <button class="btn btn-small" data-action="folder">打开文件夹</button>
            <button class="btn btn-small" data-action="delete">删除</button>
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
    showNotice(`读取任务失败：${err.message}`, 'error');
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
        ? `要删除任务「${task.filename}」吗？只删任务会保留已下载的文件。`
        : '要删除这个任务吗？';
      $('delete-modal').hidden = false;
      return;
    }
    await refreshTasks();
  } catch (err) {
    showNotice(`操作失败：${err.message}`, 'error');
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
    showNotice('请先粘贴下载链接', 'error');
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
    showNotice('任务已创建，开始下载');
    await refreshTasks();
  } catch (err) {
    showNotice(`创建任务失败：${err.message}`, 'error');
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
  $('version-label').textContent = `v${settings.version}`;
  $('setting-dir').value = settings.downloadDir;
  $('setting-connections').value = String(settings.connections);
  $('setting-tray').checked = settings.closeToTray;
  $('api-address').textContent = `http://127.0.0.1:${settings.apiPort}（插件推送与管理接口）`;
  $('setting-token').value = await window.yd.getToken();
}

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
    showNotice('下载目录已更新，新任务将保存到这里');
  }
});

$('setting-connections').addEventListener('change', async (event) => {
  await window.yd.setSettings({ connections: Number(event.target.value) });
  showNotice('默认连接数已更新');
});

$('setting-tray').addEventListener('change', async (event) => {
  await window.yd.setSettings({ closeToTray: event.target.checked });
});

$('btn-copy-token').addEventListener('click', async () => {
  const token = $('setting-token').value;
  try {
    await navigator.clipboard.writeText(token);
    showNotice('API 令牌已复制');
  } catch (_) {
    $('setting-token').select();
    document.execCommand('copy');
    showNotice('API 令牌已复制');
  }
});

/* ---------- 内核 ---------- */

async function refreshKernels() {
  try {
    const status = await window.yd.kernelStatus();
    $('kernel-list').innerHTML = Object.values(status)
      .map((k) => {
        const text = k.installing
          ? '下载中…'
          : k.installed
            ? `已就绪${k.version ? ' · ' + escapeHtml(k.version) : ''}`
            : '未下载（首次使用时自动下载）';
        return `<li><span class="kernel-name">${KERNEL_LABELS[k.name] || k.name}</span><span class="kernel-state ${k.installed ? 'ok' : ''}">${text}</span></li>`;
      })
      .join('');
  } catch (err) {
    showNotice(`读取内核状态失败：${err.message}`, 'error');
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
        `内核下载失败：${failed.map(([n, r]) => `${n}（${r.error}）`).join('；')}`,
        'error'
      );
    } else {
      showNotice('全部内核已就绪');
    }
  } catch (err) {
    showNotice(`内核处理失败：${err.message}`, 'error');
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
      showNotice(`yt-dlp 已是最新版（${check.current}）`);
      return;
    }
    showNotice(
      check.current
        ? `发现 yt-dlp 新版 ${check.latest}，正在下载更新…`
        : '正在下载 yt-dlp…'
    );
    const result = await window.yd.updateYtDlp();
    showNotice(`yt-dlp 已更新到 ${result.after || check.latest}`);
  } catch (err) {
    showNotice(`yt-dlp 更新失败：${err.message}`, 'error');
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
  const phaseText = {
    starting: '准备下载',
    downloading: '下载中',
    verifying: '校验中',
    extracting: '解压中',
    tampered: '文件被改动，重新下载'
  }[progress.phase] || progress.phase;
  wrap.hidden = false;
  $('kernel-progress-bar').style.width = `${progress.percent || 0}%`;
  const sizeText = progress.total
    ? ` ${formatBytes(progress.received)} / ${formatBytes(progress.total)}`
    : '';
  $('kernel-progress-text').textContent =
    `${KERNEL_LABELS[progress.name] || progress.name} ${phaseText}${sizeText}`;
});

/* ---------- 更新 ---------- */

/* 更新错误中文化兜底：主进程已翻译，这里再挡一层原始英文报错 */
function friendlyUpdateMessage(err) {
  const raw = String((err && err.message) || err || '')
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim();
  if (/[\u4e00-\u9fff]/.test(raw) && !/ENOTEMPTY|EPERM|EBUSY|EACCES/i.test(raw)) {
    return raw;
  }
  return '更新失败：已保留旧版，可点「重试更新」，或打开下载页手动下载';
}

function showUpdate(info) {
  updateInfo = info;
  $('btn-update-apply').textContent = '立即更新';
  $('btn-apply-update').textContent = '立即更新';
  const notes = info.notes ? `更新说明：${info.notes.split('\n').filter(Boolean).slice(0, 3).join(' ')}` : '';
  $('update-text').textContent =
    `发现新版本 v${info.latest}（当前 v${info.current}），点「立即更新」自动下载替换并重启，任务和设置不受影响。${notes}`;
  $('update-banner').hidden = false;
  $('update-status').textContent = `有新版本 v${info.latest}，可一键更新`;
  $('btn-apply-update').hidden = false;
}

/* 一键更新：主进程下载校验解压后自动替换重启，这里只显示进度 */
async function applyUpdate() {
  const buttons = [$('btn-update-apply'), $('btn-apply-update'), $('btn-check-update')];
  buttons.forEach((b) => { b.disabled = true; });
  $('update-banner').hidden = false;
  $('update-text').textContent = '正在准备更新…';
  try {
    const result = await window.yd.applyUpdate();
    if (result && result.updated) {
      $('update-text').textContent = `新版 v${result.version} 已准备好，正在重启…`;
      $('update-status').textContent = '正在重启到新版…';
    } else {
      showNotice((result && result.message) || '已是最新版');
      buttons.forEach((b) => { b.disabled = false; });
    }
  } catch (err) {
    // 只显示一条中文横幅，不再重复弹提示；按钮变「重试更新」
    const message = friendlyUpdateMessage(err);
    $('update-banner').hidden = false;
    $('update-text').textContent = message;
    $('update-status').textContent = '更新失败，旧版可继续使用';
    $('btn-update-apply').textContent = '重试更新';
    $('btn-apply-update').textContent = '重试更新';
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
  const phaseText = {
    downloading: `正在下载新版 ${progress.percent || 0}%` +
      (progress.total ? `（${formatBytes(progress.received)} / ${formatBytes(progress.total)}）` : ''),
    verifying: '正在校验更新包…',
    extracting: '正在解压新版…',
    restarting: '新版已准备好，正在重启…'
  }[progress.phase] || '正在更新…';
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
      $('update-status').textContent = `已是最新版 v${info.current}`;
      showNotice('已是最新版');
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
