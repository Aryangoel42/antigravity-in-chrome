import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ICONS_DIR = path.join(ROOT, 'extension', 'icons');
const PLUGIN_ASSETS_DIR = path.join(ROOT, 'antigravity-plugin', 'assets');

fs.mkdirSync(ICONS_DIR, { recursive: true });
fs.mkdirSync(PLUGIN_ASSETS_DIR, { recursive: true });

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function renderIconPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const radius = size * 0.44;
  const cornerR = size * 0.24;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 4;

      // Rounded-square SDF for badge background
      const qx = Math.abs(x - cx) - (radius - cornerR);
      const qy = Math.abs(y - cy) - (radius - cornerR);
      const sd =
        Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - cornerR;

      if (sd > 1) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      const alpha = sd < 0 ? 1 : Math.max(0, 1 - sd);
      const t = (x + y) / (2 * size);
      // Indigo (#6366f1) -> Cyan (#38bdf8) gradient
      let r = Math.round(99 * (1 - t) + 56 * t);
      let g = Math.round(102 * (1 - t) + 189 * t);
      let b = Math.round(241 * (1 - t) + 248 * t);

      // Draw crisp stylized "A" + orbital ring
      const nx = (x - cx) / (size * 0.36);
      const ny = (y - cy) / (size * 0.36);
      const dist = Math.hypot(nx, ny);

      // Orbit ring
      const onRing = Math.abs(dist - 0.72) < 0.11 && ny > -0.25;
      // Stylized peak "A"
      const leftLeg = Math.abs(nx + (ny + 0.55) * 0.48) < 0.14 && ny >= -0.55 && ny <= 0.55;
      const rightLeg = Math.abs(nx - (ny + 0.55) * 0.48) < 0.14 && ny >= -0.55 && ny <= 0.55;
      const crossbar = Math.abs(ny - 0.12) < 0.1 && Math.abs(nx) <= 0.32;

      if (leftLeg || rightLeg || crossbar) {
        r = 255;
        g = 255;
        b = 255;
      } else if (onRing) {
        r = Math.min(255, Math.round(r * 0.4 + 224 * 0.6));
        g = Math.min(255, Math.round(g * 0.4 + 242 * 0.6));
        b = Math.min(255, Math.round(b * 0.4 + 254 * 0.6));
      }

      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = Math.round(alpha * 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

for (const sz of [16, 32, 48, 128]) {
  fs.writeFileSync(path.join(ICONS_DIR, `icon${sz}.png`), renderIconPng(sz));
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <defs>
    <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#6366f1"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>
  </defs>
  <rect x="12" y="12" width="104" height="104" rx="26" fill="url(#g)"/>
  <path d="M64 32 L92 94 L79 94 L72 78 L56 78 L49 94 L36 94 Z M64 52 L59 67 L69 67 Z" fill="#ffffff"/>
  <path d="M30 74 A38 38 0 0 0 98 74" fill="none" stroke="#e0f2fe" stroke-width="5" stroke-linecap="round" opacity="0.85"/>
</svg>
`;
fs.writeFileSync(path.join(PLUGIN_ASSETS_DIR, 'logo.svg'), svg, 'utf8');
console.log('Generated PNG icons (16, 32, 48, 128) and plugin SVG logo.');
