#!/usr/bin/env node
/* =====================================================================
 *  Tao icon PWA (PNG) ma khong can them dependency nao.
 *  ---------------------------------------------------------------------
 *  Chi dung 'fs' + 'zlib' co san trong Node. Tranh sharp/canvas vi cac
 *  thu vien nay can native build (node-gyp) rat de loi tren Windows.
 *
 *  Chay 1 lan: node scripts/gen-icons.js
 *  Ket qua ghi vao server/public/icons/*.png
 * ===================================================================== */
'use strict';

const fs   = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT_DIR = path.join(__dirname, '..', 'server', 'public', 'icons');

/* ---------------------------------------------------------------------
 *  CRC32 (chuan PNG/zlib, poly 0xEDB88320) - viet tay vi khong co ham
 *  CRC32 cong khai trong module 'zlib' cua Node.
 * ------------------------------------------------------------------ */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/* ---------------------------------------------------------------------
 *  Dong goi 1 buffer RGBA (width*height*4 byte) thanh file PNG hop le.
 * ------------------------------------------------------------------ */
function encodePng(width, height, rgba) {
  const SIGNATURE = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8]  = 8;   // bit depth
  ihdr[9]  = 6;   // color type: RGBA
  ihdr[10] = 0;   // compression method
  ihdr[11] = 0;   // filter method
  ihdr[12] = 0;   // interlace: none

  // Moi scanline phai co 1 byte filter dung truoc (0 = "None").
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------------------------------------------------------------------
 *  Ve icon camera don gian: nen dam + vien tron (than may) + ong kinh.
 *  padScale < 1 thu nho noi dung vao giua de danh "safe zone" cho icon
 *  maskable (Android co the cat icon theo hinh tron/vuong bo tron).
 * ------------------------------------------------------------------ */
function drawIcon(size, { padScale = 1, opaque = false } = {}) {
  const BG     = [14, 17, 22, 255];     // #0e1116 - trung voi --bg cua trang
  const BODY   = [68, 147, 248, 255];   // #4493f8 - trung voi --accent
  const LENS_OUT = [230, 237, 243, 255]; // #e6edf3 - trung voi --fg
  const LENS_IN  = [14, 17, 22, 255];

  const rgba = Buffer.alloc(size * size * 4);
  const cx = size / 2, cy = size / 2;

  // Kich thuoc than may + ong kinh, thu theo padScale cho vung maskable.
  const bodyW = size * 0.62 * padScale;
  const bodyH = size * 0.42 * padScale;
  const bodyR = size * 0.06 * padScale;        // ban kinh bo goc
  const lensOuterR = size * 0.20 * padScale;
  const lensInnerR = size * 0.11 * padScale;

  const bx0 = cx - bodyW / 2, bx1 = cx + bodyW / 2;
  const by0 = cy - bodyH / 2, by1 = cy + bodyH / 2;

  function setPixel(x, y, rgbaColor) {
    const i = (y * size + x) * 4;
    rgba[i] = rgbaColor[0]; rgba[i + 1] = rgbaColor[1];
    rgba[i + 2] = rgbaColor[2]; rgba[i + 3] = opaque ? 255 : rgbaColor[3];
  }

  function roundedRectContains(x, y) {
    const dx = Math.max(bx0 - x, 0, x - bx1);
    const dy = Math.max(by0 - y, 0, y - by1);
    if (dx === 0 || dy === 0) return dx * dx + dy * dy <= bodyR * bodyR || (dx <= bodyR && dy <= bodyR);
    // Goc: kiem tra khoang cach toi tam bo goc gan nhat
    const cornerX = x < bx0 ? bx0 : (x > bx1 ? bx1 : x);
    const cornerY = y < by0 ? by0 : (y > by1 ? by1 : y);
    const ddx = x - cornerX, ddy = y - cornerY;
    return ddx * ddx + ddy * ddy <= bodyR * bodyR;
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dxLens = x - cx, dyLens = y - cy;
      const distLens = Math.sqrt(dxLens * dxLens + dyLens * dyLens);

      let color = BG;
      if (x >= bx0 - bodyR && x <= bx1 + bodyR && y >= by0 - bodyR && y <= by1 + bodyR
          && roundedRectContains(x, y)) {
        color = BODY;
      }
      if (distLens <= lensOuterR) color = LENS_OUT;
      if (distLens <= lensInnerR) color = LENS_IN;

      setPixel(x, y, color);
    }
  }
  return rgba;
}

function writeIcon(filename, size, opts) {
  const rgba = drawIcon(size, opts);
  const png = encodePng(size, size, rgba);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, filename), png);
  console.log(`[icons] ${filename}  (${size}x${size}, ${png.length} byte)`);
}

writeIcon('icon-192.png', 192, {});
writeIcon('icon-512.png', 512, {});
// Maskable: Android co the cat icon theo hinh khac - thu noi dung vao
// "safe zone" ~80% o giua. https://web.dev/maskable-icon/
writeIcon('icon-maskable-512.png', 512, { padScale: 0.7 });
// apple-touch-icon: iOS khong hieu alpha, bat buoc phai opaque.
writeIcon('apple-touch-icon.png', 180, { opaque: true });

console.log('[icons] Xong. Mo thu 1 file trong trinh duyet/explorer de kiem tra truoc khi dung.');
