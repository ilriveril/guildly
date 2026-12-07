import { unlink } from 'node:fs/promises';
import path from 'node:path';
import type { PrismaClient, UserNotificationSound } from '@prisma/client';
import {
  SOUND_EFFECT_TYPES,
  isValidSoundSelection,
  parseCustomSoundId,
  type AllowedNotificationSoundMimeType,
  type GuildLimitsDTO,
  type NotificationSoundLimitsDTO,
  type NotificationSoundPreferences,
  type SoundEffectType,
  type UserNotificationSoundDTO,
} from '@guildly/shared';

export const NOTIFICATION_SOUND_EXT_BY_MIME: Record<AllowedNotificationSoundMimeType, string> = {
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/wave': '.wav',
  'audio/x-wav': '.wav',
  'audio/ogg': '.ogg',
  'audio/webm': '.webm',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/aac': '.aac',
};

const SOUND_EFFECT_SET = new Set<string>(SOUND_EFFECT_TYPES);

/** Returns the directory under `uploadDir` storing private user notification sounds. */
export function getNotificationSoundsDir(uploadDir: string): string {
  return path.join(uploadDir, 'notification-sounds');
}

/**
 * Validates container/frame magic bytes for uploaded notification audio to prevent
 * disguised non-audio payloads (e.g. HTML, scripts, executables).
 */
export function validateAudioMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (buffer.byteLength < 4) return false;

  switch (mimeType) {
    case 'audio/wav':
    case 'audio/wave':
    case 'audio/x-wav': {
      return (
        buffer.byteLength >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WAVE'
      );
    }

    case 'audio/ogg': {
      return buffer.subarray(0, 4).toString('ascii') === 'OggS';
    }

    case 'audio/webm': {
      return (
        buffer[0] === 0x1a &&
        buffer[1] === 0x45 &&
        buffer[2] === 0xdf &&
        buffer[3] === 0xa3
      );
    }

    case 'audio/mp4':
    case 'audio/x-m4a': {
      return buffer.byteLength >= 8 && buffer.subarray(4, 8).toString('ascii') === 'ftyp';
    }

    case 'audio/mpeg':
    case 'audio/mp3': {
      if (buffer.subarray(0, 3).toString('ascii') === 'ID3') return true;
      // Some raw MP3 streams start with leading zero padding or directly at an MPEG frame sync (11 set bits).
      const scanLimit = Math.min(buffer.byteLength - 1, 512);
      for (let i = 0; i < scanLimit; i++) {
        if (buffer[i] === 0xff && (buffer[i + 1]! & 0xe0) === 0xe0) {
          return true;
        }
      }
      return false;
    }

    case 'audio/aac': {
      if (buffer.subarray(0, 3).toString('ascii') === 'ID3') return true;
      if (buffer[0] === 0xff && (buffer[1]! & 0xf0) === 0xf0) return true;
      if (buffer.byteLength >= 8 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') return true;
      return false;
    }

    default:
      return false;
  }
}

/** Maps a Prisma `UserNotificationSound` row to its public wire DTO. */
export function toUserNotificationSoundDTO(
  row: Pick<
    UserNotificationSound,
    'id' | 'name' | 'mimeType' | 'sizeBytes' | 'durationSec' | 'createdAt'
  >,
): UserNotificationSoundDTO {
  return {
    id: row.id,
    name: row.name,
    url: `/api/notifications/sounds/${row.id}/audio`,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    durationSec: row.durationSec,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Maps GuildLimitsDTO fields into client-facing NotificationSoundLimitsDTO. */
export function toNotificationSoundLimitsDTO(
  limits: Pick<
    GuildLimitsDTO,
    'maxNotificationSoundKb' | 'maxNotificationSoundDurationSec' | 'maxNotificationSoundsPerUser'
  >,
): NotificationSoundLimitsDTO {
  return {
    maxKb: limits.maxNotificationSoundKb,
    maxBytes: limits.maxNotificationSoundKb * 1024,
    maxDurationSec: limits.maxNotificationSoundDurationSec,
    maxCount: limits.maxNotificationSoundsPerUser,
  };
}

/**
 * Loads a user's personal notification sound library and per-event selection map,
 * filtering out stale custom IDs that no longer exist.
 */
export async function getUserNotificationSoundState(
  prisma: PrismaClient,
  userId: string,
): Promise<{
  sounds: UserNotificationSoundDTO[];
  preferences: NotificationSoundPreferences;
}> {
  const [soundRows, prefRows] = await Promise.all([
    prisma.userNotificationSound.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.userNotificationSoundPreference.findMany({
      where: { userId },
    }),
  ]);

  const sounds = soundRows.map(toUserNotificationSoundDTO);
  const ownedIds = new Set(sounds.map((s) => s.id));
  const preferences: NotificationSoundPreferences = {};

  for (const row of prefRows) {
    if (!SOUND_EFFECT_SET.has(row.event)) continue;
    if (!isValidSoundSelection(row.selection) || row.selection === 'default') continue;
    const customId = parseCustomSoundId(row.selection);
    if (customId && !ownedIds.has(customId)) continue;
    preferences[row.event as SoundEffectType] = row.selection;
  }

  return { sounds, preferences };
}

/** Deletes all physical notification sound files belonging to a user from disk. */
export async function deleteUserNotificationSoundFiles(
  prisma: PrismaClient,
  uploadDir: string,
  userId: string,
): Promise<void> {
  const rows = await prisma.userNotificationSound.findMany({
    where: { userId },
    select: { storageKey: true },
  });
  if (rows.length === 0) return;

  const dir = getNotificationSoundsDir(uploadDir);
  await Promise.all(
    rows.map((row) => unlink(path.join(dir, path.basename(row.storageKey))).catch(() => undefined)),
  );
}
