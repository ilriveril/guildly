import { z } from 'zod';
import type { ChannelPermissionOverwriteDTO } from './permissions';
import type {
  ChannelNotificationSetting,
  NotificationSoundPreferences,
  UserNotificationSoundDTO,
} from './notifications';

/* ------------------------------------------------------------------ */
/* Wire models (what the server sends to clients)                      */
/* ------------------------------------------------------------------ */

export type PresenceStatus = 'online' | 'idle' | 'dnd' | 'offline';

export type ChannelType =
  | 'TEXT'
  | 'CANVAS_WIDGET'
  | 'VOICE_STAGE'
  | 'ANNOUNCEMENT'
  | 'CALENDAR'
  | 'DM'
  | 'GROUP_DM';

export const BOT_RESPONSE_CHANNEL_TYPES: readonly ChannelType[] = [
  'TEXT',
  'VOICE_STAGE',
  'CANVAS_WIDGET',
] as const;

/** True when a channel type supports AI bot responses and per-channel bot assignment. */
export function channelSupportsBotResponses(type: ChannelType | string | null | undefined): boolean {
  return (
    type === 'TEXT' ||
    type === 'VOICE_STAGE' ||
    type === 'CANVAS_WIDGET'
  );
}

export interface BotSummaryDTO {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  isEnabled: boolean;
  isDefault: boolean;
}

/**
 * Resolves the effective enabled bot for a channel given the guild's bots list.
 * If `channel.botId` points to an enabled bot, that bot is used; otherwise falls
 * back to the enabled guild default bot (or first enabled bot).
 */
export function resolveChannelBot<T extends Pick<BotSummaryDTO, 'id' | 'isEnabled' | 'isDefault'>>(
  channel: { botId?: string | null } | null | undefined,
  bots: readonly T[],
): { bot: T | null; isGuildDefault: boolean; isFallback: boolean } {
  const enabledBots = bots.filter((b) => b.isEnabled);
  if (channel?.botId) {
    const assigned = enabledBots.find((b) => b.id === channel.botId);
    if (assigned) {
      return { bot: assigned, isGuildDefault: false, isFallback: false };
    }
    const fallback = enabledBots.find((b) => b.isDefault) ?? enabledBots[0] ?? null;
    return { bot: fallback, isGuildDefault: false, isFallback: true };
  }
  const guildDefault = enabledBots.find((b) => b.isDefault) ?? enabledBots[0] ?? null;
  return { bot: guildDefault, isGuildDefault: true, isFallback: false };
}

export interface VoiceParticipantState {
  userId: string;
  channelId: string;
  muted: boolean;
  deafened: boolean;
  speaking: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  serverMuted?: boolean;
  joinedAt: string;
}

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  bannerUrl?: string | null;
  bio?: string | null;
  isBot: boolean;
}

export interface SelfUser extends PublicUser {
  totpEnabled: boolean;
  isInstanceAdmin: boolean;
  notificationsMuted?: boolean;
}

export interface RoleDTO {
  id: string;
  name: string;
  color: string | null;
  position: number;
  /** Decimal-string bitfield. */
  permissions: string;
  isDefault: boolean;
}

/** Returns true only for user-created custom roles (excluding built-in Admin, Moderator, Member, Initiate, and AI Agent). */
export function isCustomRole(role: Pick<RoleDTO, 'name' | 'isDefault'>): boolean {
  return (
    !role.isDefault &&
    role.name !== 'Admin' &&
    role.name !== 'Moderator' &&
    role.name !== 'Member' &&
    role.name !== 'Initiate' &&
    role.name !== 'AI Agent'
  );
}

function getRolePriorityTier(role: Pick<RoleDTO, 'name' | 'isDefault'>): number {
  if (role.name === 'Admin') return 0;
  if (role.name === 'Moderator') return 1;
  if (isCustomRole(role)) return 2;
  if (role.name === 'Member') return 3;
  if (role.name === 'AI Agent') return 4;
  return 5;
}

/** Comparator sorting roles from highest display priority (Admin -> Moderator -> custom roles -> Member -> AI Agent -> default Initiate). */
export function compareRolesByPriority(
  a: Pick<RoleDTO, 'name' | 'isDefault' | 'position'>,
  b: Pick<RoleDTO, 'name' | 'isDefault' | 'position'>,
): number {
  return (
    getRolePriorityTier(a) - getRolePriorityTier(b) ||
    b.position - a.position ||
    a.name.localeCompare(b.name)
  );
}

export interface MemberDTO {
  userId: string;
  user: PublicUser;
  nickname: string | null;
  roleIds: string[];
  joinedAt: string;
  status: PresenceStatus;
  notificationsMuted?: boolean;
  hasEntrySound?: boolean;
}

export interface CategoryDTO {
  id: string;
  name: string;
  position: number;
}

export interface ChannelDTO {
  id: string;
  categoryId: string | null;
  name: string;
  topic: string | null;
  type: ChannelType;
  position: number;
  isPrivate: boolean;
  allowAiAgents: boolean;
  /** Optional assigned BotConfig ID. `null`/omitted means Guild Default Bot. */
  botId?: string | null;
  /** When false, unmentioned human messages auto-trigger the channel's bot (with smart skip). */
  botRequireMention?: boolean;
  participantIds: string[];
  managerUserIds: string[];
  permissionOverwrites?: ChannelPermissionOverwriteDTO[];
}

export interface UserChannelPreferenceDTO {
  channelId: string;
  hidden: boolean;
  position: number | null;
}

export interface UserCategoryPreferenceDTO {
  categoryId: string;
  hidden: boolean;
  position: number | null;
}

export interface MessageReplyPreview {
  id: string;
  author: PublicUser;
  content: string;
}

export interface MessageReactionDTO {
  emoji: string;
  userIds: string[];
}

export interface MessageDTO {
  id: string;
  channelId: string;
  author: PublicUser;
  content: string;
  replyToId: string | null;
  replyTo: MessageReplyPreview | null;
  reactions: MessageReactionDTO[];
  isPinned: boolean;
  isEdited: boolean;
  metadata: unknown;
  createdAt: string;
  updatedAt: string;
}

export const SCREEN_SHARE_RESOLUTIONS = ['720p', '1080p', '1440p', 'source'] as const;
export type ScreenShareResolution = (typeof SCREEN_SHARE_RESOLUTIONS)[number];

export const SCREEN_SHARE_FPS_OPTIONS = [15, 30, 60] as const;
export type ScreenShareFps = (typeof SCREEN_SHARE_FPS_OPTIONS)[number];

export const CAMERA_RESOLUTIONS = ['480p', '720p', '1080p'] as const;
export type CameraResolution = (typeof CAMERA_RESOLUTIONS)[number];

export const CAMERA_FPS_OPTIONS = [24, 30, 60] as const;
export type CameraFps = (typeof CAMERA_FPS_OPTIONS)[number];

export interface GuildLimitsDTO {
  maxAttachmentMb: number;
  maxAttachmentsPerMessage: number;
  maxAvatarMb: number;
  maxBannerMb: number;
  maxSoundboardKb: number;
  maxSoundboardDurationSec: number;
  maxEntrySoundKb: number;
  maxEntrySoundDurationSec: number;
  maxNotificationSoundKb: number;
  maxNotificationSoundDurationSec: number;
  maxNotificationSoundsPerUser: number;
  maxCustomEmojiKb: number;
  maxCustomEmojis: number;
  maxMessageLength: number;
  maxBackupUploadMb: number;
  maxScreenShareResolution: ScreenShareResolution;
  maxScreenShareFps: ScreenShareFps;
  maxCameraResolution: CameraResolution;
  maxCameraFps: CameraFps;
  maxConcurrentStreamsPerRoom: number;
}

export const GUILD_LIMITS_BOUNDS = {
  maxAttachmentMb: { min: 1, max: 500 },
  maxAttachmentsPerMessage: { min: 1, max: 10 },
  maxAvatarMb: { min: 1, max: 25 },
  maxBannerMb: { min: 1, max: 50 },
  maxSoundboardKb: { min: 128, max: 10240 },
  maxSoundboardDurationSec: { min: 1, max: 30 },
  maxEntrySoundKb: { min: 64, max: 5120 },
  maxEntrySoundDurationSec: { min: 0.5, max: 15 },
  maxNotificationSoundKb: { min: 64, max: 5120 },
  maxNotificationSoundDurationSec: { min: 0.5, max: 15 },
  maxNotificationSoundsPerUser: { min: 1, max: 50 },
  maxCustomEmojiKb: { min: 64, max: 2048 },
  maxCustomEmojis: { min: 10, max: 1000 },
  maxMessageLength: { min: 500, max: 20000 },
  maxBackupUploadMb: { min: 50, max: 500 },
  maxConcurrentStreamsPerRoom: { min: 1, max: 9 },
} as const;

export const MAX_ATTACHMENTS_PER_MESSAGE = 8;
export const MAX_ATTACHMENTS_PER_MESSAGE_CEILING = GUILD_LIMITS_BOUNDS.maxAttachmentsPerMessage.max;
export const MAX_BACKUP_UPLOAD_MB = 250;

export const DEFAULT_GUILD_LIMITS: GuildLimitsDTO = {
  maxAttachmentMb: 25,
  maxAttachmentsPerMessage: MAX_ATTACHMENTS_PER_MESSAGE,
  maxAvatarMb: 8,
  maxBannerMb: 15,
  maxSoundboardKb: 2048,
  maxSoundboardDurationSec: 10,
  maxEntrySoundKb: 1024,
  maxEntrySoundDurationSec: 5,
  maxNotificationSoundKb: 1024,
  maxNotificationSoundDurationSec: 5,
  maxNotificationSoundsPerUser: 20,
  maxCustomEmojiKb: 512,
  maxCustomEmojis: 250,
  maxMessageLength: 4000,
  maxBackupUploadMb: MAX_BACKUP_UPLOAD_MB,
  maxScreenShareResolution: 'source',
  maxScreenShareFps: 60,
  maxCameraResolution: '1080p',
  maxCameraFps: 60,
  maxConcurrentStreamsPerRoom: 6,
};

export const updateGuildLimitsSchema = z.object({
  maxAttachmentMb: z
    .number()
    .int()
    .min(GUILD_LIMITS_BOUNDS.maxAttachmentMb.min)
    .max(GUILD_LIMITS_BOUNDS.maxAttachmentMb.max)
    .optional(),
  maxAttachmentsPerMessage: z
    .number()
    .int()
    .min(GUILD_LIMITS_BOUNDS.maxAttachmentsPerMessage.min)
    .max(GUILD_LIMITS_BOUNDS.maxAttachmentsPerMessage.max)
    .optional(),
  maxAvatarMb: z
    .number()
    .int()
    .min(GUILD_LIMITS_BOUNDS.maxAvatarMb.min)
    .max(GUILD_LIMITS_BOUNDS.maxAvatarMb.max)
    .optional(),
  maxBannerMb: z
    .number()
    .int()
    .min(GUILD_LIMITS_BOUNDS.maxBannerMb.min)
    .max(GUILD_LIMITS_BOUNDS.maxBannerMb.max)
    .optional(),
  maxSoundboardKb: z
    .number()
    .int()
    .min(GUILD_LIMITS_BOUNDS.maxSoundboardKb.min)
    .max(GUILD_LIMITS_BOUNDS.maxSoundboardKb.max)
    .optional(),
  maxSoundboardDurationSec: z
    .number()
    .min(GUILD_LIMITS_BOUNDS.maxSoundboardDurationSec.min)
    .max(GUILD_LIMITS_BOUNDS.maxSoundboardDurationSec.max)
    .optional(),
  maxEntrySoundKb: z
    .number()
    .int()
    .min(GUILD_LIMITS_BOUNDS.maxEntrySoundKb.min)
    .max(GUILD_LIMITS_BOUNDS.maxEntrySoundKb.max)
    .optional(),
  maxEntrySoundDurationSec: z
    .number()
    .min(GUILD_LIMITS_BOUNDS.maxEntrySoundDurationSec.min)
    .max(GUILD_LIMITS_BOUNDS.maxEntrySoundDurationSec.max)
    .optional(),
  maxNotificationSoundKb: z
    .number()
    .int()
    .min(GUILD_LIMITS_BOUNDS.maxNotificationSoundKb.min)
    .max(GUILD_LIMITS_BOUNDS.maxNotificationSoundKb.max)
    .optional(),
  maxNotificationSoundDurationSec: z
    .number()
    .min(GUILD_LIMITS_BOUNDS.maxNotificationSoundDurationSec.min)
    .max(GUILD_LIMITS_BOUNDS.maxNotificationSoundDurationSec.max)
    .optional(),
  maxNotificationSoundsPerUser: z
    .number()
    .int()
    .min(GUILD_LIMITS_BOUNDS.maxNotificationSoundsPerUser.min)
    .max(GUILD_LIMITS_BOUNDS.maxNotificationSoundsPerUser.max)
    .optional(),
  maxCustomEmojiKb: z
    .number()
    .int()
    .min(GUILD_LIMITS_BOUNDS.maxCustomEmojiKb.min)
    .max(GUILD_LIMITS_BOUNDS.maxCustomEmojiKb.max)
    .optional(),
  maxCustomEmojis: z
    .number()
    .int()
    .min(GUILD_LIMITS_BOUNDS.maxCustomEmojis.min)
    .max(GUILD_LIMITS_BOUNDS.maxCustomEmojis.max)
    .optional(),
  maxMessageLength: z
    .number()
    .int()
    .min(GUILD_LIMITS_BOUNDS.maxMessageLength.min)
    .max(GUILD_LIMITS_BOUNDS.maxMessageLength.max)
    .optional(),
  maxBackupUploadMb: z
    .number()
    .int()
    .min(GUILD_LIMITS_BOUNDS.maxBackupUploadMb.min)
    .max(GUILD_LIMITS_BOUNDS.maxBackupUploadMb.max)
    .optional(),
  maxScreenShareResolution: z.enum(SCREEN_SHARE_RESOLUTIONS).optional(),
  maxScreenShareFps: z
    .union([z.literal(15), z.literal(30), z.literal(60)])
    .optional(),
  maxCameraResolution: z.enum(CAMERA_RESOLUTIONS).optional(),
  maxCameraFps: z
    .union([z.literal(24), z.literal(30), z.literal(60)])
    .optional(),
  maxConcurrentStreamsPerRoom: z
    .number()
    .int()
    .min(GUILD_LIMITS_BOUNDS.maxConcurrentStreamsPerRoom.min)
    .max(GUILD_LIMITS_BOUNDS.maxConcurrentStreamsPerRoom.max)
    .optional(),
});

export function clampScreenShareResolution(
  wanted: ScreenShareResolution,
  max: ScreenShareResolution,
): ScreenShareResolution {
  const wi = SCREEN_SHARE_RESOLUTIONS.indexOf(wanted);
  const mi = SCREEN_SHARE_RESOLUTIONS.indexOf(max);
  if (wi < 0 || mi < 0) return '1080p';
  return SCREEN_SHARE_RESOLUTIONS[Math.min(wi, mi)]!;
}

export function clampScreenShareFps(
  wanted: ScreenShareFps,
  max: ScreenShareFps,
): ScreenShareFps {
  return wanted <= max ? wanted : max;
}

export function clampCameraResolution(
  wanted: CameraResolution,
  max: CameraResolution,
): CameraResolution {
  const wi = CAMERA_RESOLUTIONS.indexOf(wanted);
  const mi = CAMERA_RESOLUTIONS.indexOf(max);
  if (wi < 0 || mi < 0) return '720p';
  return CAMERA_RESOLUTIONS[Math.min(wi, mi)]!;
}

export function clampCameraFps(wanted: CameraFps, max: CameraFps): CameraFps {
  return wanted <= max ? wanted : max;
}

export function resolveGuildLimits(
  partial?: Partial<GuildLimitsDTO> | null,
  fallback: GuildLimitsDTO = DEFAULT_GUILD_LIMITS,
): GuildLimitsDTO {
  if (!partial) return { ...fallback };
  const parsed = updateGuildLimitsSchema.safeParse(partial);
  if (!parsed.success) return { ...fallback };
  const definedEntries = Object.entries(parsed.data).filter(([, v]) => v !== undefined);
  return { ...fallback, ...Object.fromEntries(definedEntries) } as GuildLimitsDTO;
}

export interface GuildDTO {
  id: string;
  name: string;
  description: string | null;
  iconUrl: string | null;
  limits?: GuildLimitsDTO;
}

export interface VoiceMusicTrackDTO {
  id: string;
  title: string;
  artist: string;
  album?: string;
  genre?: string;
  folder?: string;
  filename: string;
  durationSec: number;
  sizeBytes: number;
  mimeType: string;
  sourceType?: 'local' | 'youtube' | 'stream';
  sourceUrl?: string;
  thumbnailUrl?: string;
}

export interface VoiceMusicPlaylistDTO {
  id: string;
  title: string;
  tracks: VoiceMusicTrackDTO[];
  total: number;
}

export interface CustomPlaylistDTO {
  id: string;
  name: string;
  description: string | null;
  userId: string;
  creatorName?: string;
  guildId: string | null;
  isGuildShared: boolean;
  trackCount: number;
  totalDurationSec: number;
  createdAt: string;
  updatedAt: string;
  tracks?: VoiceMusicTrackDTO[];
}

export type VoiceMusicStatus = 'playing' | 'paused' | 'stopped';

export interface VoiceMusicStateDTO {
  channelId: string;
  currentTrack: VoiceMusicTrackDTO | null;
  status: VoiceMusicStatus;
  positionSec: number;
  updatedAt: number;
  queue: VoiceMusicTrackDTO[];
  startedBy?: { id: string; name: string };
  activePlaylistTitle?: string;
  localUpdatedAt?: number;
}

export type WhiteboardTool = 'pen' | 'pencil' | 'highlighter' | 'eraser';

export interface WhiteboardStrokePoint {
  x: number;
  y: number;
  pressure?: number;
}

export interface WhiteboardStroke {
  id: string;
  tool: WhiteboardTool;
  color: string;
  size: number;
  points: WhiteboardStrokePoint[];
  userId: string;
  userName: string;
  createdAt: number;
}

export interface WhiteboardTextBox {
  id: string;
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
  userId: string;
  userName: string;
  createdAt: number;
  updatedAt: number;
}

export interface VoiceWhiteboardStateDTO {
  channelId: string;
  backgroundUrl: string | null;
  strokes: WhiteboardStroke[];
  texts: WhiteboardTextBox[];
  updatedAt: number;
}

/** Full snapshot delivered on READY and from GET /api/guild. */
export interface GuildSnapshot {
  guild: GuildDTO;
  self: SelfUser;
  /** Effective permissions of the current user (decimal string). */
  permissions: string;
  categories: CategoryDTO[];
  channels: ChannelDTO[];
  roles: RoleDTO[];
  members: MemberDTO[];
  emojis?: import('./emojis').CustomEmojiDTO[];
  bots?: BotSummaryDTO[];
  voiceStates?: VoiceParticipantState[];
  voiceMusicStates?: Record<string, VoiceMusicStateDTO>;
  voiceWhiteboardStates?: Record<string, VoiceWhiteboardStateDTO>;
  channelNotificationSettings?: ChannelNotificationSetting[];
  userChannelPreferences?: UserChannelPreferenceDTO[];
  userCategoryPreferences?: UserCategoryPreferenceDTO[];
  notificationSounds?: UserNotificationSoundDTO[];
  notificationSoundPreferences?: NotificationSoundPreferences;
  entrySound?: UserEntrySoundDTO | null;
}

export interface InstanceInfo {
  guildName: string;
  /** True until the first (owner) account is created. */
  needsSetup: boolean;
  registration: 'invite' | 'open';
}

/* ------------------------------------------------------------------ */
/* Input validation schemas (shared by client forms + server routes)   */
/* ------------------------------------------------------------------ */

export const USERNAME_REGEX = /^[a-z0-9_.-]{3,32}$/;

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(USERNAME_REGEX, 'Username must be 3–32 chars: lowercase letters, numbers, "_", "-" or "."');

export const passwordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(128, 'Password must be at most 128 characters');

export const displayNameSchema = z.string().trim().min(1).max(48);

export const totpCodeSchema = z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code');

export const registerSchema = z.object({
  username: usernameSchema,
  displayName: displayNameSchema,
  password: passwordSchema,
  inviteCode: z.string().trim().max(256).optional(),
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  username: usernameSchema,
  password: z.string().min(1).max(128),
  totpCode: totpCodeSchema.optional(),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const createPasswordResetSchema = z.object({
  expiresInMinutes: z.number().int().min(5).max(24 * 60).default(30),
  clearTotp: z.boolean().default(false),
});
export type CreatePasswordResetInput = z.infer<typeof createPasswordResetSchema>;

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(16, 'Invalid password reset token').max(512),
  newPassword: passwordSchema,
});
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

export interface PasswordResetLinkDTO {
  url: string;
  expiresAt: string;
  clearTotp: boolean;
  username: string;
}

export interface PasswordResetVerifyDTO {
  valid: boolean;
  username?: string;
  displayName?: string;
  clearTotp?: boolean;
  expiresAt?: string;
}

export const MAX_MESSAGE_LENGTH = 4000;
export const MAX_MESSAGE_LENGTH_CEILING = GUILD_LIMITS_BOUNDS.maxMessageLength.max;

export function createMessageContentSchema(maxLength = MAX_MESSAGE_LENGTH) {
  return z
    .string()
    .max(maxLength, `Messages are limited to ${maxLength.toLocaleString()} characters`)
    .refine((s) => s.trim().length > 0, 'Message cannot be empty');
}

export const messageContentSchema = createMessageContentSchema(MAX_MESSAGE_LENGTH);

export const channelNameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .transform((s) => s.replace(/\s+/g, '-'))
  .pipe(z.string().regex(/^[a-z0-9_-]{1,64}$/, 'Channel names use letters, numbers, "-" and "_"'));

export const categoryNameSchema = z
  .string()
  .trim()
  .min(1, 'Category name is required')
  .max(32, 'Category name cannot exceed 32 characters');

export const createCategorySchema = z.object({
  name: categoryNameSchema,
});
export type CreateCategoryInput = z.infer<typeof createCategorySchema>;

export const updateCategorySchema = z.object({
  name: categoryNameSchema.optional(),
  position: z.number().int().min(0).optional(),
});
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;

export const reorderCategoriesSchema = z.object({
  categoryIds: z.array(z.string().uuid()).min(1, 'At least one category ID is required'),
});
export type ReorderCategoriesInput = z.infer<typeof reorderCategoriesSchema>;

export const channelPermissionOverwriteSchema = z.object({
  targetType: z.enum(['ROLE', 'MEMBER']),
  targetId: z.string().uuid(),
  allow: z.string().regex(/^\d+$/, 'Permissions must be a decimal bitfield string'),
  deny: z.string().regex(/^\d+$/, 'Permissions must be a decimal bitfield string'),
});
export type ChannelPermissionOverwriteInput = z.infer<typeof channelPermissionOverwriteSchema>;

export const createChannelSchema = z.object({
  name: channelNameSchema,
  categoryId: z.string().uuid('A valid category is required'),
  topic: z.string().trim().max(256).optional(),
  type: z.enum(['TEXT', 'CANVAS_WIDGET', 'VOICE_STAGE', 'ANNOUNCEMENT', 'CALENDAR']).default('TEXT'),
  isPrivate: z.boolean().default(false),
  allowAiAgents: z.boolean().optional(),
  botId: z.string().uuid().nullable().optional(),
  botRequireMention: z.boolean().optional(),
  participantIds: z.array(z.string().uuid()).optional(),
  managerUserIds: z.array(z.string().uuid()).optional(),
  permissionOverwrites: z.array(channelPermissionOverwriteSchema).max(200).optional(),
});
export type CreateChannelInput = z.infer<typeof createChannelSchema>;

export const updateChannelAccessSchema = z.object({
  isPrivate: z.boolean(),
  allowAiAgents: z.boolean().optional(),
  botId: z.string().uuid().nullable().optional(),
  botRequireMention: z.boolean().optional(),
  participantIds: z.array(z.string().uuid()).default([]),
  managerUserIds: z.array(z.string().uuid()).optional(),
  permissionOverwrites: z.array(channelPermissionOverwriteSchema).max(200).optional(),
});
export type UpdateChannelAccessInput = z.infer<typeof updateChannelAccessSchema>;

export const updateChannelBotSchema = z
  .object({
    botId: z.string().uuid().nullable().optional(),
    botRequireMention: z.boolean().optional(),
  })
  .refine((v) => v.botId !== undefined || v.botRequireMention !== undefined, {
    message: 'Provide botId or botRequireMention to update',
  });
export type UpdateChannelBotInput = z.infer<typeof updateChannelBotSchema>;

export const updateChannelSchema = z.object({
  name: channelNameSchema.optional(),
  topic: z.string().trim().max(256).nullable().optional(),
  categoryId: z.string().uuid('A valid category is required').optional(),
  type: z.enum(['TEXT', 'CANVAS_WIDGET', 'VOICE_STAGE', 'ANNOUNCEMENT', 'CALENDAR']).optional(),
});
export type UpdateChannelInput = z.infer<typeof updateChannelSchema>;

export const updateUserChannelPreferenceSchema = z
  .object({
    hidden: z.boolean().optional(),
    position: z.number().int().min(0).max(10000).nullable().optional(),
  })
  .refine((v) => v.hidden !== undefined || v.position !== undefined, {
    message: 'Provide hidden or position to update',
  });
export type UpdateUserChannelPreferenceInput = z.infer<typeof updateUserChannelPreferenceSchema>;

export const reorderUserChannelsSchema = z.object({
  channelIds: z.array(z.string().uuid()).min(1, 'At least one channel ID is required').max(500),
});
export type ReorderUserChannelsInput = z.infer<typeof reorderUserChannelsSchema>;

export const updateUserCategoryPreferenceSchema = z
  .object({
    hidden: z.boolean().optional(),
    position: z.number().int().min(0).max(10000).nullable().optional(),
  })
  .refine((v) => v.hidden !== undefined || v.position !== undefined, {
    message: 'Provide hidden or position to update',
  });
export type UpdateUserCategoryPreferenceInput = z.infer<typeof updateUserCategoryPreferenceSchema>;

export const reorderUserCategoriesSchema = z.object({
  categoryIds: z.array(z.string().uuid()).min(1, 'At least one category ID is required').max(200),
});
export type ReorderUserCategoriesInput = z.infer<typeof reorderUserCategoriesSchema>;

export const groupDmNameSchema = z
  .string()
  .trim()
  .min(1, 'Group name is required')
  .max(64, 'Group name cannot exceed 64 characters');

export const createDmSchema = z.object({
  recipientIds: z.array(z.string().uuid()).min(1).max(9),
  name: z.string().trim().max(64).optional(),
});
export type CreateDmInput = z.infer<typeof createDmSchema>;

export const addDmParticipantsSchema = z.object({
  recipientIds: z.array(z.string().uuid()).min(1).max(20),
  includeHistory: z.boolean().optional().default(false),
  name: z.string().trim().max(64).optional(),
});
export type AddDmParticipantsInput = z.infer<typeof addDmParticipantsSchema>;

export const renameGroupDmSchema = z.object({
  name: groupDmNameSchema,
});
export type RenameGroupDmInput = z.infer<typeof renameGroupDmSchema>;

export const roleColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a 6-digit hex code');

export const createRoleSchema = z.object({
  name: z.string().trim().min(1).max(40),
  color: roleColorSchema.default('#6366f1'),
  position: z.number().int().min(1).max(99).optional(),
  permissions: z.string().regex(/^\d+$/, 'Permissions must be a decimal bitfield string'),
});
export type CreateRoleInput = z.infer<typeof createRoleSchema>;

export const updateRoleSchema = z.object({
  name: z.string().trim().min(1).max(40).optional(),
  color: roleColorSchema.optional(),
  position: z.number().int().min(1).max(99).optional(),
  permissions: z.string().regex(/^\d+$/).optional(),
});
export type UpdateRoleInput = z.infer<typeof updateRoleSchema>;

export const reorderRolesSchema = z.object({
  roleIds: z.array(z.string().uuid()).min(1, 'At least one role ID is required'),
});
export type ReorderRolesInput = z.infer<typeof reorderRolesSchema>;

export const updateMemberRolesSchema = z.object({
  roleIds: z.array(z.string().uuid()),
});
export type UpdateMemberRolesInput = z.infer<typeof updateMemberRolesSchema>;

export const emojiSchema = z.string().trim().min(1).max(64);

export const createInviteSchema = z.object({
  maxUses: z.number().int().min(1).max(1000).nullable().optional(),
  expiresInHours: z.number().int().min(1).max(24 * 30).nullable().optional(),
});
export type CreateInviteInput = z.infer<typeof createInviteSchema>;

export const banMemberSchema = z.object({
  reason: z.string().trim().max(256).optional(),
});
export type BanMemberInput = z.infer<typeof banMemberSchema>;

export interface GuildBanDTO {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  avatarUrl?: string | null;
  reason?: string | null;
  bannedBy: {
    id: string;
    username: string;
    displayName: string;
  };
  createdAt: string;
}

/**
 * Validates and normalizes an external HTTP/HTTPS URL, rejecting dangerous schemes
 * (`javascript:`, `data:`, `vbscript:`, `file:`) and embedded credentials.
 */
export function safeHttpUrl(
  value: string | null | undefined,
  options?: { httpsOnly?: boolean },
): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const allowedProtocols = options?.httpsOnly ? ['https:'] : ['http:', 'https:'];
    if (!allowedProtocols.includes(parsed.protocol)) return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function httpUrlSchema(maxLength = 512) {
  return z
    .string()
    .trim()
    .max(maxLength)
    .refine((value) => safeHttpUrl(value) !== null, {
      message: 'Must be a valid http:// or https:// URL',
    });
}

export function httpsUrlSchema(maxLength = 2048) {
  return z
    .string()
    .trim()
    .max(maxLength)
    .refine((value) => safeHttpUrl(value, { httpsOnly: true }) !== null, {
      message: 'Must be a valid https:// URL',
    });
}

export const subscribePushSchema = z.object({
  endpoint: httpsUrlSchema(2048),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
  userAgent: z.string().optional(),
});
export type SubscribePushInput = z.infer<typeof subscribePushSchema>;

export const muteGuildSchema = z.object({
  muted: z.boolean(),
});
export type MuteGuildInput = z.infer<typeof muteGuildSchema>;

export type GuildMemberAccountStatus = 'active' | 'kicked' | 'banned';

export interface GuildMemberAccountDTO {
  id: string; // userId
  username: string;
  displayName: string;
  avatarUrl?: string | null;
  status: GuildMemberAccountStatus;
  isInstanceAdmin: boolean;
  hasAdminPermission?: boolean;
  totpEnabled?: boolean;
  activePasswordResetExpiresAt?: string | null;
  isBot: boolean;
  createdAt: string;
  joinedAt?: string | null;
  nickname?: string | null;
  roleIds?: string[];
  ban?: {
    id: string;
    reason?: string | null;
    bannedBy: {
      id: string;
      username: string;
      displayName: string;
    };
    createdAt: string;
  } | null;
}

export const disbandGuildSchema = z.object({
  confirmPhrase: z.string().trim().min(1),
});
export type DisbandGuildInput = z.infer<typeof disbandGuildSchema>;

/* ------------------------------------------------------------------ */
/* Soundboard                                                         */
/* ------------------------------------------------------------------ */

export const MAX_SOUNDBOARD_SOUND_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_SOUNDBOARD_DURATION_SEC = 10.0; // 10 seconds
export const MAX_SOUNDBOARD_SOUND_BYTES_CEILING = GUILD_LIMITS_BOUNDS.maxSoundboardKb.max * 1024;
export const MAX_SOUNDBOARD_DURATION_SEC_CEILING = GUILD_LIMITS_BOUNDS.maxSoundboardDurationSec.max;

export interface SoundboardSoundDTO {
  id: string;
  guildId: string;
  uploaderId: string;
  name: string;
  url: string;
  durationSec: number;
  sizeBytes: number;
  mimeType: string;
  uploader?: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
  };
  createdAt: string;
}

export const uploadSoundboardSoundSchema = z.object({
  name: z.string().trim().min(1).max(32),
  durationSec: z.number().min(0.1).max(MAX_SOUNDBOARD_DURATION_SEC_CEILING),
  mimeType: z.string().min(1),
  dataBase64: z.string().min(1).max(16 * 1024 * 1024),
});
export type UploadSoundboardSoundInput = z.infer<typeof uploadSoundboardSoundSchema>;

/* ------------------------------------------------------------------ */
/* Personal Room Entry Sound Clips                                    */
/* ------------------------------------------------------------------ */

export const MAX_ENTRY_SOUND_BYTES_CEILING = GUILD_LIMITS_BOUNDS.maxEntrySoundKb.max * 1024;
export const MAX_ENTRY_SOUND_DURATION_SEC_CEILING =
  GUILD_LIMITS_BOUNDS.maxEntrySoundDurationSec.max;

export const ALLOWED_ENTRY_SOUND_MIME_TYPES = [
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

export type AllowedEntrySoundMimeType = (typeof ALLOWED_ENTRY_SOUND_MIME_TYPES)[number];

export interface UserEntrySoundDTO {
  id: string;
  userId: string;
  name: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface EntrySoundLimitsDTO {
  maxKb: number;
  maxBytes: number;
  maxDurationSec: number;
}

export const uploadEntrySoundSchema = z.object({
  name: z.string().trim().min(1, 'Clip name is required').max(40),
  durationSec: z.number().min(0.05).max(MAX_ENTRY_SOUND_DURATION_SEC_CEILING),
  mimeType: z.enum(ALLOWED_ENTRY_SOUND_MIME_TYPES),
  dataBase64: z.string().min(1).max(8 * 1024 * 1024),
  enabled: z.boolean().optional(),
});
export type UploadEntrySoundInput = z.infer<typeof uploadEntrySoundSchema>;

export const updateEntrySoundSchema = z
  .object({
    enabled: z.boolean().optional(),
    name: z.string().trim().min(1, 'Clip name is required').max(40).optional(),
  })
  .refine((v) => v.enabled !== undefined || v.name !== undefined, {
    message: 'Specify enabled or name to update',
  });
export type UpdateEntrySoundInput = z.infer<typeof updateEntrySoundSchema>;

/* ------------------------------------------------------------------ */
/* Backup & Disaster Recovery Vault                                   */
/* ------------------------------------------------------------------ */

export type BackupEncryptionMode = 'passphrase' | 'instance_secret';

export interface BackupManifest {
  version: number;
  format: 'guildly.vault.v1';
  createdAt: string;
  guildId: string;
  guildName: string;
  instanceVersion?: string;
  encryptionMode: BackupEncryptionMode;
  encryptionSalt?: string;
  encryptionKdf?: 'argon2id';
  includeAttachments: boolean;
  databaseRecordsCount: Record<string, number>;
  uploadsCount: number;
  uploadsSizeBytes: number;
  isPreRestoreRollback?: boolean;
}

export const createBackupSchema = z.object({
  encryptionMode: z.enum(['passphrase', 'instance_secret']).default('passphrase'),
  passphrase: z.string().min(6, 'Recovery passphrase must be at least 6 characters').max(128),
  includeAttachments: z.boolean().default(true),
  label: z.string().trim().max(64).optional(),
});
export type CreateBackupInput = z.infer<typeof createBackupSchema>;

export const bootstrapRestoreSchema = z.object({
  archiveBase64: z.string().min(1, 'Archive payload is required'),
  passphrase: z.string().optional(),
});
export type BootstrapRestoreInput = z.infer<typeof bootstrapRestoreSchema>;

export const restoreBackupSchema = z.object({
  passphrase: z.string().optional(),
  confirmPhrase: z.string().trim().min(1),
});
export type RestoreBackupInput = z.infer<typeof restoreBackupSchema>;

export const restoreLocalBackupSchema = z.object({
  filename: z.string().trim().min(1),
  passphrase: z.string().optional(),
  confirmPhrase: z.string().trim().min(1),
});
export type RestoreLocalBackupInput = z.infer<typeof restoreLocalBackupSchema>;

export interface BackupScheduleConfig {
  enabled: boolean;
  frequency: 'daily' | 'weekly';
  retentionCount: number;
  includeAttachments: boolean;
  lastRunAt?: string | null;
  nextRunAt?: string | null;
}

export const updateBackupScheduleSchema = z.object({
  enabled: z.boolean().optional(),
  frequency: z.enum(['daily', 'weekly']).optional(),
  retentionCount: z.number().int().min(1).max(30).optional(),
  includeAttachments: z.boolean().optional(),
});
export type UpdateBackupScheduleInput = z.infer<typeof updateBackupScheduleSchema>;

export interface BackupFileDTO {
  filename: string;
  sizeBytes: number;
  createdAt: string;
  encryptionMode: BackupEncryptionMode;
  includeAttachments: boolean;
  isPreRestoreRollback: boolean;
  guildName?: string;
  recordCount?: number;
}

export interface RestoreResultDTO {
  success: boolean;
  recordsRestored: Record<string, number>;
  filesRestored: number;
  secretsRekeyed: {
    totp: number;
    bots: number;
  };
  durationMs: number;
}




