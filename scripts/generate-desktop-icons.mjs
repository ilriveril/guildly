import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const buildDir = path.join(repoRoot, 'packages', 'desktop', 'build');
const webIconSvgPath = path.join(repoRoot, 'packages', 'client', 'public', 'icons', 'icon.svg');
const baseWebIconSvg = fs.readFileSync(webIconSvgPath, 'utf8');

fs.mkdirSync(buildDir, { recursive: true });

function withSvgOverlay(svg, overlaySvg = '') {
  if (!overlaySvg) return svg;
  return svg.replace(/<\/svg>\s*$/i, `${overlaySvg}\n</svg>`);
}

function buildStatusDotOverlay(fillColor, ringColor = '#05070b') {
  return `
  <circle cx="396" cy="396" r="106" fill="${ringColor}" />
  <circle cx="396" cy="396" r="80" fill="${fillColor}" />
  `;
}

function buildTaskbarBadgeSvg(label) {
  const fontSize = label.length > 1 ? 14 : 19;
  const yOffset = label.length > 1 ? 21 : 22.5;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32">
  <circle cx="16" cy="16" r="14.5" fill="#e11d48" stroke="#ffffff" stroke-width="2" />
  <text x="16" y="${yOffset}" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-weight="800" font-size="${fontSize}" fill="#ffffff">${label}</text>
</svg>`;
}

/**
 * Encodes a square RGBA pixel buffer into a 32-bit BGRA BMP DIB + 1-bit AND mask
 * suitable for Windows ICO frames smaller than 256x256.
 */
function encodeRgbaToBmpDib(rgba, size) {
  const headerSize = 40;
  const xorSize = size * size * 4;
  const andRowBytes = Math.ceil(size / 32) * 4;
  const andSize = andRowBytes * size;
  const buf = Buffer.alloc(headerSize + xorSize + andSize);

  // BITMAPINFOHEADER
  buf.writeUInt32LE(40, 0);
  buf.writeInt32LE(size, 4);
  buf.writeInt32LE(size * 2, 8);
  buf.writeUInt16LE(1, 12);
  buf.writeUInt16LE(32, 14);
  buf.writeUInt32LE(0, 16);
  buf.writeUInt32LE(xorSize + andSize, 20);

  for (let dstRow = 0; dstRow < size; dstRow += 1) {
    const srcY = size - 1 - dstRow;
    for (let x = 0; x < size; x += 1) {
      const srcIdx = (srcY * size + x) * 4;
      const dstIdx = headerSize + (dstRow * size + x) * 4;
      const r = rgba[srcIdx];
      const g = rgba[srcIdx + 1];
      const b = rgba[srcIdx + 2];
      const a = rgba[srcIdx + 3];

      buf[dstIdx] = b;
      buf[dstIdx + 1] = g;
      buf[dstIdx + 2] = r;
      buf[dstIdx + 3] = a;

      if (a === 0) {
        const andOffset = headerSize + xorSize + dstRow * andRowBytes + (x >> 3);
        buf[andOffset] |= 0x80 >> (x % 8);
      }
    }
  }

  return buf;
}

/**
 * Packs an array of `{ size, buffer }` ICO frame buffers (BMP DIB or PNG) into a valid Windows ICO binary.
 */
function encodeFramesToIco(frames) {
  const count = frames.length;
  const headerSize = 6;
  const dirEntrySize = 16;
  const dataOffsetStart = headerSize + count * dirEntrySize;

  let totalDataBytes = 0;
  for (const frame of frames) {
    totalDataBytes += frame.buffer.length;
  }

  const out = Buffer.alloc(dataOffsetStart + totalDataBytes);
  // ICONDIR header
  out.writeUInt16LE(0, 0); // reserved
  out.writeUInt16LE(1, 2); // type: 1 = ICO
  out.writeUInt16LE(count, 4);

  let currentOffset = dataOffsetStart;
  for (let i = 0; i < count; i += 1) {
    const { size, buffer } = frames[i];
    const entryOffset = headerSize + i * dirEntrySize;
    const byteDim = size >= 256 ? 0 : size;

    out.writeUInt8(byteDim, entryOffset + 0); // width
    out.writeUInt8(byteDim, entryOffset + 1); // height
    out.writeUInt8(0, entryOffset + 2);       // colorCount
    out.writeUInt8(0, entryOffset + 3);       // reserved
    out.writeUInt16LE(1, entryOffset + 4);    // planes
    out.writeUInt16LE(32, entryOffset + 6);   // bitCount
    out.writeUInt32LE(buffer.length, entryOffset + 8);
    out.writeUInt32LE(currentOffset, entryOffset + 12);

    buffer.copy(out, currentOffset);
    currentOffset += buffer.length;
  }

  return out;
}

async function buildIcoFromSvg(svgBuf, sizes) {
  const frames = [];
  for (const size of sizes) {
    if (size >= 256) {
      const buffer = await sharp(svgBuf).resize(size, size).png().toBuffer();
      frames.push({ size, buffer });
    } else {
      const rgba = await sharp(svgBuf).resize(size, size).ensureAlpha().raw().toBuffer();
      frames.push({ size, buffer: encodeRgbaToBmpDib(rgba, size) });
    }
  }
  return encodeFramesToIco(frames);
}

async function main() {
  console.log('[desktop-icons] Generating Windows desktop icons from web app icon in', buildDir);

  const baseSvgBuf = Buffer.from(baseWebIconSvg, 'utf8');

  // 1. Main 256x256 PNG + 512x512 PNG
  await sharp(baseSvgBuf).resize(256, 256).png().toFile(path.join(buildDir, 'icon.png'));
  await sharp(baseSvgBuf).resize(512, 512).png().toFile(path.join(buildDir, 'icon-512.png'));

  // 2. Multi-resolution Windows .ico (16, 20, 24, 32, 48, 64, 128, 256)
  const icoBuffer = await buildIcoFromSvg(baseSvgBuf, [16, 20, 24, 32, 48, 64, 128, 256]);
  fs.writeFileSync(path.join(buildDir, 'icon.ico'), icoBuffer);

  // 3. System Tray icons (32x32 PNG + multi-res ICO for crisp Windows DPI scaling)
  const trayVariants = [
    { baseName: 'tray-default', overlay: '' },
    { baseName: 'tray-voice', overlay: buildStatusDotOverlay('#10b981') },
    { baseName: 'tray-muted', overlay: buildStatusDotOverlay('#f59e0b') },
    { baseName: 'tray-deafened', overlay: buildStatusDotOverlay('#f43f5e') },
    { baseName: 'tray-unread', overlay: buildStatusDotOverlay('#22d3ee') },
  ];

  const trayIcoSizes = [16, 20, 24, 32, 48];
  for (const variant of trayVariants) {
    const svg = Buffer.from(withSvgOverlay(baseWebIconSvg, variant.overlay), 'utf8');
    await sharp(svg).resize(32, 32).png().toFile(path.join(buildDir, `${variant.baseName}.png`));
    const trayIco = await buildIcoFromSvg(svg, trayIcoSizes);
    fs.writeFileSync(path.join(buildDir, `${variant.baseName}.ico`), trayIco);
  }

  // 4. Taskbar unread overlay badges (1..9, 9+)
  const badgeLabels = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '9+'];
  for (const label of badgeLabels) {
    const fileName = label === '9+' ? 'badge-9plus.png' : `badge-${label}.png`;
    const badgeSvg = Buffer.from(buildTaskbarBadgeSvg(label));
    await sharp(badgeSvg).resize(32, 32).png().toFile(path.join(buildDir, fileName));
  }

  console.log('[desktop-icons] Successfully generated icon.ico, tray icons, and taskbar badges.');
}

main().catch((err) => {
  console.error('[desktop-icons] Failed:', err);
  process.exit(1);
});
