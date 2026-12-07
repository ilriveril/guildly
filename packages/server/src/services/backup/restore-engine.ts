import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Prisma, type PrismaClient } from '@prisma/client';

function toNullableJson(
  value: Prisma.JsonValue | null | undefined,
): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  return value === null || value === undefined ? Prisma.JsonNull : (value as Prisma.InputJsonValue);
}

function toRequiredJson(value: Prisma.JsonValue): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  return value === null ? Prisma.JsonNull : (value as Prisma.InputJsonValue);
}
import type { BackupManifest, RestoreResultDTO } from '@guildly/shared';
import { decrypt, deriveKey, encrypt } from '../../auth/crypto';
import type { DatabaseDump } from './snapshot-engine';
import { unpackTarGz } from './tar';
import {
  decryptVaultBuffer,
  deriveInstanceBackupKey,
  derivePassphraseKey,
} from './crypto';

export interface RestoreOptions {
  passphrase?: string;
  confirmPhrase: string;
}

export interface DecryptedBackup {
  manifest: BackupManifest;
  dump: DatabaseDump;
  sourceSecretsMeta: {
    sourceTotpKeyHex: string;
    sourceBotKeyHex: string;
    instanceSecretSha256?: string;
  };
  uploadFiles: Array<{ relPath: string; data: Buffer }>;
}

/**
 * Validates, decrypts, and unpacks an archive buffer in memory.
 */
export async function unpackAndDecryptBackup(
  archiveBuffer: Buffer,
  currentSecret: string,
  passphrase?: string,
): Promise<DecryptedBackup> {
  const entries = unpackTarGz(archiveBuffer);

  const manifestEntry = entries.find((e) => e.name === 'manifest.json');
  if (!manifestEntry) {
    throw new Error('Invalid archive: missing manifest.json');
  }

  const manifest: BackupManifest = JSON.parse(manifestEntry.data.toString('utf8'));
  if (manifest.format !== 'guildly.vault.v1') {
    throw new Error(`Unsupported archive format: ${manifest.format}`);
  }

  const dbVaultEntry = entries.find((e) => e.name === 'database.vault');
  const secretsVaultEntry = entries.find((e) => e.name === 'secrets.vault');

  if (!dbVaultEntry || !secretsVaultEntry) {
    throw new Error('Invalid archive: missing encrypted database or secrets vault.');
  }

  // Derive decryption key
  let decryptionKey: Buffer;
  if (manifest.encryptionMode === 'passphrase') {
    if (!passphrase) {
      throw new Error('This backup is encrypted with a recovery passphrase. Please provide the passphrase.');
    }
    if (!manifest.encryptionSalt) {
      throw new Error('Corrupted archive: missing Argon2id encryption salt in manifest.');
    }
    const salt = Buffer.from(manifest.encryptionSalt, 'base64url');
    decryptionKey = await derivePassphraseKey(passphrase, salt);
  } else {
    decryptionKey = deriveInstanceBackupKey(currentSecret);
  }

  // Decrypt database and secrets
  let dbPlainBuffer: Buffer;
  let secretsPlainBuffer: Buffer;
  try {
    dbPlainBuffer = decryptVaultBuffer(decryptionKey, dbVaultEntry.data);
    secretsPlainBuffer = decryptVaultBuffer(decryptionKey, secretsVaultEntry.data);
  } catch (err) {
    if (manifest.encryptionMode === 'passphrase') {
      throw new Error('Failed to decrypt archive. The provided recovery passphrase is incorrect.');
    }
    throw new Error(
      'Failed to decrypt archive sealed with instance secret. The target server GUILDLY_SECRET does not match the source server secret.',
    );
  }

  // Verify checksums if present
  const checksumEntry = entries.find((e) => e.name === 'checksums.json');
  if (checksumEntry) {
    const checksums: Record<string, string> = JSON.parse(checksumEntry.data.toString('utf8'));
    const actualDbVaultHash = createHash('sha256').update(dbVaultEntry.data).digest('hex');
    if (!checksums['database.vault'] || checksums['database.vault'] !== actualDbVaultHash) {
      throw new Error('Checksum mismatch: database.vault is corrupted or was modified.');
    }
    const actualSecretsHash = createHash('sha256').update(secretsVaultEntry.data).digest('hex');
    if (!checksums['secrets.vault'] || checksums['secrets.vault'] !== actualSecretsHash) {
      throw new Error('Checksum mismatch: secrets.vault is corrupted or was modified.');
    }
    for (const entry of entries) {
      if (entry.name.startsWith('uploads/')) {
        const expectedHash = checksums[entry.name];
        const actualHash = createHash('sha256').update(entry.data).digest('hex');
        if (!expectedHash || expectedHash !== actualHash) {
          throw new Error(`Checksum mismatch: upload "${entry.name}" is corrupted or was modified.`);
        }
      }
    }
  }

  const dump: DatabaseDump = JSON.parse(dbPlainBuffer.toString('utf8'));
  const sourceSecretsMeta = JSON.parse(secretsPlainBuffer.toString('utf8'));

  // Collect upload files
  const uploadFiles = entries
    .filter((e) => e.name.startsWith('uploads/'))
    .map((e) => {
      const rawRel = e.name.slice('uploads/'.length);
      const cleanRel = rawRel.replace(/\0/g, '').replace(/^[a-zA-Z]:[/\\]*/, '').replace(/^[/\\]+/, '');
      const normalizedRel = path.posix.normalize(cleanRel.replace(/\\/g, '/'));
      if (
        !normalizedRel ||
        normalizedRel === '.' ||
        normalizedRel === '..' ||
        normalizedRel.startsWith('../') ||
        normalizedRel.includes('/../')
      ) {
        throw new Error(`Path traversal attempt detected in archive entry: ${e.name}`);
      }
      return {
        relPath: normalizedRel,
        data: e.data,
      };
    });

  return { manifest, dump, sourceSecretsMeta, uploadFiles };
}

/**
 * Re-encrypts user TOTP secrets and bot API keys if the target GUILDLY_SECRET differs.
 */
export function rekeySecrets(
  dump: DatabaseDump,
  sourceSecretsMeta: { sourceTotpKeyHex: string; sourceBotKeyHex: string },
  targetSecret: string,
): { totpCount: number; botsCount: number; failedTotpCount: number; failedBotsCount: number } {
  const targetTotpKey = deriveKey(targetSecret, 'totp-encryption');
  const targetBotKey = deriveKey(targetSecret, 'bot-api-keys');

  const sourceTotpKey = Buffer.from(sourceSecretsMeta.sourceTotpKeyHex, 'hex');
  const sourceBotKey = Buffer.from(sourceSecretsMeta.sourceBotKeyHex, 'hex');

  let totpCount = 0;
  let botsCount = 0;
  let failedTotpCount = 0;
  let failedBotsCount = 0;

  const isTotpKeyDifferent = !sourceTotpKey.equals(targetTotpKey);
  const isBotKeyDifferent = !sourceBotKey.equals(targetBotKey);

  if (isTotpKeyDifferent) {
    for (const user of dump.users) {
      if (user.totpSecret) {
        try {
          const plainSecret = decrypt(sourceTotpKey, user.totpSecret);
          user.totpSecret = encrypt(targetTotpKey, plainSecret);
          totpCount++;
        } catch {
          // Clear undecryptable TOTP secret to prevent permanent user lockout on login
          user.totpSecret = null;
          failedTotpCount++;
        }
      }
    }
  }

  if (isBotKeyDifferent) {
    for (const bot of dump.botConfigs) {
      if (bot.apiKeyEncrypted) {
        try {
          const plainApiKey = decrypt(sourceBotKey, bot.apiKeyEncrypted);
          bot.apiKeyEncrypted = encrypt(targetBotKey, plainApiKey);
          botsCount++;
        } catch {
          // Clear undecryptable API key so admins can detect and re-enter it cleanly
          bot.apiKeyEncrypted = null;
          failedBotsCount++;
        }
      }
    }
  }

  if (failedTotpCount > 0 || failedBotsCount > 0) {
    console.warn(
      `[backup] Cleared undecryptable secrets during restore re-keying (totp=${failedTotpCount}, botApiKeys=${failedBotsCount}).`,
    );
  }

  return { totpCount, botsCount, failedTotpCount, failedBotsCount };
}

/**
 * Executes disaster recovery restoration into PostgreSQL and the uploads vault.
 */
export async function executeRestore(
  prisma: PrismaClient,
  targetSecret: string,
  uploadDir: string,
  decrypted: DecryptedBackup,
): Promise<RestoreResultDTO> {
  const startTime = Date.now();
  const { dump, sourceSecretsMeta, uploadFiles } = decrypted;

  // 1. Transparent secret re-keying
  const secretsRekeyed = rekeySecrets(dump, sourceSecretsMeta, targetSecret);

  // 2. Atomic database wipe and restoration
  await prisma.$transaction(
    async (tx) => {
      // Delete existing records in reverse dependency order
      await tx.messageEmbedding.deleteMany();
      await tx.canvasEmbedding.deleteMany();
      await tx.messageReaction.deleteMany();
      await tx.message.deleteMany();
      await tx.channelCanvas.deleteMany();
      await tx.attachment.deleteMany();
      await tx.soundboardSound.deleteMany();
      await tx.customEmoji.deleteMany();
      await tx.playlistTrack.deleteMany();
      await tx.playlist.deleteMany();
      await tx.webhook.deleteMany();
      await tx.invite.deleteMany();
      await tx.guildBan.deleteMany();
      await tx.pushSubscription.deleteMany();
      await tx.userNotificationSoundPreference.deleteMany();
      await tx.userNotificationSound.deleteMany();
      await tx.botConfig.deleteMany();
      await tx.userChannelPreference.deleteMany();
      await tx.userCategoryPreference.deleteMany();
      await tx.channelNotificationSetting.deleteMany();
      await tx.channelPermissionOverwrite.deleteMany();
      await tx.channelParticipant.deleteMany();
      await tx.channelManager.deleteMany();
      await tx.channel.deleteMany();
      await tx.category.deleteMany();
      await tx.guildMember.deleteMany();
      await tx.role.deleteMany();
      await tx.passwordResetToken.deleteMany();
      await tx.session.deleteMany();
      await tx.auditLog.deleteMany();
      await tx.user.deleteMany();
      await tx.guild.deleteMany();

      // Forward restoration: Guild
      for (const g of dump.guilds) {
        await tx.guild.create({
          data: {
            id: g.id,
            name: g.name,
            description: g.description,
            iconUrl: g.iconUrl,
            createdAt: new Date(g.createdAt),
            updatedAt: new Date(g.updatedAt),
            vapidPublicKey: g.vapidPublicKey,
            vapidPrivateKey: g.vapidPrivateKey,
          },
        });
      }

      // Users
      for (const u of dump.users) {
        await tx.user.create({
          data: {
            id: u.id,
            username: u.username,
            displayName: u.displayName,
            passwordHash: u.passwordHash,
            avatarUrl: u.avatarUrl,
            bannerUrl: u.bannerUrl,
            bio: u.bio ?? null,
            totpSecret: u.totpSecret,
            totpEnabled: u.totpEnabled,
            isInstanceAdmin: u.isInstanceAdmin,
            isBot: u.isBot,
            createdAt: new Date(u.createdAt),
            updatedAt: new Date(u.updatedAt),
          },
        });
      }

      // Roles
      for (const r of dump.roles) {
        await tx.role.create({
          data: {
            id: r.id,
            guildId: r.guildId,
            name: r.name,
            color: r.color,
            position: r.position,
            permissions: BigInt(r.permissions),
            isDefault: r.isDefault,
            createdAt: new Date(r.createdAt),
          },
        });
      }

      // GuildMembers with roles
      for (const m of dump.guildMembers) {
        await tx.guildMember.create({
          data: {
            id: m.id,
            guildId: m.guildId,
            userId: m.userId,
            nickname: m.nickname,
            notificationsMuted: m.notificationsMuted,
            joinedAt: new Date(m.joinedAt),
            roles: {
              connect: (m.roleIds ?? []).map((id: string) => ({ id })),
            },
          },
        });
      }

      // Categories
      for (const c of dump.categories) {
        await tx.category.create({
          data: {
            id: c.id,
            guildId: c.guildId,
            name: c.name,
            position: c.position,
          },
        });
      }

      // Channels
      for (const ch of dump.channels) {
        await tx.channel.create({
          data: {
            id: ch.id,
            guildId: ch.guildId,
            categoryId: ch.categoryId,
            name: ch.name,
            topic: ch.topic,
            type: ch.type,
            position: ch.position,
            isPrivate: ch.isPrivate,
            allowAiAgents: ch.allowAiAgents ?? true,
            createdAt: new Date(ch.createdAt),
          },
        });
      }

      // ChannelManagers & ChannelParticipants
      for (const cm of dump.channelManagers) {
        await tx.channelManager.create({
          data: {
            id: cm.id,
            channelId: cm.channelId,
            userId: cm.userId,
            createdAt: new Date(cm.createdAt),
          },
        });
      }

      for (const cp of dump.channelParticipants) {
        await tx.channelParticipant.create({
          data: {
            id: cp.id,
            channelId: cp.channelId,
            userId: cp.userId,
            hidden: Boolean(cp.hidden ?? false),
            clearedAt: cp.clearedAt ? new Date(cp.clearedAt) : null,
            joinedAt: new Date(cp.joinedAt),
          },
        });
      }

      if (Array.isArray(dump.channelPermissionOverwrites)) {
        for (const ow of dump.channelPermissionOverwrites) {
          await tx.channelPermissionOverwrite.create({
            data: {
              id: ow.id,
              channelId: ow.channelId,
              targetType: ow.targetType,
              targetId: ow.targetId,
              allow: BigInt(ow.allow),
              deny: BigInt(ow.deny),
              createdAt: new Date(ow.createdAt),
            },
          });
        }
      }

      if (Array.isArray(dump.channelNotificationSettings)) {
        for (const cns of dump.channelNotificationSettings) {
          await tx.channelNotificationSetting.create({
            data: {
              id: cns.id,
              userId: cns.userId,
              channelId: cns.channelId,
              level: cns.level,
              mutedUntil: cns.mutedUntil ? new Date(cns.mutedUntil) : null,
              createdAt: new Date(cns.createdAt),
              updatedAt: new Date(cns.updatedAt ?? cns.createdAt),
            },
          });
        }
      }

      if (Array.isArray(dump.userChannelPreferences)) {
        for (const ucp of dump.userChannelPreferences) {
          await tx.userChannelPreference.create({
            data: {
              id: ucp.id,
              userId: ucp.userId,
              channelId: ucp.channelId,
              hidden: Boolean(ucp.hidden ?? false),
              position: typeof ucp.position === 'number' ? ucp.position : null,
              createdAt: new Date(ucp.createdAt),
              updatedAt: new Date(ucp.updatedAt ?? ucp.createdAt),
            },
          });
        }
      }

      if (Array.isArray(dump.userCategoryPreferences)) {
        for (const ucat of dump.userCategoryPreferences) {
          await tx.userCategoryPreference.create({
            data: {
              id: ucat.id,
              userId: ucat.userId,
              categoryId: ucat.categoryId,
              hidden: Boolean(ucat.hidden ?? false),
              position: ucat.position ?? null,
              createdAt: new Date(ucat.createdAt),
              updatedAt: new Date(ucat.updatedAt ?? ucat.createdAt),
            },
          });
        }
      }

      // Messages (ordered by createdAt to satisfy parent replyTo relations)
      for (const msg of dump.messages) {
        await tx.message.create({
          data: {
            id: msg.id,
            channelId: msg.channelId,
            authorId: msg.authorId,
            replyToId: msg.replyToId,
            content: msg.content,
            isPinned: msg.isPinned,
            isEdited: msg.isEdited,
            hiddenForUserIds: Array.isArray(msg.hiddenForUserIds) ? msg.hiddenForUserIds : [],
            metadata: toNullableJson(msg.metadata),
            createdAt: new Date(msg.createdAt),
            updatedAt: new Date(msg.updatedAt),
          },
        });
      }

      // MessageReactions
      for (const mr of dump.messageReactions) {
        await tx.messageReaction.create({
          data: {
            id: mr.id,
            messageId: mr.messageId,
            userId: mr.userId,
            emoji: mr.emoji,
            createdAt: new Date(mr.createdAt),
          },
        });
      }

      // Invites
      for (const inv of dump.invites) {
        await tx.invite.create({
          data: {
            id: inv.id,
            guildId: inv.guildId,
            code: inv.code,
            creatorId: inv.creatorId,
            maxUses: inv.maxUses,
            uses: inv.uses,
            expiresAt: inv.expiresAt ? new Date(inv.expiresAt) : null,
            revokedAt: inv.revokedAt ? new Date(inv.revokedAt) : null,
            createdAt: new Date(inv.createdAt),
          },
        });
      }

      // BotConfigs
      for (const bot of dump.botConfigs) {
        await tx.botConfig.create({
          data: {
            id: bot.id,
            guildId: bot.guildId,
            userId: bot.userId,
            name: bot.name,
            avatarUrl: bot.avatarUrl,
            provider: bot.provider,
            modelName: bot.modelName,
            apiEndpoint: bot.apiEndpoint,
            apiKeyEncrypted: bot.apiKeyEncrypted,
            systemPrompt: bot.systemPrompt,
            enabledTools: toNullableJson(bot.enabledTools),
            memoryIndexingEnabled: Boolean(bot.memoryIndexingEnabled ?? false),
            indexedChannelIds: toNullableJson(bot.indexedChannelIds),
            isEnabled: bot.isEnabled,
            isDefault: bot.isDefault,
            createdAt: new Date(bot.createdAt),
            updatedAt: new Date(bot.updatedAt),
          },
        });
      }

      // Webhooks
      for (const wh of dump.webhooks) {
        await tx.webhook.create({
          data: {
            id: wh.id,
            guildId: wh.guildId,
            channelId: wh.channelId,
            createdById: wh.createdById,
            name: wh.name,
            tokenHash: wh.tokenHash,
            tokenPrefix: wh.tokenPrefix,
            lastUsedAt: wh.lastUsedAt ? new Date(wh.lastUsedAt) : null,
            createdAt: new Date(wh.createdAt),
          },
        });
      }

      // Attachments
      for (const att of dump.attachments) {
        await tx.attachment.create({
          data: {
            id: att.id,
            guildId: att.guildId,
            channelId: att.channelId,
            uploaderId: att.uploaderId,
            filename: att.filename,
            storageKey: att.storageKey,
            mimeType: att.mimeType,
            sizeBytes: att.sizeBytes,
            sha256: att.sha256,
            createdAt: new Date(att.createdAt),
          },
        });
      }

      // ChannelCanvases
      for (const cv of dump.channelCanvases) {
        await tx.channelCanvas.create({
          data: {
            id: cv.id,
            channelId: cv.channelId,
            state: toRequiredJson(cv.state),
            updatedAt: new Date(cv.updatedAt),
          },
        });
      }

      // AuditLogs
      for (const al of dump.auditLogs) {
        await tx.auditLog.create({
          data: {
            id: al.id,
            guildId: al.guildId,
            actorId: al.actorId,
            action: al.action,
            target: al.target,
            details: toNullableJson(al.details),
            ipAddress: al.ipAddress,
            createdAt: new Date(al.createdAt),
          },
        });
      }

      // GuildBans
      for (const ban of dump.guildBans) {
        await tx.guildBan.create({
          data: {
            id: ban.id,
            guildId: ban.guildId,
            userId: ban.userId,
            reason: ban.reason,
            createdById: ban.createdById,
            createdAt: new Date(ban.createdAt),
          },
        });
      }

      // PushSubscriptions
      for (const ps of dump.pushSubscriptions) {
        await tx.pushSubscription.create({
          data: {
            id: ps.id,
            userId: ps.userId,
            endpoint: ps.endpoint,
            p256dh: ps.p256dh,
            auth: ps.auth,
            userAgent: ps.userAgent,
            createdAt: new Date(ps.createdAt),
          },
        });
      }

      // SoundboardSounds
      for (const sb of dump.soundboardSounds) {
        await tx.soundboardSound.create({
          data: {
            id: sb.id,
            guildId: sb.guildId,
            uploaderId: sb.uploaderId,
            name: sb.name,
            emoji: sb.emoji,
            storageKey: sb.storageKey,
            mimeType: sb.mimeType,
            sizeBytes: sb.sizeBytes,
            durationSec: sb.durationSec,
            createdAt: new Date(sb.createdAt),
          },
        });
      }

      // CustomEmojis
      for (const emoji of dump.customEmojis ?? []) {
        await tx.customEmoji.create({
          data: {
            id: emoji.id,
            guildId: emoji.guildId,
            uploaderId: emoji.uploaderId,
            name: emoji.name,
            storageKey: emoji.storageKey,
            mimeType: emoji.mimeType,
            sizeBytes: emoji.sizeBytes,
            isAnimated: emoji.isAnimated,
            createdAt: new Date(emoji.createdAt),
            updatedAt: new Date(emoji.updatedAt),
          },
        });
      }

      // Playlists
      for (const pl of dump.playlists) {
        await tx.playlist.create({
          data: {
            id: pl.id,
            name: pl.name,
            description: pl.description,
            userId: pl.userId,
            guildId: pl.guildId,
            isGuildShared: pl.isGuildShared,
            createdAt: new Date(pl.createdAt),
            updatedAt: new Date(pl.updatedAt),
          },
        });
      }

      // PlaylistTracks
      for (const plt of dump.playlistTracks) {
        await tx.playlistTrack.create({
          data: {
            id: plt.id,
            playlistId: plt.playlistId,
            trackId: plt.trackId,
            title: plt.title,
            artist: plt.artist,
            album: plt.album,
            filename: plt.filename,
            durationSec: plt.durationSec,
            sizeBytes: BigInt(plt.sizeBytes),
            mimeType: plt.mimeType,
            sourceType: plt.sourceType,
            sourceUrl: plt.sourceUrl,
            thumbnailUrl: plt.thumbnailUrl,
            position: plt.position,
            addedAt: new Date(plt.addedAt),
          },
        });
      }

      // MessageEmbeddings (if present in dump)
      if (Array.isArray(dump.messageEmbeddings)) {
        for (const me of dump.messageEmbeddings) {
          await tx.messageEmbedding.create({
            data: {
              id: me.id,
              messageId: me.messageId,
              channelId: me.channelId,
              embedding: me.embedding,
              createdAt: new Date(me.createdAt),
              updatedAt: new Date(me.updatedAt ?? me.createdAt),
            },
          });
        }
      }

      // CanvasEmbeddings (if present in dump)
      if (Array.isArray(dump.canvasEmbeddings)) {
        for (const ce of dump.canvasEmbeddings) {
          await tx.canvasEmbedding.create({
            data: {
              id: ce.id,
              canvasId: ce.canvasId,
              channelId: ce.channelId,
              contentText: ce.contentText,
              embedding: ce.embedding,
              createdAt: new Date(ce.createdAt),
              updatedAt: new Date(ce.updatedAt ?? ce.createdAt),
            },
          });
        }
      }

      // UserNotificationSounds & Preferences (if present in dump)
      if (Array.isArray(dump.userNotificationSounds)) {
        for (const ns of dump.userNotificationSounds) {
          await tx.userNotificationSound.create({
            data: {
              id: ns.id,
              userId: ns.userId,
              name: ns.name,
              storageKey: ns.storageKey,
              mimeType: ns.mimeType,
              sizeBytes: ns.sizeBytes,
              durationSec: ns.durationSec,
              createdAt: new Date(ns.createdAt),
            },
          });
        }
      }

      if (Array.isArray(dump.userNotificationSoundPreferences)) {
        for (const nsp of dump.userNotificationSoundPreferences) {
          await tx.userNotificationSoundPreference.create({
            data: {
              id: nsp.id,
              userId: nsp.userId,
              event: nsp.event,
              selection: nsp.selection,
              updatedAt: new Date(nsp.updatedAt),
            },
          });
        }
      }
    },
    { timeout: 60000 },
  );

  // 3. Extract and write upload files to uploadDir
  if (uploadFiles.length > 0) {
    const resolvedUploadDir = path.resolve(uploadDir);
    if (!existsSync(resolvedUploadDir)) {
      await mkdir(resolvedUploadDir, { recursive: true });
    }

    for (const file of uploadFiles) {
      const cleanRelPath = file.relPath
        .replace(/\0/g, '')
        .replace(/^[a-zA-Z]:[/\\]*/, '')
        .replace(/^[/\\]+/, '');
      const normalizedRelPath = path.normalize(cleanRelPath);
      const resolvedTarget = path.resolve(resolvedUploadDir, normalizedRelPath);
      if (!resolvedTarget.startsWith(resolvedUploadDir + path.sep)) {
        throw new Error(`Path traversal attempt detected in archive entry: ${file.relPath}`);
      }
      const parentDir = path.dirname(resolvedTarget);
      if (!existsSync(parentDir)) {
        await mkdir(parentDir, { recursive: true });
      }
      await writeFile(resolvedTarget, file.data);
    }
  }

  const durationMs = Date.now() - startTime;

  return {
    success: true,
    recordsRestored: {
      guilds: dump.guilds.length,
      users: dump.users.length,
      roles: dump.roles.length,
      channels: dump.channels.length,
      messages: dump.messages.length,
      attachments: dump.attachments.length,
    },
    filesRestored: uploadFiles.length,
    secretsRekeyed: {
      totp: secretsRekeyed.totpCount,
      bots: secretsRekeyed.botsCount,
    },
    durationMs,
  };
}
