import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type {
  Attachment,
  AuditLog,
  BotConfig,
  CanvasEmbedding,
  Category,
  Channel,
  ChannelCanvas,
  ChannelManager,
  ChannelNotificationSetting,
  ChannelParticipant,
  ChannelPermissionOverwrite,
  Guild,
  GuildBan,
  GuildMember,
  Invite,
  Message,
  MessageEmbedding,
  MessageReaction,
  Playlist,
  PlaylistTrack,
  PrismaClient,
  PushSubscription,
  Role,
  SoundboardSound,
  CustomEmoji,
  User,
  UserCategoryPreference,
  UserChannelPreference,
  UserNotificationSound,
  UserNotificationSoundPreference,
  Webhook,
} from '@prisma/client';
import type { BackupManifest } from '@guildly/shared';
import { deriveKey } from '../../auth/crypto';
import { packTarGz, type TarEntry } from './tar';
import {
  deriveInstanceBackupKey,
  derivePassphraseKey,
  encryptVaultBuffer,
  generateSalt,
} from './crypto';

export interface SnapshotOptions {
  encryptionMode: 'passphrase' | 'instance_secret';
  passphrase?: string;
  includeAttachments?: boolean;
  label?: string;
  isPreRestoreRollback?: boolean;
}

type JsonSerialized<T> = {
  [K in keyof T]: T[K] extends Date
    ? Date | string
    : T[K] extends Date | null
      ? Date | string | null
      : T[K] extends bigint
        ? bigint | string
        : T[K];
};

export type DumpedGuild = JsonSerialized<Guild>;
export type DumpedUser = JsonSerialized<User>;
export type DumpedRole = Omit<JsonSerialized<Role>, 'permissions'> & { permissions: string };
export type DumpedGuildMember = JsonSerialized<GuildMember> & {
  roleIds?: string[];
  roles?: Array<{ id: string }>;
};
export type DumpedCategory = JsonSerialized<Category>;
export type DumpedChannel = JsonSerialized<Channel> & {
  allowedRoleIds?: string[];
  allowedRoles?: Array<{ id: string }>;
};
export type DumpedMessage = JsonSerialized<Message>;
export type DumpedAttachment = JsonSerialized<Attachment>;
export type DumpedChannelCanvas = JsonSerialized<ChannelCanvas>;
export type DumpedBotConfig = JsonSerialized<BotConfig>;
export type DumpedPlaylist = JsonSerialized<Playlist>;
export type DumpedPlaylistTrack = Omit<JsonSerialized<PlaylistTrack>, 'sizeBytes'> & {
  sizeBytes: string;
};

export type DumpedChannelPermissionOverwrite = Omit<
  JsonSerialized<ChannelPermissionOverwrite>,
  'allow' | 'deny'
> & {
  allow: string;
  deny: string;
};

export interface DatabaseDump {
  guilds: DumpedGuild[];
  users: DumpedUser[];
  roles: DumpedRole[];
  guildMembers: DumpedGuildMember[];
  categories: DumpedCategory[];
  channels: DumpedChannel[];
  channelManagers: JsonSerialized<ChannelManager>[];
  channelParticipants: JsonSerialized<ChannelParticipant>[];
  channelPermissionOverwrites?: DumpedChannelPermissionOverwrite[];
  messages: DumpedMessage[];
  messageReactions: JsonSerialized<MessageReaction>[];
  invites: JsonSerialized<Invite>[];
  botConfigs: DumpedBotConfig[];
  webhooks: JsonSerialized<Webhook>[];
  attachments: DumpedAttachment[];
  channelCanvases: DumpedChannelCanvas[];
  auditLogs: JsonSerialized<AuditLog>[];
  guildBans: JsonSerialized<GuildBan>[];
  pushSubscriptions: JsonSerialized<PushSubscription>[];
  soundboardSounds: JsonSerialized<SoundboardSound>[];
  customEmojis?: JsonSerialized<CustomEmoji>[];
  playlists: DumpedPlaylist[];
  playlistTracks: DumpedPlaylistTrack[];
  messageEmbeddings?: JsonSerialized<MessageEmbedding>[];
  canvasEmbeddings?: JsonSerialized<CanvasEmbedding>[];
  channelNotificationSettings?: JsonSerialized<ChannelNotificationSetting>[];
  userChannelPreferences?: JsonSerialized<UserChannelPreference>[];
  userCategoryPreferences?: JsonSerialized<UserCategoryPreference>[];
  userNotificationSounds?: JsonSerialized<UserNotificationSound>[];
  userNotificationSoundPreferences?: JsonSerialized<UserNotificationSoundPreference>[];
}

export interface SnapshotResult {
  filename: string;
  buffer: Buffer;
  manifest: BackupManifest;
}

/**
 * Serializes all PostgreSQL data into a schema-aware JSON structure.
 */
export async function dumpDatabase(prisma: PrismaClient): Promise<{ dump: DatabaseDump; counts: Record<string, number> }> {
  const [
    guilds,
    users,
    rolesRaw,
    guildMembersRaw,
    categories,
    channelsRaw,
    channelManagers,
    channelParticipants,
    channelPermissionOverwritesRaw,
    messages,
    messageReactions,
    invites,
    botConfigs,
    webhooks,
    attachments,
    channelCanvases,
    auditLogs,
    guildBans,
    pushSubscriptions,
    soundboardSounds,
    customEmojis,
    playlists,
    playlistTracksRaw,
    messageEmbeddings,
    canvasEmbeddings,
    channelNotificationSettings,
    userChannelPreferences,
    userCategoryPreferences,
    userNotificationSounds,
    userNotificationSoundPreferences,
  ] = await Promise.all([
    prisma.guild.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.user.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.role.findMany({ orderBy: { position: 'desc' } }),
    prisma.guildMember.findMany({
      include: { roles: { select: { id: true } } },
    }),
    prisma.category.findMany({ orderBy: { position: 'asc' } }),
    prisma.channel.findMany({
      orderBy: { position: 'asc' },
    }),
    prisma.channelManager.findMany(),
    prisma.channelParticipant.findMany(),
    prisma.channelPermissionOverwrite.findMany(),
    prisma.message.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.messageReaction.findMany(),
    prisma.invite.findMany(),
    prisma.botConfig.findMany(),
    prisma.webhook.findMany(),
    prisma.attachment.findMany(),
    prisma.channelCanvas.findMany(),
    prisma.auditLog.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.guildBan.findMany(),
    prisma.pushSubscription.findMany(),
    prisma.soundboardSound.findMany(),
    prisma.customEmoji.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.playlist.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.playlistTrack.findMany({ orderBy: { position: 'asc' } }),
    prisma.messageEmbedding.findMany(),
    prisma.canvasEmbedding.findMany(),
    prisma.channelNotificationSetting.findMany(),
    prisma.userChannelPreference.findMany(),
    prisma.userCategoryPreference.findMany(),
    prisma.userNotificationSound.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.userNotificationSoundPreference.findMany(),
  ]);

  // Convert BigInts to string representations for JSON serialization
  const roles = rolesRaw.map((r) => ({
    ...r,
    permissions: r.permissions.toString(),
  }));

  const guildMembers = guildMembersRaw.map((m) => ({
    ...m,
    roleIds: m.roles.map((r) => r.id),
  }));

  const channels = channelsRaw;

  const playlistTracks = playlistTracksRaw.map((t) => ({
    ...t,
    sizeBytes: t.sizeBytes.toString(),
  }));

  const channelPermissionOverwrites = (channelPermissionOverwritesRaw ?? []).map((o) => ({
    ...o,
    allow: o.allow.toString(),
    deny: o.deny.toString(),
  }));

  const dump: DatabaseDump = {
    guilds,
    users,
    roles,
    guildMembers,
    categories,
    channels,
    channelManagers,
    channelParticipants,
    channelPermissionOverwrites,
    messages,
    messageReactions,
    invites,
    botConfigs,
    webhooks,
    attachments,
    channelCanvases,
    auditLogs,
    guildBans,
    pushSubscriptions,
    soundboardSounds,
    customEmojis: customEmojis ?? [],
    playlists,
    playlistTracks,
    messageEmbeddings: messageEmbeddings ?? [],
    canvasEmbeddings: canvasEmbeddings ?? [],
    channelNotificationSettings: channelNotificationSettings ?? [],
    userChannelPreferences: userChannelPreferences ?? [],
    userCategoryPreferences: userCategoryPreferences ?? [],
    userNotificationSounds: userNotificationSounds ?? [],
    userNotificationSoundPreferences: userNotificationSoundPreferences ?? [],
  };

  const counts: Record<string, number> = {
    guilds: guilds.length,
    users: users.length,
    roles: roles.length,
    guildMembers: guildMembers.length,
    categories: categories.length,
    channels: channels.length,
    messages: messages.length,
    attachments: attachments.length,
    botConfigs: botConfigs.length,
    soundboardSounds: soundboardSounds.length,
    customEmojis: customEmojis.length,
    userNotificationSounds: userNotificationSounds.length,
    playlists: playlists.length,
  };

  return { dump, counts };
}

/**
 * Scans the uploads folder and packages media files into tar entries.
 */
async function collectUploadFiles(
  uploadDir: string,
  includeAttachments: boolean,
): Promise<{ entries: TarEntry[]; totalBytes: number }> {
  const entries: TarEntry[] = [];
  let totalBytes = 0;

  if (!existsSync(uploadDir)) {
    return { entries, totalBytes };
  }

  async function walk(dir: string, baseDir: string) {
    const items = await readdir(dir);
    for (const item of items) {
      const fullPath = path.join(dir, item);
      const s = await stat(fullPath);
      const relPath = path.relative(baseDir, fullPath).replace(/\\/g, '/');

      if (s.isDirectory()) {
        await walk(fullPath, baseDir);
      } else if (s.isFile()) {
        // If chat attachments are excluded, omit channel/DM attachment folders and legacy root attachment files
        const isNonAttachmentAsset =
          relPath.startsWith('avatars/') ||
          relPath.startsWith('banners/') ||
          relPath.startsWith('soundboard/') ||
          relPath.startsWith('notification-sounds/') ||
          relPath === 'guild-limits.json';
        if (!includeAttachments && !isNonAttachmentAsset) {
          continue;
        }

        const data = await readFile(fullPath);
        totalBytes += data.length;
        entries.push({
          name: `uploads/${relPath}`,
          data,
          mtime: Math.floor(s.mtimeMs / 1000),
        });
      }
    }
  }

  await walk(uploadDir, uploadDir);
  return { entries, totalBytes };
}

/**
 * Creates a complete sovereign backup archive (.guildly.tar.gz).
 */
export async function createSnapshotArchive(
  prisma: PrismaClient,
  instanceSecret: string,
  uploadDir: string,
  options: SnapshotOptions,
): Promise<SnapshotResult> {
  const includeAttachments = options.includeAttachments ?? true;
  const { dump, counts } = await dumpDatabase(prisma);

  const primaryGuild = dump.guilds[0] ?? { id: 'unknown', name: 'Guildly' };

  // Collect upload files
  const { entries: uploadEntries, totalBytes: uploadsSizeBytes } = await collectUploadFiles(
    uploadDir,
    includeAttachments,
  );

  // Prepare secret reconciliation envelope
  const sourceTotpKey = deriveKey(instanceSecret, 'totp-encryption');
  const sourceBotKey = deriveKey(instanceSecret, 'bot-api-keys');
  const secretsMeta = {
    sourceTotpKeyHex: sourceTotpKey.toString('hex'),
    sourceBotKeyHex: sourceBotKey.toString('hex'),
    instanceSecretSha256: createHash('sha256').update(instanceSecret).digest('hex'),
  };

  let encryptionSalt: Buffer | undefined;
  let encryptionKey: Buffer;

  if (options.encryptionMode === 'passphrase') {
    if (!options.passphrase || options.passphrase.length < 6) {
      throw new Error('A recovery passphrase (at least 6 characters) is required for passphrase encryption.');
    }
    encryptionSalt = generateSalt(16);
    encryptionKey = await derivePassphraseKey(options.passphrase, encryptionSalt);
  } else {
    encryptionKey = deriveInstanceBackupKey(instanceSecret);
  }

  // Encrypt database payload and secret reconciliation metadata
  const databasePlainBuffer = Buffer.from(JSON.stringify(dump, null, 2), 'utf8');
  const encryptedDatabase = encryptVaultBuffer(encryptionKey, databasePlainBuffer);

  const secretsPlainBuffer = Buffer.from(JSON.stringify(secretsMeta), 'utf8');
  const encryptedSecrets = encryptVaultBuffer(encryptionKey, secretsPlainBuffer);

  const manifest: BackupManifest = {
    version: 1,
    format: 'guildly.vault.v1',
    createdAt: new Date().toISOString(),
    guildId: primaryGuild.id,
    guildName: primaryGuild.name,
    instanceVersion: '1.0.0',
    encryptionMode: options.encryptionMode,
    encryptionSalt: encryptionSalt ? encryptionSalt.toString('base64url') : undefined,
    encryptionKdf: options.encryptionMode === 'passphrase' ? 'argon2id' : undefined,
    includeAttachments,
    databaseRecordsCount: counts,
    uploadsCount: uploadEntries.length,
    uploadsSizeBytes,
    isPreRestoreRollback: options.isPreRestoreRollback ?? false,
  };

  // Build checksums for verification on restore
  const checksums: Record<string, string> = {
    'database.vault': createHash('sha256').update(encryptedDatabase).digest('hex'),
    'secrets.vault': createHash('sha256').update(encryptedSecrets).digest('hex'),
  };

  for (const file of uploadEntries) {
    checksums[file.name] = createHash('sha256').update(file.data).digest('hex');
  }

  const archiveEntries: TarEntry[] = [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') },
    { name: 'checksums.json', data: Buffer.from(JSON.stringify(checksums, null, 2), 'utf8') },
    { name: 'database.vault', data: encryptedDatabase },
    { name: 'secrets.vault', data: encryptedSecrets },
    ...uploadEntries,
  ];

  const buffer = packTarGz(archiveEntries);

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safeGuildName = primaryGuild.name.toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 20);
  const prefix = options.isPreRestoreRollback ? 'pre-restore-rollback' : 'guildly-backup';
  const filename = `${prefix}_${safeGuildName}_${timestamp}.guildly.tar.gz`;

  return { filename, buffer, manifest };
}
