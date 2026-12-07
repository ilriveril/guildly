import { z } from 'zod';
import type {
  BotSummaryDTO,
  CategoryDTO,
  ChannelDTO,
  GuildDTO,
  GuildSnapshot,
  MemberDTO,
  MessageDTO,
  PresenceStatus,
  RoleDTO,
  UserCategoryPreferenceDTO,
  UserChannelPreferenceDTO,
  VoiceParticipantState,
  VoiceMusicStateDTO,
  VoiceWhiteboardStateDTO,
  SoundboardSoundDTO,
  UserEntrySoundDTO,
} from './models';
import type { CanvasStateDTO } from './extensions';
import type { CustomEmojiDTO } from './emojis';
import type { CalendarReminderPayload } from './calendar';
import type {
  ChannelNotificationSetting,
  NotificationSoundPreferences,
  UserNotificationSoundDTO,
} from './notifications';
import {
  emojiSchema,
  MAX_ATTACHMENTS_PER_MESSAGE_CEILING,
  MAX_MESSAGE_LENGTH_CEILING,
} from './models';

/**
 * Guildly Gateway protocol v1.
 *
 * Every frame is a JSON object: { op: <opcode>, d: <payload> }.
 * Client → server ops are validated with zod; server → client ops are typed.
 */
export const GATEWAY_VERSION = 1;

/** Heartbeat interval advertised in HELLO (ms). */
export const HEARTBEAT_INTERVAL_MS = 25_000;

/** Typing indicators expire client-side after this long (ms). */
export const TYPING_TIMEOUT_MS = 8_000;

/** WebSocket close codes used by the gateway (4000–4999 are app-defined). */
export const GatewayCloseCode = {
  UNKNOWN_ERROR: 4000,
  INVALID_PAYLOAD: 4001,
  NOT_AUTHENTICATED: 4003,
  AUTHENTICATION_FAILED: 4004,
  ALREADY_AUTHENTICATED: 4005,
  RATE_LIMITED: 4008,
  SESSION_TIMEOUT: 4009,
  FORBIDDEN_ORIGIN: 4010,
} as const;

/* ------------------------------------------------------------------ */
/* Client → Server                                                     */
/* ------------------------------------------------------------------ */

export const whiteboardActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('add_stroke'),
    stroke: z.object({
      id: z.string().min(1).max(64),
      tool: z.enum(['pen', 'pencil', 'highlighter', 'eraser']),
      color: z.string().min(1).max(32),
      size: z.number().min(1).max(128),
      points: z
        .array(
          z.object({
            x: z.number(),
            y: z.number(),
            pressure: z.number().optional(),
          }),
        )
        .min(1)
        .max(3000),
    }),
  }),
  z.object({
    action: z.literal('add_text'),
    text: z.object({
      id: z.string().min(1).max(64),
      x: z.number(),
      y: z.number(),
      text: z.string().max(2000),
      color: z.string().min(1).max(32),
      fontSize: z.number().min(8).max(120),
    }),
  }),
  z.object({
    action: z.literal('update_text'),
    id: z.string().min(1).max(64),
    text: z.string().max(2000),
    x: z.number().optional(),
    y: z.number().optional(),
  }),
  z.object({
    action: z.literal('delete_text'),
    id: z.string().min(1).max(64),
  }),
  z.object({
    action: z.literal('set_background'),
    imageUrl: z.string().max(2048).nullable(),
  }),
  z.object({
    action: z.literal('clear'),
    keepBackground: z.boolean().optional(),
  }),
  z.object({
    action: z.literal('undo'),
    targetId: z.string().optional(),
  }),
  z.object({
    action: z.literal('sync_request'),
  }),
]);
export type WhiteboardActionInput = z.infer<typeof whiteboardActionSchema>;

export const clientFrameSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('IDENTIFY'),
    d: z
      .object({
        /** Optional explicit session/bot token. Browsers rely on the httpOnly cookie instead. */
        token: z.string().max(512).optional(),
      })
      .default({}),
  }),
  z.object({
    op: z.literal('HEARTBEAT'),
    d: z.object({ seq: z.number().int().nullable() }).default({ seq: null }),
  }),
  z.object({
    op: z.literal('MESSAGE_SEND'),
    d: z.object({
      channelId: z.string().uuid(),
      content: z.string().max(MAX_MESSAGE_LENGTH_CEILING),
      replyToId: z.string().uuid().nullable().optional(),
      attachmentIds: z.array(z.string().uuid()).max(MAX_ATTACHMENTS_PER_MESSAGE_CEILING).optional(),
      /** Client-generated id used to reconcile optimistic messages. */
      nonce: z.string().max(64).optional(),
    }),
  }),
  z.object({
    op: z.literal('MESSAGE_EDIT'),
    d: z.object({
      messageId: z.string().uuid(),
      content: z.string().max(MAX_MESSAGE_LENGTH_CEILING),
    }),
  }),
  z.object({
    op: z.literal('MESSAGE_DELETE'),
    d: z.object({
      messageId: z.string().uuid(),
    }),
  }),
  z.object({
    op: z.literal('MESSAGE_PIN'),
    d: z.object({
      messageId: z.string().uuid(),
      pinned: z.boolean(),
    }),
  }),
  z.object({
    op: z.literal('MESSAGE_REACT'),
    d: z.object({
      messageId: z.string().uuid(),
      emoji: emojiSchema,
    }),
  }),
  z.object({ op: z.literal('TYPING_START'), d: z.object({ channelId: z.string().uuid() }) }),
  z.object({ op: z.literal('CHANNEL_SWITCH'), d: z.object({ channelId: z.string().uuid().nullable() }) }),
  z.object({
    op: z.literal('PRESENCE_SET'),
    d: z.object({ status: z.enum(['online', 'idle', 'dnd']) }),
  }),
  z.object({
    op: z.literal('PRESENCE_ACTIVITY'),
    d: z.object({ idle: z.boolean() }),
  }),
  z.object({
    op: z.literal('VOICE_JOIN'),
    d: z.object({
      channelId: z.string().uuid(),
      muted: z.boolean().default(false),
      deafened: z.boolean().default(false),
    }),
  }),
  z.object({
    op: z.literal('VOICE_LEAVE'),
    d: z.object({}).default({}),
  }),
  z.object({
    op: z.literal('VOICE_STATE_SET'),
    d: z.object({
      muted: z.boolean().optional(),
      deafened: z.boolean().optional(),
      speaking: z.boolean().optional(),
      videoEnabled: z.boolean().optional(),
      screenSharing: z.boolean().optional(),
    }),
  }),
  z.object({
    op: z.literal('VOICE_SIGNAL'),
    d: z.object({
      targetUserId: z.string().uuid(),
      signalType: z.enum(['offer', 'answer', 'ice-candidate', 'watch-prefs']),
      payload: z.record(z.string(), z.unknown()),
    }),
  }),
  z.object({
    op: z.literal('VOICE_MUSIC_COMMAND'),
    d: z.object({
      channelId: z.string().uuid(),
      action: z.enum([
        'play',
        'pause',
        'resume',
        'stop',
        'skip',
        'previous',
        'seek',
        'queue_add',
        'queue_remove',
        'queue_clear',
        'queue_play',
        'queue_reorder',
        'track_end',
        'playlist_play',
        'playlist_add',
        'shuffle',
        'sync_duration',
      ]),
      trackId: z.string().optional(),
      index: z.number().int().min(0).optional(),
      fromIndex: z.number().int().min(0).optional(),
      toIndex: z.number().int().min(0).optional(),
      positionSec: z.number().min(0).optional(),
      durationSec: z.number().min(1).optional(),
      playlistId: z.string().optional(),
      customPlaylistId: z.string().optional(),
      playlistTitle: z.string().optional(),
      shuffle: z.boolean().optional(),
      tracks: z
        .array(
          z.object({
            id: z.string(),
            title: z.string(),
            artist: z.string(),
            album: z.string().optional(),
            filename: z.string(),
            durationSec: z.number(),
            sizeBytes: z.number(),
            mimeType: z.string(),
            sourceType: z.enum(['local', 'youtube', 'stream']).optional(),
            sourceUrl: z.string().optional(),
            thumbnailUrl: z.string().optional(),
          }),
        )
        .optional(),
      track: z
        .object({
          id: z.string(),
          title: z.string(),
          artist: z.string(),
          album: z.string().optional(),
          filename: z.string(),
          durationSec: z.number(),
          sizeBytes: z.number(),
          mimeType: z.string(),
          sourceType: z.enum(['local', 'youtube', 'stream']).optional(),
          sourceUrl: z.string().optional(),
          thumbnailUrl: z.string().optional(),
        })
        .optional(),
      url: z.string().optional(),
    }),
  }),
  z.object({
    op: z.literal('VOICE_WHITEBOARD_ACTION'),
    d: z.object({
      channelId: z.string().uuid(),
      action: whiteboardActionSchema,
    }),
  }),
  z.object({
    op: z.literal('VOICE_MODERATION'),
    d: z
      .object({
        channelId: z.string().uuid(),
        targetUserId: z.string().uuid(),
        action: z.enum(['server_mute', 'server_unmute', 'disconnect', 'move']),
        targetChannelId: z.string().uuid().optional(),
      })
      .refine((data) => data.action !== 'move' || Boolean(data.targetChannelId), {
        message: 'targetChannelId is required when action is move',
        path: ['targetChannelId'],
      }),
  }),
  z.object({
    op: z.literal('VOICE_SOUNDBOARD_PLAY'),
    d: z.object({
      channelId: z.string().uuid(),
      soundId: z.string().min(1).max(128),
    }),
  }),
]);

export type ClientFrame = z.infer<typeof clientFrameSchema>;
export type ClientOp = ClientFrame['op'];

/* ------------------------------------------------------------------ */
/* Server → Client                                                     */
/* ------------------------------------------------------------------ */

export interface ServerPayloads {
  HELLO: { heartbeatInterval: number; version: number; serverTime?: number };
  READY: GuildSnapshot & { sessionId: string };
  HEARTBEAT_ACK: { seq: number | null; serverTime: number };
  MESSAGE_CREATE: { message: MessageDTO; nonce?: string };
  MESSAGE_UPDATE: { message: MessageDTO };
  MESSAGE_DELETE: { channelId: string; messageId: string };
  MESSAGE_BULK_DELETE: { channelId: string; messageIds: string[] };
  TYPING_START: { channelId: string; userId: string; at: number };
  PRESENCE_UPDATE: { userId: string; status: PresenceStatus };
  CHANNEL_CREATE: { channel: ChannelDTO };
  CHANNEL_UPDATE: { channel: ChannelDTO };
  CHANNEL_DELETE: { channelId: string };
  CHANNEL_NOTIFICATION_UPDATE: { setting: ChannelNotificationSetting };
  USER_CHANNEL_PREFERENCES_UPDATE: { preferences: UserChannelPreferenceDTO[] };
  USER_CATEGORY_PREFERENCES_UPDATE: { preferences: UserCategoryPreferenceDTO[] };
  NOTIFICATION_SOUNDS_UPDATE: {
    sounds: UserNotificationSoundDTO[];
    preferences: NotificationSoundPreferences;
  };
  GUILD_UPDATE: { guild: GuildDTO };
  GUILD_RESET: { reason?: string };
  MAINTENANCE_LOCK: { reason?: string; startedAt: number };
  MAINTENANCE_UNLOCK: { reason?: string; reloadRequired: boolean };
  CANVAS_UPDATE: { channelId: string; canvas: CanvasStateDTO };
  CALENDAR_UPDATE: {
    channelId: string;
    eventId?: string;
    action: 'created' | 'updated' | 'deleted' | 'rsvp';
  };
  CALENDAR_REMINDER: CalendarReminderPayload;
  VOICE_STATE_UPDATE: { states: VoiceParticipantState[] };
  VOICE_FORCE_DISCONNECT: { channelId: string; reason: string };
  VOICE_FORCE_MOVE: {
    fromChannelId: string;
    toChannelId: string;
    movedByUserId: string;
    reason: string;
  };
  VOICE_MUSIC_UPDATE: { channelId: string; state: VoiceMusicStateDTO };
  VOICE_WHITEBOARD_UPDATE: { channelId: string; state: VoiceWhiteboardStateDTO };
  VOICE_SOUNDBOARD_TRIGGER: {
    channelId: string;
    userId: string;
    soundId: string;
    name: string;
    url: string;
    durationSec: number;
    triggeredAt: number;
  };
  SOUNDBOARD_SOUND_CREATE: { sound: SoundboardSoundDTO };
  SOUNDBOARD_SOUND_DELETE: { soundId: string };
  EMOJI_CREATE: { emoji: CustomEmojiDTO };
  EMOJI_UPDATE: { emoji: CustomEmojiDTO };
  EMOJI_DELETE: { emojiId: string };
  VOICE_ENTRY_SOUND_PLAY: {
    channelId: string;
    userId: string;
    soundId: string;
    url: string;
    durationSec: number;
    triggeredAt: number;
  };
  USER_ENTRY_SOUND_UPDATE: {
    userId: string;
    hasEntrySound: boolean;
    entrySound: UserEntrySoundDTO | null;
  };
  VOICE_SIGNAL_RELAY: {
    fromUserId: string;
    channelId: string;
    signalType: 'offer' | 'answer' | 'ice-candidate' | 'watch-prefs';
    payload: Record<string, unknown>;
  };
  ROLE_UPSERT: { role: RoleDTO };
  ROLE_DELETE: { roleId: string };
  ROLES_REORDER: { roles: RoleDTO[] };
  CATEGORY_UPSERT: { category: CategoryDTO };
  CATEGORIES_REORDER: { categories: CategoryDTO[] };
  CATEGORY_DELETE: { categoryId: string; fallbackCategoryId?: string | null };
  MEMBER_JOIN: { member: MemberDTO };
  MEMBER_UPDATE: { member: MemberDTO };
  MEMBER_REMOVE: { userId: string };
  BOTS_UPDATE: { bots: BotSummaryDTO[] };
  AI_STREAM_START: {
    messageId: string;
    channelId: string;
    botUserId: string;
    provider: string;
    modelName: string;
  };
  AI_STREAM_CHUNK: {
    messageId: string;
    channelId: string;
    delta: string;
    content: string;
  };
  AI_STREAM_END: {
    messageId: string;
    channelId: string;
    message: MessageDTO;
  };
  ERROR: { code: string; message: string; nonce?: string; op?: string; channelId?: string };
}

export type ServerOp = keyof ServerPayloads;

export type ServerFrame = {
  [K in ServerOp]: { op: K; d: ServerPayloads[K]; s?: number };
}[ServerOp];
