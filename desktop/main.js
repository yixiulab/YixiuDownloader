'use strict';
/*
 * 易修下载器 - Electron 主进程（原创代码）
 * 界面简体中文；关闭窗口最小化到托盘；本机 API 端口 37652（见 lib/server.js）。
 */
const path = require('path');
const fs = require('fs');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  dialog,
  shell,
  nativeImage
} = require('electron');
const { KernelManager } = require('./lib/kernels');
const { Aria2Engine } = require('./lib/aria2');
const { YtDlpEngine } = require('./lib/ytdlp');
const { TaskManager } = require('./lib/tasks');
const { createApiServer, ensureToken, DEFAULT_PORT } = require('./lib/server');
const {
  checkForUpdate,
  downloadAndStageUpdate,
  launchUpdater,
  cleanupStaleUpdates,
  friendlyUpdateError
} = require('./lib/update');
const {
  ensureDir,
  atomicWriteJson,
  readJsonSafe,
  clampConnections
} = require('./lib/util');

const APP_VERSION = app.getVersion();

let mainWindow = null;
let tray = null;
let isQuitting = false;
let settings = null;
let kernels = null;
let aria2 = null;
let tasks = null;
let apiServer = null;
let apiToken = '';

function log(message) {
  // 主进程日志只打到控制台（开发时看），不弹窗打扰用户
  console.log(`[易修下载器] ${message}`);
}

function settingsFile() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings() {
  const saved = readJsonSafe(settingsFile(), {});
  settings = {
    downloadDir: saved.downloadDir || app.getPath('downloads'),
    connections: clampConnections(saved.connections, 16),
    closeToTray: saved.closeToTray !== false
  };
  ensureDir(settings.downloadDir);
  return settings;
}

function saveSettings() {
  atomicWriteJson(settingsFile(), settings);
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function notice(text, level) {
  sendToRenderer('app:notice', { text, level: level || 'info' });
}

/* 任务变化推送做节流，进度每秒多次变化时不刷爆 IPC */
let pushTimer = null;
function pushTasks() {
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    sendToRenderer('tasks:changed', tasks.list());
  }, 400);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 980,
    height: 720,
    minWidth: 760,
    minHeight: 520,
    title: '易修下载器',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.on('close', (event) => {
    if (!isQuitting && settings.closeToTray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function showWindow() {
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  const iconPath = path.join(__dirname, 'assets', 'icon-32.png');
  let image = nativeImage.createFromPath(iconPath);
  if (image.isEmpty()) {
    image = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png'));
  }
  tray = new Tray(image.resize({ width: 16, height: 16 }));
  tray.setToolTip('易修下载器');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示窗口', click: showWindow },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          isQuitting = true;
          app.quit();
        }
      }
    ])
  );
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
}

function registerIpc() {
  ipcMain.handle('tasks:list', () => tasks.list());
  ipcMain.handle('tasks:create', (_e, input) => {
    if (!input || !input.url || !String(input.url).trim()) {
      throw new Error('请先粘贴下载链接');
    }
    return tasks.create(input);
  });
  ipcMain.handle('tasks:pause', (_e, id) => tasks.pause(id));
  ipcMain.handle('tasks:resume', (_e, id) => tasks.resume(id));
  ipcMain.handle('tasks:delete', (_e, id, removeFile) =>
    tasks.remove(id, { removeFile: !!removeFile })
  );
  ipcMain.handle('tasks:open-folder', async (_e, id) => {
    const task = tasks.get(id);
    if (!task) return false;
    const filePath = path.join(task.dir, task.filename);
    if (task.status === 'done' && fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
    } else {
      await shell.openPath(task.dir);
    }
    return true;
  });

  ipcMain.handle('settings:get', () => ({
    downloadDir: settings.downloadDir,
    connections: settings.connections,
    closeToTray: settings.closeToTray,
    version: APP_VERSION,
    apiPort: DEFAULT_PORT
  }));
  ipcMain.handle('settings:set', (_e, patch) => {
    if (patch && typeof patch === 'object') {
      if (patch.downloadDir) {
        settings.downloadDir = String(patch.downloadDir);
        ensureDir(settings.downloadDir);
      }
      if (patch.connections != null) {
        settings.connections = clampConnections(patch.connections, 16);
      }
      if (patch.closeToTray != null) settings.closeToTray = !!patch.closeToTray;
      saveSettings();
    }
    return settings;
  });
  ipcMain.handle('settings:choose-dir', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择下载目录',
      defaultPath: settings.downloadDir,
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || !result.filePaths.length) return null;
    settings.downloadDir = result.filePaths[0];
    ensureDir(settings.downloadDir);
    saveSettings();
    return settings.downloadDir;
  });
  ipcMain.handle('settings:token', () => apiToken);

  ipcMain.handle('kernels:status', () => kernels.status());
  ipcMain.handle('kernels:ensure-all', async () => {
    const results = await kernels.ensureAll();
    sendToRenderer('kernels:progress', { name: 'all', phase: 'done', percent: 100 });
    return results;
  });
  ipcMain.handle('kernels:update-ytdlp', async () => {
    const result = await kernels.updateYtDlp();
    return result;
  });
  ipcMain.handle('kernels:check-ytdlp', () => kernels.checkYtDlpUpdate());

  ipcMain.handle('update:check', async () => {
    const info = await checkForUpdate(APP_VERSION);
    if (!info.ok) info.error = friendlyUpdateError(new Error(info.error));
    return info;
  });
  /*
   * 一键更新：下载新版 -> 校验 -> 解压 -> 启动隐藏辅助进程替换 -> 退出本程序，
   * 辅助进程等本进程退出后覆盖程序文件并自动重启新版。
   * 任务/设置/内核都在 userData，不受影响；失败保留旧版并中文报错。
   */
  let updating = false;
  ipcMain.handle('update:apply', async () => {
    if (updating) throw new Error('正在更新中，请稍候');
    if (!app.isPackaged) throw new Error('开发模式不支持自动更新，请用打包版');
    updating = true;
    try {
      const info = await checkForUpdate(APP_VERSION);
      if (!info.ok) throw new Error(info.error);
      if (!info.hasUpdate) return { updated: false, message: '已是最新版' };
      const staged = await downloadAndStageUpdate(
        info,
        app.getPath('userData'),
        (p) => sendToRenderer('update:progress', p)
      );
      sendToRenderer('update:progress', { phase: 'restarting', percent: 100 });
      const appDir = path.dirname(process.execPath);
      const exeName = path.basename(process.execPath);
      // 确认辅助进程存活后才退出；启动失败会抛错，旧版继续可用
      const launched = await launchUpdater(staged, appDir, exeName, process.pid);
      log(`更新辅助进程已启动（${launched.method}），目标版本 v${info.latest}，本程序即将退出`);
      // 稍等一拍让渲染进程收到重启提示，再走正常退出清理
      setTimeout(() => {
        isQuitting = true;
        app.quit();
      }, 600);
      return { updated: true, version: info.latest };
    } catch (err) {
      // 原始错误写日志供排查，界面只显示一条中文提示
      const raw = String((err && err.stack) || err);
      log(`更新失败（原始错误）：${raw}`);
      try {
        fs.appendFileSync(
          path.join(app.getPath('userData'), 'update-error.log'),
          `${new Date().toISOString()} ${raw}\n`,
          'utf8'
        );
      } catch (_) {}
      throw new Error(friendlyUpdateError(err));
    } finally {
      updating = false;
    }
  });
  ipcMain.handle('update:open', async (_e, url) => {
    // 只允许打开本项目 GitHub 页面，防止渲染进程被诱导打开任意链接
    const target = String(url || '');
    if (!/^https:\/\/github\.com\/yixiulab\/YixiuDownloader(\/|$)/.test(target)) {
      return false;
    }
    await shell.openExternal(target);
    return true;
  });
}

async function startApiServer() {
  apiServer = createApiServer({
    token: apiToken,
    version: APP_VERSION,
    port: DEFAULT_PORT,
    handlers: {
      createTask: (input) => tasks.create(input),
      listTasks: () => tasks.list(),
      getTask: (id) => tasks.get(id),
      pauseTask: (id) => tasks.pause(id),
      resumeTask: (id) => tasks.resume(id),
      deleteTask: (id, options) => tasks.remove(id, options)
    }
  });
  try {
    const port = await apiServer.listen();
    log(`本机 API 已启动：http://127.0.0.1:${port}`);
  } catch (err) {
    // 端口被占多半是另一个实例在跑；界面上提示，不崩溃
    log(`本机 API 启动失败：${err.message}`);
    notice(
      `本机 API 端口 ${DEFAULT_PORT} 启动失败（${err.message}），浏览器插件可能无法推送任务`,
      'error'
    );
  }
}

async function boot() {
  const userData = app.getPath('userData');
  loadSettings();
  apiToken = ensureToken(userData);

  kernels = new KernelManager(userData);
  kernels.on('progress', (p) => sendToRenderer('kernels:progress', p));

  aria2 = new Aria2Engine(kernels, { log });
  const ytdlp = new YtDlpEngine(kernels, { log });
  tasks = new TaskManager({
    dataDir: userData,
    getSettings: () => settings,
    aria2,
    ytdlp,
    log
  });
  tasks.on('change', pushTasks);

  registerIpc();
  createWindow();
  createTray();

  // 启动时顺手清旧更新残留（后台进行，失败不影响使用）
  cleanupStaleUpdates(userData, APP_VERSION, log).catch(() => {});

  const restored = tasks.restore();
  if (restored) log(`已恢复 ${restored} 个历史任务`);
  await startApiServer();

  // 后台预下载内核（首次运行），不阻塞界面；失败只提示，建任务时会再试
  kernels
    .ensureAll()
    .then((results) => {
      const failed = Object.entries(results).filter(([, r]) => !r.ok);
      if (failed.length) {
        notice(
          `部分内核下载失败：${failed.map(([n]) => n).join('、')}，可在设置里重试`,
          'error'
        );
      }
      sendToRenderer('kernels:progress', { name: 'all', phase: 'done', percent: 100 });
    })
    .catch((err) => log(`内核预下载出错：${err.message}`));

  // 启动时自动检查更新：有新版在界面提示，一键更新自动替换重启
  checkForUpdate(APP_VERSION)
    .then((info) => {
      if (info.hasUpdate) sendToRenderer('update:available', info);
    })
    .catch(() => {});
}

/* 单实例：第二次启动只唤起已有窗口（也避免 API 端口冲突） */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.whenReady().then(boot).catch((err) => {
    console.error(err);
    app.quit();
  });
  app.on('activate', showWindow);
  app.on('window-all-closed', () => {
    // 关闭窗口只是最小化到托盘；真正退出走托盘菜单
    if (!settings || !settings.closeToTray) app.quit();
  });
  let cleaningUp = false;
  app.on('before-quit', async (event) => {
    if (cleaningUp || !tasks) return;
    // 先落盘任务、停引擎与 API，再真正退出，避免子进程变孤儿
    cleaningUp = true;
    isQuitting = true;
    event.preventDefault();
    try {
      tasks.shutdown();
      if (aria2) await aria2.shutdown();
      if (apiServer) await apiServer.close();
    } catch (err) {
      log(`退出清理出错：${err.message}`);
    }
    app.exit(0);
  });
}
