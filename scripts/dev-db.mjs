// Zero-Docker local PostgreSQL for development & tests.
// Starts a real Postgres server (via the embedded-postgres npm binaries)
// with its data in ./.data/postgres and creates guildly_dev + guildly_test.
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const databaseDir = path.join(root, '.data', 'postgres');
const port = Number(process.env.DEV_DB_PORT ?? 5433);

const pg = new EmbeddedPostgres({
  databaseDir,
  user: 'guildly',
  password: 'guildly-dev',
  port,
  persistent: true,
  initdbFlags: ['--encoding=UTF8', '--locale=C'],
  onLog: () => {},
  onError: (msg) => console.error('[postgres]', String(msg).trim()),
});

if (!existsSync(path.join(databaseDir, 'PG_VERSION'))) {
  console.log('Initialising local Postgres cluster in .data/postgres …');
  await pg.initialise();
}

await pg.start();

for (const db of ['guildly_dev', 'guildly_test']) {
  try {
    await pg.createDatabase(db);
    console.log(`  created database ${db}`);
  } catch {
    // already exists
  }
}

console.log(`✔ Local Postgres running on postgresql://guildly:guildly-dev@localhost:${port} (Ctrl+C to stop)`);

const stop = async () => {
  await pg.stop().catch(() => undefined);
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
