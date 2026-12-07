import Fastify, { type FastifyError } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import { PrismaClient } from '@prisma/client';
import { Redis } from 'ioredis';
import { getTrustedTunnelUrl, isOriginAllowed, type AppConfig } from './config';
import type { AppContext } from './context';
import { deriveKey } from './auth/crypto';
import { SessionService } from './auth/session';
import { MemoryBus, RedisBus, type EventBus } from './realtime/bus';
import { MemoryPresence, RedisPresence, type PresenceStore } from './realtime/presence';
import { VoiceRoomManager } from './realtime/voice';
import { VoiceMusicManager } from './realtime/music';
import { VoiceWhiteboardManager } from './realtime/whiteboard';
import { VoiceSoundboardManager } from './realtime/soundboard';
import { MusicLibraryService } from './services/music-library';
import { GuildService } from './services/guild';
import { HttpError } from './http/auth';
import { authRoutes } from './http/routes/auth';
import { guildRoutes } from './http/routes/guild';
import { roleRoutes } from './http/routes/roles';
import { dmRoutes } from './http/routes/dms';
import { extensionRoutes } from './http/routes/extensions';
import { botRoutes } from './http/routes/bots';
import { webhookRoutes } from './http/routes/webhooks';
import { uploadRoutes } from './http/routes/uploads';
import { canvasRoutes } from './http/routes/canvas';
import { calendarRoutes } from './http/routes/calendar';
import { settingsRoutes } from './http/routes/settings';
import { musicRoutes } from './http/routes/music';
import { soundboardRoutes } from './http/routes/soundboard';
import { emojiRoutes } from './http/routes/emojis';
import { entrySoundRoutes } from './http/routes/entry-sounds';
import { notificationRoutes } from './http/routes/notifications';
import { backupRoutes } from './http/routes/backup';
import { gifRoutes } from './http/routes/gifs';
import { BackupService } from './services/backup/backup-service';
import { PushNotificationService } from './services/push-notification';
import { SemanticMemoryService } from './services/semantic-memory';
import { KlipyService } from './services/klipy';
import { CalendarReminderService } from './services/calendar-reminders';
import { Gateway } from './gateway/gateway';

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export async function buildApp(config: AppConfig, opts: { prisma?: PrismaClient } = {}) {
  const app = Fastify({
    logger:
      config.logLevel === 'silent'
        ? false
        : {
            level: config.logLevel,
            redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
          },
    trustProxy: config.trustProxy,
    bodyLimit: 256 * 1024,
  });

  /* ------------------------- Infrastructure ------------------------- */

  const prisma = opts.prisma ?? new PrismaClient({ datasourceUrl: config.databaseUrl });

  let redis: Redis | undefined;
  let redisSub: Redis | undefined;
  let bus: EventBus;
  let presence: PresenceStore;

  if (config.redisUrl) {
    redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 3 });
    redisSub = redis.duplicate();
    bus = new RedisBus(redis, redisSub);
    presence = new RedisPresence(redis);
  } else {
    bus = new MemoryBus();
    presence = new MemoryPresence();
  }
  await presence.reset();
  const voice = new VoiceRoomManager();
  const music = new VoiceMusicManager();
  const whiteboard = new VoiceWhiteboardManager();
  const soundboard = new VoiceSoundboardManager();
  const musicLib = new MusicLibraryService(config.musicDir);
  await musicLib.init();

  const guild = new GuildService(prisma, config, presence, voice, music, whiteboard, soundboard);
  // Ensure the guild exists before push service init so VAPID keys are persisted to it
  await guild.ensureGuild();

  const backup = new BackupService(prisma, config, bus, guild, presence, voice, music, whiteboard);
  await backup.init();

  const pushNotifications = new PushNotificationService(
    prisma,
    app.log,
    config.vapidSubject,
    config.vapidPublicKey,
    config.vapidPrivateKey,
    redis,
  );
  await pushNotifications.init();

  const semanticMemory = new SemanticMemoryService(prisma, config, guild, app.log);
  await semanticMemory.init();

  const klipy = new KlipyService(config, deriveKey(config.secret, 'guild-integrations'));
  const calendarReminders = new CalendarReminderService(
    prisma,
    bus,
    guild,
    pushNotifications,
    app.log,
  );
  calendarReminders.start();

  const ctx: AppContext = {
    config,
    prisma,
    keys: {
      invite: deriveKey(config.secret, 'invite-signing'),
      totp: deriveKey(config.secret, 'totp-encryption'),
      botVault: deriveKey(config.secret, 'bot-api-keys'),
    },
    bus,
    presence,
    voice,
    music,
    whiteboard,
    soundboard,
    musicLib,
    guild,
    backup,
    sessions: new SessionService(prisma, config.sessionTtlMs),
    pushNotifications,
    semanticMemory,
    klipy,
    calendarReminders,
  };

  /* ---------------------------- Plugins ----------------------------- */

  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-site' },
    hsts: config.forceHttps ? { maxAge: 31_536_000, includeSubDomains: true } : false,
  });
  await app.register(rateLimit, {
    global: true,
    max: 600,
    timeWindow: '1 minute',
    ...(redis ? { redis, nameSpace: 'guildly:ratelimit:' } : {}),
  });
  await app.register(websocket, { options: { maxPayload: 128 * 1024 } });

  app.decorateRequest('auth', null);

  // CSRF defence-in-depth & optional HTTPS enforcement.
  app.addHook('onRequest', async (req, reply) => {
    if (config.forceHttps) {
      const forwardedProto = req.headers['x-forwarded-proto'];
      const proto = (Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto)
        ?.split(',')[0]
        ?.trim()
        .toLowerCase() ?? req.protocol;
      if (proto === 'http') {
        const host = req.headers.host;
        if ((req.method === 'GET' || req.method === 'HEAD') && host) {
          return reply.redirect(`https://${host}${req.url}`, 308);
        }
        return reply.code(403).send({ error: 'HTTPS is required on this instance.' });
      }
    }

    // If disaster recovery restore is active, reject other incoming requests
    if (ctx.backup?.isLocked && !req.url.startsWith('/api/admin/backups')) {
      return reply.code(503).send({ error: 'System restore in progress. Please wait a moment.' });
    }

    if (!UNSAFE_METHODS.has(req.method)) return;
    if (req.headers.authorization?.startsWith('Bearer ')) return;
    if (req.url.startsWith('/api/webhooks/incoming/')) return;
    const origin = req.headers.origin;
    const tunnelOrigin = getTrustedTunnelUrl(req.headers, config.proxyToken);
    const allowedOrigins = tunnelOrigin
      ? [...config.allowedOrigins, tunnelOrigin]
      : config.allowedOrigins;
    if (!isOriginAllowed(origin, allowedOrigins, { allowPrivateLan: config.allowLanOrigins })) {
      return reply.code(403).send({ error: 'Forbidden origin' });
    }
  });

  app.setErrorHandler((err: FastifyError | HttpError, req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send({ error: err.message, ...err.extra });
    }
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error({ err }, 'request failed');
    return reply.code(status).send({ error: status >= 500 ? 'Internal server error' : err.message });
  });

  /* ----------------------------- Routes ----------------------------- */

  await authRoutes(app, ctx);
  await guildRoutes(app, ctx);
  await roleRoutes(app, ctx);
  await dmRoutes(app, ctx);
  await extensionRoutes(app, ctx);
  await botRoutes(app, ctx);
  await webhookRoutes(app, ctx);
  await uploadRoutes(app, ctx);
  await canvasRoutes(app, ctx);
  await calendarRoutes(app, ctx);
  await settingsRoutes(app, ctx);
  await backupRoutes(app, ctx);
  await musicRoutes(app, ctx);
  await soundboardRoutes(app, ctx);
  await emojiRoutes(app, ctx);
  await entrySoundRoutes(app, ctx);
  await notificationRoutes(app, ctx);
  await gifRoutes(app, ctx);

  const gateway = new Gateway(app, ctx);
  gateway.register();

  app.addHook('onClose', async () => {
    calendarReminders.stop();
    await gateway.close();
    await bus.close();
    await Promise.allSettled([redis?.quit(), redisSub?.quit()]);
    if (!opts.prisma) await prisma.$disconnect();
  });

  return { app, ctx, gateway };
}
