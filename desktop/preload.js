'use strict';
/*
 * 易修下载器 - 预加载脚本（原创代码）
 * 渲染进程无 Node 权限，只通过这里暴露的白名单 API 与主进程通信。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('yd', {
  // 任务
  listTasks: () => ipcRenderer.invoke('tasks:list'),
  createTask: (input) => ipcRenderer.invoke('tasks:create', input),
  pauseTask: (id) => ipcRenderer.invoke('tasks:pause', id),
  resumeTask: (id) => ipcRenderer.invoke('tasks:resume', id),
  deleteTask: (id, removeFile) => ipcRenderer.invoke('tasks:delete', id, removeFile),
  openFolder: (id) => ipcRenderer.invoke('tasks:open-folder', id),
  // 设置
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  chooseDir: () => ipcRenderer.invoke('settings:choose-dir'),
  getToken: () => ipcRenderer.invoke('settings:token'),
  // 内核
  kernelStatus: () => ipcRenderer.invoke('kernels:status'),
  ensureKernels: () => ipcRenderer.invoke('kernels:ensure-all'),
  updateYtDlp: () => ipcRenderer.invoke('kernels:update-ytdlp'),
  checkYtDlpUpdate: () => ipcRenderer.invoke('kernels:check-ytdlp'),
  // 更新
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  applyUpdate: () => ipcRenderer.invoke('update:apply'),
  openDownloadPage: (url) => ipcRenderer.invoke('update:open', url),
  // 事件订阅（返回取消订阅函数）
  onTasksChanged: (cb) => {
    const listener = (_e, tasks) => cb(tasks);
    ipcRenderer.on('tasks:changed', listener);
    return () => ipcRenderer.removeListener('tasks:changed', listener);
  },
  onKernelProgress: (cb) => {
    const listener = (_e, progress) => cb(progress);
    ipcRenderer.on('kernels:progress', listener);
    return () => ipcRenderer.removeListener('kernels:progress', listener);
  },
  onNotice: (cb) => {
    const listener = (_e, notice) => cb(notice);
    ipcRenderer.on('app:notice', listener);
    return () => ipcRenderer.removeListener('app:notice', listener);
  },
  onUpdateAvailable: (cb) => {
    const listener = (_e, info) => cb(info);
    ipcRenderer.on('update:available', listener);
    return () => ipcRenderer.removeListener('update:available', listener);
  },
  onUpdateProgress: (cb) => {
    const listener = (_e, progress) => cb(progress);
    ipcRenderer.on('update:progress', listener);
    return () => ipcRenderer.removeListener('update:progress', listener);
  }
});
