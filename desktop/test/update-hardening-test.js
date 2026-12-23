'use strict';
/* v0.1.5 更新加固单测：残留目录清理、只读文件、错误中文化、唯一 staging */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  robustRemove,
  cleanupStaleUpdates,
  friendlyUpdateError,
  uniqueSuffix,
  buildUpdaterScript,
  sameExePath
} = require('../lib/update');

let passed = 0;
function ok(name) {
  passed++;
  console.log('PASS', name);
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yd-hardening-'));
  const userData = path.join(tmp, 'userData');
  const updates = path.join(userData, 'updates');

  // 模拟用户场景：旧版本目录里有非空 staging/resources + 只读文件
  const oldStaging = path.join(updates, '0.1.4', 'staging', 'resources');
  fs.mkdirSync(oldStaging, { recursive: true });
  const roFile = path.join(oldStaging, 'app.asar');
  fs.writeFileSync(roFile, 'x'.repeat(1024));
  fs.chmodSync(roFile, 0o444);
  fs.writeFileSync(path.join(updates, '0.1.4', 'updater-123.log'), 'log line\n');

  // 未来版本目录：staging 残留应清，zip 应保留供重试复用
  const futureStaging = path.join(updates, '0.1.6', 'staging', 'resources');
  fs.mkdirSync(futureStaging, { recursive: true });
  fs.writeFileSync(path.join(futureStaging, 'leftover.txt'), 'junk');
  const futureZip = path.join(updates, '0.1.6', 'YixiuDownloader-0.1.6-win-x64.zip');
  fs.writeFileSync(futureZip, 'zip-bytes');

  // updates 根目录残留
  fs.mkdirSync(path.join(updates, 'staging-999', 'resources'), { recursive: true });
  fs.writeFileSync(path.join(updates, 'staging-999', 'resources', 'a.txt'), 'a');

  const summary = await cleanupStaleUpdates(userData, '0.1.5', () => {});
  assert.ok(!fs.existsSync(path.join(updates, '0.1.4')), '旧版本目录应整删');
  assert.ok(fs.existsSync(path.join(updates, 'last-updater.log')), '旧日志应保留一份');
  assert.ok(!fs.existsSync(path.join(updates, '0.1.6', 'staging')), '未来版 staging 残留应清');
  assert.ok(fs.existsSync(futureZip), '未来版 zip 应保留');
  assert.ok(!fs.existsSync(path.join(updates, 'staging-999')), '根目录残留应清');
  assert.strictEqual(summary.failed.length, 0);
  ok('启动清理：旧版整删、未来版只清 staging 留 zip、根残留清');

  // robustRemove 处理只读嵌套目录
  const roDir = path.join(tmp, 'ro', 'a', 'b');
  fs.mkdirSync(roDir, { recursive: true });
  const ro2 = path.join(roDir, 'f.txt');
  fs.writeFileSync(ro2, 'data');
  fs.chmodSync(ro2, 0o444);
  assert.strictEqual(await robustRemove(path.join(tmp, 'ro')), true);
  assert.ok(!fs.existsSync(path.join(tmp, 'ro')));
  ok('robustRemove 删只读嵌套目录');

  // robustRemove 不存在路径不抛错
  assert.strictEqual(await robustRemove(path.join(tmp, 'nope')), true);
  ok('robustRemove 不存在路径返回 true');

  // 错误中文化
  const enotempty = new Error(
    "ENOTEMPTY: directory not empty, rmdir 'C:\\Users\\at\\AppData\\Roaming\\yixiu-downloader\\updates\\0.1.4\\staging\\resources'"
  );
  const friendly = friendlyUpdateError(enotempty);
  assert.ok(friendly.includes('临时文件清理不掉'), friendly);
  assert.ok(!friendly.includes('ENOTEMPTY'), friendly);
  ok('ENOTEMPTY 翻译成中文且不带原始报错');

  assert.ok(friendlyUpdateError(new Error('fetch failed')).includes('网络'));
  ok('网络错误翻译成中文');

  const own = '更新包校验失败（可能下载损坏），已中止更新，旧版不受影响，请重试';
  assert.strictEqual(friendlyUpdateError(new Error(own)), own);
  ok('自有中文错误原样保留');

  // 唯一后缀不重复
  const suffixes = new Set(Array.from({ length: 200 }, () => uniqueSuffix()));
  assert.strictEqual(suffixes.size, 200);
  ok('uniqueSuffix 200 次不重复');

  // 更新脚本成功后清 staging
  assert.ok(buildUpdaterScript().includes('staging cleaned'));
  ok('更新脚本含 staging 清理');

  // 单实例路径比较：同路径不弹窗，不同路径才交接
  assert.ok(sameExePath('C:\\Apps\\易修下载器.exe', 'c:/apps/易修下载器.exe'));
  assert.ok(!sameExePath('C:\\Old\\易修下载器.exe', 'C:\\New\\易修下载器.exe'));
  assert.ok(!sameExePath('', 'C:\\New\\易修下载器.exe'));
  ok('sameExePath 大小写/斜杠不敏感、不同目录判不同');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n结果：通过 ${passed}，失败 0`);
}

main().catch((err) => {
  console.error('FAIL', err);
  process.exit(1);
});
