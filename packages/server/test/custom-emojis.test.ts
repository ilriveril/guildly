import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GUILD_LIMITS,
  DEFAULT_MODERATOR_PERMISSIONS,
  GUILD_LIMITS_BOUNDS,
  Permissions,
  emojiSchema,
  formatCustomEmojiToken,
  formatCustomReactionKey,
  hasPermission,
  isEmojiOnlyMessage,
  parseCustomReactionId,
  resolveShortcodesToTokens,
  sanitizeCustomEmojiName,
  tokensToShortcodes,
  updateGuildLimitsSchema,
  uploadCustomEmojiSchema,
} from '@guildly/shared';
import { detectAnimatedImage } from '../src/services/emojis';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';

describe('Custom Emojis shared utilities, permissions, and limits', () => {
  it('grants MANAGE_EMOJIS to default Moderator permissions and Administrator', () => {
    expect(hasPermission(DEFAULT_MODERATOR_PERMISSIONS, Permissions.MANAGE_EMOJIS)).toBe(true);
    expect(hasPermission(Permissions.ADMINISTRATOR, Permissions.MANAGE_EMOJIS)).toBe(true);
    expect(hasPermission(Permissions.SEND_MESSAGES, Permissions.MANAGE_EMOJIS)).toBe(false);
  });

  it('sanitizes filenames into valid shortcodes', () => {
    expect(sanitizeCustomEmojiName('Party Parrot!.gif')).toBe('party_parrot');
    expect(sanitizeCustomEmojiName('  My--Cool   Emoji.png ')).toBe('my_cool_emoji');
    expect(sanitizeCustomEmojiName('a.png')).toBe('a_emoji');
    expect(sanitizeCustomEmojiName('!!!.webp')).toBe('custom_emoji');
  });

  it('resolves :shortcode: to canonical <:name:id> outside code blocks only', () => {
    const map = new Map([
      ['party', { id: UUID_1, name: 'party' }],
      ['shipit', { id: UUID_2, name: 'shipit' }],
    ]);

    const input = 'Hello :party: `:party:` ```\n:shipit:\n``` and :SHIPIT: :unknown:';
    const resolved = resolveShortcodesToTokens(input, map);
    expect(resolved).toBe(
      `Hello <:${'party'}:${UUID_1}> \`:party:\` \`\`\`\n:shipit:\n\`\`\` and <:${'shipit'}:${UUID_2}> :unknown:`,
    );
  });

  it('converts canonical tokens back to live or fallback :shortcodes:', () => {
    const content = `Nice ${formatCustomEmojiToken('old_name', UUID_1)} and ${formatCustomEmojiToken('deleted_one', UUID_2)}`;
    const liveMap = new Map([[UUID_1, { name: 'renamed_emoji' }]]);
    expect(tokensToShortcodes(content, liveMap)).toBe('Nice :renamed_emoji: and :deleted_one:');
    expect(tokensToShortcodes(content)).toBe('Nice :old_name: and :deleted_one:');
  });

  it('detects emoji-only messages for jumbo rendering up to max count', () => {
    expect(isEmojiOnlyMessage(formatCustomEmojiToken('party', UUID_1))).toBe(true);
    expect(isEmojiOnlyMessage(`${formatCustomEmojiToken('party', UUID_1)} 🔥 🚀`)).toBe(true);
    expect(isEmojiOnlyMessage('🔥 😂')).toBe(true);
    expect(isEmojiOnlyMessage(`hello ${formatCustomEmojiToken('party', UUID_1)}`)).toBe(false);
    expect(isEmojiOnlyMessage('')).toBe(false);

    // Exceeding 20 emojis disables jumbo
    const twentyOne = Array.from({ length: 21 }, () => '🔥').join(' ');
    expect(isEmojiOnlyMessage(twentyOne, 20)).toBe(false);
  });

  it('formats, parses, and validates custom reaction keys', () => {
    const key = formatCustomReactionKey(UUID_1);
    expect(key).toBe(`custom:${UUID_1}`);
    expect(parseCustomReactionId(key)).toBe(UUID_1);
    expect(parseCustomReactionId('🔥')).toBeNull();
    expect(emojiSchema.safeParse(key).success).toBe(true);
    expect(emojiSchema.safeParse('🔥').success).toBe(true);
  });

  it('validates upload schema and guild emoji limits', () => {
    expect(
      uploadCustomEmojiSchema.safeParse({
        name: 'Party_Parrot',
        mimeType: 'image/gif',
        dataBase64: 'R0lGODlhAQABAAAAACw=',
      }).success,
    ).toBe(true);

    expect(
      uploadCustomEmojiSchema.safeParse({
        name: 'a',
        mimeType: 'image/png',
        dataBase64: 'abc',
      }).success,
    ).toBe(false);

    expect(DEFAULT_GUILD_LIMITS.maxCustomEmojiKb).toBe(512);
    expect(DEFAULT_GUILD_LIMITS.maxCustomEmojis).toBe(250);
    expect(
      updateGuildLimitsSchema.safeParse({
        maxCustomEmojiKb: GUILD_LIMITS_BOUNDS.maxCustomEmojiKb.max,
        maxCustomEmojis: GUILD_LIMITS_BOUNDS.maxCustomEmojis.max,
      }).success,
    ).toBe(true);
  });

  it('detects animated GIF and animated WebP buffers accurately', () => {
    expect(detectAnimatedImage(Buffer.from('GIF89a'), 'image/gif')).toBe(true);
    expect(detectAnimatedImage(Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'image/png')).toBe(false);

    // Extended WebP VP8X with animation flag (0x02) set at byte 20
    const animWebp = Buffer.alloc(32);
    animWebp.write('RIFF', 0, 'ascii');
    animWebp.write('WEBP', 8, 'ascii');
    animWebp.write('VP8X', 12, 'ascii');
    animWebp[20] = 0x02;
    expect(detectAnimatedImage(animWebp, 'image/webp')).toBe(true);

    const staticWebp = Buffer.alloc(32);
    staticWebp.write('RIFF', 0, 'ascii');
    staticWebp.write('WEBP', 8, 'ascii');
    staticWebp.write('VP8X', 12, 'ascii');
    staticWebp[20] = 0x00;
    expect(detectAnimatedImage(staticWebp, 'image/webp')).toBe(false);
  });
});
