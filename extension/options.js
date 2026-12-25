// 易修下载器插件设置页：自动保存（原创实现）
import { loadSettings, mergeSettings, saveSettings } from './lib/common.js';
import { applyI18n, resolveLanguage, translator } from './lib/i18n.js';

const $ = (id) => document.getElementById(id);
let settings;
let t = translator('zh');

function applyLanguage() {
  t = applyI18n(resolveLanguage(settings.language));
  document.title = t('optionsTitle');
}

function flashSaved() {
  const el = $('saved');
  el.hidden = false;
  clearTimeout(flashSaved.timer);
  flashSaved.timer = setTimeout(() => { el.hidden = true; }, 1500);
}

async function persist() {
  settings = mergeSettings(settings);
  await saveSettings(settings);
  flashSaved();
}

function render() {
  $('takeover').checked = !!settings.takeover;
  for (const box of document.querySelectorAll('#takeover-types input')) {
    box.checked = !!settings.takeoverTypes[box.value];
  }
  $('takeover-min-mb').value = settings.takeoverMinMB;
  $('blacklist').value = settings.blacklist.join('\n');
  $('send-cookie').checked = !!settings.sendCookie;
  $('port').value = settings.port;
  $('language').value = settings.language || 'auto';
}

async function init() {
  settings = await loadSettings();
  // 设置里记着开启、但权限已被撤销时，以权限为准纠正显示
  if (settings.sendCookie) {
    const granted = await chrome.permissions.contains({ permissions: ['cookies'] }).catch(() => false);
    if (!granted) settings.sendCookie = false;
  }
  applyLanguage();
  render();

  $('language').addEventListener('change', (e) => {
    settings.language = e.target.value;
    applyLanguage();
    persist();
  });

  $('takeover').addEventListener('change', (e) => {
    settings.takeover = e.target.checked;
    persist();
  });

  for (const box of document.querySelectorAll('#takeover-types input')) {
    box.addEventListener('change', () => {
      settings.takeoverTypes[box.value] = box.checked;
      persist();
    });
  }

  $('takeover-min-mb').addEventListener('change', (e) => {
    const v = Number(e.target.value);
    settings.takeoverMinMB = Number.isFinite(v) && v >= 0 ? v : 0;
    e.target.value = settings.takeoverMinMB;
    persist();
  });

  $('blacklist').addEventListener('change', (e) => {
    settings.blacklist = e.target.value.split('\n').map((s) => s.trim()).filter(Boolean);
    persist();
  });

  $('send-cookie').addEventListener('change', async (e) => {
    if (e.target.checked) {
      // 可选权限：用户开启时才向浏览器申请，拒绝则保持关闭
      const granted = await chrome.permissions.request({ permissions: ['cookies'] }).catch(() => false);
      if (!granted) {
        e.target.checked = false;
        settings.sendCookie = false;
        return;
      }
      settings.sendCookie = true;
    } else {
      settings.sendCookie = false;
      await chrome.permissions.remove({ permissions: ['cookies'] }).catch(() => {});
    }
    persist();
  });

  $('port').addEventListener('change', (e) => {
    const v = Number(e.target.value);
    settings.port = Number.isInteger(v) && v >= 1 && v <= 65535 ? v : 37652;
    e.target.value = settings.port;
    persist();
  });

  $('test-connection').addEventListener('click', async () => {
    const result = $('connection-result');
    result.className = 'hint';
    result.textContent = t('checking');
    await persist(); // 先保存端口再测，后台按新端口请求
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'yd:health' });
      if (resp && resp.ok) {
        result.className = 'hint ok';
        result.textContent = resp.version ? t('connectedVersion', { version: resp.version }) : t('connected');
      } else {
        result.className = 'hint bad';
        result.textContent = t('notConnected');
      }
    } catch {
      result.className = 'hint bad';
      result.textContent = t('notConnected');
    }
  });
}

init();
