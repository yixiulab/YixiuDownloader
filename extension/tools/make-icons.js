// 易修下载器图标生成器：Node 纯代码绘制 PNG（无第三方依赖，原创图形）
// 图形：蓝色圆角方块 + 白色下载箭头（竖杆+三角箭头）+ 底部托盘线。
// 用法：node tools/make-icons.js  -> 生成 icons/icon16.png / icon48.png / icon128.png
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BLUE = [37, 99, 235]; // #2563eb
const WHITE = [255, 255, 255];

// 归一化坐标（0..1）下的形状判定
function inRoundedRect(x, y, x0, y0, x1, y1, r) {
  const cx = Math.max(x0 + r, Math.min(x, x1 - r));
  const cy = Math.max(y0 + r, Math.min(y, y1 - r));
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r && x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

function inTriangle(x, y, ax, ay, bx, by, cx, cy) {
  const sign = (px, py, qx, qy, rx, ry) => (px - rx) * (qy - ry) - (qx - rx) * (py - ry);
  const d1 = sign(x, y, ax, ay, bx, by);
  const d2 = sign(x, y, bx, by, cx, cy);
  const d3 = sign(x, y, cx, cy, ax, ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function sample(x, y) {
  // 返回 [r,g,b,a]，背景透明
  if (!inRoundedRect(x, y, 0.016, 0.016, 0.984, 0.984, 0.22)) return [0, 0, 0, 0];
  const shaft = inRoundedRect(x, y, 0.4375, 0.1875, 0.5625, 0.484, 0.023);
  const head = inTriangle(x, y, 0.281, 0.4375, 0.719, 0.4375, 0.5, 0.6875);
  const tray = inRoundedRect(x, y, 0.25, 0.766, 0.75, 0.836, 0.035);
  const rgb = shaft || head || tray ? WHITE : BLUE;
  return [...rgb, 255];
}

function render(size) {
  const SS = 8; // 每像素 8x8 超采样抗锯齿
  const raw = Buffer.alloc(size * (1 + size * 4));
  let offset = 0;
  for (let py = 0; py < size; py++) {
    raw[offset++] = 0; // PNG 行过滤器：None
    for (let px = 0; px < size; px++) {
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const [sr, sg, sb, sa] = sample(
            (px + (sx + 0.5) / SS) / size,
            (py + (sy + 0.5) / SS) / size,
          );
          // 预乘 alpha 累加，避免透明边缘渗色
          r += sr * sa; g += sg * sa; b += sb * sa; a += sa;
        }
      }
      const n = SS * SS;
      const alpha = a / n;
      raw[offset++] = a ? Math.round(r / a) : 0;
      raw[offset++] = a ? Math.round(g / a) : 0;
      raw[offset++] = a ? Math.round(b / a) : 0;
      raw[offset++] = Math.round(alpha);
    }
  }
  return raw;
}

// ---- 最小 PNG 编码（IHDR + IDAT + IEND）----
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 位深
  ihdr[9] = 6; // 颜色类型 RGBA
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(render(size), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'icons');
mkdirSync(outDir, { recursive: true });
for (const size of [16, 48, 128]) {
  const file = join(outDir, `icon${size}.png`);
  writeFileSync(file, encodePng(size));
  console.log(`wrote ${file}`);
}
