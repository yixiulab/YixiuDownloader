'use strict';
/*
 * 易修下载器 - 自动更新（原创代码）
 *
 * 闭环：查 GitHub Releases 最新版 -> 下载便携版 zip -> 用 Release 里的
 * SHA256SUMS.txt 校验 -> 解压到 userData/updates/<版本>/staging-<唯一后缀> ->
 * 写一个隐藏的 PowerShell 辅助脚本：等本进程退出后备份旧程序目录、
 * 把新版文件覆盖进去、启动新版；覆盖失败则从备份恢复旧版再启动。
 * 用户数据（任务/设置/内核）都在 userData，不在程序目录，更新不动它们。
 * 全程 windowsHide，无黑框。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const {
  fetchJson,
  fetchText,
  downloadFile,
  sha256File,
  parseChecksumList,
  ensureDir
} = require('./util');
const { extractArchive } = require('./kernels');
const i18n = require('./i18n');
const t = i18n.t;

const REPO = 'yixiulab/YixiuDownloader';
const IS_WIN = process.platform === 'win32';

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
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const zip = assets.find((a) => /-win-x64\.zip$/i.test(a.name || ''));
    const sums = assets.find((a) => /^SHA256SUMS\.txt$/i.test(a.name || ''));
    return {
      ok: true,
      current: currentVersion,
      latest,
      hasUpdate: !!latest && compareVersions(latest, currentVersion) > 0,
      url: release.html_url || `https://github.com/${REPO}/releases`,
      notes: String(release.body || '').slice(0, 1000),
      zipName: zip ? zip.name : '',
      zipUrl: zip ? zip.browser_download_url : '',
      zipSize: zip ? zip.size || 0 : 0,
      sumsUrl: sums ? sums.browser_download_url : ''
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

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/* 唯一后缀：时间戳+随机，任何残留目录都不会和本次更新撞名 */
function uniqueSuffix() {
  return `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
}

/* 递归去掉只读属性（best effort），让删除能进行下去 */
function makeWritableRecursive(target) {
  try {
    const stat = fs.lstatSync(target);
    try { fs.chmodSync(target, stat.isDirectory() ? 0o777 : 0o666); } catch (_) {}
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(target)) {
        makeWritableRecursive(path.join(target, name));
      }
    }
  } catch (_) {}
}

/*
 * 彻底删除文件/目录：递归强制删 + 去只读 + 多轮重试（处理文件占用）。
 * 永不抛错，返回是否删干净；删不掉也不阻断更新（调用方换新目录继续）。
 * 背景：v0.1.1 更新器复用固定 staging 目录，残留非空目录让 rmdir
 * 抛 ENOTEMPTY，更新直接失败（用户 2026-12-23 主电脑实测）。
 */
let noAsarDepth = 0;
async function robustRemove(target, attempts) {
  const rounds = attempts || 4;
  // Electron 会把 .asar 当归档拦截 fs 操作，残留里的 resources/app.asar
  // 删不掉（真机验收实测）；只在删除期间临时关 asar 集成，删完恢复，
  // 全局关会让应用自己读不到 app.asar 起不来
  noAsarDepth++;
  try {
    process.noAsar = true;
    for (let i = 0; i < rounds; i++) {
      try {
        await fs.promises.rm(target, {
          recursive: true,
          force: true,
          maxRetries: 3,
          retryDelay: 200
        });
      } catch (_) {}
      if (!fs.existsSync(target)) return true;
      makeWritableRecursive(target);
      await sleepMs(300 * (i + 1));
    }
    try {
      await fs.promises.rm(target, { recursive: true, force: true });
    } catch (_) {}
    return !fs.existsSync(target);
  } finally {
    noAsarDepth--;
    if (noAsarDepth <= 0) {
      noAsarDepth = 0;
      try { process.noAsar = false; } catch (_) {}
    }
  }
}

/*
 * 启动时顺手清旧更新残留（best effort，永不抛错、不阻断启动）：
 * - 已装版本及更旧的版本目录整删（updater.log 先留一份 last-updater.log）
 * - 未来版本目录只清 staging、backup 残留，保留 zip 供重试复用
 * - updates 根目录下的 staging、backup* 残留整删
 */
async function cleanupStaleUpdates(userDataDir, currentVersion, log) {
  const say = log || (() => {});
  const removed = [];
  const failed = [];
  try {
    const updatesDir = path.join(userDataDir, 'updates');
    if (!fs.existsSync(updatesDir)) return { removed, failed };
    // 先收集全部清理目标，再并行删：某个残留被占用重试时不拖住其他残留
    // （真机验收发现串行清理会在短命启动里清不完）
    const targets = [];
    for (const entry of fs.readdirSync(updatesDir, { withFileTypes: true })) {
      const full = path.join(updatesDir, entry.name);
      if (!entry.isDirectory()) continue;
      if (/^(staging|backup)/i.test(entry.name)) {
        targets.push(full);
        continue;
      }
      if (!/^\d+\.\d+\.\d+/.test(entry.name)) continue;
      if (compareVersions(entry.name, currentVersion) <= 0) {
        try {
          const logs = fs.readdirSync(full)
            .filter((n) => /^updater.*\.log$/i.test(n))
            .map((n) => path.join(full, n))
            .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
          if (logs.length) {
            fs.copyFileSync(logs[0], path.join(updatesDir, 'last-updater.log'));
          }
        } catch (_) {}
        targets.push(full);
      } else {
        for (const sub of fs.readdirSync(full, { withFileTypes: true })) {
          if (sub.isDirectory() && /^(staging|backup)/i.test(sub.name)) {
            targets.push(path.join(full, sub.name));
          }
        }
      }
    }
    await Promise.all(targets.map(async (target) => {
      (await robustRemove(target)) ? removed.push(target) : failed.push(target);
    }));
  } catch (err) {
    say(`清理旧更新残留出错（忽略）：${err.message}`);
  }
  if (removed.length) say(`已清理 ${removed.length} 处旧更新残留`);
  if (failed.length) say(`有 ${failed.length} 处旧更新残留删不掉，已跳过不影响使用`);
  return { removed, failed };
}

/*
 * 把更新错误翻译成用户能看懂的中文；原始错误只进日志，不甩给用户。
 * 我们自己抛的中文错误原样保留。
 */
function friendlyUpdateError(err) {
  const raw = String((err && err.message) || err || '');
  const msg = raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim();
  if (/ENOTEMPTY|EPERM|EBUSY|EACCES|directory not empty|being used by another process/i.test(msg)) {
    return t('friendlyTemp');
  }
  // 我们自己抛的已本地化提示原样保留（任一语言）
  const ownKeys = [
    'updateNoPortable', 'updateNoSums', 'updateSumsNoEntry',
    'updateChecksumFailed', 'updateNoExe', 'updateExtractFailed',
    'updateWinOnly', 'updaterLaunchFailed', 'devModeNoUpdate',
    'updatingWait'
  ];
  if (ownKeys.some((k) => i18n.knownMessages(k).includes(msg))) return msg;
  if (/ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|fetch failed|network|HTTP \d/i.test(msg)) {
    return t('friendlyNetwork');
  }
  if (/[\u4e00-\u9fff]/.test(msg) && !/[A-Z]{4,}/.test(msg)) return msg;
  return t('updateFailedGeneric');
}

/* 在解压目录里定位主程序 exe（electron-builder 便携包根目录） */
function findStagedExe(stagingDir) {
  if (!fs.existsSync(stagingDir)) return null;
  const entries = fs.readdirSync(stagingDir, { withFileTypes: true });
  const exes = entries.filter((e) => e.isFile() && /\.exe$/i.test(e.name));
  // 优先产品名 exe；只有一个 exe 时就是它
  const preferred = exes.find((e) => e.name === '易修下载器.exe') || exes[0];
  return preferred ? path.join(stagingDir, preferred.name) : null;
}

/*
 * 下载并准备好新版（不替换正在运行的程序）。
 * onProgress({phase, percent, received, total}) phase: downloading/verifying/extracting
 * 返回 { stagingDir, exeName, version }
 */
async function downloadAndStageUpdate(info, userDataDir, onProgress) {
  const report = onProgress || (() => {});
  if (!info || !info.zipUrl || !info.zipName) {
    throw new Error(t('updateNoPortable'));
  }
  const version = info.latest;
  const updateDir = path.join(userDataDir, 'updates', version);
  const zipPath = path.join(updateDir, info.zipName);
  ensureDir(updateDir);
  // 先顺手清同版本旧 staging/backup 残留；删不掉也不阻断，
  // 本次用带随机后缀的唯一 staging 目录，绝不复用残留
  try {
    for (const sub of fs.readdirSync(updateDir, { withFileTypes: true })) {
      if (sub.isDirectory() && /^(staging|backup)/i.test(sub.name)) {
        await robustRemove(path.join(updateDir, sub.name));
      }
    }
  } catch (_) {}

  // 先取校验清单：本地已有同名 zip 且校验通过就复用，失败重试不用重下 100MB
  if (!info.sumsUrl) throw new Error(t('updateNoSums'));
  const sumsText = await fetchText(info.sumsUrl);
  const expected = parseChecksumList(sumsText).get(info.zipName);
  if (!expected) throw new Error(t('updateSumsNoEntry'));

  let reuse = false;
  if (fs.existsSync(zipPath)) {
    reuse = (await sha256File(zipPath)) === expected;
  }
  if (!reuse) {
    report({ phase: 'downloading', percent: 0, received: 0, total: info.zipSize || 0 });
    await downloadFile(info.zipUrl, zipPath, (p) => {
      report({ phase: 'downloading', percent: p.percent, received: p.received, total: p.total });
    });
  }

  // SHA256 校验；对不上中止，保留旧版
  report({ phase: 'verifying', percent: 100 });
  const actual = await sha256File(zipPath);
  if (actual !== expected) {
    try { fs.unlinkSync(zipPath); } catch (_) {}
    throw new Error(t('updateChecksumFailed'));
  }

  // 解压到唯一 staging 并确认主程序在；解压失败换一个新目录再试一次，
  // 失败的 staging 尽力清理，清理失败不阻断
  report({ phase: 'extracting', percent: 100 });
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const stagingDir = path.join(updateDir, `staging-${uniqueSuffix()}`);
    try {
      await extractArchive(zipPath, stagingDir);
      const stagedExe = findStagedExe(stagingDir);
      if (!stagedExe) throw new Error(t('updateNoExe'));
      return { stagingDir, exeName: path.basename(stagedExe), version, updateDir };
    } catch (err) {
      lastErr = err;
      await robustRemove(stagingDir);
      if (i18n.knownMessages('updateNoExe').includes(err.message)) throw err;
    }
  }
  throw lastErr || new Error(t('updateExtractFailed'));
}

/*
 * 生成替换脚本（PowerShell）。逻辑：
 *  等旧进程退出（最多 90 秒）-> 备份程序目录到 backupDir ->
 *  robocopy 新版覆盖程序目录 -> 成功启动新版；
 *  覆盖失败 -> 从备份恢复 -> 启动旧版。结果写 log 文件。
 * 路径经环境变量传入，避免中文路径在脚本文件编码上出问题；
 * 脚本本体纯 ASCII。
 */
function buildUpdaterScript() {
  return [
    "$ErrorActionPreference = 'Continue'",
    '$pidToWait = [int]$env:YD_UPDATE_PID',
    '$appDir = $env:YD_APP_DIR',
    '$staging = $env:YD_STAGING_DIR',
    '$backup = $env:YD_BACKUP_DIR',
    '$exeName = $env:YD_EXE_NAME',
    '$logFile = $env:YD_LOG_FILE',
    'function Log($m) { Add-Content -LiteralPath $logFile -Value ((Get-Date -Format o) + " " + $m) -Encoding UTF8 }',
    'Log "updater start, waiting pid $pidToWait"',
    '$deadline = (Get-Date).AddSeconds(90)',
    'while ((Get-Date) -lt $deadline) {',
    '  $p = Get-Process -Id $pidToWait -ErrorAction SilentlyContinue',
    '  if (-not $p) { break }',
    '  Start-Sleep -Milliseconds 500',
    '}',
    'Start-Sleep -Milliseconds 800',
    'Log "old process exited, backing up $appDir -> $backup"',
    'if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue }',
    'robocopy $appDir $backup /E /NFL /NDL /NJH /NJS /NP /R:2 /W:1 | Out-Null',
    '$backupCode = $LASTEXITCODE',
    'Log "backup robocopy exit $backupCode"',
    'robocopy $staging $appDir /E /NFL /NDL /NJH /NJS /NP /R:3 /W:1 | Out-Null',
    '$copyCode = $LASTEXITCODE',
    'Log "apply robocopy exit $copyCode"',
    '$exePath = Join-Path $appDir $exeName',
    'if ($copyCode -ge 8 -or -not (Test-Path -LiteralPath $exePath)) {',
    '  Log "apply failed, rolling back"',
    '  robocopy $backup $appDir /E /NFL /NDL /NJH /NJS /NP /R:3 /W:1 | Out-Null',
    '  Log ("rollback robocopy exit " + $LASTEXITCODE)',
    '}',
    'Log "starting $exePath"',
    'Start-Process -FilePath $exePath -WorkingDirectory $appDir',
    'if ($copyCode -lt 8) {',
    '  Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue',
    '  Log "staging cleaned"',
    '}',
    'Log "updater done"',
    ''
  ].join('\r\n');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 等辅助进程写出日志首行，确认它真的活了（最多等 timeoutMs） */
async function waitForLog(logFile, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 0) return true;
    } catch (_) {}
    await sleep(250);
  }
  return false;
}

/*
 * 启动隐藏辅助进程做替换，并确认它存活后才返回；调用方随后退出本程序。
 *
 * 为什么不用普通 spawn detached：Electron/Chromium 把子进程放进
 * Windows 作业对象（job object），主进程退出时子进程会被一并杀掉，
 * detached 也逃不出去（v0.1.1->v0.1.2 真机验收两次复现：旧版退出、
 * 辅助进程无日志无替换）。改用 WMI Win32_Process.Create 拉起，
 * 新进程由 WMI 服务创建、不在本进程作业对象内，能活过主进程退出。
 * WMI 失败时退回直接 spawn；两种都确认不到存活就抛错，
 * 调用方不要退出，旧版继续可用。
 */
async function launchUpdater(staged, appDir, exeName, pid) {
  if (!IS_WIN) throw new Error(t('updateWinOnly'));
  // backup/log/脚本全部唯一命名，旧残留删不掉也不会卡住本次更新
  const suffix = uniqueSuffix();
  const backupDir = path.join(staged.updateDir, `backup-${suffix}`);
  const logFile = path.join(staged.updateDir, `updater-${suffix}.log`);
  const scriptPath = path.join(staged.updateDir, `updater-${suffix}.ps1`);
  const launcherPath = path.join(staged.updateDir, `updater-launcher-${suffix}.cmd`);
  fs.writeFileSync(scriptPath, buildUpdaterScript(), 'ascii');

  const envVars = {
    YD_UPDATE_PID: String(pid),
    YD_APP_DIR: appDir,
    YD_STAGING_DIR: staged.stagingDir,
    YD_BACKUP_DIR: backupDir,
    YD_EXE_NAME: exeName,
    YD_LOG_FILE: logFile
  };

  // 启动器 cmd：设环境变量后隐藏启动 PowerShell 脚本。
  // cmd 文件用系统代码页写路径，中文路径在中文/意大利语系统下
  // 都可能出问题，所以路径里的非 ASCII 只出现在 exeName，
  // 其余路径若含中文则靠 chcp 65001 + UTF-8 BOM 兜底。
  const cmdLines = ['@echo off', 'chcp 65001 >nul'];
  for (const [key, value] of Object.entries(envVars)) {
    cmdLines.push(`set "${key}=${String(value).replace(/"/g, '')}"`);
  }
  cmdLines.push(
    `start "" /b powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${scriptPath}"`
  );
  fs.writeFileSync(launcherPath, '\uFEFF' + cmdLines.join('\r\n') + '\r\n', 'utf8');

  // 方式一：WMI 创建（逃出作业对象）
  const wmiOk = await new Promise((resolve) => {
    const psSingle = (s) => "'" + String(s).replace(/'/g, "''") + "'";
    const command =
      'Invoke-CimMethod -ClassName Win32_Process -MethodName Create ' +
      `-Arguments @{CommandLine=${psSingle(`cmd.exe /c "${launcherPath}"`)}} ` +
      '| Select-Object -ExpandProperty ReturnValue';
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', command],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let out = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch (_) {}
      resolve(false);
    }, 20000);
    child.stdout.on('data', (c) => { out += String(c); });
    child.on('error', () => { clearTimeout(timer); resolve(false); });
    child.on('close', () => {
      clearTimeout(timer);
      resolve(out.trim() === '0');
    });
  });
  if (wmiOk && (await waitForLog(logFile, 8000))) {
    return { logFile, backupDir, method: 'wmi' };
  }

  // 方式二：直接 detached spawn（部分环境作业对象不杀子进程时可用）
  try {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
       '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      {
        windowsHide: true,
        detached: true,
        stdio: 'ignore',
        env: Object.assign({}, process.env, envVars)
      }
    );
    child.on('error', () => {});
    child.unref();
  } catch (_) {}
  if (await waitForLog(logFile, 8000)) {
    return { logFile, backupDir, method: 'spawn' };
  }

  throw new Error(t('updaterLaunchFailed'));
}

/* Windows 路径归一化比较（大小写/斜杠不敏感） */
function normalizeExePath(p) {
  return String(p || '').replace(/\//g, '\\').toLowerCase();
}

function sameExePath(a, b) {
  return !!a && !!b && normalizeExePath(a) === normalizeExePath(b);
}

/*
 * 单实例交接：等当前进程退出后启动另一个位置的 exe（用户双击了
 * 新版文件夹里的 exe、旧版还在运行时用）。同样走 WMI 逃出作业对象，
 * 确认辅助进程存活才返回，调用方随后退出本程序。
 */
async function launchExeAfterExit(exePath, pid, userDataDir) {
  if (!IS_WIN) throw new Error(t('switchWinOnly'));
  const suffix = uniqueSuffix();
  const logFile = path.join(userDataDir, `handover-${suffix}.log`);
  const scriptPath = path.join(userDataDir, `handover-${suffix}.ps1`);
  const launcherPath = path.join(userDataDir, `handover-launcher-${suffix}.cmd`);
  const script = [
    "$ErrorActionPreference = 'Continue'",
    '$pidToWait = [int]$env:YD_UPDATE_PID',
    '$exePath = $env:YD_EXE_PATH',
    '$logFile = $env:YD_LOG_FILE',
    'function Log($m) { Add-Content -LiteralPath $logFile -Value ((Get-Date -Format o) + " " + $m) -Encoding UTF8 }',
    'Log "handover start, waiting pid $pidToWait"',
    '$deadline = (Get-Date).AddSeconds(90)',
    'while ((Get-Date) -lt $deadline) {',
    '  $p = Get-Process -Id $pidToWait -ErrorAction SilentlyContinue',
    '  if (-not $p) { break }',
    '  Start-Sleep -Milliseconds 500',
    '}',
    'Start-Sleep -Milliseconds 800',
    'Log "starting $exePath"',
    'Start-Process -FilePath $exePath -WorkingDirectory (Split-Path -Parent $exePath)',
    'Log "handover done"',
    ''
  ].join('\r\n');
  fs.writeFileSync(scriptPath, script, 'ascii');
  const envVars = {
    YD_UPDATE_PID: String(pid),
    YD_EXE_PATH: exePath,
    YD_LOG_FILE: logFile
  };
  const cmdLines = ['@echo off', 'chcp 65001 >nul'];
  for (const [key, value] of Object.entries(envVars)) {
    cmdLines.push(`set "${key}=${String(value).replace(/"/g, '')}"`);
  }
  cmdLines.push(
    `start "" /b powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${scriptPath}"`
  );
  fs.writeFileSync(launcherPath, '\uFEFF' + cmdLines.join('\r\n') + '\r\n', 'utf8');

  const wmiOk = await new Promise((resolve) => {
    const psSingle = (s) => "'" + String(s).replace(/'/g, "''") + "'";
    const command =
      'Invoke-CimMethod -ClassName Win32_Process -MethodName Create ' +
      `-Arguments @{CommandLine=${psSingle(`cmd.exe /c "${launcherPath}"`)}} ` +
      '| Select-Object -ExpandProperty ReturnValue';
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', command],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let out = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch (_) {}
      resolve(false);
    }, 20000);
    child.stdout.on('data', (c) => { out += String(c); });
    child.on('error', () => { clearTimeout(timer); resolve(false); });
    child.on('close', () => {
      clearTimeout(timer);
      resolve(out.trim() === '0');
    });
  });
  if (wmiOk && (await waitForLog(logFile, 8000))) {
    return { logFile, method: 'wmi' };
  }
  throw new Error(t('switchHelperFailed'));
}

module.exports = {
  checkForUpdate,
  compareVersions,
  downloadAndStageUpdate,
  launchUpdater,
  buildUpdaterScript,
  findStagedExe,
  robustRemove,
  cleanupStaleUpdates,
  friendlyUpdateError,
  uniqueSuffix,
  normalizeExePath,
  sameExePath,
  launchExeAfterExit
};
