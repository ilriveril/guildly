import { unlink } from 'node:fs/promises';
import path from 'node:path';
import type { PrismaClient, UserEntrySound } from '@prisma/client';
import type {
  AllowedEntrySoundMimeType,
  EntrySoundLimitsDTO,
  GuildLimitsDTO,
  UserEntrySoundDTO,
} from '@guildly/shared';

export const ENTRY_SOUND_EXT_BY_MIME: Record<AllowedEntrySoundMimeType, string> = {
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

/** Returns the directory under `uploadDir` storing personal room entry clips. */
export function getEntrySoundsDir(uploadDir: string): string {
  return path.join(uploadDir, 'entry-sounds');
}

/** Maps a Prisma `UserEntrySound` row to its public wire DTO. */
export function toUserEntrySoundDTO(
  row: Pick<
    UserEntrySound,
    'id' | 'userId' | 'name' | 'mimeType' | 'sizeBytes' | 'durationSec' | 'enabled' | 'createdAt' | 'updatedAt'
  >,
): UserEntrySoundDTO {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    url: `/api/voice/entry-sound/${row.userId}/audio?v=${row.id}`,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    durationSec: row.durationSec,
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Maps GuildLimitsDTO fields into client-facing EntrySoundLimitsDTO. */
export function toEntrySoundLimitsDTO(
  limits: Pick<GuildLimitsDTO, 'maxEntrySoundKb' | 'maxEntrySoundDurationSec'>,
): EntrySoundLimitsDTO {
  return {
    maxKb: limits.maxEntrySoundKb,
    maxBytes: limits.maxEntrySoundKb * 1024,
    maxDurationSec: limits.maxEntrySoundDurationSec,
  };
}

/** Deletes a single entry sound file from disk, ignoring ENOENT. */
export async function deleteEntrySoundFile(uploadDir: string, storageKey: string): Promise<void> {
  const filePath = path.join(getEntrySoundsDir(uploadDir), storageKey);
  await unlink(filePath).catch(() => undefined);
}

/** Deletes the entry sound file on disk for a user (e.g. before account deletion). */
export async function deleteUserEntrySoundFiles(
  prisma: PrismaClient,
  uploadDir: string,
  userId: string,
): Promise<void> {
  const row = await prisma.userEntrySound.findUnique({
    where: { userId },
    select: { storageKey: true },
  });
  if (row) {
    await deleteEntrySoundFile(uploadDir, row.storageKey);
  }
}
