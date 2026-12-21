'use strict';
/*
 * 易修下载器 - 图标生成器（原创代码，纯 Node 无依赖）
 * 设计：蓝色圆角方块 + 白色下载箭头 + 托盘线（与 assets/icon.svg 一致）。
 * 用逐像素绘制 + 4 倍超采样抗锯齿，输出多尺寸 PNG 与 Windows .ico。
 * 用法：node tools/make-icon.js
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ASSETS = path.join(__dirname, '..', 'assets');

/* 判断归一化坐标 (x,y in 0..1) 是否在图形内，返回 [r,g,b,a] */
function sample(x, y) {
  // 圆角方块：边距 16/512，圆角半径 108/512
  const m = 16 / 512;
  const r = 108 / 512;
  const inRoundedRect = (px, py, x0, y0, x1, y1, radius) => {
    if (px < x0 || px > x1 || py < y0 || py > y1) return false;
    const cx = Math.min(Math.max(px, x0 + radius), x1 - radius);
    const cy = Math.min(Math.max(py, y0 + radius), y1 - radius);
    const dx = px - cx;
    const dy = py - cy;
    return dx * dx + dy * dy <= radius * radius;
  };
  if (!inRoundedRect(x, y, m, m, 1 - m, 1 - m, r)) return [0, 0, 0, 0];

  // 白色部分：箭杆 / 箭头三角 / 托盘
  const inShaft = inRoundedRect(x, y, 220 / 512, 118 / 512, 292 / 512, 268 / 512, 14 / 512);
  const inTray = inRoundedRect(x, y, 128 / 512, 396 / 512, 384 / 512, 430 / 512, 17 / 512);
  let inHead = false;
  {
    // 三角 (146,252) (366,252) (256,368)，重心坐标判定
    const px = x * 512;
    const py = y * 512;
    const [ax, ay, bx, by, cx, cy] = [146, 252, 366, 252, 256, 368];
    const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    const a = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / d;
    const b = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / d;
    const c = 1 - a - b;
    inHead = a >= 0 && b >= 0 && c >= 0;
  }
  if (inShaft || inTray || inHead) return [255, 255, 255, 255];

  // 蓝色纵向渐变 #2f7bff -> #1b5fe0
  const t = Math.min(1, Math.max(0, (y - m) / (1 - 2 * m)));
  const lerp = (a, b) => Math.round(a + (b - a) * t);
  return [lerp(0x2f, 0x1b), lerp(0x7b, 0x5f), lerp(0xff, 0xe0), 255];
}

/* 渲染 RGBA 像素缓冲（4x 超采样） */
function render(size) {
  const SS = 4;
  const pixels = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const [sr, sg, sb, sa] = sample(
            (px + (sx + 0.5) / SS) / size,
            (py + (sy + 0.5) / SS) / size
          );
          // 预乘 alpha 累加，避免边缘色晕
          r += (sr * sa) / 255;
          g += (sg * sa) / 255;
          b += (sb * sa) / 255;
          a += sa;
        }
      }
      const n = SS * SS;
      const alpha = a / n;
      const idx = (py * size + px) * 4;
      if (alpha > 0) {
        pixels[idx] = Math.round((r / n / alpha) * 255);
        pixels[idx + 1] = Math.round((g / n / alpha) * 255);
        pixels[idx + 2] = Math.round((b / n / alpha) * 255);
      }
      pixels[idx + 3] = Math.round(alpha);
    }
  }
  return pixels;
}

/* ---------- 最小 PNG 编码器 ---------- */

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
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, pixels) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 位深
  ihdr[9] = 6; // RGBA
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // 过滤器：无
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

/* ---------- ICO 打包（内嵌 PNG，Vista+ 支持） ---------- */

function encodeIco(entries) {
  // entries: [{size, png}]
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // 类型：图标
  header.writeUInt16LE(entries.length, 4);
  let offset = 6 + entries.length * 16;
  const dirs = [];
  for (const entry of entries) {
    const dir = Buffer.alloc(16);
    dir[0] = entry.size >= 256 ? 0 : entry.size;
    dir[1] = entry.size >= 256 ? 0 : entry.size;
    dir.writeUInt16LE(1, 4); // 色平面
    dir.writeUInt16LE(32, 6); // 位深
    dir.writeUInt32LE(entry.png.length, 8);
    dir.writeUInt32LE(offset, 12);
    offset += entry.png.length;
    dirs.push(dir);
  }
  return Buffer.concat([header, ...dirs, ...entries.map((e) => e.png)]);
}

function main() {
  fs.mkdirSync(ASSETS, { recursive: true });
  const sizes = [512, 256, 128, 64, 48, 32, 16];
  const pngs = new Map();
  for (const size of sizes) {
    const png = encodePng(size, render(size));
    pngs.set(size, png);
    const name = size === 512 ? 'icon.png' : `icon-${size}.png`;
    fs.writeFileSync(path.join(ASSETS, name), png);
    console.log(`生成 assets/${name}（${png.length} 字节）`);
  }
  const ico = encodeIco(
    [256, 128, 64, 48, 32, 16].map((size) => ({ size, png: pngs.get(size) }))
  );
  fs.writeFileSync(path.join(ASSETS, 'icon.ico'), ico);
  console.log(`生成 assets/icon.ico（${ico.length} 字节）`);
}

if (require.main === module) main();
