// 易修下载器插件 - 界面多语言（zh / en / it，原创实现）
// popup / options / background 共用；content.js 是经典脚本无法 import，
// 内置了一份迷你文案表（下载按钮几句），改文案时两处同步。
// 语言设置值：'auto'（跟浏览器语言）/ 'zh' / 'en' / 'it'，存在 settings.language。

export const DICT = {
  zh: {
    appName: '易修下载器',
    settings: '设置',
    settingsTitle: '打开设置',
    statusTitle: '点击重新检测桌面端',
    statusChecking: '检测桌面端…',
    statusConnected: '桌面端已连接',
    statusConnectedVersion: '桌面端已连接 v{version}',
    statusDisconnected: '桌面端未连接（点此重试）',
    takeoverTitle: '接管浏览器下载',
    takeoverSub: '符合类型/大小的下载自动转交桌面端',
    selectAll: '全选',
    pageResources: '本页资源',
    pageResourcesCount: '本页资源（{n}）',
    refresh: '刷新',
    emptyLine1: '本页暂未嗅探到可下载资源。',
    emptyLine2: '播放视频、或刷新页面后再打开这里看看。',
    downloadSelected: '下载所选',
    downloadSelectedCount: '下载所选（{n}）',
    downloadAll: '全部下载',
    wholePage: '整页解析',
    unknownSize: '未知大小',
    cat_video: '视频',
    cat_audio: '音频',
    cat_hls: 'HLS 流',
    cat_dash: 'DASH 流',
    cat_archive: '压缩包',
    cat_document: '文档',
    cat_file: '文件',
    'cat_video-platform': '视频页',
    sentTasks: '已发送 {n} 个任务到桌面端',
    sentPartial: '已发送 {sent}/{total} 个，其余失败：{error}',
    sendFailedNoDesktop: '发送失败：连接不上桌面端',
    takeoverOn: '已开启接管浏览器下载',
    takeoverOff: '已关闭接管浏览器下载',
    legalNotice: '仅下载你有权保存的内容。',
    optionsTitle: '易修下载器插件设置',
    optionsSubtitle: '通用资源嗅探 · 设置自动保存',
    saved: '已保存 ✓',
    language: '界面语言',
    languageHint: '默认跟随浏览器语言，可手动切换并记住',
    languageAuto: '跟随浏览器',
    takeoverSection: '接管浏览器下载',
    takeoverEnable: '开启接管',
    takeoverEnableSub: '符合下方类型与大小门槛的下载，自动转交桌面端下载；发送失败时自动改回浏览器下载，不会丢文件。',
    takeoverTypes: '接管的文件类型',
    typeVideo: '视频',
    typeAudio: '音频',
    hlsStream: 'HLS 流（.m3u8）',
    dashStream: 'DASH 流（.mpd）',
    typeArchive: '压缩包',
    typeDocument: '文档',
    typeFile: '其他文件（安装包等）',
    minSize: '大小门槛（MB）',
    minSizeHint: '小于此值的下载不接管；填 0 表示不限。大小未知的下载按类型判定。',
    blacklist: '站点黑名单',
    blacklistPlaceholder: '每行一个域名，例如：\nexample.com\ncdn.example.org',
    blacklistHint: '命中域名（或其子域名）的下载不接管，仍走浏览器下载。下载地址或来源页任一命中即生效。',
    sendSection: '发送任务',
    sendCookie: '发送 Cookie',
    sendCookieSub: '默认关闭。开启后，发送任务时会把目标站点的 Cookie 一并交给本机桌面端，用于下载需要登录才能访问的资源。Cookie 只发送到本机（127.0.0.1）的易修下载器，不上传任何服务器。开启时浏览器会请求 Cookie 读取权限，关闭即撤销。',
    desktopSection: '桌面端连接',
    desktopPort: '桌面端端口',
    testConnection: '测试连接',
    portHint: '默认 37652，与桌面端设置保持一致即可，一般不用改。',
    checking: '检测中…',
    connected: '已连接 ✓',
    connectedVersion: '已连接（桌面端 v{version}）✓',
    notConnected: '未连接：请确认桌面端已打开、端口一致',
    desktopReturned: '桌面端返回 {status}',
    cannotConnect: '连接不上桌面端，请确认易修下载器已打开',
    sentToDesktop: '已发送到桌面端：{name}',
    sendFailed: '发送失败',
    menuLink: '用易修下载器下载此链接',
    menuVideo: '用易修下载器下载此视频',
    menuPage: '嗅探本页全部资源并下载',
    noResourcesNotify: '本页暂未嗅探到可下载资源，播放视频或刷新页面后再试',
    sentResources: '已发送 {n} 个资源到桌面端',
    sentVideoPage: '已发送视频页到桌面端解析下载',
    sentPage: '已发送本页到桌面端解析下载',
    tookOver: '已接管下载：{name}',
    tookOverSize: '已接管下载：{name}（{size}）',
    takeoverFailedFallback: '接管失败，已改回浏览器下载',
    unknownMessage: '未知消息'
  },
  en: {
    appName: 'Yixiu Downloader',
    settings: 'Settings',
    settingsTitle: 'Open settings',
    statusTitle: 'Click to re-check the desktop app',
    statusChecking: 'Checking desktop app…',
    statusConnected: 'Desktop app connected',
    statusConnectedVersion: 'Desktop app connected v{version}',
    statusDisconnected: 'Desktop app not connected (click to retry)',
    takeoverTitle: 'Take over browser downloads',
    takeoverSub: 'Matching downloads are handed to the desktop app automatically',
    selectAll: 'Select all',
    pageResources: 'Page resources',
    pageResourcesCount: 'Page resources ({n})',
    refresh: 'Refresh',
    emptyLine1: 'No downloadable resources found on this page yet.',
    emptyLine2: 'Play a video or refresh the page, then open this again.',
    downloadSelected: 'Download selected',
    downloadSelectedCount: 'Download selected ({n})',
    downloadAll: 'Download all',
    wholePage: 'Whole page',
    unknownSize: 'Unknown size',
    cat_video: 'Video',
    cat_audio: 'Audio',
    cat_hls: 'HLS stream',
    cat_dash: 'DASH stream',
    cat_archive: 'Archive',
    cat_document: 'Document',
    cat_file: 'File',
    'cat_video-platform': 'Video page',
    sentTasks: 'Sent {n} task(s) to the desktop app',
    sentPartial: 'Sent {sent}/{total}; the rest failed: {error}',
    sendFailedNoDesktop: 'Send failed: cannot reach the desktop app',
    takeoverOn: 'Browser download takeover is on',
    takeoverOff: 'Browser download takeover is off',
    legalNotice: 'Only download content you have the right to save.',
    optionsTitle: 'Yixiu Downloader extension settings',
    optionsSubtitle: 'Universal resource sniffing · Settings save automatically',
    saved: 'Saved ✓',
    language: 'Interface language',
    languageHint: 'Follows the browser language by default; you can switch manually',
    languageAuto: 'Follow browser',
    takeoverSection: 'Take over browser downloads',
    takeoverEnable: 'Enable takeover',
    takeoverEnableSub: 'Downloads matching the types and size threshold below are handed to the desktop app automatically; if sending fails, the browser download resumes so no file is lost.',
    takeoverTypes: 'File types to take over',
    typeVideo: 'Video',
    typeAudio: 'Audio',
    hlsStream: 'HLS stream (.m3u8)',
    dashStream: 'DASH stream (.mpd)',
    typeArchive: 'Archive',
    typeDocument: 'Document',
    typeFile: 'Other files (installers, etc.)',
    minSize: 'Size threshold (MB)',
    minSizeHint: 'Downloads smaller than this are not taken over; 0 means no limit. Unknown sizes are judged by type.',
    blacklist: 'Site blacklist',
    blacklistPlaceholder: 'One domain per line, e.g.:\nexample.com\ncdn.example.org',
    blacklistHint: 'Downloads from these domains (or subdomains) are not taken over and stay in the browser. Matches either the download URL or the source page.',
    sendSection: 'Sending tasks',
    sendCookie: 'Send cookies',
    sendCookieSub: 'Off by default. When on, the target site\'s cookies are sent along to the local desktop app so it can download resources that require sign-in. Cookies go only to Yixiu Downloader on this computer (127.0.0.1), never to any server. The browser will ask for cookie permission when you turn this on; turning it off revokes it.',
    desktopSection: 'Desktop app connection',
    desktopPort: 'Desktop app port',
    testConnection: 'Test connection',
    portHint: 'Default 37652, matching the desktop app setting; usually no need to change.',
    checking: 'Checking…',
    connected: 'Connected ✓',
    connectedVersion: 'Connected (desktop app v{version}) ✓',
    notConnected: 'Not connected: make sure the desktop app is open and the port matches',
    desktopReturned: 'Desktop app returned {status}',
    cannotConnect: 'Cannot reach the desktop app; make sure Yixiu Downloader is open',
    sentToDesktop: 'Sent to desktop app: {name}',
    sendFailed: 'Send failed',
    menuLink: 'Download this link with Yixiu Downloader',
    menuVideo: 'Download this video with Yixiu Downloader',
    menuPage: 'Sniff all resources on this page and download',
    noResourcesNotify: 'No downloadable resources found on this page yet; play a video or refresh and try again',
    sentResources: 'Sent {n} resource(s) to the desktop app',
    sentVideoPage: 'Sent the video page to the desktop app for parsing',
    sentPage: 'Sent this page to the desktop app for parsing',
    tookOver: 'Download taken over: {name}',
    tookOverSize: 'Download taken over: {name} ({size})',
    takeoverFailedFallback: 'Takeover failed; back to browser download',
    unknownMessage: 'Unknown message'
  },
  it: {
    appName: 'Yixiu Downloader',
    settings: 'Impostazioni',
    settingsTitle: 'Apri impostazioni',
    statusTitle: 'Fai clic per ricontrollare l’app desktop',
    statusChecking: 'Controllo app desktop…',
    statusConnected: 'App desktop collegata',
    statusConnectedVersion: 'App desktop collegata v{version}',
    statusDisconnected: 'App desktop non collegata (clic per riprovare)',
    takeoverTitle: 'Gestisci i download del browser',
    takeoverSub: 'I download corrispondenti vengono passati automaticamente all’app desktop',
    selectAll: 'Seleziona tutto',
    pageResources: 'Risorse della pagina',
    pageResourcesCount: 'Risorse della pagina ({n})',
    refresh: 'Aggiorna',
    emptyLine1: 'Nessuna risorsa scaricabile trovata in questa pagina.',
    emptyLine2: 'Riproduci un video o ricarica la pagina, poi riapri qui.',
    downloadSelected: 'Scarica selezionati',
    downloadSelectedCount: 'Scarica selezionati ({n})',
    downloadAll: 'Scarica tutto',
    wholePage: 'Pagina intera',
    unknownSize: 'Dimensione sconosciuta',
    cat_video: 'Video',
    cat_audio: 'Audio',
    cat_hls: 'Flusso HLS',
    cat_dash: 'Flusso DASH',
    cat_archive: 'Archivio',
    cat_document: 'Documento',
    cat_file: 'File',
    'cat_video-platform': 'Pagina video',
    sentTasks: 'Inviate {n} attività all’app desktop',
    sentPartial: 'Inviate {sent}/{total}; le altre non riuscite: {error}',
    sendFailedNoDesktop: 'Invio non riuscito: app desktop non raggiungibile',
    takeoverOn: 'Gestione download del browser attivata',
    takeoverOff: 'Gestione download del browser disattivata',
    legalNotice: 'Scarica solo contenuti che hai il diritto di salvare.',
    optionsTitle: 'Impostazioni estensione Yixiu Downloader',
    optionsSubtitle: 'Rilevamento universale risorse · Salvataggio automatico',
    saved: 'Salvato ✓',
    language: 'Lingua dell’interfaccia',
    languageHint: 'Segue la lingua del browser; puoi cambiarla manualmente',
    languageAuto: 'Segui browser',
    takeoverSection: 'Gestisci i download del browser',
    takeoverEnable: 'Attiva gestione',
    takeoverEnableSub: 'I download che corrispondono a tipi e soglia di dimensione qui sotto vengono passati automaticamente all’app desktop; se l’invio non riesce, riprende il download del browser senza perdere il file.',
    takeoverTypes: 'Tipi di file da gestire',
    typeVideo: 'Video',
    typeAudio: 'Audio',
    hlsStream: 'Flusso HLS (.m3u8)',
    dashStream: 'Flusso DASH (.mpd)',
    typeArchive: 'Archivio',
    typeDocument: 'Documento',
    typeFile: 'Altri file (programmi di installazione, ecc.)',
    minSize: 'Soglia dimensione (MB)',
    minSizeHint: 'I download più piccoli non vengono gestiti; 0 significa nessun limite. Dimensioni sconosciute valutate per tipo.',
    blacklist: 'Lista nera siti',
    blacklistPlaceholder: 'Un dominio per riga, ad es.:\nexample.com\ncdn.example.org',
    blacklistHint: 'I download da questi domini (o sottodomini) non vengono gestiti e restano nel browser. Vale per URL di download o pagina di origine.',
    sendSection: 'Invio attività',
    sendCookie: 'Invia cookie',
    sendCookieSub: 'Disattivato per impostazione predefinita. Se attivo, i cookie del sito di destinazione vengono inviati all’app desktop locale per scaricare risorse che richiedono l’accesso. I cookie vanno solo a Yixiu Downloader su questo computer (127.0.0.1), mai a server esterni. Il browser chiederà il permesso cookie all’attivazione; disattivando viene revocato.',
    desktopSection: 'Collegamento app desktop',
    desktopPort: 'Porta app desktop',
    testConnection: 'Prova collegamento',
    portHint: 'Predefinita 37652, come nelle impostazioni dell’app desktop; di solito non serve cambiarla.',
    checking: 'Controllo…',
    connected: 'Collegato ✓',
    connectedVersion: 'Collegato (app desktop v{version}) ✓',
    notConnected: 'Non collegato: verifica che l’app desktop sia aperta e la porta coincida',
    desktopReturned: 'L’app desktop ha risposto {status}',
    cannotConnect: 'App desktop non raggiungibile; verifica che Yixiu Downloader sia aperto',
    sentToDesktop: 'Inviato all’app desktop: {name}',
    sendFailed: 'Invio non riuscito',
    menuLink: 'Scarica questo link con Yixiu Downloader',
    menuVideo: 'Scarica questo video con Yixiu Downloader',
    menuPage: 'Rileva tutte le risorse di questa pagina e scarica',
    noResourcesNotify: 'Nessuna risorsa scaricabile in questa pagina; riproduci un video o ricarica e riprova',
    sentResources: 'Inviate {n} risorse all’app desktop',
    sentVideoPage: 'Pagina video inviata all’app desktop per l’analisi',
    sentPage: 'Pagina inviata all’app desktop per l’analisi',
    tookOver: 'Download preso in carico: {name}',
    tookOverSize: 'Download preso in carico: {name} ({size})',
    takeoverFailedFallback: 'Gestione non riuscita; torna al download del browser',
    unknownMessage: 'Messaggio sconosciuto'
  }
};

export const SUPPORTED = ['zh', 'en', 'it'];

/* 浏览器语言（如 zh-CN / it-IT / en-US）归一到支持的三种；其它回落英文 */
export function normalizeLocale(input) {
  const s = String(input || '').toLowerCase();
  if (s.startsWith('zh')) return 'zh';
  if (s.startsWith('it')) return 'it';
  return 'en';
}

/* 设置值 -> 实际语言：auto/空/非法都跟浏览器（navigator.language） */
export function resolveLanguage(setting, browserLanguage) {
  if (SUPPORTED.includes(setting)) return setting;
  return normalizeLocale(
    browserLanguage ||
      (typeof navigator !== 'undefined' ? navigator.language : '')
  );
}

export function translator(locale) {
  const loc = DICT[locale] ? locale : 'zh';
  return (key, params) => {
    let text = DICT[loc][key] || DICT.zh[key] || key;
    if (params) {
      text = text.replace(/\{(\w+)\}/g, (m, k) =>
        params[k] == null ? m : String(params[k])
      );
    }
    return text;
  };
}

/* popup / options 静态界面：data-i18n / data-i18n-title / data-i18n-placeholder */
export function applyI18n(locale) {
  const t = translator(locale);
  document.documentElement.lang = locale === 'zh' ? 'zh-CN' : locale;
  for (const el of document.querySelectorAll('[data-i18n]')) {
    el.textContent = t(el.dataset.i18n);
  }
  for (const el of document.querySelectorAll('[data-i18n-title]')) {
    el.title = t(el.dataset.i18nTitle);
  }
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  }
  return t;
}
