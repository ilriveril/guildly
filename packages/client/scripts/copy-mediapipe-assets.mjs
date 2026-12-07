import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(clientRoot, '../..');

const candidates = [
  path.join(clientRoot, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm'),
  path.join(repoRoot, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm'),
];

const sourceDir = candidates.find((dir) => fs.existsSync(dir));
if (!sourceDir) {
  console.warn('[copy-mediapipe-assets] @mediapipe/tasks-vision wasm directory not found; skipping.');
  process.exit(0);
}

const targetDir = path.join(clientRoot, 'public', 'mediapipe', 'wasm');
fs.mkdirSync(targetDir, { recursive: true });

let copied = 0;
for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const srcPath = path.join(sourceDir, entry.name);
  const destPath = path.join(targetDir, entry.name);

  const srcStat = fs.statSync(srcPath);
  if (fs.existsSync(destPath)) {
    const destStat = fs.statSync(destPath);
    if (destStat.size === srcStat.size && destStat.mtimeMs >= srcStat.mtimeMs) {
      continue;
    }
  }

  fs.copyFileSync(srcPath, destPath);
  copied++;
}

if (copied > 0) {
  console.log(`[copy-mediapipe-assets] Copied ${copied} WASM asset(s) to public/mediapipe/wasm.`);
}
