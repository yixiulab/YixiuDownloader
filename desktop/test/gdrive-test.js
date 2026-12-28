'use strict';
/*
 * Google Drive 直下单测：链接解析/直下地址/文件名/确认页/文件夹解析
 * 为离线用例；真实公开文件探活在 GD_LIVE=1 时跑（需网络）。
 * 运行：node test/gdrive-test.js
 */
const assert = require('assert');
const g = require('../lib/gdrive');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}: ${err.message}`);
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}: ${err.message}`);
  }
}

const ID = '1AbC_dEfGhIjKlMnOpQrStUvWxYz0123';

check('文件链接各种形态', () => {
  for (const url of [
    `https://drive.google.com/file/d/${ID}/view?usp=sharing`,
    `https://drive.google.com/file/d/${ID}/preview`,
    `https://drive.google.com/open?id=${ID}`,
    `https://drive.google.com/uc?id=${ID}&export=download`,
    `https://drive.usercontent.google.com/download?id=${ID}&export=download`
  ]) {
    assert.deepStrictEqual(g.parseDriveUrl(url), { type: 'file', id: ID }, url);
  }
});

check('文件夹链接', () => {
  assert.deepStrictEqual(
    g.parseDriveUrl(`https://drive.google.com/drive/folders/${ID}?usp=sharing`),
    { type: 'folder', id: ID }
  );
  assert.deepStrictEqual(
    g.parseDriveUrl(`https://drive.google.com/drive/u/0/folders/${ID}`),
    { type: 'folder', id: ID }
  );
});

check('Docs/Sheets/Slides 链接与导出格式', () => {
  assert.deepStrictEqual(
    g.parseDriveUrl(`https://docs.google.com/document/d/${ID}/edit`),
    { type: 'doc', docType: 'document', id: ID }
  );
  assert.ok(g.directUrl({ type: 'doc', docType: 'document', id: ID }).includes('format=docx'));
  assert.ok(g.directUrl({ type: 'doc', docType: 'spreadsheets', id: ID }).includes('format=xlsx'));
  assert.ok(g.directUrl({ type: 'doc', docType: 'presentation', id: ID }).includes('format=pptx'));
});

check('非 Drive 链接返回 null，Drive 页面链接 unsupported', () => {
  assert.strictEqual(g.parseDriveUrl('https://example.com/file.zip'), null);
  assert.strictEqual(g.parseDriveUrl('https://www.youtube.com/watch?v=abc'), null);
  assert.strictEqual(g.parseDriveUrl('not a url'), null);
  assert.strictEqual(g.parseDriveUrl('https://drive.google.com/drive/my-drive').type, 'unsupported');
});

check('文件直下地址', () => {
  const url = g.directUrl({ type: 'file', id: ID });
  assert.ok(url.startsWith('https://drive.usercontent.google.com/download?'));
  assert.ok(url.includes(`id=${ID}`));
  assert.ok(url.includes('export=download'));
  assert.ok(url.includes('confirm=t'));
});

check('Content-Disposition 文件名（含 UTF-8）', () => {
  assert.strictEqual(
    g.filenameFromDisposition('attachment; filename="spam.txt"'),
    'spam.txt'
  );
  assert.strictEqual(
    g.filenameFromDisposition("attachment; filename*=UTF-8''%E6%B5%8B%E8%AF%95.pdf"),
    '测试.pdf'
  );
  assert.strictEqual(g.filenameFromDisposition(''), '');
  // Drive 在 filename= 里直接放 UTF-8 字节，Node 按 Latin-1 解码
  // 响应头（v0.1.7 中文名乱码根因）：模拟该字节流必须还原中文
  const name = '最新短剧TikTok（第1集）2026-12-27.mp4';
  const headerAsNodeSees = Buffer.from(
    `attachment; filename="${name}"`,
    'utf8'
  ).toString('latin1');
  assert.strictEqual(g.filenameFromDisposition(headerAsNodeSees), name);
  // 百分号编码的 filename=
  assert.strictEqual(
    g.filenameFromDisposition(
      `attachment; filename="${encodeURIComponent('中文 文件.pdf')}"`
    ),
    '中文 文件.pdf'
  );
  // 正常西文名不误伤
  assert.strictEqual(
    g.filenameFromDisposition('attachment; filename="café résumé.pdf"'),
    'café résumé.pdf'
  );
});

check('病毒扫描确认页表单解析', () => {
  const html =
    '<form id="download-form" action="https://drive.usercontent.google.com/download" method="get">' +
    '<input type="hidden" name="id" value="ABC123">' +
    '<input type="hidden" name="export" value="download">' +
    '<input type="hidden" name="confirm" value="t">' +
    '<input type="hidden" name="uuid" value="u-u-i-d"></form>';
  const url = g.confirmUrlFromHtml(html, 'https://drive.google.com/');
  assert.ok(url.includes('uuid=u-u-i-d'));
  assert.ok(url.includes('confirm=t'));
});

check('文件夹页面条目解析', () => {
  const html =
    '<div class="flip-entry" id="entry-FOLDERID12345" tabindex="0">' +
    '<a href="https://drive.google.com/drive/folders/FOLDERID12345">' +
    '<div class="flip-entry-title">子文件夹</div></a></div>' +
    '<div class="flip-entry" id="entry-FILEID1234567" tabindex="0">' +
    '<a href="https://drive.google.com/file/d/FILEID1234567/view">' +
    '<div class="flip-entry-title">a &amp; b.txt</div></a></div>';
  const entries = g.parseFolderHtml(html);
  assert.strictEqual(entries.length, 2);
  assert.strictEqual(entries[0].isFolder, true);
  assert.strictEqual(entries[1].isFolder, false);
  assert.strictEqual(entries[1].name, 'a & b.txt');
});

(async () => {
  if (process.env.GD_LIVE === '1') {
    await checkAsync('真实公开文件探活（spam.txt）', async () => {
      const inputs = await g.expandDriveInput({
        url: 'https://drive.google.com/file/d/0B9P1L--7Wd2vU3VUVlFnbTgtS2c/view?usp=sharing'
      });
      assert.strictEqual(inputs.length, 1);
      assert.strictEqual(inputs[0].filename, 'spam.txt');
      assert.ok(inputs[0].size > 0);
      assert.ok(inputs[0].url.includes('drive.usercontent.google.com'));
    });
    await checkAsync('无效文件 ID 报错 driveNotFound', async () => {
      await assert.rejects(
        g.expandDriveInput({
          url: 'https://drive.google.com/file/d/1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/view'
        }),
        (err) => err.code === 'driveNotFound' || err.code === 'drivePrivate'
      );
    });
    await checkAsync('真实公开文件夹展开', async () => {
      const { files } = await g.listFolderFiles('15uNXeRBIhVvZJIhL4yTw4IsStMhUaaxl');
      assert.ok(files.length > 0, 'files=' + files.length);
      assert.ok(files.some((f) => f.name === 'spam.txt'));
    });
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
