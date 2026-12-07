import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const isWin = process.platform === 'win32';
const npmBin = isWin ? 'npm.cmd' : 'npm';
const npxBin = isWin ? 'npx.cmd' : 'npx';
const prismaBin = path.join(rootDir, 'node_modules', '.bin', isWin ? 'prisma.cmd' : 'prisma');

const activeProcesses = [];

function killProcess(proc) {
  if (!proc || proc.killed) return;
  try {
    if (isWin) {
      spawnSync('taskkill', ['/pid', String(proc.pid), '/t', '/f'], { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    // Ignore errors during process cleanup
  }
}

function cleanup() {
  console.log('\n\x1b[33m[guildly-dev] Shutting down development environment...\x1b[0m');
  for (const proc of activeProcesses) {
    killProcess(proc);
  }
  process.exit(0);
}

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
process.on('exit', () => {
  for (const proc of activeProcesses) {
    killProcess(proc);
  }
});

function isPortOpen(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(800);
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('error', () => {
      socket.destroy();
      resolve(false);
    });
    socket.connect(port, host);
  });
}

async function waitForPort(port, host = '127.0.0.1', maxRetries = 30, interval = 500) {
  for (let i = 0; i < maxRetries; i++) {
    if (await isPortOpen(port, host)) return true;
    await new Promise((r) => setTimeout(r, interval));
  }
  return false;
}

function attachLogger(proc, prefix, color) {
  const reset = '\x1b[0m';
  const prefixStr = `${color}[${prefix}]${reset}`;

  let stdoutBuffer = '';
  proc.stdout?.on('data', (chunk) => {
    stdoutBuffer += chunk.toString();
    const lines = stdoutBuffer.split('\n');
    stdoutBuffer = lines.pop() || '';
    for (const line of lines) {
      if (line.trim().length > 0) {
        console.log(`${prefixStr} ${line}`);
      }
    }
  });

  let stderrBuffer = '';
  proc.stderr?.on('data', (chunk) => {
    stderrBuffer += chunk.toString();
    const lines = stderrBuffer.split('\n');
    stderrBuffer = lines.pop() || '';
    for (const line of lines) {
      if (line.trim().length > 0) {
        console.error(`${prefixStr} \x1b[31m${line}\x1b[0m`);
      }
    }
  });
}

async function main() {
  console.log('\x1b[36m==================================================\x1b[0m');
  console.log('\x1b[1m\x1b[35m  Guildly Unified Dev Environment Launcher\x1b[0m');
  console.log('\x1b[36m==================================================\x1b[0m');

  // 1. Check or start PostgreSQL
  const DB_PORT = 5433;
  const isDbRunning = await isPortOpen(DB_PORT);

  if (isDbRunning) {
    console.log(`\x1b[32m✔ PostgreSQL is already running on port ${DB_PORT}\x1b[0m`);
  } else {
    console.log(`\x1b[33m► Starting embedded PostgreSQL on port ${DB_PORT}...\x1b[0m`);
    const dbProc = spawn(process.execPath, [path.join(rootDir, 'scripts', 'dev-db.mjs')], {
      cwd: rootDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    activeProcesses.push(dbProc);
    attachLogger(dbProc, 'db', '\x1b[33m');

    const dbReady = await waitForPort(DB_PORT, '127.0.0.1', 40, 500);
    if (!dbReady) {
      console.error('\x1b[31m✖ Timed out waiting for PostgreSQL to start.\x1b[0m');
      cleanup();
    }
    console.log(`\x1b[32m✔ Embedded PostgreSQL is ready on port ${DB_PORT}\x1b[0m`);
  }

  // 2. Synchronize Prisma Schema
  console.log(`\x1b[34m► Synchronizing Prisma schema...\x1b[0m`);
  const serverDir = path.join(rootDir, 'packages', 'server');
  const syncResult = spawnSync(
    process.execPath,
    [path.join(serverDir, 'scripts', 'prisma.mjs'), 'db', 'push', '--skip-generate'],
    {
      cwd: serverDir,
      stdio: 'inherit',
      env: process.env,
    }
  );

  if (syncResult.status !== 0) {
    console.warn('\x1b[33m⚠ Prisma db push encountered an issue, continuing...\x1b[0m');
  } else {
    console.log('\x1b[32m✔ Database schema in sync\x1b[0m');
  }

  // 3. Start Backend Fastify Server (Port 4000)
  console.log(`\x1b[35m► Starting Fastify API + Gateway (@guildly/server)...\x1b[0m`);
  const serverProc = spawn(npmBin, ['run', 'dev', '-w', '@guildly/server'], {
    cwd: rootDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: isWin,
    env: process.env,
  });
  activeProcesses.push(serverProc);
  attachLogger(serverProc, 'server', '\x1b[35m');

  // 4. Start Next.js Client (Port 3000)
  console.log(`\x1b[36m► Starting Next.js Web Client (@guildly/client)...\x1b[0m`);
  const clientProc = spawn(npmBin, ['run', 'dev', '-w', '@guildly/client'], {
    cwd: rootDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: isWin,
    env: process.env,
  });
  activeProcesses.push(clientProc);
  attachLogger(clientProc, 'client', '\x1b[36m');

  // 5. Wait for servers to be reachable and announce
  const serverReady = await waitForPort(4000, '127.0.0.1', 30, 500);
  const clientReady = await waitForPort(3000, '127.0.0.1', 30, 500);

  console.log('\n\x1b[32m==================================================\x1b[0m');
  console.log('\x1b[1m\x1b[32m  ✔ Guildly Dev Stack is Active!\x1b[0m');
  console.log('\x1b[32m==================================================\x1b[0m');
  console.log(`  🌐 Web Client:       \x1b[1m\x1b[36mhttp://localhost:3000\x1b[0m ${clientReady ? '(ready)' : '(starting)'}`);
  console.log(`  ⚡ Fastify API:      \x1b[1m\x1b[35mhttp://localhost:4000\x1b[0m ${serverReady ? '(ready)' : '(starting)'}`);
  console.log(`  🐘 PostgreSQL:       \x1b[1m\x1b[33mpostgresql://guildly:guildly-dev@localhost:5433/guildly_dev\x1b[0m`);
  console.log('\x1b[32m==================================================\x1b[0m\n');

  // Keep parent launcher alive indefinitely until SIGINT/SIGTERM
  await new Promise(() => {});
}

main().catch((err) => {
  console.error('\x1b[31mFailed to launch dev environment:\x1b[0m', err);
  cleanup();
});
