import { z } from 'zod';
import {
  displayNameSchema,
  httpUrlSchema,
  updateGuildLimitsSchema,
  usernameSchema,
} from './models';

/* ------------------------------------------------------------------ */
/* 1. Interactive Chat Widget Contracts                                */
/* ------------------------------------------------------------------ */

export interface WebhookCardField {
  label: string;
  value: string;
}

export interface WebhookCardWidgetPayload {
  id: string;
  type: 'webhook-card';
  source: string;
  title: string;
  status: 'info' | 'success' | 'warning' | 'error';
  body?: string;
  url?: string;
  fields: WebhookCardField[];
}

export type LinkPreviewMediaType =
  | 'gif'
  | 'video'
  | 'audio'
  | 'youtube'
  | 'spotify'
  | 'vimeo'
  | 'soundcloud'
  | 'tiktok'
  | 'twitch'
  | 'reddit';

export interface LinkPreviewMedia {
  type: LinkPreviewMediaType;
  streamUrl?: string;
  mp4Url?: string;
  posterUrl?: string;
  embedUrl?: string;
  thumbnail?: string;
  duration?: number;
  aspectRatio?: string;
  title?: string;
  artist?: string;
  width?: number;
  height?: number;
}

export interface KlipyGifDTO {
  id: string;
  slug: string;
  title: string;
  pageUrl: string;
  gifUrl: string;
  previewUrl: string;
  posterUrl?: string;
  mp4Url?: string;
  width?: number;
  height?: number;
}

export interface KlipyStatusDTO {
  configured: boolean;
  source: 'guild' | 'env' | 'none';
}

export const updateKlipyConfigSchema = z.object({
  apiKey: z.string().trim().max(256).nullable(),
});
export type UpdateKlipyConfigInput = z.infer<typeof updateKlipyConfigSchema>;

export interface LinkPreviewWidgetPayload {
  id: string;
  type: 'link-preview';
  url: string;
  domain: string;
  title: string;
  description?: string;
  siteName?: string;
  favicon?: string;
  image?: {
    url: string;
    width?: number;
    height?: number;
    alt?: string;
  };
  media?: LinkPreviewMedia;
  authorId?: string;
}

export interface AttachmentWidgetPayload {
  id: string;
  type: 'attachment';
  attachmentId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  url: string;
  isImage: boolean;
  isVideo?: boolean;
  isAudio?: boolean;
}

export type MessageWidget =
  | WebhookCardWidgetPayload
  | LinkPreviewWidgetPayload
  | AttachmentWidgetPayload;

export interface MessageMetadataEnvelope {
  widgets?: MessageWidget[];
  ai?: {
    botId?: string;
    provider?: string;
    modelName?: string;
    streaming?: boolean;
    toolsUsed?: string[];
  };
}

/** Safely extract typed interactive widgets from MessageDTO.metadata. */
export function extractMessageWidgets(metadata: unknown): MessageWidget[] {
  if (!metadata || typeof metadata !== 'object') return [];
  const env = metadata as MessageMetadataEnvelope;
  if (!Array.isArray(env.widgets)) return [];
  return env.widgets.filter(
    (w): w is MessageWidget => Boolean(w && typeof w === 'object' && 'type' in w && 'id' in w),
  );
}

export const widgetActionSchema = z.object({
  widgetId: z.string().min(1).max(64),
  action: z.string().min(1).max(64),
  payload: z.record(z.unknown()).default({}),
});
export type WidgetActionInput = z.infer<typeof widgetActionSchema>;

/* ------------------------------------------------------------------ */
/* 3. Hybrid Local + Cloud AI Bot Contracts                            */
/* ------------------------------------------------------------------ */

export const AI_PROVIDER_KINDS = [
  'builtin',
  'ollama',
  'openai-compatible',
  'anthropic',
  'gemini',
] as const;

export type AiProviderKind = (typeof AI_PROVIDER_KINDS)[number];

export interface AiToolParameterSchema {
  type: 'string' | 'number' | 'boolean';
  description: string;
  required?: boolean;
}

export interface AiToolDescriptor {
  name: string;
  label: string;
  description: string;
  parameters?: Record<string, AiToolParameterSchema>;
}

export const guildMemoryToolArgsSchema = z.object({
  search_query: z.string().trim().min(1).max(500),
  channel_filter: z.string().trim().max(120).optional(),
});
export type GuildMemoryToolArgs = z.infer<typeof guildMemoryToolArgsSchema>;

export const GUILD_MEMORY_TOOL_DESCRIPTOR: AiToolDescriptor = {
  name: 'guild_memory',
  label: 'Long-Term Semantic Memory',
  description:
    'Queries vectorized historical channel messages and project canvases using cosine similarity, filtered by user read permissions.',
  parameters: {
    search_query: {
      type: 'string',
      description: 'Semantic search query distilled from the user question.',
      required: true,
    },
    channel_filter: {
      type: 'string',
      description: 'Optional channel name (e.g. "bugs") or channel UUID to scope memory recall.',
      required: false,
    },
  },
};

export interface BotConfigDTO {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  bannerUrl: string | null;
  provider: AiProviderKind;
  modelName: string;
  /**
   * Local/LAN IP or cloud base URL.
   * Examples for Ollama on LAN: "http://192.168.1.50:11434" or "192.168.1.50:11434".
   */
  apiEndpoint: string | null;
  hasApiKey: boolean;
  systemPrompt: string;
  enabledTools: string[];
  memoryIndexingEnabled: boolean;
  indexedChannelIds: string[];
  isEnabled: boolean;
  isDefault: boolean;
  createdAt: string;
}

/**
 * Normalizes a user-supplied host/IP or URL for AI providers.
 * - Accepts bare LAN IPs or hostnames like `192.168.1.50` or `192.168.1.50:11434`
 * - Automatically adds `http://` when no scheme is present
 * - Defaults Ollama to port `:11434` when a bare IP/host without port is provided
 */
export function normalizeProviderEndpoint(
  provider: AiProviderKind,
  raw?: string | null,
): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    if (provider === 'ollama') return 'http://127.0.0.1:11434';
    return null;
  }

  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (
      provider === 'ollama' &&
      !parsed.port &&
      parsed.protocol === 'http:' &&
      (parsed.pathname === '/' || parsed.pathname === '')
    ) {
      parsed.port = '11434';
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return withScheme.replace(/\/+$/, '');
  }
}

export const createBotSchema = z.object({
  username: usernameSchema,
  displayName: displayNameSchema,
  avatarUrl: z.string().max(2048).nullable().optional(),
  bannerUrl: z.string().max(2048).nullable().optional(),
  provider: z.enum(AI_PROVIDER_KINDS).default('builtin'),
  modelName: z.string().trim().min(1).max(120).default('guildly-smart-v1'),
  apiEndpoint: z.string().trim().max(512).nullable().optional(),
  apiKey: z.string().trim().max(512).optional(),
  systemPrompt: z.string().trim().max(4000).optional(),
  enabledTools: z.array(z.string().min(1).max(64)).default(['channel_history', 'guild_overview', 'calendar_events', 'fetch_web_page']),
  memoryIndexingEnabled: z.boolean().default(false),
  indexedChannelIds: z.array(z.string().uuid()).default([]),
  isDefault: z.boolean().default(false),
});
export type CreateBotInput = z.infer<typeof createBotSchema>;

export const updateBotSchema = z.object({
  displayName: displayNameSchema.optional(),
  avatarUrl: z.string().max(2048).nullable().optional(),
  bannerUrl: z.string().max(2048).nullable().optional(),
  provider: z.enum(AI_PROVIDER_KINDS).optional(),
  modelName: z.string().trim().min(1).max(120).optional(),
  apiEndpoint: z.string().trim().max(512).nullable().optional(),
  /** Pass a non-empty string to set/rotate, or null to clear. */
  apiKey: z.string().trim().max(512).nullable().optional(),
  systemPrompt: z.string().trim().max(4000).optional(),
  enabledTools: z.array(z.string().min(1).max(64)).optional(),
  memoryIndexingEnabled: z.boolean().optional(),
  indexedChannelIds: z.array(z.string().uuid()).optional(),
  isEnabled: z.boolean().optional(),
  isDefault: z.boolean().optional(),
});
export type UpdateBotInput = z.infer<typeof updateBotSchema>;

export const probeProviderSchema = z.object({
  provider: z.enum(AI_PROVIDER_KINDS),
  apiEndpoint: z.string().trim().max(512).nullable().optional(),
  apiKey: z.string().trim().max(512).optional(),
});
export type ProbeProviderInput = z.infer<typeof probeProviderSchema>;

/* ------------------------------------------------------------------ */
/* 4. Incoming Webhooks Contracts                                      */
/* ------------------------------------------------------------------ */

export interface WebhookDTO {
  id: string;
  channelId: string;
  channelName: string;
  name: string;
  tokenPrefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export const createWebhookSchema = z.object({
  name: z.string().trim().min(1).max(64),
  channelId: z.string().uuid(),
});
export type CreateWebhookInput = z.infer<typeof createWebhookSchema>;

export const incomingWebhookPayloadSchema = z.object({
  content: z.string().trim().max(4000).optional(),
  source: z.string().trim().max(64).default('External Webhook'),
  title: z.string().trim().min(1).max(160).default('Webhook Notification'),
  status: z.enum(['info', 'success', 'warning', 'error']).default('info'),
  body: z.string().trim().max(2000).optional(),
  url: httpUrlSchema(512).optional(),
  fields: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(64),
        value: z.string().trim().min(1).max(256),
      }),
    )
    .max(10)
    .default([]),
});
export type IncomingWebhookPayload = z.infer<typeof incomingWebhookPayloadSchema>;

/* ------------------------------------------------------------------ */
/* 5. Sovereign File Vault Contracts                                   */
/* ------------------------------------------------------------------ */

export const ALLOWED_UPLOAD_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/wave',
  'audio/x-wav',
  'audio/ogg',
  'audio/flac',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
  'application/pdf',
  'text/plain',
  'text/markdown',
  'application/json',
  'application/zip',
] as const;

export type AllowedUploadMimeType = (typeof ALLOWED_UPLOAD_MIME_TYPES)[number];

export const MAX_ATTACHMENT_MB = 25;
export const MAX_ATTACHMENT_BYTES = MAX_ATTACHMENT_MB * 1024 * 1024; // 25 MB default
export const MAX_ATTACHMENT_BYTES_CEILING = 500 * 1024 * 1024; // 500 MB ceiling

export const uploadAttachmentSchema = z.object({
  filename: z.string().trim().min(1).max(180),
  mimeType: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/, 'Invalid MIME type')
    .max(128)
    .default('application/octet-stream'),
  /** Base64-encoded file payload (sized for up to 500 MB binary). */
  dataBase64: z.string().min(1).max(690 * 1024 * 1024),
});
export type UploadAttachmentInput = z.infer<typeof uploadAttachmentSchema>;

/* ------------------------------------------------------------------ */
/* 6. Interactive Web Canvas Contracts                                 */
/* ------------------------------------------------------------------ */

export type CanvasColumnId = 'todo' | 'in_progress' | 'done';

export interface CanvasTaskCard {
  id: string;
  title: string;
  column: CanvasColumnId;
  priority: 'low' | 'medium' | 'high';
  authorName: string;
  createdAt: string;
}

export interface CanvasBookmark {
  id: string;
  title: string;
  url: string;
  category: string;
  addedBy: string;
}

export interface CanvasStateDTO {
  channelId: string;
  notes: string;
  tasks: CanvasTaskCard[];
  bookmarks: CanvasBookmark[];
  updatedAt: string;
}

export const canvasActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('add_task'),
    title: z.string().trim().min(1).max(200),
    column: z.enum(['todo', 'in_progress', 'done']).default('todo'),
    priority: z.enum(['low', 'medium', 'high']).default('medium'),
  }),
  z.object({
    action: z.literal('move_task'),
    taskId: z.string().min(1).max(64),
    column: z.enum(['todo', 'in_progress', 'done']),
  }),
  z.object({
    action: z.literal('delete_task'),
    taskId: z.string().min(1).max(64),
  }),
  z.object({
    action: z.literal('add_bookmark'),
    title: z.string().trim().min(1).max(120),
    url: httpUrlSchema(512),
    category: z.string().trim().min(1).max(40).default('General'),
  }),
  z.object({
    action: z.literal('delete_bookmark'),
    bookmarkId: z.string().min(1).max(64),
  }),
  z.object({
    action: z.literal('update_notes'),
    notes: z.string().max(8000),
  }),
]);
export type CanvasActionInput = z.infer<typeof canvasActionSchema>;

/* ------------------------------------------------------------------ */
/* 7. Guild Settings, Member Profile & Security Audit Log Contracts    */
/* ------------------------------------------------------------------ */

export const updateGuildSchema = z.object({
  name: z.string().trim().min(1).max(64).optional(),
  description: z.string().trim().max(280).nullable().optional(),
  iconUrl: z.string().max(2048).nullable().optional(),
  limits: updateGuildLimitsSchema.optional(),
});
export type UpdateGuildInput = z.infer<typeof updateGuildSchema>;

export const updateProfileSchema = z.object({
  displayName: displayNameSchema.optional(),
  nickname: z.string().trim().max(48).nullable().optional(),
  bio: z.string().trim().max(500).nullable().optional(),
  avatarUrl: z.string().max(2048).nullable().optional(),
  bannerUrl: z.string().max(2048).nullable().optional(),
});
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

export const ALLOWED_IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;

export const MAX_AVATAR_MB = 8;
export const MAX_BANNER_MB = 15;
export const MAX_AVATAR_BYTES = MAX_AVATAR_MB * 1024 * 1024;
export const MAX_BANNER_BYTES = MAX_BANNER_MB * 1024 * 1024;

export const uploadImageAssetSchema = z.object({
  filename: z.string().trim().min(1).max(180),
  mimeType: z.enum(ALLOWED_IMAGE_MIME_TYPES),
  dataBase64: z.string().min(1).max(70 * 1024 * 1024),
});
export type UploadImageAssetInput = z.infer<typeof uploadImageAssetSchema>;

export interface AuditLogDTO {
  id: string;
  action: string;
  target: string;
  details: Record<string, unknown>;
  ipAddress: string | null;
  actor: {
    id: string;
    username: string;
    displayName: string;
  };
  createdAt: string;
}
