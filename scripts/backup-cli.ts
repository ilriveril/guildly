import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { PrismaClient } from '@prisma/client';
import { loadConfig } from '../packages/server/src/config';
import { createSnapshotArchive } from '../packages/server/src/services/backup/snapshot-engine';

function ask(query: string, hide = false): Promise<string> {
  if (!hide || !process.stdin.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    return new Promise((resolve) => {
      rl.question(query, (ans) => {
        rl.close();
        resolve(ans.trim());
      });
    });
  }

  return new Promise((resolve) => {
    process.stdout.write(query);
    const stdin = process.stdin;
    stdin.resume();
    stdin.setRawMode(true);
    let value = '';
    const onData = (chunk: Buffer) => {
      const ch = chunk.toString('utf8');
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
        resolve(value.trim());
      } else if (ch === '\u0003') {
        stdin.setRawMode(false);
        process.exit(130);
      } else if (ch === '\u007f' || ch === '\b') {
        if (value.length > 0) value = value.slice(0, -1);
      } else {
        value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function main() {
  console.log('\n\x1b[36m===================================================\x1b[0m');
  console.log('\x1b[36m  Guildly Sovereign Vault & Disaster Recovery  \x1b[0m');
  console.log('\x1b[36m  Offline Instance Backup Tool                      \x1b[0m');
  console.log('\x1b[36m===================================================\x1b[0m\n');

  const config = loadConfig();
  const args = process.argv.slice(2);

  let useInstanceSecret = args.includes('--secret') || args.includes('--instance-secret');
  let noAttachments = args.includes('--no-attachments');
  let passphraseArg = args.find((a) => a.startsWith('--passphrase='))?.slice(13);
  if (!passphraseArg) {
    const idx = args.indexOf('--passphrase');
    if (idx >= 0 && args[idx + 1]) passphraseArg = args[idx + 1];
  }

  let encryptionMode: 'passphrase' | 'instance_secret' = useInstanceSecret ? 'instance_secret' : 'passphrase';
  let passphrase = passphraseArg;

  if (!useInstanceSecret && !passphrase) {
    console.log('How would you like to encrypt this backup archive?');
    console.log('  1) Recovery Passphrase (Recommended for portable/offsite backups)');
    console.log('  2) Instance Secret Sealed (Fast local snapshot using GUILDLY_SECRET)');
    const choice = await ask('\nEnter choice [1/2] (default: 1): ');

    if (choice === '2') {
      encryptionMode = 'instance_secret';
    } else {
      encryptionMode = 'passphrase';
      passphrase = await ask('Enter a recovery passphrase (min 6 characters): ', true);
      if (!passphrase || passphrase.length < 6) {
        console.error('\x1b[31mError: Passphrase must be at least 6 characters.\x1b[0m');
        process.exit(1);
      }
    }
  }

  console.log(`\nConnecting to PostgreSQL database at \x1b[33m${config.databaseUrl.replace(/:[^:@]*@/, ':***@')}\x1b[0m...`);
  const prisma = new PrismaClient({ datasourceUrl: config.databaseUrl });

  try {
    console.log('Dumping database records and collecting uploads vault...');
    const startTime = Date.now();

    const result = await createSnapshotArchive(prisma, config.secret, config.uploadDir, {
      encryptionMode,
      passphrase,
      includeAttachments: !noAttachments,
      label: 'cli-offline',
    });

    if (!existsSync(config.backupDir)) {
      await mkdir(config.backupDir, { recursive: true });
    }

    const outputPath = path.join(config.backupDir, result.filename);
    await writeFile(outputPath, result.buffer);

    const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(2);
    const sizeMb = (result.buffer.length / (1024 * 1024)).toFixed(2);

    console.log('\n\x1b[32m✔ Sovereign backup archive created successfully!\x1b[0m');
    console.log(`  File:        \x1b[36m${outputPath}\x1b[0m`);
    console.log(`  Size:        \x1b[33m${sizeMb} MB\x1b[0m (${result.buffer.length.toLocaleString()} bytes)`);
    console.log(`  Duration:    ${elapsedSec}s`);
    console.log(`  Encryption:  ${encryptionMode === 'passphrase' ? 'Argon2id + AES-256-GCM' : 'Instance Secret (HKDF + AES-256-GCM)'}`);
    console.log(`  Records:     ${JSON.stringify(result.manifest.databaseRecordsCount)}`);
    console.log(`  Media Files: ${result.manifest.uploadsCount} files\n`);
  } catch (err: unknown) {
    console.error(`\x1b[31mBackup failed: ${err instanceof Error ? err.message : String(err)}\x1b[0m`);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
