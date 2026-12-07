import { timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import {
  CAMERA_RESOLUTIONS,
  DEFAULT_GUILD_LIMITS,
  GUILD_LIMITS_BOUNDS,
  SCREEN_SHARE_RESOLUTIONS,
  resolveGuildLimits,
  type GuildLimitsDTO,
} from '@guildly/shared';

const emptyToUndefined = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((val) => (val === '' || val === null ? undefined : val), schema.optional());

const booleanish = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const DEV_SECRET = 'guildly-dev-secret-do-not-use-in-production-0000';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(0).max(65535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DATABASE_URL: z.string().url(),
  /** Optional. When unset, an in-process bus/presence store is used (single node). */
  REDIS_URL: z.string().url().optional().or(z.literal('').transform(() => undefined)),

  /** Master secret (≥32 chars). Sub-keys for invites/TOTP encryption are derived via HKDF. */
  GUILDLY_SECRET: z.string().min(32).optional().or(z.literal('').transform(() => undefined)),

  /** Comma-separated browser origins/hosts/wildcards allowed to call the API / open the gateway. */
  ALLOWED_ORIGINS: z
    .string()
    .default('http://localhost:3000,localhost:3000'),
  /** Allow RFC1918 LAN/private host origins without explicit ALLOWED_ORIGINS entries (off by default in production). */
  ALLOW_LAN_ORIGINS: booleanish.optional(),
  /** Public base URL of the web client (used to build invite links). */
  PUBLIC_URL: z.string().default('http://localhost:3000'),
  /** Optional loopback token allowing the local launcher proxy to advertise active tunnel URLs. */
  GUILDLY_PROXY_TOKEN: z.string().min(16).optional(),

  REGISTRATION: z.enum(['invite', 'open']).default('invite'),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  COOKIE_SECURE: booleanish.optional(),
  /** Opt-in: enforce HTTPS redirects and Strict-Transport-Security (HSTS). Keep false for localhost/LAN. */
  FORCE_HTTPS: booleanish.default('false'),
  TRUST_PROXY: booleanish.default('true'),
  GUILD_NAME: z.string().min(1).max(64).default('Guildly'),
  UPLOAD_DIR: z.string().optional(),
  BACKUP_DIR: z.string().optional(),
  MUSIC_DIR: z.string().optional(),
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().default('mailto:admin@guildly.local'),
  EMBEDDING_API_ENDPOINT: z.string().trim().optional().transform((v) => v || 'http://127.0.0.1:11434'),
  EMBEDDING_MODEL: z.string().trim().optional().transform((v) => v || 'nomic-embed-text'),
  /** Optional KLIPY developer API key for GIF search and klipy.com link unfurling. */
  KLIPY_API_KEY: emptyToUndefined(z.string().trim().max(256)),

  /** Configurable media, upload, and quality default limits (overridable in Guild Settings). */
  MAX_ATTACHMENT_MB: emptyToUndefined(
    z.coerce.number().int().min(GUILD_LIMITS_BOUNDS.maxAttachmentMb.min).max(GUILD_LIMITS_BOUNDS.maxAttachmentMb.max),
  ),
  MAX_ATTACHMENTS_PER_MESSAGE: emptyToUndefined(
    z.coerce.number().int().min(GUILD_LIMITS_BOUNDS.maxAttachmentsPerMessage.min).max(GUILD_LIMITS_BOUNDS.maxAttachmentsPerMessage.max),
  ),
  MAX_AVATAR_MB: emptyToUndefined(
    z.coerce.number().int().min(GUILD_LIMITS_BOUNDS.maxAvatarMb.min).max(GUILD_LIMITS_BOUNDS.maxAvatarMb.max),
  ),
  MAX_BANNER_MB: emptyToUndefined(
    z.coerce.number().int().min(GUILD_LIMITS_BOUNDS.maxBannerMb.min).max(GUILD_LIMITS_BOUNDS.maxBannerMb.max),
  ),
  MAX_SOUNDBOARD_KB: emptyToUndefined(
    z.coerce.number().int().min(GUILD_LIMITS_BOUNDS.maxSoundboardKb.min).max(GUILD_LIMITS_BOUNDS.maxSoundboardKb.max),
  ),
  MAX_SOUNDBOARD_DURATION_SEC: emptyToUndefined(
    z.coerce.number().min(GUILD_LIMITS_BOUNDS.maxSoundboardDurationSec.min).max(GUILD_LIMITS_BOUNDS.maxSoundboardDurationSec.max),
  ),
  MAX_ENTRY_SOUND_KB: emptyToUndefined(
    z.coerce.number().int().min(GUILD_LIMITS_BOUNDS.maxEntrySoundKb.min).max(GUILD_LIMITS_BOUNDS.maxEntrySoundKb.max),
  ),
  MAX_ENTRY_SOUND_DURATION_SEC: emptyToUndefined(
    z.coerce.number().min(GUILD_LIMITS_BOUNDS.maxEntrySoundDurationSec.min).max(GUILD_LIMITS_BOUNDS.maxEntrySoundDurationSec.max),
  ),
  MAX_NOTIFICATION_SOUND_KB: emptyToUndefined(
    z.coerce.number().int().min(GUILD_LIMITS_BOUNDS.maxNotificationSoundKb.min).max(GUILD_LIMITS_BOUNDS.maxNotificationSoundKb.max),
  ),
  MAX_NOTIFICATION_SOUND_DURATION_SEC: emptyToUndefined(
    z.coerce.number().min(GUILD_LIMITS_BOUNDS.maxNotificationSoundDurationSec.min).max(GUILD_LIMITS_BOUNDS.maxNotificationSoundDurationSec.max),
  ),
  MAX_NOTIFICATION_SOUNDS_PER_USER: emptyToUndefined(
    z.coerce.number().int().min(GUILD_LIMITS_BOUNDS.maxNotificationSoundsPerUser.min).max(GUILD_LIMITS_BOUNDS.maxNotificationSoundsPerUser.max),
  ),
  MAX_MESSAGE_LENGTH: emptyToUndefined(
    z.coerce.number().int().min(GUILD_LIMITS_BOUNDS.maxMessageLength.min).max(GUILD_LIMITS_BOUNDS.maxMessageLength.max),
  ),
  MAX_BACKUP_UPLOAD_MB: emptyToUndefined(
    z.coerce.number().int().min(GUILD_LIMITS_BOUNDS.maxBackupUploadMb.min).max(GUILD_LIMITS_BOUNDS.maxBackupUploadMb.max),
  ),
  MAX_SCREEN_SHARE_RESOLUTION: emptyToUndefined(z.enum(SCREEN_SHARE_RESOLUTIONS)),
  MAX_SCREEN_SHARE_FPS: emptyToUndefined(
    z.coerce.number().refine((v): v is 15 | 30 | 60 => v === 15 || v === 30 || v === 60),
  ),
  MAX_CAMERA_RESOLUTION: emptyToUndefined(z.enum(CAMERA_RESOLUTIONS)),
  MAX_CAMERA_FPS: emptyToUndefined(
    z.coerce.number().refine((v): v is 24 | 30 | 60 => v === 24 || v === 30 || v === 60),
  ),
  MAX_CONCURRENT_STREAMS_PER_ROOM: emptyToUndefined(
    z.coerce
      .number()
      .int()
      .min(GUILD_LIMITS_BOUNDS.maxConcurrentStreamsPerRoom.min)
      .max(GUILD_LIMITS_BOUNDS.maxConcurrentStreamsPerRoom.max),
  ),
});

export type Env = z.infer<typeof envSchema>;

export interface AppConfig {
  env: Env['NODE_ENV'];
  isProduction: boolean;
  host: string;
  port: number;
  logLevel: Env['LOG_LEVEL'];
  databaseUrl: string;
  redisUrl?: string;
  secret: string;
  allowedOrigins: string[];
  allowLanOrigins: boolean;
  publicUrl: string;
  proxyToken?: string;
  registration: Env['REGISTRATION'];
  sessionTtlMs: number;
  cookieSecure?: boolean;
  forceHttps: boolean;
  trustProxy: boolean;
  guildName: string;
  uploadDir: string;
  backupDir: string;
  musicDir: string;
  vapidPublicKey?: string;
  vapidPrivateKey?: string;
  vapidSubject: string;
  embeddingApiEndpoint: string;
  embeddingModel: string;
  klipyApiKey?: string;
  defaultLimits: GuildLimitsDTO;
}

function isPrivateLan(hostname: string): boolean {
  if (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.lan')
  ) {
    return true;
  }
  // 10.0.0.0 – 10.255.255.255
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  // 192.168.0.0 – 192.168.255.255
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  // 172.16.0.0 – 172.31.255.255
  const m172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(hostname);
  if (m172) {
    const sec = Number(m172[1]);
    if (sec >= 16 && sec <= 31) return true;
  }
  return false;
}

/**
 * Checks whether an HTTP/WebSocket `Origin` header matches any configured pattern:
 * - Full origin: `http://localhost:3000`, `https://guild.example.com`
 * - Bare host[:port]: `localhost:3000`, `192.168.1.50:3000`
 * - Wildcard subdomain: `*.example.com`
 * - Local / Private LAN homelab addresses when explicitly enabled (`allowPrivateLan`)
 */
export function isOriginAllowed(
  origin: string | undefined,
  allowedPatterns: readonly string[],
  options?: { allowPrivateLan?: boolean },
): boolean {
  if (!origin) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  const normalizedOrigin = `${parsed.protocol}//${parsed.host}`.toLowerCase();
  const originHost = parsed.host.toLowerCase();
  const originHostname = parsed.hostname.toLowerCase();

  if (options?.allowPrivateLan && isPrivateLan(originHostname)) {
    return true;
  }

  for (const raw of allowedPatterns) {
    const pat = raw.trim().toLowerCase().replace(/\/$/, '');
    if (!pat) continue;
    if (pat === '*') return true;
    if (pat === normalizedOrigin || pat === originHost || pat === originHostname) {
      return true;
    }
    if (pat.startsWith('*.') || pat.startsWith('http://*.') || pat.startsWith('https://*.')) {
      const suffix = pat.replace(/^https?:\/\/\*\./, '').replace(/^\*\./, '');
      if (
        originHost === suffix ||
        originHost.endsWith(`.${suffix}`) ||
        originHostname === suffix ||
        originHostname.endsWith(`.${suffix}`)
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Returns a normalized public tunnel origin (`https://...`) supplied by the
 * local unified front-door proxy ONLY when `x-guildly-proxy-token` matches
 * `proxyToken` in constant time.
 */
export function getTrustedTunnelUrl(
  headers: Record<string, string | string[] | undefined>,
  proxyToken: string | undefined,
): string | undefined {
  if (!proxyToken) return undefined;
  const rawToken = headers['x-guildly-proxy-token'];
  const token = Array.isArray(rawToken) ? rawToken[0] : rawToken;
  if (!token) return undefined;

  const a = Buffer.from(token);
  const b = Buffer.from(proxyToken);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return undefined;

  const rawUrl = headers['x-guildly-tunnel-url'];
  const tunnelUrl = Array.isArray(rawUrl) ? rawUrl[0] : rawUrl;
  if (!tunnelUrl) return undefined;

  try {
    const parsed = new URL(tunnelUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return undefined;
  }
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid Guildly configuration:\n${issues}`);
  }
  const env = parsed.data;
  const isProduction = env.NODE_ENV === 'production';

  if (isProduction && !env.GUILDLY_SECRET) {
    throw new Error(
      'GUILDLY_SECRET (minimum 32 random characters) must be configured when NODE_ENV=production.',
    );
  }

  const allowedOrigins = env.ALLOWED_ORIGINS.split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);
  if (
    env.GUILDLY_PROXY_TOKEN &&
    source.ALLOWED_ORIGINS === undefined &&
    !allowedOrigins.includes('*.trycloudflare.com')
  ) {
    allowedOrigins.push('*.trycloudflare.com');
  }

  return {
    env: env.NODE_ENV,
    isProduction,
    host: env.HOST,
    port: env.PORT,
    logLevel: env.LOG_LEVEL,
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
    secret: env.GUILDLY_SECRET ?? DEV_SECRET,
    allowedOrigins,
    allowLanOrigins: env.ALLOW_LAN_ORIGINS ?? !isProduction,
    publicUrl: env.PUBLIC_URL.replace(/\/$/, ''),
    proxyToken: env.GUILDLY_PROXY_TOKEN,
    registration: env.REGISTRATION,
    sessionTtlMs: env.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000,
    cookieSecure: env.COOKIE_SECURE,
    forceHttps: env.FORCE_HTTPS,
    trustProxy: env.TRUST_PROXY,
    guildName: env.GUILD_NAME,
    uploadDir: env.UPLOAD_DIR
      ? path.resolve(env.UPLOAD_DIR)
      : path.resolve(process.cwd(), '.data/uploads'),
    backupDir: env.BACKUP_DIR
      ? path.resolve(env.BACKUP_DIR)
      : path.resolve(process.cwd(), '.data/backups'),
    musicDir: env.MUSIC_DIR
      ? path.resolve(env.MUSIC_DIR)
      : path.resolve(process.cwd(), '.data/music'),
    vapidPublicKey: env.VAPID_PUBLIC_KEY,
    vapidPrivateKey: env.VAPID_PRIVATE_KEY,
    vapidSubject: env.VAPID_SUBJECT,
    embeddingApiEndpoint: env.EMBEDDING_API_ENDPOINT.replace(/\/+$/, ''),
    embeddingModel: env.EMBEDDING_MODEL,
    klipyApiKey: env.KLIPY_API_KEY,
    defaultLimits: resolveGuildLimits(
      {
        maxAttachmentMb: env.MAX_ATTACHMENT_MB,
        maxAttachmentsPerMessage: env.MAX_ATTACHMENTS_PER_MESSAGE,
        maxAvatarMb: env.MAX_AVATAR_MB,
        maxBannerMb: env.MAX_BANNER_MB,
        maxSoundboardKb: env.MAX_SOUNDBOARD_KB,
        maxSoundboardDurationSec: env.MAX_SOUNDBOARD_DURATION_SEC,
        maxEntrySoundKb: env.MAX_ENTRY_SOUND_KB,
        maxEntrySoundDurationSec: env.MAX_ENTRY_SOUND_DURATION_SEC,
        maxNotificationSoundKb: env.MAX_NOTIFICATION_SOUND_KB,
        maxNotificationSoundDurationSec: env.MAX_NOTIFICATION_SOUND_DURATION_SEC,
        maxNotificationSoundsPerUser: env.MAX_NOTIFICATION_SOUNDS_PER_USER,
        maxMessageLength: env.MAX_MESSAGE_LENGTH,
        maxBackupUploadMb: env.MAX_BACKUP_UPLOAD_MB,
        maxScreenShareResolution: env.MAX_SCREEN_SHARE_RESOLUTION,
        maxScreenShareFps: env.MAX_SCREEN_SHARE_FPS,
        maxCameraResolution: env.MAX_CAMERA_RESOLUTION,
        maxCameraFps: env.MAX_CAMERA_FPS,
        maxConcurrentStreamsPerRoom: env.MAX_CONCURRENT_STREAMS_PER_ROOM,
      },
      DEFAULT_GUILD_LIMITS,
    ),
  };
}
