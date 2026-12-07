// Builds a self-contained portable Windows server release at `dist-launcher/GuildlyServer/`.
// Includes GuildlyServer.exe (Rust TUI launcher), bundled node.exe, cloudflared.exe,
// Embedded PostgreSQL Windows binaries, Prisma schema sync, Fastify server, and Next.js client.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const distRoot = path.join(repoRoot, 'dist-launcher', 'GuildlyServer');
const runtimeDir = path.join(distRoot, 'runtime');
const binDir = path.join(runtimeDir, 'bin');
const cacheDir = path.join(repoRoot, '.cache', 'launcher');

const CLOUDFLARED_VERSION = '2026.10.7';
const CLOUDFLARED_URL =
  `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}/cloudflared-windows-amd64.exe`;
const CLOUDFLARED_SHA256 =
  '2493dbc168923bb3e59e5e7716f71deced92992eea9acd6e9d74f84ac7751343';

function sha256Hex(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function step(title) {
  console.log(`\n\x1b[36m▶ ${title}\x1b[0m`);
}

function ok(msg) {
  console.log(`\x1b[32m  ✔ ${msg}\x1b[0m`);
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: false,
    ...opts,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}`);
  }
}

async function ensureCloudflaredCached() {
  mkdirSync(cacheDir, { recursive: true });
  const cached = path.join(cacheDir, 'cloudflared.exe');
  if (existsSync(cached)) {
    const existingHash = sha256Hex(cached);
    if (existingHash === CLOUDFLARED_SHA256) {
      ok(`Using verified cached cloudflared.exe v${CLOUDFLARED_VERSION} (${cached})`);
      return cached;
    }
    console.warn(
      `  Cached cloudflared.exe SHA-256 mismatch (got ${existingHash}); re-downloading v${CLOUDFLARED_VERSION}...`,
    );
    rmSync(cached, { force: true });
  }

  console.log(`  Downloading pinned cloudflared v${CLOUDFLARED_VERSION} from GitHub Releases...`);
  const tmpFile = `${cached}.part`;
  const res = await fetch(CLOUDFLARED_URL, { redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download cloudflared.exe: HTTP ${res.status}`);
  }
  await pipeline(Readable.fromWeb(res.body), createWriteStream(tmpFile));
  const actualHash = sha256Hex(tmpFile);
  if (actualHash !== CLOUDFLARED_SHA256) {
    rmSync(tmpFile, { force: true });
    throw new Error(
      `cloudflared.exe SHA-256 verification failed (expected ${CLOUDFLARED_SHA256}, got ${actualHash})`,
    );
  }
  rmSync(cached, { force: true });
  copyFileSync(tmpFile, cached);
  rmSync(tmpFile, { force: true });
  ok(`Downloaded & verified cloudflared.exe v${CLOUDFLARED_VERSION}`);
  return cached;
}

function isCompatiblePlatform(pkgJson) {
  if (Array.isArray(pkgJson.os) && !pkgJson.os.includes('win32')) {
    return false;
  }
  if (Array.isArray(pkgJson.cpu) && !pkgJson.cpu.includes('x64')) {
    return false;
  }
  return true;
}

function copyFilteredDir(src, dest) {
  cpSync(src, dest, {
    recursive: true,
    filter: (sourcePath) => {
      const base = path.basename(sourcePath);
      // Skip temporary Prisma engine lock files or nested caches
      if (base.includes('.tmp')) return false;
      if (base === '.cache' || base === '.vite') return false;
      return true;
    },
  });
}

function bundleRuntimeNodeModules(targetNodeModules) {
  const rootNodeModules = path.join(repoRoot, 'node_modules');
  const serverPkg = JSON.parse(
    readFileSync(path.join(repoRoot, 'packages', 'server', 'package.json'), 'utf8'),
  );

  const seeds = [
    ...Object.keys(serverPkg.dependencies || {}).filter((d) => d !== '@guildly/shared'),
    'ws',
    '@embedded-postgres/windows-x64',
    'pg',
    'prisma',
  ];

  const visited = new Set();
  const queue = seeds.map((name) => ({ name, fromDir: rootNodeModules }));

  while (queue.length > 0) {
    const { name, fromDir } = queue.shift();

    // Resolve package directory (check parent package's nested node_modules first, then root)
    let resolvedDir = null;
    if (fromDir !== rootNodeModules) {
      const nestedCandidate = path.join(fromDir, 'node_modules', name);
      if (existsSync(path.join(nestedCandidate, 'package.json'))) {
        resolvedDir = nestedCandidate;
      }
    }
    if (!resolvedDir) {
      const rootCandidate = path.join(rootNodeModules, name);
      if (existsSync(path.join(rootCandidate, 'package.json'))) {
        resolvedDir = rootCandidate;
      }
    }
    if (!resolvedDir) continue;

    const visitKey = resolvedDir.toLowerCase();
    if (visited.has(visitKey)) continue;
    visited.add(visitKey);

    const pkgJson = JSON.parse(readFileSync(path.join(resolvedDir, 'package.json'), 'utf8'));
    if (!isCompatiblePlatform(pkgJson)) {
      continue;
    }

    // Only copy top-level root packages directly; nested ones are copied with their parent
    if (path.resolve(resolvedDir, name.startsWith('@') ? '../..' : '..') === rootNodeModules) {
      const destPkgDir = path.join(targetNodeModules, name);
      mkdirSync(path.dirname(destPkgDir), { recursive: true });
      copyFilteredDir(resolvedDir, destPkgDir);
    }

    const childDeps = [
      ...Object.keys(pkgJson.dependencies || {}),
      ...Object.keys(pkgJson.optionalDependencies || {}),
    ];
    for (const dep of childDeps) {
      queue.push({ name: dep, fromDir: resolvedDir });
    }
  }

  // Copy generated `.prisma/client` (includes query_engine-windows.dll.node)
  const dotPrismaSrc = path.join(rootNodeModules, '.prisma');
  if (!existsSync(dotPrismaSrc)) {
    throw new Error('Missing node_modules/.prisma — did prisma generate run?');
  }
  copyFilteredDir(dotPrismaSrc, path.join(targetNodeModules, '.prisma'));

  return visited.size;
}

async function main() {
  if (process.platform !== 'win32') {
    throw new Error('build-launcher.mjs targets Windows x64 portable builds.');
  }

  console.log('\x1b[1m\x1b[35m============================================================\x1b[0m');
  console.log('\x1b[1m\x1b[35m  Building Guildly Standalone Portable Server Launcher\x1b[0m');
  console.log('\x1b[1m\x1b[35m============================================================\x1b[0m');

  // 1. Generate Prisma Client (gracefully tolerating Windows DLL lock if dev server is running)
  step('1/6 Generating Prisma Client...');
  const prismaCli = path.join(repoRoot, 'node_modules', 'prisma', 'build', 'index.js');
  const dotPrismaClient = path.join(repoRoot, 'node_modules', '.prisma', 'client');
  const prismaRes = spawnSync(
    process.execPath,
    [prismaCli, 'generate', '--schema', path.join(repoRoot, 'packages', 'server', 'prisma', 'schema.prisma')],
    { cwd: repoRoot, encoding: 'utf8' },
  );
  if (prismaRes.status === 0) {
    ok('Prisma client generated');
  } else {
    const combinedOut = `${prismaRes.stdout || ''}\n${prismaRes.stderr || ''}`;
    const hasExistingEngine =
      existsSync(path.join(dotPrismaClient, 'index.js')) &&
      existsSync(path.join(dotPrismaClient, 'query_engine-windows.dll.node'));
    if (combinedOut.includes('EPERM') && hasExistingEngine) {
      // Clean up any leftover .tmp file created by Prisma's rename attempt
      for (const f of readdirSync(dotPrismaClient)) {
        if (f.includes('.tmp')) {
          rmSync(path.join(dotPrismaClient, f), { force: true });
        }
      }
      ok('Prisma engine DLL is active in a running local process; reusing generated Prisma client');
    } else {
      console.error(combinedOut);
      throw new Error(`Prisma generate failed (${prismaRes.status})`);
    }
  }

  // 2. Build @guildly/server and @guildly/client (with empty NEXT_PUBLIC_GATEWAY_URL so
  //    both localhost and Cloudflare Tunnel clients connect through the unified front-door proxy)
  step('2/6 Building @guildly/server & @guildly/client (Next.js standalone)...');
  const clientNextDir = path.join(repoRoot, 'packages', 'client', '.next');
  if (existsSync(clientNextDir)) {
    rmSync(clientNextDir, { recursive: true, force: true });
  }

  const tsupCli = path.join(repoRoot, 'node_modules', 'tsup', 'dist', 'cli-default.js');
  run(process.execPath, [tsupCli], {
    cwd: path.join(repoRoot, 'packages', 'server'),
  });

  const nextCli = path.join(repoRoot, 'node_modules', 'next', 'dist', 'bin', 'next');
  run(process.execPath, [nextCli, 'build'], {
    cwd: path.join(repoRoot, 'packages', 'client'),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      NEXT_PUBLIC_GATEWAY_URL: '',
      GUILDLY_API_URL: 'http://127.0.0.1:4000',
    },
  });
  ok('Server and Web Client built');

  // 3. Compile native Rust GuildlyServer.exe
  step('3/6 Compiling native GuildlyServer.exe (Rust release)...');
  const manifestPath = path.join(repoRoot, 'packages', 'launcher', 'Cargo.toml');
  run('cargo', ['build', '--release', '--manifest-path', manifestPath]);
  const builtExe = path.join(repoRoot, 'packages', 'launcher', 'target', 'release', 'GuildlyServer.exe');
  if (!existsSync(builtExe)) {
    throw new Error(`Expected compiled binary at ${builtExe}`);
  }
  ok('Compiled GuildlyServer.exe');

  // 4. Download/verify cloudflared.exe
  step('4/6 Preparing bundled Node.js & cloudflared binaries...');
  const cloudflaredCached = await ensureCloudflaredCached();

  // Replace `runtime/` cleanly while preserving any existing `data/` and `launcher.config.json`
  mkdirSync(distRoot, { recursive: true });
  if (existsSync(runtimeDir)) {
    rmSync(runtimeDir, { recursive: true, force: true });
  }
  mkdirSync(binDir, { recursive: true });

  copyFileSync(builtExe, path.join(distRoot, 'GuildlyServer.exe'));
  copyFileSync(process.execPath, path.join(binDir, 'node.exe'));
  copyFileSync(cloudflaredCached, path.join(binDir, 'cloudflared.exe'));
  ok('Bundled GuildlyServer.exe, node.exe, and cloudflared.exe');

  // 5. Assemble runtime application files
  step('5/6 Assembling server, Prisma schema, and Next.js standalone assets...');
  copyFileSync(
    path.join(repoRoot, 'scripts', 'launcher-orchestrator.mjs'),
    path.join(runtimeDir, 'orchestrator.mjs'),
  );
  copyFilteredDir(
    path.join(repoRoot, 'scripts', 'lib'),
    path.join(runtimeDir, 'lib'),
  );

  mkdirSync(path.join(runtimeDir, 'prisma'), { recursive: true });
  copyFileSync(
    path.join(repoRoot, 'packages', 'server', 'prisma', 'schema.prisma'),
    path.join(runtimeDir, 'prisma', 'schema.prisma'),
  );

  mkdirSync(path.join(runtimeDir, 'server'), { recursive: true });
  copyFilteredDir(
    path.join(repoRoot, 'packages', 'server', 'dist'),
    path.join(runtimeDir, 'server', 'dist'),
  );
  copyFileSync(
    path.join(repoRoot, 'packages', 'server', 'package.json'),
    path.join(runtimeDir, 'server', 'package.json'),
  );

  const standaloneSrc = path.join(repoRoot, 'packages', 'client', '.next', 'standalone');
  const standaloneDest = path.join(runtimeDir, 'standalone');
  if (existsSync(standaloneDest)) {
    rmSync(standaloneDest, { recursive: true, force: true });
  }
  copyFilteredDir(standaloneSrc, standaloneDest);

  // Ensure static assets and public directory exist at both standalone root and package level
  copyFilteredDir(
    path.join(repoRoot, 'packages', 'client', '.next', 'static'),
    path.join(standaloneDest, 'packages', 'client', '.next', 'static'),
  );
  copyFilteredDir(
    path.join(repoRoot, 'packages', 'client', '.next', 'static'),
    path.join(standaloneDest, '.next', 'static'),
  );
  copyFilteredDir(
    path.join(repoRoot, 'packages', 'client', 'public'),
    path.join(standaloneDest, 'packages', 'client', 'public'),
  );
  copyFilteredDir(
    path.join(repoRoot, 'packages', 'client', 'public'),
    path.join(standaloneDest, 'public'),
  );
  ok('Copied orchestrator, server bundle, and Next.js standalone build');

  // 6. Bundle production node_modules closure
  step('6/6 Bundling self-contained Windows x64 node_modules closure...');
  const targetNodeModules = path.join(runtimeDir, 'node_modules');
  mkdirSync(targetNodeModules, { recursive: true });
  const pkgCount = bundleRuntimeNodeModules(targetNodeModules);
  ok(`Bundled ${pkgCount} runtime packages + Prisma & Embedded PostgreSQL engines`);

  // Create persistent data folders (preserving existing data if already present)
  for (const sub of ['uploads', 'music', 'backups', 'logs']) {
    mkdirSync(path.join(distRoot, 'data', sub), { recursive: true });
  }

  writeFileSync(
    path.join(distRoot, 'README.txt'),
    [
      'Guildly Sovereign Server — Standalone Portable Edition',
      '======================================================',
      '',
      'Quick Start:',
      '  1. Double-click GuildlyServer.exe',
      '  2. Wait a few seconds for PostgreSQL, Guildly, and Cloudflare Tunnel to start.',
      '  3. Your public https://*.trycloudflare.com link will appear and copy to your clipboard!',
      '  4. Press [L] (or [O]) to open Guildly in your browser and register the Owner account.',
      '  5. Share the public link (or an Invite link created inside Guildly) with friends.',
      '',
      'Custom Domain (Optional):',
      '  Press [T] inside GuildlyServer.exe to switch from Quick Tunnel to a persistent',
      '  Cloudflare Zero Trust Named Tunnel token + custom domain.',
      '',
      'Data Persistence:',
      '  All database records, uploads, local music tracks, and logs live in ./data/',
      '  and ./launcher.config.json.',
      '',
    ].join('\r\n'),
    'utf8',
  );

  console.log('\n\x1b[1m\x1b[32m============================================================\x1b[0m');
  console.log('\x1b[1m\x1b[32m  ✔ Portable Launcher Ready!\x1b[0m');
  console.log(`\x1b[36m  Location:\x1b[0m ${distRoot}`);
  console.log(`\x1b[36m  Launch:  \x1b[0m ${path.join(distRoot, 'GuildlyServer.exe')}`);
  console.log('\x1b[1m\x1b[32m============================================================\x1b[0m\n');
}

main().catch((err) => {
  console.error('\n\x1b[31m✖ Build failed:\x1b[0m', err);
  process.exit(1);
});
