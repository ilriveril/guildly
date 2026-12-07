// Runs the Prisma CLI with the repo-root .env loaded (existing env vars win).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const envPath = path.resolve(import.meta.dirname, '../../../.env');
if (existsSync(envPath)) process.loadEnvFile(envPath);

const result = spawnSync('npx', ['prisma', ...process.argv.slice(2)], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  cwd: path.resolve(import.meta.dirname, '..'),
});
process.exit(result.status ?? 1);
