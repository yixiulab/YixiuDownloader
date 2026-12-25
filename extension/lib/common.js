// 易修下载器插件 - 共享设置（background / popup / options 共用）

export const DEFAULT_SETTINGS = {
  // 接管浏览器下载：默认关，用户在设置里主动开启
  takeover: false,
  takeoverTypes: {
    video: true,
    audio: true,
    hls: true,
    dash: true,
    archive: true,
    document: false,
    file: true,
  },
  // 接管大小门槛（MB）：小于此值不接管；0 = 不限。大小未知的下载按类型判定。
  takeoverMinMB: 1,
  // 接管站点黑名单：每行一个域名，命中后不接管
  blacklist: [],
  // 发送 Cookie 给桌面端：默认关，开启需用户授权 cookies 权限
  sendCookie: false,
  // 桌面端本机服务端口
  port: 37652,
  // 界面语言：auto 跟浏览器，可手动 zh/en/it 并记住
  language: 'auto',
};

export function mergeSettings(raw) {
  const s = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  s.takeoverTypes = { ...DEFAULT_SETTINGS.takeoverTypes, ...((raw && raw.takeoverTypes) || {}) };
  s.blacklist = Array.isArray(s.blacklist) ? s.blacklist : [];
  s.port = Number(s.port) > 0 ? Number(s.port) : DEFAULT_SETTINGS.port;
  s.takeoverMinMB = Number(s.takeoverMinMB) >= 0 ? Number(s.takeoverMinMB) : DEFAULT_SETTINGS.takeoverMinMB;
  s.language = ['auto', 'zh', 'en', 'it'].includes(s.language) ? s.language : 'auto';
  return s;
}

export async function loadSettings() {
  const data = await chrome.storage.local.get('settings');
  return mergeSettings(data.settings);
}

export async function saveSettings(settings) {
  await chrome.storage.local.set({ settings: mergeSettings(settings) });
}
