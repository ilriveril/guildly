import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { PrismaClient } from '@prisma/client';
import { loadConfig } from '../packages/server/src/config';
import { executeRestore, unpackAndDecryptBackup } from '../packages/server/src/services/backup/restore-engine';
import { createSnapshotArchive } from '../packages/server/src/services/backup/snapshot-engine';

function ask(query: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(query, (ans) => {
      rl.close();
      resolve(ans.trim());
    });
  });
}

async function main() {
  console.log('\n\x1b[31m===================================================\x1b[0m');
  console.log('\x1b[31m  Guildly Sovereign Vault & Disaster Recovery  \x1b[0m');
  console.log('\x1b[31m  Offline Disaster Recovery Restore Tool           \x1b[0m');
  console.log('\x1b[31m===================================================\x1b[0m\n');

  const config = loadConfig();
  const args = process.argv.slice(2);

  const archiveArg = args.find((a) => !a.startsWith('--'));
  if (!archiveArg) {
    console.error('Usage: npm run restore -- <path-to-archive.guildly.tar.gz> [--passphrase <pwd>] [--confirm]');
    process.exit(1);
  }

  const archivePath = path.resolve(process.cwd(), archiveArg);
  if (!existsSync(archivePath)) {
    console.error(`\x1b[31mError: Backup archive not found at ${archivePath}\x1b[0m`);
    process.exit(1);
  }

  let passphraseArg = args.find((a) => a.startsWith('--passphrase='))?.slice(13);
  if (!passphraseArg) {
    const idx = args.indexOf('--passphrase');
    if (idx >= 0 && args[idx + 1]) passphraseArg = args[idx + 1];
  }

  const autoConfirm = args.includes('--confirm') || args.includes('-y');
  const skipRollback = args.includes('--no-rollback');

  console.log(`Loading archive from \x1b[36m${archivePath}\x1b[0m...`);
  const archiveBuffer = await readFile(archivePath);

  let passphrase = passphraseArg;
  let decrypted: any;

  try {
    // Attempt decryption (may prompt if passphrase is required)
    try {
      decrypted = await unpackAndDecryptBackup(archiveBuffer, config.secret, passphrase);
    } catch (err: any) {
      if (err.message.includes('passphrase') && !passphrase) {
        passphrase = await ask('\x1b[33mEnter the recovery passphrase for this archive: \x1b[0m');
        decrypted = await unpackAndDecryptBackup(archiveBuffer, config.secret, passphrase);
      } else {
        throw err;
      }
    }
  } catch (err: any) {
    console.error(`\x1b[31mDecryption failed: ${err.message}\x1b[0m`);
    process.exit(1);
  }

  console.log('\nArchive Manifest Details:');
  console.log(`  Guild Name:   \x1b[32m${decrypted.manifest.guildName}\x1b[0m (${decrypted.manifest.guildId})`);
  console.log(`  Archived At:  ${decrypted.manifest.createdAt}`);
  console.log(`  Encryption:   ${decrypted.manifest.encryptionMode}`);
  console.log(`  Records:      ${JSON.stringify(decrypted.manifest.databaseRecordsCount)}`);
  console.log(`  Media Files:  ${decrypted.uploadFiles.length} files\n`);

  if (!autoConfirm) {
    console.log('\x1b[31mWARNING: Restoring will overwrite the current PostgreSQL database and uploaded files!\x1b[0m');
    const confirmation = await ask(`Type "RESTORE" to confirm: `);
    if (confirmation.trim() !== 'RESTORE') {
      console.log('Restoration aborted.');
      process.exit(0);
    }
  }

  console.log(`\nConnecting to PostgreSQL database at \x1b[33m${config.databaseUrl.replace(/:[^:@]*@/, ':***@')}\x1b[0m...`);
  const prisma = new PrismaClient({ datasourceUrl: config.databaseUrl });

  try {
    // Pre-restore safety rollback snapshot
    if (!skipRollback) {
      console.log('Creating pre-restore safety rollback snapshot...');
      try {
        const rollback = await createSnapshotArchive(prisma, config.secret, config.uploadDir, {
          encryptionMode: 'instance_secret',
          includeAttachments: true,
          isPreRestoreRollback: true,
        });
        const rollbackPath = path.join(config.backupDir, rollback.filename);
        await readFile(rollbackPath).catch(async () => {
          const { writeFile } = await import('node:fs/promises');
          await writeFile(rollbackPath, rollback.buffer);
        });
        console.log(`  Safety rollback saved to \x1b[36m${rollback.filename}\x1b[0m`);
      } catch {
        console.warn('  (Could not generate pre-restore rollback; continuing with restore)');
      }
    }

    console.log('Executing atomic database wipe and restore...');
    const result = await executeRestore(prisma, config.secret, config.uploadDir, decrypted);

    console.log('\n\x1b[32m===================================================\x1b[0m');
    console.log('\x1b[32m  Disaster Recovery Restore Completed Successfully!\x1b[0m');
    console.log('\x1b[32m===================================================\x1b[0m');
    console.log(`  Duration:        ${(result.durationMs / 1000).toFixed(2)}s`);
    console.log(`  Database Tables: Restored ${Object.entries(result.recordsRestored).map(([k, v]) => `${v} ${k}`).join(', ')}`);
    console.log(`  Files Extracted: ${result.filesRestored} files to ${config.uploadDir}`);
    console.log(`  Secrets Rekeyed: ${result.secretsRekeyed.totp} TOTP 2FA keys, ${result.secretsRekeyed.bots} AI Bot API keys`);
    console.log('\n\x1b[36mYou may now start or restart Guildly to enjoy your restored sovereign community.\x1b[0m\n');
  } catch (err: any) {
    console.error(`\x1b[31mRestore failed: ${err?.message || err}\x1b[0m`);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
