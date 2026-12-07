import { z } from 'zod';
import { DEFAULT_GUILD_LIMITS, GUILD_LIMITS_BOUNDS, type ChannelType } from './models';

export const NOTIFICATION_LEVELS = ['DEFAULT', 'ALL', 'MENTIONS', 'NONE'] as const;
export type NotificationLevel = (typeof NOTIFICATION_LEVELS)[number];
export type EffectiveNotificationLevel = 'ALL' | 'MENTIONS' | 'NONE';

export interface ChannelNotificationSetting {
  userId: string;
  channelId: string;
  level: NotificationLevel;
  /** ISO-8601 timestamp until which the channel is muted, or null if indefinite / unmuted. */
  mutedUntil: string | null;
}

export const updateChannelNotificationSchema = z.object({
  level: z.enum(NOTIFICATION_LEVELS),
  mutedUntil: z.string().datetime({ offset: true }).nullable().optional(),
});
export type UpdateChannelNotificationInput = z.infer<typeof updateChannelNotificationSchema>;

/**
 * Returns true if the channel currently has an active mute (indefinite NONE or future mutedUntil).
 */
export function isChannelMuteActive(
  setting: Pick<ChannelNotificationSetting, 'level' | 'mutedUntil'> | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!setting) return false;
  if (setting.mutedUntil) {
    const untilMs = Date.parse(setting.mutedUntil);
    if (Number.isFinite(untilMs)) {
      return untilMs > nowMs;
    }
  }
  return setting.level === 'NONE' && setting.mutedUntil === null;
}

/**
 * Resolves the effective notification level for a channel, honoring global guild mute and
 * Do Not Disturb (DND) as master overrides before per-channel overrides and channel-type defaults.
 */
export function resolveEffectiveNotificationLevel(params: {
  setting?: Pick<ChannelNotificationSetting, 'level' | 'mutedUntil'> | null;
  guildMuted: boolean;
  dnd?: boolean;
  channelType?: ChannelType;
  nowMs?: number;
}): EffectiveNotificationLevel {
  const nowMs = params.nowMs ?? Date.now();
  if (params.guildMuted || params.dnd) return 'NONE';

  const defaultLevel: EffectiveNotificationLevel =
    params.channelType === 'DM' || params.channelType === 'GROUP_DM' ? 'ALL' : 'MENTIONS';

  const setting = params.setting;
  if (!setting) return defaultLevel;

  if (setting.mutedUntil) {
    const untilMs = Date.parse(setting.mutedUntil);
    if (Number.isFinite(untilMs)) {
      if (untilMs > nowMs) return 'NONE';
      if (setting.level === 'NONE') return defaultLevel;
    }
  }

  if (setting.level !== 'DEFAULT') {
    return setting.level;
  }

  return defaultLevel;
}

/**
 * Determines whether an incoming message should trigger a notification alert for a member.
 */
export function shouldNotifyForMessage(params: {
  setting?: Pick<ChannelNotificationSetting, 'level' | 'mutedUntil'> | null;
  guildMuted: boolean;
  dnd?: boolean;
  channelType?: ChannelType;
  isMentioned: boolean;
  nowMs?: number;
}): { notify: boolean; effectiveLevel: EffectiveNotificationLevel } {
  const effectiveLevel = resolveEffectiveNotificationLevel(params);
  if (effectiveLevel === 'NONE') return { notify: false, effectiveLevel };
  if (effectiveLevel === 'ALL') return { notify: true, effectiveLevel };
  return { notify: params.isMentioned, effectiveLevel };
}

export function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks if a chat message tags or mentions a specific user or @everyone/@here.
 */
export function checkMessageMention(
  content: string,
  self: { id?: string; username: string; displayName?: string | null } | null,
  myNickname?: string | null,
): { isMentioned: boolean; isEveryone: boolean; mentionType: 'mention' | 'everyone' | null } {
  if (!self) {
    return { isMentioned: false, isEveryone: false, mentionType: null };
  }

  // 1. Check for @everyone or @here
  const everyoneRegex = /(?:^|\s)@(everyone|here)(?:\b|\s|$)/i;
  if (everyoneRegex.test(content)) {
    return { isMentioned: true, isEveryone: true, mentionType: 'everyone' };
  }

  // 2. Check for @username (e.g. @alice)
  const usernameRegex = new RegExp(`(?:^|\\s)@${escapeRegex(self.username)}(?:\\b|\\s|$)`, 'i');
  if (usernameRegex.test(content)) {
    return { isMentioned: true, isEveryone: false, mentionType: 'mention' };
  }

  // 3. Check for @displayName (e.g. @Alice)
  if (self.displayName) {
    const displayNameRegex = new RegExp(`(?:^|\\s)@${escapeRegex(self.displayName)}(?:\\b|\\s|$)`, 'i');
    if (displayNameRegex.test(content)) {
      return { isMentioned: true, isEveryone: false, mentionType: 'mention' };
    }
  }

  // 4. Check for @nickname in this guild if applicable
  if (myNickname) {
    const nickRegex = new RegExp(`(?:^|\\s)@${escapeRegex(myNickname)}(?:\\b|\\s|$)`, 'i');
    if (nickRegex.test(content)) {
      return { isMentioned: true, isEveryone: false, mentionType: 'mention' };
    }
  }

  return { isMentioned: false, isEveryone: false, mentionType: null };
}

/* ------------------------------------------------------------------ */
/* Customizable & User-Uploadable Notification Sounds                 */
/* ------------------------------------------------------------------ */

export const SOUND_EFFECT_TYPES = [
  'mention',
  'dm',
  'incomingMessage',
  'message',
  'join',
  'leave',
  'mute',
  'unmute',
  'deafen',
  'undeafen',
] as const;

export type SoundEffectType = (typeof SOUND_EFFECT_TYPES)[number];

export interface SoundEffectMeta {
  id: SoundEffectType;
  label: string;
  description: string;
  category: 'notifications' | 'voice';
  defaultLabel: string;
  icon: string;
}

export const SOUND_EFFECT_METADATA: readonly SoundEffectMeta[] = [
  {
    id: 'mention',
    label: '@Mentions & @everyone',
    description: 'When someone tags you, @everyone, or @here in a channel',
    category: 'notifications',
    defaultLabel: 'Dual-Tone Chime',
    icon: '🔔',
  },
  {
    id: 'dm',
    label: 'Direct Messages',
    description: 'When you receive a direct or group direct message',
    category: 'notifications',
    defaultLabel: 'Warm Companion Chime',
    icon: '💬',
  },
  {
    id: 'incomingMessage',
    label: 'Incoming Channel Messages',
    description: 'New messages in channels set to All Messages',
    category: 'notifications',
    defaultLabel: 'Gentle Ping',
    icon: '📨',
  },
  {
    id: 'message',
    label: 'Message Sent',
    description: 'Subtle tactile confirmation when you send a message',
    category: 'notifications',
    defaultLabel: 'Soft Pop',
    icon: '📤',
  },
  {
    id: 'join',
    label: 'Voice Room Join',
    description: 'Joining a voice stage or when someone enters your room',
    category: 'voice',
    defaultLabel: 'Ascending Triad',
    icon: '🔊',
  },
  {
    id: 'leave',
    label: 'Voice Room Leave',
    description: 'Leaving a voice stage or when someone departs your room',
    category: 'voice',
    defaultLabel: 'Descending Triad',
    icon: '🚪',
  },
  {
    id: 'mute',
    label: 'Mic Muted',
    description: 'When you mute your microphone',
    category: 'voice',
    defaultLabel: 'Downward Blip',
    icon: '🎙️',
  },
  {
    id: 'unmute',
    label: 'Mic Unmuted',
    description: 'When you unmute your microphone',
    category: 'voice',
    defaultLabel: 'Upward Blip',
    icon: '🎤',
  },
  {
    id: 'deafen',
    label: 'Deafened',
    description: 'When you deafen voice audio',
    category: 'voice',
    defaultLabel: 'Double Muted Click',
    icon: '🔇',
  },
  {
    id: 'undeafen',
    label: 'Undeafened',
    description: 'When you undeafen voice audio',
    category: 'voice',
    defaultLabel: 'Double Bright Chime',
    icon: '🎧',
  },
] as const;

export const BUILTIN_SOUND_PRESETS = [
  {
    id: 'classic-chime',
    label: 'Classic Chime',
    description: 'Crisp dual-tone harmonic bell',
  },
  {
    id: 'crystal-bell',
    label: 'Crystal Bell',
    description: 'Bright glassy shimmer chime',
  },
  {
    id: 'soft-pop',
    label: 'Soft Pop',
    description: 'Subtle tactile bubble pop',
  },
  {
    id: 'digital-ping',
    label: 'HUD Sonar Ping',
    description: 'Futuristic atmospheric sonar ping',
  },
  {
    id: 'warm-marimba',
    label: 'Warm Marimba',
    description: 'Mellow wooden two-note tap',
  },
  {
    id: 'ascending-chord',
    label: 'Ascending Triad',
    description: 'Uplifting three-note chime',
  },
  {
    id: 'descending-chord',
    label: 'Descending Triad',
    description: 'Mellow downward three-note tone',
  },
  {
    id: 'retro-blip',
    label: 'Retro Blip',
    description: 'Playful arcade double-blip',
  },
  {
    id: 'gentle-drop',
    label: 'Water Droplet',
    description: 'Soft liquid pitch-bend tone',
  },
  {
    id: 'tactile-click',
    label: 'Crisp Switch',
    description: 'Clean mechanical toggle click',
  },
] as const;

export const BUILTIN_SOUND_PRESET_IDS = BUILTIN_SOUND_PRESETS.map((p) => p.id) as [
  (typeof BUILTIN_SOUND_PRESETS)[number]['id'],
  ...(typeof BUILTIN_SOUND_PRESETS)[number]['id'][],
];
export type BuiltinSoundPresetId = (typeof BUILTIN_SOUND_PRESETS)[number]['id'];

export type SoundSelection =
  | 'default'
  | 'none'
  | `preset:${BuiltinSoundPresetId}`
  | `custom:${string}`;

export type NotificationSoundPreferences = Partial<Record<SoundEffectType, SoundSelection>>;

const CUSTOM_SOUND_UUID_RE =
  /^custom:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const BUILTIN_PRESET_SET = new Set<string>(BUILTIN_SOUND_PRESET_IDS);

export function isBuiltinPresetSelection(
  val: string,
): val is `preset:${BuiltinSoundPresetId}` {
  return val.startsWith('preset:') && BUILTIN_PRESET_SET.has(val.slice('preset:'.length));
}

export function parseCustomSoundId(val: string): string | null {
  const m = CUSTOM_SOUND_UUID_RE.exec(val);
  return m ? m[1]!.toLowerCase() : null;
}

export function isValidSoundSelection(val: string): val is SoundSelection {
  if (val === 'default' || val === 'none') return true;
  if (isBuiltinPresetSelection(val)) return true;
  return parseCustomSoundId(val) !== null;
}

export const MAX_NOTIFICATION_SOUND_KB = DEFAULT_GUILD_LIMITS.maxNotificationSoundKb;
export const MAX_NOTIFICATION_SOUND_BYTES = MAX_NOTIFICATION_SOUND_KB * 1024;
export const MAX_NOTIFICATION_SOUND_DURATION_SEC =
  DEFAULT_GUILD_LIMITS.maxNotificationSoundDurationSec;
export const MAX_NOTIFICATION_SOUNDS_PER_USER =
  DEFAULT_GUILD_LIMITS.maxNotificationSoundsPerUser;

export const MAX_NOTIFICATION_SOUND_BYTES_CEILING =
  GUILD_LIMITS_BOUNDS.maxNotificationSoundKb.max * 1024;
export const MAX_NOTIFICATION_SOUND_DURATION_SEC_CEILING =
  GUILD_LIMITS_BOUNDS.maxNotificationSoundDurationSec.max;

export const ALLOWED_NOTIFICATION_SOUND_MIME_TYPES = [
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/wave',
  'audio/x-wav',
  'audio/ogg',
  'audio/webm',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
] as const;

export type AllowedNotificationSoundMimeType =
  (typeof ALLOWED_NOTIFICATION_SOUND_MIME_TYPES)[number];

export interface UserNotificationSoundDTO {
  id: string;
  name: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  createdAt: string;
}

export interface NotificationSoundLimitsDTO {
  maxKb: number;
  maxBytes: number;
  maxDurationSec: number;
  maxCount: number;
}

export const soundEffectTypeSchema = z.enum(SOUND_EFFECT_TYPES);

export const notificationSoundSelectionSchema = z
  .string()
  .refine(isValidSoundSelection, 'Invalid notification sound selection');

export const uploadNotificationSoundSchema = z.object({
  name: z.string().trim().min(1, 'Sound name is required').max(40),
  durationSec: z.number().min(0.05).max(MAX_NOTIFICATION_SOUND_DURATION_SEC_CEILING),
  mimeType: z.enum(ALLOWED_NOTIFICATION_SOUND_MIME_TYPES),
  dataBase64: z.string().min(1).max(8 * 1024 * 1024),
});
export type UploadNotificationSoundInput = z.infer<typeof uploadNotificationSoundSchema>;

export const renameNotificationSoundSchema = z.object({
  name: z.string().trim().min(1, 'Sound name is required').max(40),
});
export type RenameNotificationSoundInput = z.infer<typeof renameNotificationSoundSchema>;

export const updateNotificationSoundPreferencesSchema = z
  .object({
    resetAll: z.boolean().optional(),
    preferences: z.record(soundEffectTypeSchema, notificationSoundSelectionSchema).optional(),
  })
  .refine(
    (v) => v.resetAll === true || (v.preferences !== undefined && Object.keys(v.preferences).length > 0),
    'Specify preferences to update or resetAll: true',
  );
export type UpdateNotificationSoundPreferencesInput = z.infer<
  typeof updateNotificationSoundPreferencesSchema
>;
