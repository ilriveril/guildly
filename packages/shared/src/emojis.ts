import { z } from 'zod';

export const CUSTOM_EMOJI_NAME_REGEX = /^[a-z0-9_]{2,32}$/;

export const CUSTOM_EMOJI_ALLOWED_MIME_TYPES = [
  'image/png',
  'image/webp',
  'image/jpeg',
  'image/gif',
] as const;

export type CustomEmojiMimeType = (typeof CUSTOM_EMOJI_ALLOWED_MIME_TYPES)[number];

export const CUSTOM_REACTION_PREFIX = 'custom:';
export const CUSTOM_REACTION_REGEX =
  /^custom:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export const CUSTOM_EMOJI_TOKEN_REGEX =
  /<:([a-z0-9_]{2,32}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>/gi;

export const customEmojiNameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    CUSTOM_EMOJI_NAME_REGEX,
    'Emoji name must be 2–32 characters using lowercase letters, numbers, or underscores.',
  );

export const uploadCustomEmojiSchema = z.object({
  name: customEmojiNameSchema,
  mimeType: z.enum(CUSTOM_EMOJI_ALLOWED_MIME_TYPES),
  dataBase64: z.string().min(1),
});
export type UploadCustomEmojiInput = z.infer<typeof uploadCustomEmojiSchema>;

export const renameCustomEmojiSchema = z.object({
  name: customEmojiNameSchema,
});
export type RenameCustomEmojiInput = z.infer<typeof renameCustomEmojiSchema>;

export interface CustomEmojiDTO {
  id: string;
  guildId: string;
  uploaderId: string;
  name: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
  isAnimated: boolean;
  uploader?: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
  };
  createdAt: string;
  updatedAt: string;
}

export function formatCustomReactionKey(emojiId: string): string {
  return `${CUSTOM_REACTION_PREFIX}${emojiId}`;
}

export function parseCustomReactionId(emoji: string): string | null {
  const match = CUSTOM_REACTION_REGEX.exec(emoji);
  return match ? match[1]! : null;
}

export function formatCustomEmojiToken(name: string, id: string): string {
  return `<:${name}:${id}>`;
}

/**
 * Derive a valid default shortcode from an uploaded filename (e.g. "Party Parrot!.gif" -> "party_parrot").
 */
export function sanitizeCustomEmojiName(raw: string): string {
  const withoutExt = raw.replace(/\.[^/.]+$/, '');
  const normalized = withoutExt
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  if (normalized.length >= 2) return normalized;
  return normalized.length === 1 ? `${normalized}_emoji` : 'custom_emoji';
}

/**
 * Replace `:shortcode:` occurrences outside fenced code blocks, inline code spans,
 * and existing `<:name:id>` tokens with canonical `<:name:id>` tokens.
 */
export function resolveShortcodesToTokens(
  content: string,
  emojisByName: ReadonlyMap<string, Pick<CustomEmojiDTO, 'id' | 'name'>>,
): string {
  if (!content.includes(':') || emojisByName.size === 0) return content;

  // Split by fenced code blocks (```...```), inline code (`...`), or existing custom tokens (<:name:uuid>)
  const segmentRegex =
    /(```[\s\S]*?```|`[^`\n]+`|<:[a-z0-9_]{2,32}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}>)/gi;
  const parts = content.split(segmentRegex);

  for (let i = 0; i < parts.length; i += 2) {
    const plain = parts[i];
    if (!plain || !plain.includes(':')) continue;
    parts[i] = plain.replace(/:([a-z0-9_]{2,32}):/gi, (match, rawName: string) => {
      const emoji = emojisByName.get(rawName.toLowerCase());
      return emoji ? formatCustomEmojiToken(emoji.name, emoji.id) : match;
    });
  }

  return parts.join('');
}

/**
 * Convert canonical `<:name:id>` tokens into clean `:name:` shortcodes for plain-text
 * surfaces (message edit boxes, push/OS notifications, reply previews, search snippets).
 */
export function tokensToShortcodes(
  content: string,
  emojisById?: ReadonlyMap<string, Pick<CustomEmojiDTO, 'name'>>,
): string {
  if (!content.includes('<:')) return content;
  return content.replace(
    CUSTOM_EMOJI_TOKEN_REGEX,
    (_match, fallbackName: string, id: string) => {
      const live = emojisById?.get(id);
      return `:${live ? live.name : fallbackName}:`;
    },
  );
}

// Matches a single standard Unicode emoji grapheme sequence (including ZWJ, VS16, skin tones, flags, keycaps)
const UNICODE_EMOJI_SEQUENCE_REGEX =
  /(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*)/gu;

/**
 * True when a message consists solely of 1..maxEmojis custom emoji tokens and/or
 * standard Unicode emojis (plus optional whitespace), enabling Discord-style jumbo rendering.
 */
export function isEmojiOnlyMessage(content: string, maxEmojis = 20): boolean {
  const trimmed = content.trim();
  if (!trimmed) return false;

  let count = 0;
  let remainder = trimmed.replace(CUSTOM_EMOJI_TOKEN_REGEX, () => {
    count += 1;
    return ' ';
  });

  remainder = remainder.replace(UNICODE_EMOJI_SEQUENCE_REGEX, () => {
    count += 1;
    return ' ';
  });

  if (count < 1 || count > maxEmojis) return false;
  return remainder.trim().length === 0;
}
