import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUnifiedProxyServer } from './lib/unified-proxy.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const PUBLIC_PORT = Number(process.env.PORT || 3000);
const API_PORT = Number(process.env.INTERNAL_API_PORT || 4000);
const NEXT_PORT = Number(process.env.INTERNAL_NEXT_PORT || 3001);

function runPrisma(prismaBin, args) {
  const result = spawnSync(prismaBin, args, {
    cwd: rootDir,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  return result;
}

function tryAutoBaselineMigration(prismaBin, schemaPath, initialResult) {
  const output = `${initialResult.stdout || ''}\n${initialResult.stderr || ''}`;
  if (!/P3005|database schema is not empty/i.test(output)) {
    return false;
  }

  const migrationsDir = path.join(path.dirname(schemaPath), 'migrations');
  const migrationNames = existsSync(migrationsDir)
    ? readdirSync(migrationsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort()
    : [];

  if (!migrationNames.includes('init_v1_0_0')) {
    return false;
  }

  console.warn(
    '[guildly] Existing non-empty database without migration history detected (P3005). Baselining schema with init_v1_0_0...',
  );

  // Sync any missing non-destructive baseline indexes when init_v1_0_0 is the sole migration
  if (migrationNames.length === 1) {
    const pushResult = runPrisma(prismaBin, ['db', 'push', '--skip-generate', '--schema', schemaPath]);
    if (pushResult.status !== 0) {
      return false;
    }
  }

  const resolveResult = runPrisma(prismaBin, [
    'migrate',
    'resolve',
    '--applied',
    'init_v1_0_0',
    '--schema',
    schemaPath,
  ]);
  if (resolveResult.status !== 0) {
    return false;
  }

  const redeployResult = runPrisma(prismaBin, ['migrate', 'deploy', '--schema', schemaPath]);
  return redeployResult.status === 0;
}

// 1. Synchronize Prisma schema with PostgreSQL on startup via production migrations
const schemaPath = path.join(rootDir, 'packages', 'server', 'prisma', 'schema.prisma');
if (process.env.DATABASE_URL && existsSync(schemaPath)) {
  console.log('[guildly] Applying database migrations via prisma migrate deploy...');
  const prismaBin = path.join(
    rootDir,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'prisma.cmd' : 'prisma',
  );
  try {
    const result = runPrisma(prismaBin, ['migrate', 'deploy', '--schema', schemaPath]);
    if (result.status === 0) {
      console.log('[guildly] Database migrations are up to date.');
    } else if (tryAutoBaselineMigration(prismaBin, schemaPath, result)) {
      console.log('[guildly] Database baseline applied and migrations are up to date.');
    } else {
      console.error(
        `[guildly] Fatal: prisma migrate deploy exited with code ${result.status}. Aborting startup.`,
      );
      process.exit(result.status ?? 1);
    }
  } catch (err) {
    console.error('[guildly] Fatal: Failed to execute prisma migrate deploy:', err?.message || err);
    process.exit(1);
  }
}

// 2. Ensure Next.js standalone static assets are in place
const standaloneDir = existsSync(path.join(rootDir, 'standalone', 'packages', 'client', 'server.js'))
  ? path.join(rootDir, 'standalone')
  : path.join(rootDir, 'packages', 'client', '.next', 'standalone');

const staticSrc = path.join(rootDir, 'packages', 'client', '.next', 'static');
const staticDest = path.join(standaloneDir, 'packages', 'client', '.next', 'static');
if (existsSync(staticSrc) && !existsSync(staticDest)) {
  cpSync(staticSrc, staticDest, { recursive: true });
}

const publicSrc = path.join(rootDir, 'packages', 'client', 'public');
const publicDest = path.join(standaloneDir, 'packages', 'client', 'public');
if (existsSync(publicSrc) && !existsSync(publicDest)) {
  cpSync(publicSrc, publicDest, { recursive: true });
}

// 3. Spawn Fastify API + WebSocket Gateway on 127.0.0.1:4000
const serverEntry = path.join(rootDir, 'packages', 'server', 'dist', 'index.js');
const apiProc = spawn(process.execPath, [serverEntry], {
  cwd: rootDir,
  stdio: 'inherit',
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(API_PORT),
  },
});

// 4. Spawn Next.js Standalone Server on 127.0.0.1:3001
const nextEntry = path.join(standaloneDir, 'packages', 'client', 'server.js');
const nextProc = spawn(process.execPath, [nextEntry], {
  cwd: path.dirname(nextEntry),
  stdio: 'inherit',
  env: {
    ...process.env,
    HOSTNAME: '127.0.0.1',
    PORT: String(NEXT_PORT),
    GUILDLY_API_URL: `http://127.0.0.1:${API_PORT}`,
  },
});

// 5. Unified Front-Door HTTP + WebSocket Gateway Proxy on 0.0.0.0:3000
const proxyServer = createUnifiedProxyServer({
  apiPort: API_PORT,
  nextPort: NEXT_PORT,
});

proxyServer.listen(PUBLIC_PORT, '0.0.0.0', () => {
  console.log(
    `[guildly] Unified production container listening on http://0.0.0.0:${PUBLIC_PORT} (API/Gateway -> :${API_PORT}, Next.js -> :${NEXT_PORT})`,
  );
});

function shutdown() {
  proxyServer.close();
  apiProc.kill('SIGTERM');
  nextProc.kill('SIGTERM');
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
