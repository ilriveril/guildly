import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import type {
  BackupFileDTO,
  BackupManifest,
  BackupScheduleConfig,
  RestoreResultDTO,
} from '@guildly/shared';
import type { AppConfig } from '../../config';
import type { EventBus } from '../../realtime/bus';
import type { PresenceStore } from '../../realtime/presence';
import type { VoiceMusicManager } from '../../realtime/music';
import type { VoiceRoomManager } from '../../realtime/voice';
import type { VoiceWhiteboardManager } from '../../realtime/whiteboard';
import { recordAuditLog } from '../audit';
import type { GuildService } from '../guild';
import { unpackTarGz } from './tar';
import { createSnapshotArchive, type SnapshotOptions, type SnapshotResult } from './snapshot-engine';
import { executeRestore, unpackAndDecryptBackup } from './restore-engine';

export class BackupService {
  private isMaintenanceLocked = false;
  private isRestoreInProgress = false;
  private isScheduleRunning = false;
  private scheduleTimer: NodeJS.Timeout | null = null;
  private scheduleConfigPath: string;
  private legacyScheduleConfigPath: string;

  constructor(
    private prisma: PrismaClient,
    private config: AppConfig,
    private bus: EventBus,
    private guild: GuildService,
    private presence: PresenceStore,
    private voice?: VoiceRoomManager,
    private music?: VoiceMusicManager,
    private whiteboard?: VoiceWhiteboardManager,
  ) {
    this.scheduleConfigPath = path.join(config.backupDir, 'backup-schedule.json');
    this.legacyScheduleConfigPath = path.join(path.dirname(config.backupDir), 'backup-schedule.json');
  }

  public get isLocked(): boolean {
    return this.isMaintenanceLocked;
  }

  /**
   * Initializes the backup directory and starts the background rolling snapshot worker.
   */
  async init(): Promise<void> {
    if (!existsSync(this.config.backupDir)) {
      await mkdir(this.config.backupDir, { recursive: true });
    }
    await this.startScheduler();
  }

  /**
   * Lists all local backup snapshots found in BACKUP_DIR.
   */
  async listBackups(): Promise<BackupFileDTO[]> {
    if (!existsSync(this.config.backupDir)) {
      return [];
    }

    const files = await readdir(this.config.backupDir);
    const backups: BackupFileDTO[] = [];

    for (const file of files) {
      if (!file.endsWith('.guildly.tar.gz')) continue;

      const fullPath = path.join(this.config.backupDir, file);
      try {
        const fileStat = await stat(fullPath);
        const buf = await readFile(fullPath);

        // Quick inspection of manifest from tar entries
        const entries = unpackTarGz(buf);
        const manifestEntry = entries.find((e) => e.name === 'manifest.json');
        if (!manifestEntry) continue;

        const manifest: BackupManifest = JSON.parse(manifestEntry.data.toString('utf8'));
        const totalRecords = Object.values(manifest.databaseRecordsCount ?? {}).reduce(
          (sum, n) => sum + (typeof n === 'number' ? n : 0),
          0,
        );

        backups.push({
          filename: file,
          sizeBytes: fileStat.size,
          createdAt: manifest.createdAt || fileStat.birthtime.toISOString(),
          encryptionMode: manifest.encryptionMode,
          includeAttachments: manifest.includeAttachments,
          isPreRestoreRollback: Boolean(manifest.isPreRestoreRollback),
          guildName: manifest.guildName,
          recordCount: totalRecords,
        });
      } catch {
        // Skip unreadable or incomplete archives
      }
    }

    // Sort newest first
    return backups.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  /**
   * Generates a new backup archive and saves it to BACKUP_DIR.
   */
  async createBackup(options: SnapshotOptions): Promise<SnapshotResult> {
    if (!existsSync(this.config.backupDir)) {
      await mkdir(this.config.backupDir, { recursive: true });
    }

    const result = await createSnapshotArchive(
      this.prisma,
      this.config.secret,
      this.config.uploadDir,
      options,
    );

    const targetPath = path.join(this.config.backupDir, result.filename);
    await writeFile(targetPath, result.buffer);

    return result;
  }

  /**
   * Deletes a local backup archive from BACKUP_DIR.
   */
  async deleteBackup(filename: string): Promise<void> {
    const safeFilename = path.basename(filename);
    if (!safeFilename.endsWith('.guildly.tar.gz')) {
      throw new Error('Invalid backup filename.');
    }

    const targetPath = path.join(this.config.backupDir, safeFilename);
    if (existsSync(targetPath)) {
      await rm(targetPath, { force: true });
    }
  }

  /**
   * Returns the filesystem path to a local backup file.
   */
  getBackupFilePath(filename: string): string {
    const safeFilename = path.basename(filename);
    if (!safeFilename.endsWith('.guildly.tar.gz')) {
      throw new Error('Invalid backup filename.');
    }
    const fullPath = path.join(this.config.backupDir, safeFilename);
    if (!existsSync(fullPath)) {
      throw new Error('Backup file not found.');
    }
    return fullPath;
  }

  /**
   * Restores an archive from a binary buffer (uploaded or loaded from disk).
   */
  async restoreFromBuffer(
    archiveBuffer: Buffer,
    passphrase: string | undefined,
    confirmPhrase: string,
    actor: { id: string; username: string; ip?: string },
  ): Promise<RestoreResultDTO> {
    if (this.isRestoreInProgress || this.isMaintenanceLocked) {
      throw new Error('Archive restoration is already in progress.');
    }
    this.isRestoreInProgress = true;

    try {
      // 1. Verify confirm phrase
      const currentGuildId = await this.guild.ensureGuild();
      const currentGuild = await this.prisma.guild.findUniqueOrThrow({
        where: { id: currentGuildId },
      });

      const normalizedConfirm = confirmPhrase.trim().toLowerCase();
      const normalizedGuild = currentGuild.name.trim().toLowerCase();
      if (normalizedConfirm !== normalizedGuild && confirmPhrase.trim() !== 'RESTORE') {
        throw new Error(`Confirmation phrase must match "${currentGuild.name}" or "RESTORE".`);
      }

      // 2. Validate and decrypt archive in memory before taking any destructive action
      const decrypted = await unpackAndDecryptBackup(archiveBuffer, this.config.secret, passphrase);

      // 3. Enter maintenance mode and notify all connected WebSocket clients
      this.isMaintenanceLocked = true;
      await this.bus
        .publish({
          op: 'MAINTENANCE_LOCK',
          d: { reason: 'System restoration in progress by instance administrator.', startedAt: Date.now() },
          audience: { type: 'all' },
        })
        .catch(() => undefined);

      // 4. Create an automatic pre-restore safety rollback snapshot on disk
      try {
        await this.createBackup({
          encryptionMode: 'instance_secret',
          includeAttachments: true,
          isPreRestoreRollback: true,
        });
      } catch (err) {
        console.warn('[backup] Pre-restore rollback snapshot failed:', err);
      }

      let restoreResult: RestoreResultDTO;
      try {
        // 5. Execute atomic database wipe & forward restoration
        restoreResult = await executeRestore(
          this.prisma,
          this.config.secret,
          this.config.uploadDir,
          decrypted,
        );

        // 6. Reset in-memory presence, voice, music, soundboard, and whiteboard states
        await this.guild.resetRealtimeState();
        await this.presence.reset().catch(() => undefined);

        // 6b. Clear GuildService in-memory cache so newly restored guild ID is queried cleanly
        this.guild.clearCache();

        // 7. Record security audit log
        const restoredGuildId = await this.guild.ensureGuild();
        await recordAuditLog(this.prisma, {
          guildId: restoredGuildId,
          actorId: actor.id,
          action: 'RESTORE_INSTANCE',
          target: decrypted.manifest.guildName,
          details: {
            archiveCreatedAt: decrypted.manifest.createdAt,
            recordsRestored: restoreResult.recordsRestored,
            filesRestored: restoreResult.filesRestored,
            secretsRekeyed: restoreResult.secretsRekeyed,
            durationMs: restoreResult.durationMs,
          },
          ipAddress: actor.ip,
        }).catch(() => undefined);
      } finally {
        // Release maintenance lock
        this.isMaintenanceLocked = false;
        await this.bus
          .publish({
            op: 'MAINTENANCE_UNLOCK',
            d: { reason: 'Disaster recovery restore completed.', reloadRequired: true },
            audience: { type: 'all' },
          })
          .catch(() => undefined);
      }

      return restoreResult;
    } finally {
      this.isRestoreInProgress = false;
    }
  }

  /**
   * Executes initial bootstrap restoration on a fresh instance (when needsSetup is true).
   * Does not require an existing guild confirmation or owner authentication.
   */
  async restoreBootstrap(
    archiveBuffer: Buffer,
    passphrase?: string,
  ): Promise<{ success: boolean; guildName: string }> {
    if (this.isRestoreInProgress || this.isMaintenanceLocked) {
      throw new Error('Archive restoration is already in progress.');
    }
    this.isRestoreInProgress = true;

    try {
      const humanCount = await this.prisma.user.count({ where: { isBot: false } });
      if (humanCount > 0) {
        throw new Error('Bootstrap restore is only permitted on a fresh, uninitialized instance.');
      }

      const decrypted = await unpackAndDecryptBackup(archiveBuffer, this.config.secret, passphrase);

      this.isMaintenanceLocked = true;
      try {
        await executeRestore(
          this.prisma,
          this.config.secret,
          this.config.uploadDir,
          decrypted,
        );

        await this.guild.resetRealtimeState();
        this.guild.clearCache();
        await this.guild.ensureGuild();
      } finally {
        this.isMaintenanceLocked = false;
      }

      return {
        success: true,
        guildName: decrypted.manifest.guildName,
      };
    } finally {
      this.isRestoreInProgress = false;
    }
  }

  /**
   * Restores directly from a file stored in BACKUP_DIR.
   */
  async restoreFromLocalFile(
    filename: string,
    passphrase: string | undefined,
    confirmPhrase: string,
    actor: { id: string; username: string; ip?: string },
  ): Promise<RestoreResultDTO> {
    const fullPath = this.getBackupFilePath(filename);
    const buffer = await readFile(fullPath);
    return this.restoreFromBuffer(buffer, passphrase, confirmPhrase, actor);
  }

  /* ------------------------------------------------------------------ */
  /* Rolling Automated Snapshot Scheduler                              */
  /* ------------------------------------------------------------------ */

  async getScheduleConfig(): Promise<BackupScheduleConfig> {
    const defaultConfig: BackupScheduleConfig = {
      enabled: false,
      frequency: 'daily',
      retentionCount: 7,
      includeAttachments: true,
      lastRunAt: null,
      nextRunAt: null,
    };

    const targetPath = existsSync(this.scheduleConfigPath)
      ? this.scheduleConfigPath
      : existsSync(this.legacyScheduleConfigPath)
        ? this.legacyScheduleConfigPath
        : null;
    if (!targetPath) {
      return defaultConfig;
    }

    try {
      const data = await readFile(targetPath, 'utf8');
      return { ...defaultConfig, ...JSON.parse(data) };
    } catch {
      return defaultConfig;
    }
  }

  private async saveScheduleConfig(patch: Partial<BackupScheduleConfig>): Promise<BackupScheduleConfig> {
    const current = await this.getScheduleConfig();
    const updated: BackupScheduleConfig = {
      ...current,
      ...patch,
    };

    if (updated.enabled) {
      if (patch.nextRunAt === undefined) {
        const intervalMs = updated.frequency === 'weekly' ? 7 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
        updated.nextRunAt = new Date(Date.now() + intervalMs).toISOString();
      }
    } else {
      updated.nextRunAt = null;
    }

    await mkdir(this.config.backupDir, { recursive: true });
    await writeFile(this.scheduleConfigPath, JSON.stringify(updated, null, 2), 'utf8');
    return updated;
  }

  async updateScheduleConfig(patch: Partial<BackupScheduleConfig>): Promise<BackupScheduleConfig> {
    const updated = await this.saveScheduleConfig(patch);
    await this.startScheduler();
    return updated;
  }

  private async startScheduler(): Promise<void> {
    if (this.scheduleTimer) {
      clearInterval(this.scheduleTimer);
      this.scheduleTimer = null;
    }

    const config = await this.getScheduleConfig();
    if (!config.enabled) return;

    // Check interval every 10 minutes
    const CHECK_INTERVAL_MS = 10 * 60 * 1000;
    this.scheduleTimer = setInterval(() => {
      this.evaluateScheduledRun().catch(() => undefined);
    }, CHECK_INTERVAL_MS);
    this.scheduleTimer.unref();

    // Also run an immediate check on startup
    void this.evaluateScheduledRun();
  }

  private async evaluateScheduledRun(): Promise<void> {
    if (this.isScheduleRunning || this.isRestoreInProgress || this.isMaintenanceLocked) return;
    this.isScheduleRunning = true;

    try {
      const config = await this.getScheduleConfig();
      if (!config.enabled) return;

      const intervalMs = config.frequency === 'weekly' ? 7 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
      const lastRun = config.lastRunAt ? new Date(config.lastRunAt).getTime() : 0;
      const now = Date.now();

      if (now - lastRun >= intervalMs) {
        try {
          await this.createBackup({
            encryptionMode: 'instance_secret',
            includeAttachments: config.includeAttachments,
            label: 'automated-rolling',
          });

          // Prune old snapshots beyond retentionCount
          await this.pruneOldSnapshots(config.retentionCount);

          // Persist timestamps without tearing down/restarting the active interval
          await this.saveScheduleConfig({
            lastRunAt: new Date().toISOString(),
            nextRunAt: new Date(Date.now() + intervalMs).toISOString(),
          });
        } catch (err) {
          console.warn('[backup] Scheduled snapshot failed:', err);
        }
      }
    } finally {
      this.isScheduleRunning = false;
    }
  }

  private async pruneOldSnapshots(retentionCount: number): Promise<void> {
    const backups = await this.listBackups();
    // Only prune non-rollback automated backups
    const automatedBackups = backups.filter((b) => !b.isPreRestoreRollback);

    if (automatedBackups.length > retentionCount) {
      const toDelete = automatedBackups.slice(retentionCount);
      for (const item of toDelete) {
        await this.deleteBackup(item.filename).catch(() => undefined);
      }
    }
  }
}
