'use strict';
/* v0.1.1 新增逻辑单测：乱码任务名修复、yt-dlp UTF-8 参数、更新脚本 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { TaskManager } = require('../lib/tasks');
const { buildArgs } = require('../lib/ytdlp');
const { buildUpdaterScript, compareVersions } = require('../lib/update');

let passed = 0;
function ok(name, fn) {
  fn();
  passed++;
  console.log('PASS', name);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yd-test-'));
const tm = new TaskManager({
  dataDir: tmp,
  getSettings: () => ({ downloadDir: tmp, connections: 16 }),
  aria2: {},
  ytdlp: {},
  log: () => {}
});

ok('乱码任务名按落盘文件找回真名', () => {
  const realName = 'GPT-6.3 Astra 深度解析 AI 新模型.mp4';
  fs.writeFileSync(path.join(tmp, realName), Buffer.alloc(1000));
  const task = {
    filename: 'GPT-6.3 Astra ��� AI ���.mp4',
    dir: tmp,
    total: 1050
  };
  assert.strictEqual(tm._repairGarbledFilename(task), true);
  assert.strictEqual(task.filename, realName);
});

ok('多个候选时不猜', () => {
  fs.writeFileSync(path.join(tmp, '另一个 AI 视频.mp4'), Buffer.alloc(1000));
  const task = { filename: '��� AI ���.mp4', dir: tmp, total: 1000 };
  assert.strictEqual(tm._repairGarbledFilename(task), false);
});

ok('吞字任务名（cp1252 无 �）也能找回真名', () => {
  const realName = '打铁花表演视频 Datiehua Show.webm';
  fs.writeFileSync(path.join(tmp, realName), Buffer.alloc(2000));
  const task = {
    filename: ' Datiehua Show.webm',
    dir: tmp,
    total: 2000,
    engine: 'yt-dlp',
    status: 'done'
  };
  assert.strictEqual(tm._repairGarbledFilename(task), true);
  assert.strictEqual(task.filename, realName);
});

ok('Drive 中文名乱码任务与落盘文件一并改名', () => {
  const realName = '最新短剧TikTok（第1集）2026-12-27.mp4';
  const mojibake = Buffer.from(realName, 'utf8').toString('latin1');
  fs.writeFileSync(path.join(tmp, mojibake), Buffer.alloc(3000));
  const task = {
    filename: mojibake,
    partName: mojibake + '.part',
    dir: tmp,
    total: 3000,
    engine: 'aria2',
    status: 'done'
  };
  assert.strictEqual(tm._repairGarbledFilename(task), true);
  assert.strictEqual(task.filename, realName);
  assert.ok(fs.existsSync(path.join(tmp, realName)));
  assert.ok(!fs.existsSync(path.join(tmp, mojibake)));
});

ok('正常任务名不动', () => {
  const task = { filename: '正常名字.mp4', dir: tmp, total: 1 };
  assert.strictEqual(tm._repairGarbledFilename(task), false);
  assert.strictEqual(task.filename, '正常名字.mp4');
});

ok('不带 filename 时从 URL 猜中文名', () => {
  const { filenameFromUrl } = require('../lib/util');
  assert.strictEqual(
    filenameFromUrl('https://example.com/%E6%89%93%E9%93%81%E8%8A%B1.webm'),
    '打铁花.webm'
  );
  // tasks.create 的判空逻辑：空 filename 不能先被 sanitize 成 download
  const { sanitizeFilename } = require('../lib/util');
  assert.strictEqual(sanitizeFilename('', ''), 'download'); // 记录兜底行为
});

ok('yt-dlp 参数强制 UTF-8 输出', () => {
  const args = buildArgs(
    { url: 'https://example.com/v', dir: tmp, quality: 'best', kind: 'video-platform' },
    ''
  );
  const i = args.indexOf('--encoding');
  assert.ok(i >= 0 && args[i + 1] === 'utf-8');
});

ok('更新脚本含等待/备份/覆盖/回滚/重启且纯 ASCII', () => {
  const script = buildUpdaterScript();
  for (const needle of ['Get-Process', 'robocopy', 'rolling back', 'Start-Process']) {
    assert.ok(script.includes(needle), needle);
  }
  assert.ok(!/[^\x00-\x7F]/.test(script), '脚本应为纯 ASCII');
});

ok('版本比较', () => {
  assert.strictEqual(compareVersions('0.1.1', '0.1.0'), 1);
  assert.strictEqual(compareVersions('v0.1.1', '0.1.1'), 0);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：通过 ${passed}，失败 0`);
