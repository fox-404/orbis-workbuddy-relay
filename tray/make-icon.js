'use strict';
/**
 * 生成 orbis.ico（64×64，32bpp，纯 Node 手写 ICO，无外部依赖）。
 * 用于桌面/开始菜单快捷方式与托盘图标源文件；运行：node tray/make-icon.js
 */
const fs = require('fs');
const path = require('path');

const W = 64, H = 64;
const xor = Buffer.alloc(W * H * 4); // BGRA, 自底向上
const and = Buffer.alloc(H * 8);     // 1bpp mask, 自底向上

function setPixel(x, y, r, g, b, a) {
  if (x < 0 || x >= W || y < 0 || y >= H) return;
  const row = H - 1 - y;
  const off = (row * W + x) * 4;
  xor[off] = b; xor[off + 1] = g; xor[off + 2] = r; xor[off + 3] = a;
}

for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const dx = x - 31.5, dy = y - 31.5;
    const d = Math.sqrt(dx * dx + dy * dy);
    // 深蓝圆盘
    if (d <= 29) {
      setPixel(x, y, 26, 86, 156, 255);
      // 白色圆环
      if (d >= 13 && d <= 18) setPixel(x, y, 255, 255, 255, 255);
    }
    // 右下绿点（在线状态）
    const gx = x - 50, gy = y - 50;
    if (gx * gx + gy * gy <= 8 * 8) setPixel(x, y, 46, 204, 113, 255);
  }
}

const dib = Buffer.alloc(40);
dib.writeUInt32LE(40, 0);
dib.writeInt32LE(W, 4);
dib.writeInt32LE(H * 2, 8);
dib.writeUInt16LE(1, 12);
dib.writeUInt16LE(32, 14);
dib.writeUInt32LE(0, 16);
dib.writeUInt32LE(xor.length + and.length, 20);

const image = Buffer.concat([dib, xor, and]);
const header = Buffer.alloc(22);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(1, 4);
header[6] = W; header[7] = H;
header[8] = 0; header[9] = 0;
header.writeUInt16LE(1, 10);
header.writeUInt16LE(32, 12);
header.writeUInt32LE(image.length, 14);
header.writeUInt32LE(22, 18);

const out = path.join(__dirname, 'orbis.ico');
fs.writeFileSync(out, Buffer.concat([header, image]));
console.log('wrote', out, fs.statSync(out).size, 'bytes');
