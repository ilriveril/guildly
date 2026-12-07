import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const helperDir = path.join(desktopDir, 'native-helper');
const manifestPath = path.join(helperDir, 'Cargo.toml');
const buildDir = path.join(desktopDir, 'build');

// Ensure workspace node_modules exists so electron-builder never runs `npm install --production` across the monorepo.
mkdirSync(path.join(desktopDir, 'node_modules'), { recursive: true });

/**
 * Patches an upstream electron-builder NSIS template bug where
 * `System::Call '*$2(&w${NSIS_MAX_STRLEN} .s)'` copies 16 KB past the heap buffer
 * returned by `SHGetKnownFolderPath` and crashes Windows 11 installers with 0xc0000005.
 */
function patchElectronBuilderNsisTemplates() {
  const candidates = [
    path.join(desktopDir, 'node_modules', 'app-builder-lib', 'templates', 'nsis'),
    path.resolve(desktopDir, '..', '..', 'node_modules', 'app-builder-lib', 'templates', 'nsis'),
  ];

  for (const nsisDir of candidates) {
    if (!existsSync(nsisDir)) continue;

    const multiUserPath = path.join(nsisDir, 'multiUser.nsh');
    if (existsSync(multiUserPath)) {
      const original = readFileSync(multiUserPath, 'utf8');
      const buggyBlock =
        /StrCpy \$0 "\$LocalAppData\\Programs"[\r\n]+\s*System::Store S[\s\S]*?System::Store L[\r\n]+\s*StrCpy \$INSTDIR "\$0\\\$\{APP_FILENAME\}"/;
      if (buggyBlock.test(original)) {
        const patched = original.replace(
          buggyBlock,
          'StrCpy $0 "$LocalAppData\\Programs"\n      StrCpy $INSTDIR "$0\\${APP_FILENAME}"',
        );
        writeFileSync(multiUserPath, patched, 'utf8');
        console.log('[desktop:nsis-patch] Patched multiUser.nsh (removed unsafe System::Call buffer read)');
      }
    }

    const multiUserUiPath = path.join(nsisDir, 'multiUserUi.nsh');
    if (existsSync(multiUserUiPath)) {
      const original = readFileSync(multiUserUiPath, 'utf8');
      if (original.includes('*i${NSIS_MAX_STRLEN}')) {
        const patched = original.replaceAll('*i${NSIS_MAX_STRLEN}', '*i256');
        writeFileSync(multiUserUiPath, patched, 'utf8');
        console.log('[desktop:nsis-patch] Patched multiUserUi.nsh (*i256 buffer size for GetUserName)');
      }
    }
  }
}

patchElectronBuilderNsisTemplates();

if (process.platform !== 'win32') {
  console.log('[desktop:helper] Skipping Win32 input helper on non-Windows platform.');
  process.exit(0);
}

mkdirSync(buildDir, { recursive: true });

const cargoCheck = spawnSync('cargo', ['--version'], { stdio: 'ignore', shell: false });
if (cargoCheck.error || cargoCheck.status !== 0) {
  console.warn('[desktop:helper] Cargo not found; Push-to-Talk will use accelerator fallback.');
  process.exit(0);
}

console.log('[desktop:helper] Compiling Win32 native helpers (PTT & WASAPI per-app audio)...');
const buildRes = spawnSync(
  'cargo',
  ['build', '--release', '--manifest-path', manifestPath],
  { cwd: desktopDir, stdio: 'inherit', shell: false },
);

if (buildRes.status !== 0) {
  console.warn('[desktop:helper] Cargo build failed; native desktop helpers may be unavailable.');
  process.exit(0);
}

for (const binName of ['guildly-input-helper.exe', 'guildly-audio-helper.exe']) {
  const builtExe = path.join(helperDir, 'target', 'release', binName);
  const destExe = path.join(buildDir, binName);
  if (existsSync(builtExe)) {
    copyFileSync(builtExe, destExe);
    console.log('[desktop:helper] Built', destExe);
  } else {
    console.warn('[desktop:helper] Missing compiled binary at', builtExe);
  }
}
