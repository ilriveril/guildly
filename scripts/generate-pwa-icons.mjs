import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../packages/client/public');
const iconsDir = path.join(publicDir, 'icons');

if (!fs.existsSync(iconsDir)) {
  fs.mkdirSync(iconsDir, { recursive: true });
}

// 1. Standard SVG Icon (512x512)
const svgStandard = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <radialGradient id="bgGrad" cx="50%" cy="35%" r="65%">
      <stop offset="0%" stop-color="#161c2e" />
      <stop offset="60%" stop-color="#0a0d16" />
      <stop offset="100%" stop-color="#05070b" />
    </radialGradient>
    <linearGradient id="shieldBorder" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#818cf8" />
      <stop offset="50%" stop-color="#4f46e5" />
      <stop offset="100%" stop-color="#06b6d4" />
    </linearGradient>
    <linearGradient id="emblemGrad" x1="20%" y1="0%" x2="80%" y2="100%">
      <stop offset="0%" stop-color="#a5b4fc" />
      <stop offset="50%" stop-color="#6366f1" />
      <stop offset="100%" stop-color="#3b82f6" />
    </linearGradient>
    <linearGradient id="cyanAccent" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#38bdf8" />
      <stop offset="100%" stop-color="#06b6d4" />
    </linearGradient>
    <filter id="glow" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="12" result="blur" />
      <feComposite in="SourceGraphic" in2="blur" operator="over" />
    </filter>
  </defs>

  <!-- Background Base with subtle border -->
  <rect width="512" height="512" rx="108" fill="url(#bgGrad)" />
  <rect x="6" y="6" width="500" height="500" rx="102" fill="none" stroke="url(#shieldBorder)" stroke-width="4" stroke-opacity="0.4" />

  <!-- Inner Ambient Glow Shield -->
  <path d="M 256 70 L 400 135 L 400 270 C 400 365 256 440 256 440 C 256 440 112 365 112 270 L 112 135 Z"
        fill="#4f46e5" fill-opacity="0.08" stroke="url(#shieldBorder)" stroke-width="8" stroke-linejoin="round" />

  <!-- Sovereign Stylized "G" Emblem -->
  <!-- Upper Curve / Spine -->
  <path d="M 335 175 C 315 155 285 142 256 142 C 195 142 150 190 150 256 C 150 322 195 370 256 370 C 312 370 350 335 358 285 L 256 285 L 256 242 L 398 242 C 400 248 402 258 402 268 C 402 355 340 412 256 412 C 170 412 108 346 108 256 C 108 166 170 100 256 100 C 298 100 338 116 368 145 Z"
        fill="url(#emblemGrad)" filter="url(#glow)" />

  <!-- Center Core Beacon Spark -->
  <polygon points="256,200 274,235 315,242 284,268 293,310 256,288 219,310 228,268 197,242 238,235"
           fill="url(#cyanAccent)" />
</svg>`;

// 2. Maskable SVG Icon (Safe zone is the inner 80% circle, i.e., diameter 410px centered at 256,256)
const svgMaskable = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <radialGradient id="bgGradM" cx="50%" cy="40%" r="65%">
      <stop offset="0%" stop-color="#161c2e" />
      <stop offset="60%" stop-color="#0a0d16" />
      <stop offset="100%" stop-color="#05070b" />
    </radialGradient>
    <linearGradient id="shieldBorderM" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#818cf8" />
      <stop offset="100%" stop-color="#06b6d4" />
    </linearGradient>
    <linearGradient id="emblemGradM" x1="20%" y1="0%" x2="80%" y2="100%">
      <stop offset="0%" stop-color="#a5b4fc" />
      <stop offset="50%" stop-color="#6366f1" />
      <stop offset="100%" stop-color="#3b82f6" />
    </linearGradient>
    <linearGradient id="cyanAccentM" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#38bdf8" />
      <stop offset="100%" stop-color="#06b6d4" />
    </linearGradient>
  </defs>

  <!-- Full bleed background for maskable cropping -->
  <rect width="512" height="512" fill="url(#bgGradM)" />

  <!-- Inner scaled emblem group (within safe zone ~80%) -->
  <g transform="translate(51.2, 51.2) scale(0.8)">
    <path d="M 256 70 L 400 135 L 400 270 C 400 365 256 440 256 440 C 256 440 112 365 112 270 L 112 135 Z"
          fill="#4f46e5" fill-opacity="0.12" stroke="url(#shieldBorderM)" stroke-width="10" stroke-linejoin="round" />

    <path d="M 335 175 C 315 155 285 142 256 142 C 195 142 150 190 150 256 C 150 322 195 370 256 370 C 312 370 350 335 358 285 L 256 285 L 256 242 L 398 242 C 400 248 402 258 402 268 C 402 355 340 412 256 412 C 170 412 108 346 108 256 C 108 166 170 100 256 100 C 298 100 338 116 368 145 Z"
          fill="url(#emblemGradM)" />

    <polygon points="256,200 274,235 315,242 284,268 293,310 256,288 219,310 228,268 197,242 238,235"
             fill="url(#cyanAccentM)" />
  </g>
</svg>`;

async function run() {
  console.log('[pwa-icons] Generating PWA assets in', iconsDir);

  // Write vector SVG
  fs.writeFileSync(path.join(iconsDir, 'icon.svg'), svgStandard, 'utf8');

  const standardBuf = Buffer.from(svgStandard);
  const maskableBuf = Buffer.from(svgMaskable);

  // Generate 512x512 PNG
  await sharp(standardBuf).resize(512, 512).png().toFile(path.join(iconsDir, 'icon-512.png'));

  // Generate 512x512 Maskable PNG
  await sharp(maskableBuf).resize(512, 512).png().toFile(path.join(iconsDir, 'icon-maskable-512.png'));

  // Generate 192x192 PNG
  await sharp(standardBuf).resize(192, 192).png().toFile(path.join(iconsDir, 'icon-192.png'));

  // Generate 180x180 Apple Touch Icon
  await sharp(standardBuf).resize(180, 180).png().toFile(path.join(iconsDir, 'apple-touch-icon.png'));
  await sharp(standardBuf).resize(180, 180).png().toFile(path.join(publicDir, 'apple-touch-icon.png'));

  // Generate 48x48 Favicon PNG / ICO substitute
  await sharp(standardBuf).resize(48, 48).png().toFile(path.join(publicDir, 'favicon.ico'));

  console.log('[pwa-icons] Successfully generated all PWA icons & favicon!');
}

run().catch((err) => {
  console.error('[pwa-icons] Failed:', err);
  process.exit(1);
});
