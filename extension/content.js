// 易修下载器插件 - 页面悬浮下载按钮
// 鼠标移到页面视频上时，在视频右上角出现“下载”按钮；点击把视频源/当前页
// 发给后台，由后台转交桌面端。按钮放在 Shadow DOM 里，样式与页面隔离，
// 宿主元素不占布局（fixed + pointer-events:none），不干扰页面。原创实现。
(function () {
  'use strict';
  if (window.__yixiuDownloaderInjected) return;
  window.__yixiuDownloaderInjected = true;

  // 悬浮按钮迷你文案表（经典脚本无法 import lib/i18n.js，与之同步维护）
  // 语言：settings.language 手动值优先，否则跟浏览器语言
  const TEXTS = {
    zh: { download: '下载', title: '用易修下载器下载', sending: '发送中…', sent: '已发送 ✓', failed: '发送失败' },
    en: { download: 'Download', title: 'Download with Yixiu Downloader', sending: 'Sending…', sent: 'Sent ✓', failed: 'Send failed' },
    it: { download: 'Scarica', title: 'Scarica con Yixiu Downloader', sending: 'Invio…', sent: 'Inviato ✓', failed: 'Invio non riuscito' }
  };
  function pickLocale(setting) {
    if (TEXTS[setting]) return setting;
    const lang = String(navigator.language || '').toLowerCase();
    if (lang.startsWith('zh')) return 'zh';
    if (lang.startsWith('it')) return 'it';
    return 'en';
  }
  let L = TEXTS[pickLocale(null)];
  try {
    chrome.storage.local.get('settings').then((data) => {
      L = TEXTS[pickLocale(data.settings && data.settings.language)];
      button.title = L.title;
      if (!sending) label.textContent = L.download;
    }).catch(() => {});
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.settings) {
        L = TEXTS[pickLocale(changes.settings.newValue && changes.settings.newValue.language)];
        button.title = L.title;
        if (!sending) label.textContent = L.download;
      }
    });
  } catch (_) { /* 存储不可用时按浏览器语言 */ }

  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
    <style>
      button {
        position: fixed;
        display: none;
        align-items: center;
        gap: 5px;
        padding: 6px 12px;
        border: none;
        border-radius: 999px;
        background: rgba(37, 99, 235, 0.95);
        color: #fff;
        font: 13px/1.4 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
        cursor: pointer;
        pointer-events: auto;
        box-shadow: 0 2px 10px rgba(0,0,0,.35);
        white-space: nowrap;
      }
      button:hover { background: rgba(29, 78, 216, 0.98); }
      button:disabled { opacity: .75; cursor: default; }
      svg { width: 13px; height: 13px; flex: none; }
    </style>
    <button type="button" title="${L.title}">
      <svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.6"
           stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 3v11"/><path d="M6.5 9.5 12 15l5.5-5.5"/><path d="M4 20h16"/>
      </svg>
      <span>${L.download}</span>
    </button>`;
  const button = shadow.querySelector('button');
  const label = shadow.querySelector('span');

  let currentVideo = null;
  let hideTimer = null;
  let sending = false;

  function ensureMounted() {
    if (!host.isConnected && document.documentElement) {
      document.documentElement.appendChild(host);
    }
  }

  function positionButton() {
    if (!currentVideo || !currentVideo.isConnected) { hide(); return; }
    const rect = currentVideo.getBoundingClientRect();
    if (rect.width < 160 || rect.height < 90 || rect.bottom < 0 || rect.top > innerHeight) {
      hide();
      return;
    }
    ensureMounted();
    button.style.display = 'inline-flex';
    // 右上角，留 10px 边距；按钮宽度未知时先按约 84px 估算，显示后再校正一次
    const w = button.offsetWidth || 84;
    button.style.left = `${Math.max(4, rect.right - w - 10)}px`;
    button.style.top = `${Math.max(4, rect.top + 10)}px`;
  }

  function show(video) {
    currentVideo = video;
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
    if (!sending) label.textContent = L.download;
    positionButton();
  }

  function hide() {
    currentVideo = null;
    button.style.display = 'none';
  }

  function scheduleHide() {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, 600);
  }

  // 找鼠标下方尺寸足够大的 video（很多播放器有覆盖层，不能只看事件目标）
  function videoAtPoint(x, y) {
    const videos = document.querySelectorAll('video');
    let best = null;
    let bestArea = 0;
    for (const v of videos) {
      const r = v.getBoundingClientRect();
      if (r.width < 160 || r.height < 90) continue;
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
      const area = r.width * r.height;
      if (area > bestArea) { bestArea = area; best = v; }
    }
    return best;
  }

  let rafPending = false;
  document.addEventListener('mousemove', (event) => {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      // 鼠标在按钮上时保持显示（按钮在 shadow 里，事件目标是宿主）
      if (event.target === host) return;
      const video = videoAtPoint(event.clientX, event.clientY);
      if (video) show(video);
      else if (currentVideo) scheduleHide();
    });
  }, { passive: true });

  document.addEventListener('mouseleave', scheduleHide);
  window.addEventListener('scroll', () => { if (currentVideo) positionButton(); }, { passive: true, capture: true });
  window.addEventListener('resize', () => { if (currentVideo) positionButton(); }, { passive: true });

  button.addEventListener('mouseenter', () => {
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
  });
  button.addEventListener('mouseleave', scheduleHide);

  button.addEventListener('click', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (sending) return;
    sending = true;
    button.disabled = true;
    label.textContent = L.sending;
    const srcUrl = currentVideo ? (currentVideo.currentSrc || currentVideo.src || '') : '';
    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'yd:sendVideo',
        srcUrl,
        pageUrl: location.href,
        title: document.title || '',
      });
      label.textContent = resp && resp.ok ? L.sent : L.failed;
    } catch {
      label.textContent = L.failed;
    } finally {
      setTimeout(() => {
        sending = false;
        button.disabled = false;
        label.textContent = L.download;
        scheduleHide();
      }, 1600);
    }
  });

  ensureMounted();
})();

// ---------- 页面锚点资源扫描 ----------
// 纯 <a href="...zip"> 这类没被浏览器实际加载的下载链接，响应头嗅探抓不到，
// 这里扫描页面锚点把候选 URL 报给后台，由后台按扩展名分类后进资源清单。
(function () {
  'use strict';
  if (window.top !== window) return; // 只扫顶层页面
  let timer = null;
  function scanAnchors() {
    try {
      const urls = new Set();
      for (const a of document.querySelectorAll('a[href]')) {
        const href = a.href || '';
        if (/^https?:\/\//i.test(href)) urls.add(href);
        if (urls.size >= 200) break;
      }
      if (urls.size) {
        chrome.runtime.sendMessage({
          type: 'yd:anchorResources',
          urls: [...urls],
          pageUrl: location.href,
          title: document.title || '',
        }).catch(() => {});
      }
    } catch (_) { /* 页面已卸载等，忽略 */ }
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(scanAnchors, 1500);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', schedule);
  } else {
    schedule();
  }
  setTimeout(scanAnchors, 4000); // 迟加载内容再补扫一次
  try {
    new MutationObserver(schedule).observe(document.documentElement, {
      childList: true, subtree: true,
    });
  } catch (_) {}
})();
