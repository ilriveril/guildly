// Portable Unified Runtime Orchestrator for GuildlyServer.exe.
// Supervises Embedded PostgreSQL, Prisma schema sync, Fastify API/WS Gateway,
// Next.js Standalone Web Client, and the Unified HTTP/WS Front-Door Proxy.

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createUnifiedProxyServer } from './lib/unified-proxy.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Support both packaged layout (runtime/orchestrator.mjs) and repo layout (scripts/launcher-orchestrator.mjs)
const isPackagedLayout = existsSync(path.join(__dirname, 'server', 'dist', 'index.js'));
const runtimeDir = process.env.GUILDLY_RUNTIME_DIR || __dirname;
const launcherRoot =
  process.env.GUILDLY_LAUNCHER_ROOT ||
  (isPackagedLayout ? path.resolve(runtimeDir, '..') : path.resolve(__dirname, '..'));
const dataDir = process.env.GUILDLY_DATA_DIR || path.join(launcherRoot, 'data');

const postgresDir = path.join(dataDir, 'postgres');
const uploadsDir = path.join(dataDir, 'uploads');
const backupsDir = path.join(dataDir, 'backups');
const musicDir = path.join(dataDir, 'music');
const logsDir = path.join(dataDir, 'logs');

for (const dir of [dataDir, uploadsDir, backupsDir, musicDir, logsDir]) {
  mkdirSync(dir, { recursive: true });
}

const logFile = path.join(logsDir, 'orchestrator.log');
const MAX_LOG_BYTES = 5 * 1024 * 1024; // 5 MB
try {
  if (existsSync(logFile) && statSync(logFile).size > MAX_LOG_BYTES) {
    const rotatedLogFile = path.join(logsDir, 'orchestrator.old.log');
    try {
      unlinkSync(rotatedLogFile);
    } catch {
      // Ignore
    }
    renameSync(logFile, rotatedLogFile);
  }
} catch {
  // Ignore log rotation failures
}

const EVENT_PREFIX = '@@GUILDLY_EVENT@@';

let activeTunnelUrl = (process.env.INITIAL_TUNNEL_URL || '').trim();
let shuttingDown = false;
let currentStage = 'db';
let pgProcess = null;
let pgCtlPath = null;
let apiProc = null;
let nextProc = null;
let proxyServer = null;

function writeLogFile(source, level, line) {
  try {
    const ts = new Date().toISOString();
    appendFileSync(logFile, `[${ts}] [${source}] [${level.toUpperCase()}] ${line}\n`);
  } catch {
    // Ignore disk logging failures
  }
}

function emitEvent(payload) {
  process.stdout.write(`${EVENT_PREFIX}${JSON.stringify(payload)}\n`);
}

function emitStage(stage, status, extra = {}) {
  if (
    status === 'starting' &&
    (stage === 'db' || stage === 'prisma' || stage === 'api' || stage === 'client' || stage === 'proxy')
  ) {
    currentStage = stage;
  }
  if (extra.message) {
    writeLogFile(stage, status === 'error' ? 'error' : 'info', `${status}: ${extra.message}`);
  }
  emitEvent({ type: 'stage', stage, status, ...extra });
}

function emitLog(source, level, line) {
  const clean = String(line).replace(/\r?\n$/, '').trim();
  if (!clean) return;
  writeLogFile(source, level, clean);
  emitEvent({ type: 'log', source, level, line: clean });
}

function attachStreamLogger(stream, source, level) {
  if (!stream) return;
  let buffer = '';
  stream.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) {
      if (line.trim()) emitLog(source, level, line);
    }
  });
  stream.on('end', () => {
    if (buffer.trim()) emitLog(source, level, buffer);
  });
}

function isPortListening(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    sock.setTimeout(600);
    sock.once('connect', () => {
      sock.destroy();
      resolve(true);
    });
    sock.once('timeout', () => {
      sock.destroy();
      resolve(false);
    });
    sock.once('error', () => {
      sock.destroy();
      resolve(false);
    });
    sock.connect(port, host);
  });
}

function canBindPort(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, host, () => {
      srv.close(() => resolve(true));
    });
  });
}

const reservedPorts = new Set();

async function isPortAvailable(port, host = '127.0.0.1') {
  if (reservedPorts.has(port)) return false;
  // On Windows, dual-stack sockets allow binding 0.0.0.0/127.0.0.1 even if [::] is listening.
  // Probe both IPv4 and IPv6 loopback first so we never shadow an already-running local service.
  if (await isPortListening(port, '127.0.0.1')) return false;
  if (await isPortListening(port, '::1')) return false;
  return canBindPort(port, host);
}

async function resolveFreePort(preferredPort, host = '127.0.0.1', maxTries = 25) {
  if (await isPortAvailable(preferredPort, host)) {
    reservedPorts.add(preferredPort);
    return preferredPort;
  }
  for (let offset = 1; offset <= maxTries; offset++) {
    const candidate = preferredPort + offset;
    if (await isPortAvailable(candidate, host)) {
      reservedPorts.add(candidate);
      return candidate;
    }
  }
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, host, () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : preferredPort;
      reservedPorts.add(port);
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHttpOk(url, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise((resolve) => {
      const req = http.get(url, { timeout: 1200 }, (res) => {
        res.resume();
        resolve((res.statusCode || 500) < 500);
      });
      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
    });
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 350));
  }
  return false;
}

function terminateChild(proc) {
  return new Promise((resolve) => {
    if (!proc || proc.exitCode !== null || proc.killed) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try {
        if (process.platform === 'win32' && proc.pid) {
          spawnSync('taskkill', ['/pid', String(proc.pid), '/t', '/f'], { stdio: 'ignore' });
        } else {
          proc.kill('SIGKILL');
        }
      } catch {
        // Ignore
      }
      resolve();
    }, 4000);

    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });

    try {
      proc.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

async function shutdown(reason = 'shutdown') {
  if (shuttingDown) return;
  shuttingDown = true;
  emitStage('shutdown', 'starting', { message: `Stopping services (${reason})...` });

  if (proxyServer) {
    await new Promise((resolve) => proxyServer.close(() => resolve()));
    proxyServer = null;
  }

  await Promise.allSettled([terminateChild(nextProc), terminateChild(apiProc)]);

  if (pgProcess && pgProcess.exitCode === null) {
    if (pgCtlPath && existsSync(pgCtlPath) && existsSync(path.join(postgresDir, 'postmaster.pid'))) {
      emitLog('db', 'info', 'Flushing and stopping Embedded PostgreSQL...');
      spawnSync(pgCtlPath, ['stop', '-D', postgresDir, '-m', 'fast', '-w', '-t', '10'], {
        stdio: 'ignore',
        env: { ...process.env, LC_MESSAGES: 'en_US.UTF-8' },
      });
    }
    await terminateChild(pgProcess);
  }

  emitStage('shutdown', 'ready', { message: 'All Guildly services stopped cleanly.' });
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

// Listen for live commands from GuildlyServer.exe on stdin
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const msg = JSON.parse(trimmed);
    if (msg.cmd === 'set_tunnel_url') {
      activeTunnelUrl = typeof msg.url === 'string' ? msg.url.trim().replace(/\/$/, '') : '';
      emitLog('proxy', 'info', activeTunnelUrl ? `Active tunnel URL updated: ${activeTunnelUrl}` : 'Tunnel URL cleared');
    } else if (msg.cmd === 'shutdown') {
      void shutdown('launcher_command');
    }
  } catch {
    // Ignore malformed stdin lines
  }
});

async function startEmbeddedPostgres(nodeModulesDir) {
  emitStage('db', 'starting', { message: 'Preparing Embedded PostgreSQL...' });

  const pgBinMod = await import('@embedded-postgres/windows-x64');
  const { initdb, postgres, pg_ctl } = pgBinMod;
  pgCtlPath = pg_ctl;

  const pgMod = await import('pg');
  const PgClient = pgMod.default?.Client ?? pgMod.Client;

  const dbUser = 'guildly';
  const dbPass = process.env.GUILDLY_DB_PASSWORD || 'guildly-portable';
  const dbName = 'guildly';
  const preferredDbPort = Number(process.env.GUILDLY_DB_PORT || 5433);
  const dbPort = await resolveFreePort(preferredDbPort, '127.0.0.1');

  const pgEnv = {
    ...process.env,
    NODE_PATH: nodeModulesDir,
    LC_MESSAGES: 'en_US.UTF-8',
  };

  // First-time cluster initialization
  if (!existsSync(path.join(postgresDir, 'PG_VERSION'))) {
    emitStage('db', 'starting', { message: 'Initializing PostgreSQL cluster (first run)...' });
    mkdirSync(postgresDir, { recursive: true });
    const pwFile = path.join(tmpdir(), `guildly-pg-pw-${randomBytes(6).toString('hex')}.tmp`);
    writeFileSync(pwFile, `${dbPass}\n`, 'utf8');
    try {
      await new Promise((resolve, reject) => {
        const proc = spawn(
          initdb,
          [
            `--pgdata=${postgresDir}`,
            '--auth=password',
            `--username=${dbUser}`,
            `--pwfile=${pwFile}`,
            '--encoding=UTF8',
            '--locale=C',
            '--lc-messages=en_US.UTF-8',
          ],
          { env: pgEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
        );
        let errOutput = '';
        attachStreamLogger(proc.stdout, 'db', 'info');
        proc.stderr?.on('data', (chunk) => {
          const text = chunk.toString('utf8');
          errOutput += text;
          emitLog('db', 'warn', text);
        });
        proc.on('error', reject);
        proc.on('exit', (code) => {
          if (code === 0) resolve();
          else reject(new Error(`initdb exited with code ${code}: ${errOutput.trim()}`));
        });
      });
    } catch (err) {
      // Clean partial cluster directory so next run retries cleanly
      try {
        rmSync(postgresDir, { recursive: true, force: true });
      } catch {
        // Ignore
      }
      throw err;
    } finally {
      try {
        unlinkSync(pwFile);
      } catch {
        // Ignore
      }
    }
  } else {
    // Clean up stale postmaster.pid if prior machine shutdown/reboot was abrupt
    const pidFile = path.join(postgresDir, 'postmaster.pid');
    if (existsSync(pidFile)) {
      const statusRes = spawnSync(pg_ctl, ['status', '-D', postgresDir], {
        env: pgEnv,
        stdio: 'ignore',
        windowsHide: true,
      });
      if (statusRes.status !== 0 && !(await isPortListening(dbPort, '127.0.0.1'))) {
        emitLog('db', 'warn', 'Removing stale postmaster.pid from previous unclean shutdown');
        try {
          unlinkSync(pidFile);
        } catch {
          // Ignore
        }
      }
    }
  }

  emitStage('db', 'starting', { message: `Starting PostgreSQL on 127.0.0.1:${dbPort}...` });

  const adminConnConfig = {
    host: '127.0.0.1',
    port: dbPort,
    user: dbUser,
    password: dbPass,
    database: 'postgres',
  };

  await new Promise((resolve, reject) => {
    let settled = false;
    let stderrTail = '';

    pgProcess = spawn(
      postgres,
      ['-D', postgresDir, '-p', String(dbPort), '-h', '127.0.0.1'],
      { env: pgEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );

    attachStreamLogger(pgProcess.stdout, 'db', 'info');

    pgProcess.stderr?.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stderrTail = (stderrTail + text).slice(-2000);
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) emitLog('db', 'info', line);
      }
      if (!settled && text.includes('database system is ready to accept connections')) {
        settled = true;
        resolve();
      }
    });

    pgProcess.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    pgProcess.on('exit', (code) => {
      if (!settled) {
        settled = true;
        reject(new Error(`postgres.exe exited early (code ${code}): ${stderrTail.trim()}`));
      } else if (!shuttingDown) {
        emitStage('db', 'error', { message: `PostgreSQL exited unexpectedly (code ${code})` });
      }
    });

    // Fallback SQL query readiness poll (waits until Postgres finishes WAL recovery, not just TCP bind)
    (async () => {
      await new Promise((r) => setTimeout(r, 1500));
      const deadline = Date.now() + 45_000;
      while (!settled && Date.now() < deadline) {
        if (await isPortListening(dbPort, '127.0.0.1')) {
          const probe = new PgClient({ ...adminConnConfig, connectionTimeoutMillis: 2000 });
          try {
            await probe.connect();
            await probe.query('SELECT 1');
            await probe.end().catch(() => undefined);
            if (!settled) {
              settled = true;
              resolve();
            }
            return;
          } catch {
            await probe.end().catch(() => undefined);
          }
        }
        await new Promise((r) => setTimeout(r, 400));
      }
      if (!settled) {
        settled = true;
        reject(new Error('Timed out waiting for Embedded PostgreSQL to accept connections'));
      }
    })();
  });

  // Connect with retry in case PostgreSQL is still finalizing startup/recovery on cold disk
  let adminClient = null;
  let lastConnErr = null;
  const connDeadline = Date.now() + 30_000;
  while (Date.now() < connDeadline) {
    const candidate = new PgClient({ ...adminConnConfig, connectionTimeoutMillis: 2500 });
    try {
      await candidate.connect();
      adminClient = candidate;
      break;
    } catch (err) {
      lastConnErr = err;
      await candidate.end().catch(() => undefined);
      await new Promise((r) => setTimeout(r, 350));
    }
  }
  if (!adminClient) {
    throw lastConnErr || new Error('Failed to connect to Embedded PostgreSQL after startup');
  }

  // Ensure the `guildly` database exists
  try {
    const existsRes = await adminClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (existsRes.rowCount === 0) {
      await adminClient.query(`CREATE DATABASE "${dbName}"`);
      emitLog('db', 'info', `Created database "${dbName}"`);
    }
  } finally {
    await adminClient.end().catch(() => undefined);
  }

  const databaseUrl = `postgresql://${encodeURIComponent(dbUser)}:${encodeURIComponent(dbPass)}@127.0.0.1:${dbPort}/${dbName}?schema=public`;
  emitStage('db', 'ready', { port: dbPort, message: `127.0.0.1:${dbPort}` });
  return { dbPort, databaseUrl };
}

function resolvePersistentSecret() {
  if (process.env.GUILDLY_SECRET && process.env.GUILDLY_SECRET.length >= 32) {
    return process.env.GUILDLY_SECRET;
  }
  const secretFile = path.join(dataDir, '.guildly-secret');
  if (existsSync(secretFile)) {
    const existing = readFileSync(secretFile, 'utf8').trim();
    if (existing.length >= 32) return existing;
  }
  const generated = randomBytes(32).toString('hex');
  writeFileSync(secretFile, generated, { mode: 0o600 });
  return generated;
}

async function syncPrismaSchema(databaseUrl, nodeModulesDir) {
  emitStage('prisma', 'starting', { message: 'Synchronizing Prisma database schema...' });

  const prismaCli = existsSync(path.join(runtimeDir, 'node_modules', 'prisma', 'build', 'index.js'))
    ? path.join(runtimeDir, 'node_modules', 'prisma', 'build', 'index.js')
    : path.join(launcherRoot, 'node_modules', 'prisma', 'build', 'index.js');

  const schemaPath = existsSync(path.join(runtimeDir, 'prisma', 'schema.prisma'))
    ? path.join(runtimeDir, 'prisma', 'schema.prisma')
    : path.join(launcherRoot, 'packages', 'server', 'prisma', 'schema.prisma');

  await new Promise((resolve, reject) => {
    const proc = spawn(
      process.execPath,
      [prismaCli, 'db', 'push', '--skip-generate', '--schema', schemaPath],
      {
        cwd: dataDir,
        env: {
          ...process.env,
          NODE_PATH: nodeModulesDir,
          DATABASE_URL: databaseUrl,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    let errBuf = '';
    attachStreamLogger(proc.stdout, 'prisma', 'info');
    proc.stderr?.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      errBuf += text;
      emitLog('prisma', 'warn', text);
    });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Prisma schema sync failed (code ${code}): ${errBuf.trim()}`));
    });
  });

  emitStage('prisma', 'ready', { message: 'Schema synchronized' });
}

async function main() {
  const nodeModulesDir = existsSync(path.join(runtimeDir, 'node_modules'))
    ? path.join(runtimeDir, 'node_modules')
    : path.join(launcherRoot, 'node_modules');

  const preferredPublicPort = Number(process.env.PORT || 3000);
  const bindHost = process.env.BIND_HOST || '0.0.0.0';
  const allowPortFallback = process.env.ALLOW_PORT_FALLBACK !== '0';

  const publicPort = allowPortFallback
    ? await resolveFreePort(preferredPublicPort, bindHost)
    : preferredPublicPort;

  if (publicPort !== preferredPublicPort) {
    emitLog(
      'proxy',
      'warn',
      `Port ${preferredPublicPort} was in use; bound to fallback port ${publicPort}`,
    );
  }

  // 1. Start Embedded PostgreSQL
  const { databaseUrl } = await startEmbeddedPostgres(nodeModulesDir);

  // 2. Push Prisma Schema
  await syncPrismaSchema(databaseUrl, nodeModulesDir);

  // 3. Start Fastify API + WebSocket Gateway
  emitStage('api', 'starting', { message: 'Starting Fastify API & WebSocket Gateway...' });
  const apiPort = await resolveFreePort(Number(process.env.INTERNAL_API_PORT || 4000), '127.0.0.1');
  const proxyToken = randomBytes(32).toString('hex');

  const serverEntry = existsSync(path.join(runtimeDir, 'server', 'dist', 'index.js'))
    ? path.join(runtimeDir, 'server', 'dist', 'index.js')
    : path.join(launcherRoot, 'packages', 'server', 'dist', 'index.js');

  const allowedOriginsList = [
    `http://localhost:${publicPort}`,
    `localhost:${publicPort}`,
    `http://127.0.0.1:${publicPort}`,
    '*.trycloudflare.com',
  ];
  if (activeTunnelUrl) allowedOriginsList.push(activeTunnelUrl);
  if (process.env.ALLOWED_ORIGINS) allowedOriginsList.push(process.env.ALLOWED_ORIGINS);

  apiProc = spawn(process.execPath, [serverEntry], {
    cwd: launcherRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      NODE_PATH: nodeModulesDir,
      HOST: '127.0.0.1',
      PORT: String(apiPort),
      DATABASE_URL: databaseUrl,
      GUILDLY_SECRET: resolvePersistentSecret(),
      GUILD_NAME: process.env.GUILD_NAME || 'Guildly',
      REGISTRATION: process.env.REGISTRATION || 'invite',
      UPLOAD_DIR: uploadsDir,
      BACKUP_DIR: backupsDir,
      MUSIC_DIR: musicDir,
      TRUST_PROXY: 'true',
      GUILDLY_PROXY_TOKEN: proxyToken,
      ALLOWED_ORIGINS: allowedOriginsList.join(','),
      PUBLIC_URL: process.env.PUBLIC_URL || `http://localhost:${publicPort}`,
    },
  });
  attachStreamLogger(apiProc.stdout, 'api', 'info');
  attachStreamLogger(apiProc.stderr, 'api', 'error');

  apiProc.on('exit', (code) => {
    if (!shuttingDown) {
      emitStage('api', 'error', { message: `Fastify server exited unexpectedly (code ${code})` });
    }
  });

  const apiReady = await waitForHttpOk(`http://127.0.0.1:${apiPort}/api/health`, 45_000);
  if (!apiReady) {
    throw new Error('Fastify API failed to pass healthcheck within 45s');
  }
  emitStage('api', 'ready', { port: apiPort, message: `127.0.0.1:${apiPort}` });

  // 4. Start Next.js Standalone Client
  emitStage('client', 'starting', { message: 'Starting Next.js Web Client...' });
  const nextPort = await resolveFreePort(Number(process.env.INTERNAL_NEXT_PORT || 3001), '127.0.0.1');

  const standaloneDir = existsSync(path.join(runtimeDir, 'standalone', 'packages', 'client', 'server.js'))
    ? path.join(runtimeDir, 'standalone')
    : path.join(launcherRoot, 'packages', 'client', '.next', 'standalone');

  const nextEntry = path.join(standaloneDir, 'packages', 'client', 'server.js');
  if (!existsSync(nextEntry)) {
    throw new Error(`Missing Next.js standalone entry at ${nextEntry}`);
  }

  nextProc = spawn(process.execPath, [nextEntry], {
    cwd: path.dirname(nextEntry),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      HOSTNAME: '127.0.0.1',
      PORT: String(nextPort),
      GUILDLY_API_URL: `http://127.0.0.1:${apiPort}`,
    },
  });
  attachStreamLogger(nextProc.stdout, 'client', 'info');
  attachStreamLogger(nextProc.stderr, 'client', 'error');

  nextProc.on('exit', (code) => {
    if (!shuttingDown) {
      emitStage('client', 'error', { message: `Next.js client exited unexpectedly (code ${code})` });
    }
  });

  const nextReady = await waitForHttpOk(`http://127.0.0.1:${nextPort}`, 45_000);
  if (!nextReady) {
    throw new Error('Next.js standalone client failed to start within 45s');
  }
  emitStage('client', 'ready', { port: nextPort, message: `127.0.0.1:${nextPort}` });

  // 5. Start Unified Front-Door HTTP + WebSocket Proxy
  emitStage('proxy', 'starting', { message: `Binding Front-Door Proxy on ${bindHost}:${publicPort}...` });

  proxyServer = createUnifiedProxyServer({
    apiPort,
    nextPort,
    getExtraApiHeaders: () => ({
      'x-guildly-proxy-token': proxyToken,
      ...(activeTunnelUrl ? { 'x-guildly-tunnel-url': activeTunnelUrl } : {}),
    }),
  });

  await new Promise((resolve, reject) => {
    proxyServer.once('error', reject);
    proxyServer.listen(publicPort, bindHost, () => resolve());
  });

  emitStage('proxy', 'ready', {
    port: publicPort,
    message: `http://localhost:${publicPort}`,
  });
  emitStage('all', 'ready', { port: publicPort });
}

main().catch(async (err) => {
  const message = err instanceof Error ? err.message : String(err);
  if (currentStage) {
    emitStage(currentStage, 'error', { message });
  }
  emitStage('fatal', 'error', { message });
  await shutdown('startup_error');
});
