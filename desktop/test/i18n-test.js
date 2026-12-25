'use strict';
/* v0.1.6 三语界面单测：文案表完整性、语言解析、占位符、更新错误本地化 */
const assert = require('assert');
const i18n = require('../lib/i18n');
const { friendlyUpdateError } = require('../lib/update');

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

check('三语文案表 key 完全一致且非空', () => {
  const zhKeys = Object.keys(i18n.DICT.zh).sort();
  for (const loc of ['en', 'it']) {
    assert.deepStrictEqual(Object.keys(i18n.DICT[loc]).sort(), zhKeys, loc);
  }
  for (const loc of i18n.SUPPORTED) {
    for (const [key, value] of Object.entries(i18n.DICT[loc])) {
      assert.ok(typeof value === 'string' && value.length > 0, `${loc}.${key}`);
    }
  }
});

check('占位符三语一致', () => {
  const placeholders = (s) =>
    [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  for (const key of Object.keys(i18n.DICT.zh)) {
    const base = placeholders(i18n.DICT.zh[key]);
    assert.strictEqual(placeholders(i18n.DICT.en[key]), base, `en.${key}`);
    assert.strictEqual(placeholders(i18n.DICT.it[key]), base, `it.${key}`);
  }
});

check('系统语言归一与 auto 解析', () => {
  assert.strictEqual(i18n.normalizeLocale('zh-CN'), 'zh');
  assert.strictEqual(i18n.normalizeLocale('it-IT'), 'it');
  assert.strictEqual(i18n.normalizeLocale('en-US'), 'en');
  assert.strictEqual(i18n.normalizeLocale('fr-FR'), 'en');
  assert.strictEqual(i18n.resolveLanguage('auto', 'it-IT'), 'it');
  assert.strictEqual(i18n.resolveLanguage('zh', 'it-IT'), 'zh');
  assert.strictEqual(i18n.resolveLanguage('bad', 'zh-CN'), 'zh');
  assert.strictEqual(i18n.resolveLanguage(undefined, 'en-GB'), 'en');
});

check('t() 占位符替换与回落', () => {
  assert.strictEqual(
    i18n.t('taskSummary', { total: 3, active: 1, done: 2 }, 'en'),
    '3 total · 1 active · 2 done'
  );
  assert.strictEqual(i18n.t('no-such-key', null, 'en'), 'no-such-key');
});

check('合规提示三语齐全', () => {
  assert.ok(i18n.DICT.zh.legalNotice.includes('仅下载你有权保存的内容'));
  assert.ok(i18n.DICT.en.legalNotice.includes('right to save'));
  assert.ok(i18n.DICT.it.legalNotice.includes('diritto di salvare'));
});

check('更新错误按当前语言本地化', () => {
  i18n.setLocale('en');
  assert.ok(friendlyUpdateError(new Error('fetch failed')).includes('update server'));
  assert.strictEqual(
    friendlyUpdateError(new Error(i18n.t('updateChecksumFailed'))),
    i18n.t('updateChecksumFailed')
  );
  i18n.setLocale('it');
  assert.ok(friendlyUpdateError(new Error('ENOTEMPTY: dir not empty')).includes('Aggiornamento'));
  i18n.setLocale('zh');
  assert.ok(friendlyUpdateError(new Error('fetch failed')).includes('网络'));
});

console.log(`\n结果：通过 ${passed}，失败 ${failed}`);
process.exit(failed ? 1 : 0);
