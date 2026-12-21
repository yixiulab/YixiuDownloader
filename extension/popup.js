// 易修下载器插件 popup：资源清单、连接状态、接管开关（原创实现）
import { CATEGORY_LABELS, formatSize } from './lib/sniff.js';
import { loadSettings, mergeSettings, saveSettings } from './lib/common.js';

const $ = (id) => document.getElementById(id);
let resources = [];

function showToast(text, isError = false) {
  const toast = $('toast');
  toast.textContent = text;
  toast.className = isError ? 'toast error' : 'toast';
  toast.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { toast.hidden = true; }, 3500);
}

async function refreshHealth() {
  $('status-dot').className = 'dot unknown';
  $('status-text').textContent = '检测桌面端…';
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'yd:health' });
    if (resp && resp.ok) {
      $('status-dot').className = 'dot ok';
      $('status-text').textContent = `桌面端已连接${resp.version ? ` v${resp.version}` : ''}`;
    } else {
      $('status-dot').className = 'dot bad';
      $('status-text').textContent = '桌面端未连接（点此重试）';
    }
  } catch {
    $('status-dot').className = 'dot bad';
    $('status-text').textContent = '桌面端未连接（点此重试）';
  }
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}

function selectedIds() {
  return [...document.querySelectorAll('#resource-list input[type="checkbox"]:checked')]
    .map((el) => el.value);
}

function updateButtons() {
  const n = selectedIds().length;
  $('download-selected').disabled = n === 0;
  $('download-selected').textContent = n ? `下载所选（${n}）` : '下载所选';
  $('download-all').disabled = resources.length === 0;
  const all = $('select-all');
  all.checked = resources.length > 0 && n === resources.length;
  all.indeterminate = n > 0 && n < resources.length;
}

function render() {
  const list = $('resource-list');
  list.textContent = '';
  $('empty').hidden = resources.length > 0;
  $('count-text').textContent = resources.length ? `本页资源（${resources.length}）` : '本页资源';

  for (const res of resources) {
    const li = document.createElement('li');

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = res.id;
    checkbox.checked = true;
    checkbox.addEventListener('change', updateButtons);

    const badge = document.createElement('span');
    badge.className = `badge ${res.category}`;
    badge.textContent = CATEGORY_LABELS[res.category] || '文件';

    const meta = document.createElement('span');
    meta.className = 'meta';
    const name = document.createElement('span');
    name.className = 'filename';
    name.textContent = res.filename || res.url;
    name.title = res.url;
    const sub = document.createElement('span');
    sub.className = 'sub';
    sub.textContent = hostOf(res.url);
    meta.append(name, sub);

    const size = document.createElement('span');
    size.className = 'size';
    size.textContent = res.category === 'video-platform' ? '整页解析' : formatSize(res.size);

    li.append(checkbox, badge, meta, size);
    list.appendChild(li);
  }
  updateButtons();
}

async function refreshResources() {
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'yd:getResources' });
    resources = (resp && resp.resources) || [];
  } catch {
    resources = [];
  }
  render();
}

async function send(msg) {
  $('download-selected').disabled = true;
  $('download-all').disabled = true;
  try {
    const resp = await chrome.runtime.sendMessage(msg);
    if (resp && resp.sent > 0) {
      showToast(resp.sent === resp.total
        ? `已发送 ${resp.sent} 个任务到桌面端`
        : `已发送 ${resp.sent}/${resp.total} 个，其余失败：${resp.error || ''}`,
      resp.sent !== resp.total);
    } else {
      showToast((resp && resp.error) || '发送失败：连接不上桌面端', true);
    }
  } catch {
    showToast('发送失败：连接不上桌面端', true);
  } finally {
    updateButtons();
    refreshHealth();
  }
}

async function init() {
  const settings = await loadSettings();
  $('takeover-toggle').checked = !!settings.takeover;

  $('takeover-toggle').addEventListener('change', async (event) => {
    const current = await loadSettings();
    await saveSettings(mergeSettings({ ...current, takeover: event.target.checked }));
    showToast(event.target.checked ? '已开启接管浏览器下载' : '已关闭接管浏览器下载');
  });

  $('select-all').addEventListener('change', (event) => {
    for (const el of document.querySelectorAll('#resource-list input[type="checkbox"]')) {
      el.checked = event.target.checked;
    }
    updateButtons();
  });
  $('refresh').addEventListener('click', refreshResources);
  $('status').addEventListener('click', refreshHealth);
  $('open-options').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('download-selected').addEventListener('click', () => send({ type: 'yd:sendResources', ids: selectedIds() }));
  $('download-all').addEventListener('click', () => send({ type: 'yd:sendResources', all: true }));

  await Promise.all([refreshResources(), refreshHealth()]);
}

init();
