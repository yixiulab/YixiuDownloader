'use strict';
/*
 * 易修下载器 - 自动更新（原创代码）
 *
 * 闭环：查 GitHub Releases 最新版 -> 下载便携版 zip -> 用 Release 里的
 * SHA256SUMS.txt 校验 -> 解压到 userData/updates/<版本>/staging ->
 * 写一个隐藏的 PowerShell 辅助脚本：等本进程退出后备份旧程序目录、
 * 把新版文件覆盖进去、启动新版；覆盖失败则从备份恢复旧版再启动。
 * 用户数据（任务/设置/内核）都在 userData，不在程序目录，更新不动它们。
 * 全程 windowsHide，无黑框。
 */
const fs = require('fs');
const path = require('path');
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
    throw new Error('新版没有找到 Windows 便携包，请到下载页手动下载');
  }
  const version = info.latest;
  const updateDir = path.join(userDataDir, 'updates', version);
  const zipPath = path.join(updateDir, info.zipName);
  const stagingDir = path.join(updateDir, 'staging');
  ensureDir(updateDir);

  // 1. 下载 zip（已下载且校验通过则复用，断点场景简单处理：重下）
  report({ phase: 'downloading', percent: 0, received: 0, total: info.zipSize || 0 });
  await downloadFile(info.zipUrl, zipPath, (p) => {
    report({ phase: 'downloading', percent: p.percent, received: p.received, total: p.total });
  });

  // 2. SHA256 校验（Release 资产清单）；清单拿不到或对不上都中止，保留旧版
  report({ phase: 'verifying', percent: 100 });
  if (!info.sumsUrl) throw new Error('新版缺少校验清单，已中止更新，旧版不受影响');
  const sumsText = await fetchText(info.sumsUrl);
  const expected = parseChecksumList(sumsText).get(info.zipName);
  if (!expected) throw new Error('校验清单里没有便携包条目，已中止更新，旧版不受影响');
  const actual = await sha256File(zipPath);
  if (actual !== expected) {
    try { fs.unlinkSync(zipPath); } catch (_) {}
    throw new Error('更新包校验失败（可能下载损坏），已中止更新，旧版不受影响，请重试');
  }

  // 3. 解压到 staging 并确认主程序在
  report({ phase: 'extracting', percent: 100 });
  fs.rmSync(stagingDir, { recursive: true, force: true });
  await extractArchive(zipPath, stagingDir);
  const stagedExe = findStagedExe(stagingDir);
  if (!stagedExe) throw new Error('更新包里没找到主程序，已中止更新，旧版不受影响');
  return { stagingDir, exeName: path.basename(stagedExe), version, updateDir };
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
    'Log "updater done"',
    ''
  ].join('\r\n');
}

/*
 * 启动隐藏辅助进程做替换，然后调用方应立即退出本程序。
 * appDir: 当前程序目录；exeName: 主程序文件名；pid: 本进程 pid
 */
function launchUpdater(staged, appDir, exeName, pid) {
  if (!IS_WIN) throw new Error('自动更新目前只支持 Windows 版');
  const backupDir = path.join(staged.updateDir, 'backup');
  const logFile = path.join(staged.updateDir, 'updater.log');
  const scriptPath = path.join(staged.updateDir, 'updater.ps1');
  fs.writeFileSync(scriptPath, buildUpdaterScript(), 'ascii');
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
    {
      windowsHide: true,
      detached: true,
      stdio: 'ignore',
      env: Object.assign({}, process.env, {
        YD_UPDATE_PID: String(pid),
        YD_APP_DIR: appDir,
        YD_STAGING_DIR: staged.stagingDir,
        YD_BACKUP_DIR: backupDir,
        YD_EXE_NAME: exeName,
        YD_LOG_FILE: logFile
      })
    }
  );
  child.unref();
  return { logFile, backupDir };
}

module.exports = {
  checkForUpdate,
  compareVersions,
  downloadAndStageUpdate,
  launchUpdater,
  buildUpdaterScript,
  findStagedExe
};
