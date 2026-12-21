'use strict';
/*
 * 易修下载器 - 检查更新（原创代码）
 * 启动时查 GitHub Releases 最新版，有新版只提示并打开下载页，不自动替换。
 */
const { fetchJson } = require('./util');

const REPO = 'yixiulab/YixiuDownloader';

/* 比较语义化版本：a>b 返回 1，a<b 返回 -1，相等 0（忽略 v 前缀与预发布后缀） */
function compareVersions(a, b) {
  const parse = (v) =>
    String(v || '')
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

async function checkForUpdate(currentVersion) {
  try {
    const release = await fetchJson(
      `https://api.github.com/repos/${REPO}/releases/latest`
    );
    const latest = String(release.tag_name || '').replace(/^v/i, '');
    return {
      ok: true,
      current: currentVersion,
      latest,
      hasUpdate: !!latest && compareVersions(latest, currentVersion) > 0,
      url: release.html_url || `https://github.com/${REPO}/releases`,
      notes: String(release.body || '').slice(0, 500)
    };
  } catch (err) {
    // 还没有任何 Release 时 GitHub 返回 404，视为无更新而非错误
    if (/HTTP 404/.test(err.message)) {
      return {
        ok: true,
        current: currentVersion,
        latest: '',
        hasUpdate: false,
        url: `https://github.com/${REPO}/releases`,
        notes: ''
      };
    }
    return { ok: false, current: currentVersion, error: err.message, hasUpdate: false };
  }
}

module.exports = { checkForUpdate, compareVersions };
