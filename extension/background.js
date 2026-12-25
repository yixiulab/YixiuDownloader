// 易修下载器插件 - 后台服务（Manifest V3 service worker）
// 职责：资源嗅探、角标、右键菜单、接管浏览器下载、向桌面端发送任务。
// 桌面端契约见 ../docs/API-CONTRACT.md：POST http://127.0.0.1:<port>/api/capture，
// 请求头 X-YD-Client: extension。全部原创实现。

import {
  CAPTURE_KIND, classify, detectPlatformPage, filenameFrom, formatSize,
  headerValue, isAttachment, isBlacklisted, mimeBase, normalizeResourceKey,
  parseSize, parseUrl, shouldKeepResource, simpleHash,
} from './lib/sniff.js';
import { loadSettings, mergeSettings, saveSettings } from './lib/common.js';
import { resolveLanguage, translator } from './lib/i18n.js';

/* 当前界面语言的翻译函数，随 settings.language 变化 */
function t(key, params) {
  return translator(resolveLanguage(settings.language))(key, params);
}

const MAX_RESOURCES_PER_TAB = 200;

// tabId -> 资源数组；持久化到 storage.session，service worker 重启后可恢复
const tabResources = new Map();
// tabId -> 当前页面 URL（判断平台页、给资源补 pageUrl）
const tabPageUrl = new Map();
let settings = mergeSettings(null);
let persistTimer = null;

const ready = (async () => {
  settings = await loadSettings();
  try {
    const data = await chrome.storage.session.get('tabResources');
    const saved = data.tabResources || {};
    for (const [tabId, list] of Object.entries(saved)) {
      if (Array.isArray(list) && list.length) tabResources.set(Number(tabId), list);
    }
  } catch { /* session 存储不可用时退化为纯内存 */ }
  for (const tabId of tabResources.keys()) updateBadge(tabId);
  await ensureMenus();
})();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) {
    const oldLanguage = settings.language;
    settings = mergeSettings(changes.settings.newValue);
    syncTakeoverMenu();
    // 语言变了：右键菜单文案按新语言重建
    if (settings.language !== oldLanguage) ensureMenus();
  }
});

function persistResources() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const obj = {};
    for (const [tabId, list] of tabResources) obj[tabId] = list;
    chrome.storage.session.set({ tabResources: obj }).catch(() => {});
  }, 300);
}

function updateBadge(tabId) {
  const count = (tabResources.get(tabId) || []).length;
  chrome.action.setBadgeText({ tabId, text: count ? String(count) : '' }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#2563eb' }).catch(() => {});
}

function setTabResources(tabId, list) {
  if (list.length) tabResources.set(tabId, list.slice(0, MAX_RESOURCES_PER_TAB));
  else tabResources.delete(tabId);
  updateBadge(tabId);
  persistResources();
}

function addResource(tabId, resource) {
  const list = tabResources.get(tabId) || [];
  const key = normalizeResourceKey(resource.url);
  const existing = list.findIndex((r) => normalizeResourceKey(r.url) === key);
  if (existing >= 0) {
    // 同一资源重复出现（如视频分段请求）：合并补全大小/文件名，不重复计数
    const old = list[existing];
    list[existing] = {
      ...old,
      size: resource.size || old.size,
      mime: resource.mime || old.mime,
      filename: old.filename && old.filename.includes('.') ? old.filename : resource.filename,
    };
  } else {
    list.push(resource);
  }
  setTabResources(tabId, list);
}

// ---------- 平台页资源 ----------

function platformResource(tabId, pageUrl, title) {
  const hit = detectPlatformPage(pageUrl);
  if (!hit) return null;
  return {
    id: `platform-${tabId}-${simpleHash(pageUrl)}`,
    url: pageUrl,
    category: 'video-platform',
    kind: 'video-platform',
    platform: hit.platform,
    mime: '',
    size: 0,
    filename: filenameFrom({ url: pageUrl, title, category: 'video-platform' }),
    referer: pageUrl,
    pageUrl,
    title: title || '',
    ts: Date.now(),
  };
}

/** 页面导航后调用：清理旧资源；平台页只留一条整页资源 */
async function handleNavigation(tabId, url, title = '') {
  await ready;
  tabPageUrl.set(tabId, url);
  const res = platformResource(tabId, url, title);
  setTabResources(tabId, res ? [res] : []);
}

chrome.webNavigation.onCommitted.addListener((details) => {
  if (details.frameId !== 0) return;
  handleNavigation(details.tabId, details.url);
});

// 单页应用内跳转（站内点开下一个视频等）
chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
  if (details.frameId !== 0) return;
  if (tabPageUrl.get(details.tabId) === details.url) return;
  handleNavigation(details.tabId, details.url);
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.url && tabPageUrl.get(tabId) !== changeInfo.url) {
    handleNavigation(tabId, changeInfo.url, tab.title || '');
    return;
  }
  // 标题后到时补全平台页资源的文件名
  if (changeInfo.title) {
    const list = tabResources.get(tabId) || [];
    const res = list.find((r) => r.category === 'video-platform');
    if (res && !res.title) {
      res.title = changeInfo.title;
      res.filename = filenameFrom({ url: res.url, title: changeInfo.title, category: 'video-platform' });
      setTabResources(tabId, list);
    }
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabResources.delete(tabId);
  tabPageUrl.delete(tabId);
  persistResources();
});

// ---------- 资源嗅探 ----------

chrome.webRequest.onHeadersReceived.addListener(
  (details) => { sniff(details).catch(() => {}); },
  { urls: ['<all_urls>'] },
  ['responseHeaders'],
);

async function sniff(details) {
  if (details.tabId < 0) return;
  if (details.statusCode !== 200 && details.statusCode !== 206) return;
  if (!parseUrl(details.url)) return;
  await ready;

  const disposition = headerValue(details.responseHeaders, 'content-disposition');
  const mime = mimeBase(headerValue(details.responseHeaders, 'content-type'));
  const size = parseSize(details.responseHeaders);
  const verdict = shouldKeepResource({
    url: details.url, mime, size, attachment: isAttachment(disposition),
  });
  if (!verdict.keep) return;

  // 平台页不再嗅探碎片（整页链接已作为一条资源）
  let pageUrl = tabPageUrl.get(details.tabId) || '';
  let title = '';
  if (!pageUrl || detectPlatformPage(pageUrl)) {
    try {
      const tab = await chrome.tabs.get(details.tabId);
      pageUrl = tab.url || pageUrl;
      title = tab.title || '';
      if (pageUrl) tabPageUrl.set(details.tabId, pageUrl);
    } catch { /* 标签页已关闭 */ }
  }
  if (pageUrl && detectPlatformPage(pageUrl)) return;

  addResource(details.tabId, {
    id: `res-${details.tabId}-${simpleHash(normalizeResourceKey(details.url))}`,
    url: details.url,
    category: verdict.category,
    kind: CAPTURE_KIND[verdict.category],
    mime,
    size,
    filename: filenameFrom({ url: details.url, disposition, title, category: verdict.category }),
    referer: pageUrl || details.initiator || '',
    pageUrl,
    title,
    ts: Date.now(),
  });
}

// ---------- 向桌面端发送任务（契约） ----------

async function cookieHeaderFor(url) {
  if (!settings.sendCookie) return '';
  try {
    const granted = await chrome.permissions.contains({ permissions: ['cookies'] });
    if (!granted) return '';
    const cookies = await chrome.cookies.getAll({ url });
    return cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  } catch {
    return '';
  }
}

/**
 * 发送一条任务到桌面端。input: {url, filename, category/kind, mime, size,
 * referer, pageUrl, title, type}
 * 返回 {ok, error?}
 */
async function sendCapture(input) {
  await ready;
  settings = await loadSettings();
  const kind = input.kind || CAPTURE_KIND[input.category] || 'file';
  const headers = { 'User-Agent': navigator.userAgent };
  if (input.referer) headers.Referer = input.referer;
  const cookie = await cookieHeaderFor(input.url);
  if (cookie) headers.Cookie = cookie;

  const body = {
    url: input.url,
    filename: input.filename || filenameFrom({ url: input.url, title: input.title, category: input.category || 'file' }),
    kind,
    mime: input.mime || '',
    size: input.size > 0 ? input.size : 0,
    referer: input.referer || '',
    pageUrl: input.pageUrl || '',
    title: input.title || '',
    headers,
  };
  if (input.type) body.type = input.type;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const resp = await fetch(`http://127.0.0.1:${settings.port}/api/capture`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-YD-Client': 'extension' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!resp.ok) return { ok: false, error: t('desktopReturned', { status: resp.status }) };
    return { ok: true };
  } catch {
    return { ok: false, error: t('cannotConnect') };
  } finally {
    clearTimeout(timer);
  }
}

async function checkHealth() {
  await ready;
  settings = await loadSettings();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const resp = await fetch(`http://127.0.0.1:${settings.port}/api/health`, { signal: controller.signal });
    if (!resp.ok) return { ok: false };
    const data = await resp.json().catch(() => ({}));
    return { ok: !!data.ok, version: data.version || '', name: data.name || '' };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

function notify(title, message) {
  chrome.notifications.create(`yd-${Date.now()}`, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    title,
    message,
  }).catch(() => {});
}

async function sendAndNotify(input, successText) {
  const result = await sendCapture(input);
  if (result.ok) notify(t('appName'), successText || t('sentToDesktop', { name: input.filename || input.url }));
  else notify(t('sendFailed'), result.error);
  return result;
}

// ---------- 右键菜单 ----------

const MENU = {
  link: 'yd-download-link',
  video: 'yd-download-video',
  page: 'yd-sniff-page',
  takeover: 'yd-takeover-toggle',
};

let menusChain = Promise.resolve();
function ensureMenus() {
  menusChain = menusChain.then(createMenus).catch(() => {});
  return menusChain;
}

async function createMenus() {
  await chrome.contextMenus.removeAll().catch(() => {});
  chrome.contextMenus.create({ id: MENU.link, title: t('menuLink'), contexts: ['link'] });
  chrome.contextMenus.create({ id: MENU.video, title: t('menuVideo'), contexts: ['video'] });
  chrome.contextMenus.create({ id: MENU.page, title: t('menuPage'), contexts: ['page'] });
  chrome.contextMenus.create({
    id: MENU.takeover, title: t('takeoverTitle'), type: 'checkbox',
    checked: !!settings.takeover, contexts: ['action', 'page'],
  });
}

function syncTakeoverMenu() {
  chrome.contextMenus.update(MENU.takeover, { checked: !!settings.takeover }).catch(() => {});
}

chrome.runtime.onInstalled.addListener(() => { ready.then(ensureMenus); });
chrome.runtime.onStartup.addListener(() => { ready.then(ensureMenus); });

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  await ready;
  const pageUrl = (tab && tab.url) || info.pageUrl || '';
  const title = (tab && tab.title) || '';

  if (info.menuItemId === MENU.takeover) {
    settings = mergeSettings({ ...settings, takeover: !!info.checked });
    await saveSettings(settings);
    notify(t('appName'), settings.takeover ? t('takeoverOn') : t('takeoverOff'));
    return;
  }

  if (info.menuItemId === MENU.link && info.linkUrl) {
    const platform = detectPlatformPage(info.linkUrl);
    const category = platform ? 'video-platform' : (classify(info.linkUrl, '') || 'file');
    await sendAndNotify({
      url: info.linkUrl, category, referer: pageUrl, pageUrl, title,
      filename: filenameFrom({ url: info.linkUrl, title, category }),
    });
    return;
  }

  if (info.menuItemId === MENU.video) {
    await sendVideoFromPage({ srcUrl: info.srcUrl || '', pageUrl, title });
    return;
  }

  if (info.menuItemId === MENU.page && tab) {
    const list = await getResourcesForTab(tab);
    if (!list.length) {
      notify(t('appName'), t('noResourcesNotify'));
      return;
    }
    let ok = 0;
    for (const res of list) {
      const r = await sendCapture(res);
      if (r.ok) ok++;
    }
    notify(t('appName'), ok ? t('sentResources', { n: ok }) : t('sendFailedNoDesktop'));
  }
});

/**
 * 悬浮按钮 / 右键“下载此视频”共用：
 * 平台页发整页链接；直链视频源发源地址；blob/MSE 无法直取时发整页并标 type=video
 * 让桌面端解析。
 */
async function sendVideoFromPage({ srcUrl, pageUrl, title }) {
  const platform = detectPlatformPage(pageUrl);
  if (platform) {
    return sendAndNotify({
      url: pageUrl, category: 'video-platform', referer: pageUrl, pageUrl, title,
      filename: filenameFrom({ url: pageUrl, title, category: 'video-platform' }),
    }, t('sentVideoPage'));
  }
  if (srcUrl && parseUrl(srcUrl) && !srcUrl.startsWith('blob:')) {
    const category = classify(srcUrl, '') || 'video';
    return sendAndNotify({
      url: srcUrl, category, referer: pageUrl, pageUrl, title,
      filename: filenameFrom({ url: srcUrl, title, category }),
    });
  }
  return sendAndNotify({
    url: pageUrl, category: 'video-platform', type: 'video',
    referer: pageUrl, pageUrl, title,
    filename: filenameFrom({ url: pageUrl, title, category: 'video-platform' }),
  }, t('sentPage'));
}

// ---------- 接管浏览器下载 ----------

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  const filename = (item.filename || '').split(/[\\/]/).pop() || '';
  // 先同步回传浏览器原文件名，避免浏览器等待、也不改变未接管下载的落盘路径；
  // 是否接管用内存中的设置判定
  suggest(item.filename ? { filename: item.filename } : undefined);

  if (!settings.takeover) return;
  if (item.byExtensionId === chrome.runtime.id) return; // 自己发起的回退下载不接管
  const url = item.finalUrl || item.url || '';
  if (!parseUrl(url)) return; // blob:/data: 无法转交桌面端，留给浏览器
  if (isBlacklisted(url, settings.blacklist) || isBlacklisted(item.referrer || '', settings.blacklist)) return;

  const category = classify(url, item.mime || '', { attachment: true })
    || classify(filename ? `https://x/${encodeURIComponent(filename)}` : url, item.mime || '');
  if (!category || category === 'video-platform') return;
  if (!settings.takeoverTypes[category]) return;

  const size = item.fileSize > 0 ? item.fileSize : (item.totalBytes > 0 ? item.totalBytes : 0);
  const minBytes = settings.takeoverMinMB * 1024 * 1024;
  if (size > 0 && size < minBytes) return; // 大小未知时按类型判定

  // 取消浏览器下载并转交桌面端；发送失败则回退为浏览器下载，不丢文件
  chrome.downloads.cancel(item.id, () => {
    chrome.downloads.erase({ id: item.id }).catch(() => {});
  });
  (async () => {
    const result = await sendCapture({
      url,
      category,
      mime: item.mime || '',
      size,
      filename: filename || filenameFrom({ url, category }),
      referer: item.referrer || '',
      pageUrl: item.referrer || '',
      title: '',
    });
    if (result.ok) {
      notify(t('appName'), size
        ? t('tookOverSize', { name: filename || url, size: formatSize(size, t('unknownSize')) })
        : t('tookOver', { name: filename || url }));
    } else {
      notify(t('takeoverFailedFallback'), result.error);
      chrome.downloads.download({ url, filename: filename || undefined }).catch(() => {});
    }
  })();
});

// ---------- popup / content 消息 ----------

async function getResourcesForTab(tab) {
  await ready;
  if (!tab || tab.id == null) return [];
  // 打开 popup 时以当前页面为准校正平台页资源（防导航事件遗漏）
  if (tab.url && detectPlatformPage(tab.url)) {
    const list = tabResources.get(tab.id) || [];
    const existing = list.find((r) => r.category === 'video-platform' && r.url === tab.url);
    if (!existing) {
      const res = platformResource(tab.id, tab.url, tab.title || '');
      setTabResources(tab.id, res ? [res] : []);
    } else if (!existing.title && tab.title) {
      existing.title = tab.title;
      existing.filename = filenameFrom({ url: tab.url, title: tab.title, category: 'video-platform' });
      setTabResources(tab.id, list);
    }
  }
  return tabResources.get(tab.id) || [];
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    await ready;
    switch (msg && msg.type) {
      case 'yd:getResources': {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        sendResponse({ resources: await getResourcesForTab(tab), tabUrl: tab ? tab.url : '' });
        break;
      }
      case 'yd:sendResources': {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const list = await getResourcesForTab(tab);
        const wanted = new Set(msg.ids || []);
        const targets = msg.all ? list : list.filter((r) => wanted.has(r.id));
        let ok = 0;
        let lastError = '';
        for (const res of targets) {
          const r = await sendCapture(res);
          if (r.ok) ok++; else lastError = r.error;
        }
        sendResponse({ ok: ok > 0, sent: ok, total: targets.length, error: lastError });
        break;
      }
      case 'yd:sendVideo': {
        const result = await sendVideoFromPage({
          srcUrl: msg.srcUrl || '',
          pageUrl: msg.pageUrl || (sender.tab && sender.tab.url) || '',
          title: msg.title || (sender.tab && sender.tab.title) || '',
        });
        sendResponse(result);
        break;
      }
      case 'yd:anchorResources': {
        // 内容脚本扫到的页面锚点链接：按扩展名分类，命中的进资源清单
        const tabId = sender.tab && sender.tab.id;
        if (tabId != null && tabId >= 0 && Array.isArray(msg.urls)) {
          const pageUrl = msg.pageUrl || sender.tab.url || '';
          if (!detectPlatformPage(pageUrl)) {
            for (const url of msg.urls.slice(0, 200)) {
              const verdict = shouldKeepResource({ url, mime: '', size: 0, attachment: false });
              if (!verdict.keep) continue;
              addResource(tabId, {
                id: `res-${tabId}-${simpleHash(normalizeResourceKey(url))}`,
                url,
                category: verdict.category,
                kind: CAPTURE_KIND[verdict.category],
                mime: '',
                size: 0,
                filename: filenameFrom({ url, title: msg.title || '', category: verdict.category }),
                referer: pageUrl,
                pageUrl,
                title: msg.title || '',
                ts: Date.now(),
              });
            }
          }
        }
        sendResponse({ ok: true });
        break;
      }
      case 'yd:health': {
        sendResponse(await checkHealth());
        break;
      }
      default:
        sendResponse({ ok: false, error: t('unknownMessage') });
    }
  })();
  return true; // 异步回复
});
