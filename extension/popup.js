// 易修下载器插件 popup：资源清单、连接状态、接管开关（原创实现）
import { formatSize } from './lib/sniff.js';
import { loadSettings, mergeSettings, saveSettings } from './lib/common.js';
import { applyI18n, resolveLanguage, translator } from './lib/i18n.js';

const $ = (id) => document.getElementById(id);
let resources = [];
let t = translator('zh');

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
  $('status-text').textContent = t('statusChecking');
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'yd:health' });
    if (resp && resp.ok) {
      $('status-dot').className = 'dot ok';
      $('status-text').textContent = resp.version ? t('statusConnectedVersion', { version: resp.version }) : t('statusConnected');
    } else {
      $('status-dot').className = 'dot bad';
      $('status-text').textContent = t('statusDisconnected');
    }
  } catch {
    $('status-dot').className = 'dot bad';
    $('status-text').textContent = t('statusDisconnected');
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
  $('download-selected').textContent = n ? t('downloadSelectedCount', { n }) : t('downloadSelected');
  $('download-all').disabled = resources.length === 0;
  const all = $('select-all');
  all.checked = resources.length > 0 && n === resources.length;
  all.indeterminate = n > 0 && n < resources.length;
}

function render() {
  const list = $('resource-list');
  list.textContent = '';
  $('empty').hidden = resources.length > 0;
  $('count-text').textContent = resources.length ? t('pageResourcesCount', { n: resources.length }) : t('pageResources');

  for (const res of resources) {
    const li = document.createElement('li');

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = res.id;
    checkbox.checked = true;
    checkbox.addEventListener('change', updateButtons);

    const badge = document.createElement('span');
    badge.className = `badge ${res.category}`;
    badge.textContent = t('cat_' + res.category) === 'cat_' + res.category ? t('cat_file') : t('cat_' + res.category);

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
    size.textContent = res.category === 'video-platform' ? t('wholePage') : formatSize(res.size, t('unknownSize'));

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
        ? t('sentTasks', { n: resp.sent })
        : t('sentPartial', { sent: resp.sent, total: resp.total, error: resp.error || '' }),
      resp.sent !== resp.total);
    } else {
      showToast((resp && resp.error) || t('sendFailedNoDesktop'), true);
    }
  } catch {
    showToast(t('sendFailedNoDesktop'), true);
  } finally {
    updateButtons();
    refreshHealth();
  }
}

async function init() {
  const settings = await loadSettings();
  t = applyI18n(resolveLanguage(settings.language));
  document.title = t('appName');
  $('takeover-toggle').checked = !!settings.takeover;

  $('takeover-toggle').addEventListener('change', async (event) => {
    const current = await loadSettings();
    await saveSettings(mergeSettings({ ...current, takeover: event.target.checked }));
    showToast(event.target.checked ? t('takeoverOn') : t('takeoverOff'));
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
