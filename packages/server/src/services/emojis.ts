import type { CustomEmoji, PrismaClient } from '@prisma/client';
import { resolveShortcodesToTokens, type CustomEmojiDTO } from '@guildly/shared';

export type CustomEmojiWithUploader = CustomEmoji & {
  uploader?: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
  };
};

export function toCustomEmojiDTO(row: CustomEmojiWithUploader): CustomEmojiDTO {
  return {
    id: row.id,
    guildId: row.guildId,
    uploaderId: row.uploaderId,
    name: row.name,
    url: `/api/uploads/emojis/${row.storageKey}`,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    isAnimated: row.isAnimated,
    ...(row.uploader ? { uploader: row.uploader } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listGuildCustomEmojis(
  prisma: PrismaClient,
  guildId: string,
): Promise<CustomEmojiDTO[]> {
  const rows = await prisma.customEmoji.findMany({
    where: { guildId },
    include: {
      uploader: {
        select: {
          id: true,
          displayName: true,
          avatarUrl: true,
        },
      },
    },
    orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
  });
  return rows.map(toCustomEmojiDTO);
}

/**
 * Resolves `:shortcode:` occurrences in message content to canonical `<:name:id>` tokens
 * for the given guild. Skips DB query entirely when content has no colons.
 */
export async function resolveMessageShortcodes(
  prisma: PrismaClient,
  guildId: string,
  content: string,
): Promise<string> {
  if (!content || !content.includes(':')) return content;
  const rows = await prisma.customEmoji.findMany({
    where: { guildId },
    select: { id: true, name: true },
  });
  if (rows.length === 0) return content;
  const byName = new Map(rows.map((r) => [r.name.toLowerCase(), r]));
  return resolveShortcodesToTokens(content, byName);
}

/**
 * Detects whether a GIF or WebP buffer is animated.
 */
export function detectAnimatedImage(buffer: Buffer, mimeType: string): boolean {
  if (mimeType === 'image/gif') {
    return true;
  }
  if (mimeType === 'image/webp' && buffer.byteLength >= 30) {
    // Extended WebP ("VP8X") sets bit 1 (0x02) of byte 20 for animation, or contains an "ANIM" chunk.
    if (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      if (buffer.subarray(12, 16).toString('ascii') === 'VP8X') {
        return (buffer[20]! & 0x02) !== 0;
      }
      return buffer.indexOf('ANIM') !== -1;
    }
  }
  return false;
}
