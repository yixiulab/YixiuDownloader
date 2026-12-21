'use strict';
/*
 * 对 desktop 下全部 JS 文件逐个跑 node --check（原创小工具）。
 * 用法：node tools/check-syntax.js
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', 'dist']);

function collect(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) collect(path.join(dir, entry.name), out);
    } else if (entry.name.endsWith('.js')) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

const files = collect(ROOT, []).sort();
let failed = 0;
for (const file of files) {
  const rel = path.relative(ROOT, file);
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    console.log(`OK   ${rel}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${rel}`);
    console.log(String(err.stderr || err.message));
  }
}
console.log(`共 ${files.length} 个 JS 文件，失败 ${failed} 个`);
process.exit(failed ? 1 : 0);
