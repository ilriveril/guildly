import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  canViewChannel,
  muteGuildSchema,
  parseCustomSoundId,
  renameNotificationSoundSchema,
  subscribePushSchema,
  updateChannelNotificationSchema,
  updateNotificationSoundPreferencesSchema,
  uploadNotificationSoundSchema,
  type AllowedNotificationSoundMimeType,
  type ChannelNotificationSetting,
} from '@guildly/shared';
import type { AppContext } from '../../context';
import { HttpError, contentDisposition, makeAuthGuards, parse } from '../auth';
import { toChannelNotificationSettingDTO, toMemberDTO } from '../../services/serializers';
import { validateHostSafety } from '../../services/unfurler/ssrf-guard';
import { getAudioFileDuration } from '../../services/audio-duration';
import {
  NOTIFICATION_SOUND_EXT_BY_MIME,
  getNotificationSoundsDir,
  getUserNotificationSoundState,
  toNotificationSoundLimitsDTO,
  toUserNotificationSoundDTO,
  validateAudioMagicBytes,
} from '../../services/notification-sounds';

export async function notificationRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requireAuth } = makeAuthGuards(ctx);

  /** Returns the sovereign public VAPID key for browser PushManager subscription. */
  app.get('/api/notifications/vapid-key', async () => {
    return { publicKey: await ctx.pushNotifications.getPublicKey() };
  });

  /** Saves a browser Web Push subscription for the authenticated user. */
  app.post('/api/notifications/subscribe', { preHandler: requireAuth }, async (req) => {
    const userId = req.auth!.user.id;
    const body = parse(subscribePushSchema, req.body);

    let endpointHostname: string;
    try {
      endpointHostname = new URL(body.endpoint).hostname;
    } catch {
      throw new HttpError(400, 'Invalid push endpoint URL');
    }
    if (!(await validateHostSafety(endpointHostname))) {
      throw new HttpError(400, 'Push subscription endpoint host is not allowed');
    }

    await ctx.pushNotifications.subscribe(userId, {
      endpoint: body.endpoint,
      keys: body.keys,
      userAgent: (req.headers['user-agent'] as string) ?? body.userAgent,
    });

    return { ok: true };
  });

  /** Unsubscribes a Web Push endpoint (or all endpoints for the user if omitted). */
  app.post('/api/notifications/unsubscribe', { preHandler: requireAuth }, async (req) => {
    const userId = req.auth!.user.id;
    const body = parse(z.object({ endpoint: z.string().min(1).max(2048).optional() }), req.body ?? {});
    await ctx.pushNotifications.unsubscribe(userId, body.endpoint);
    return { ok: true };
  });

  /** Retrieves the authenticated member's notification preferences for the guild and channels. */
  app.get('/api/guild/notifications/preferences', { preHandler: requireAuth }, async (req) => {
    const userId = req.auth!.user.id;
    const guildId = await ctx.guild.ensureGuild();
    const [member, channelRows] = await Promise.all([
      ctx.prisma.guildMember.findUnique({
        where: { guildId_userId: { guildId, userId } },
        select: { notificationsMuted: true },
      }),
      ctx.prisma.channelNotificationSetting.findMany({
        where: { userId },
      }),
    ]);
    const nowMs = Date.now();
    const channels = channelRows
      .filter((row) => !(row.level === 'NONE' && row.mutedUntil && row.mutedUntil.getTime() <= nowMs))
      .map(toChannelNotificationSettingDTO);
    return { muted: member?.notificationsMuted ?? false, channels };
  });

  /** Persists per-channel notification overrides (ALL, MENTIONS, NONE + optional mutedUntil, or DEFAULT). */
  app.put('/api/channels/:channelId/notifications', { preHandler: requireAuth }, async (req) => {
    const userId = req.auth!.user.id;
    const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
    const body = parse(updateChannelNotificationSchema, req.body);

    const channel = await ctx.guild.getChannelDTO(channelId);
    const viewer = {
      userId,
      roleIds: req.auth!.member.roleIds,
      defaultRoleId: req.auth!.member.defaultRoleId,
    };
    if (!channel || !canViewChannel(req.auth!.member.permissions, channel, viewer)) {
      throw new HttpError(404, 'Channel not found');
    }

    let setting: ChannelNotificationSetting;
    if (body.level === 'DEFAULT') {
      await ctx.prisma.channelNotificationSetting.deleteMany({
        where: { userId, channelId },
      });
      setting = {
        userId,
        channelId,
        level: 'DEFAULT',
        mutedUntil: null,
      };
    } else if (body.level === 'NONE') {
      let mutedUntilDate: Date | null = null;
      if (body.mutedUntil) {
        mutedUntilDate = new Date(body.mutedUntil);
        if (!Number.isFinite(mutedUntilDate.getTime()) || mutedUntilDate.getTime() <= Date.now()) {
          throw new HttpError(400, 'mutedUntil must be a valid future timestamp');
        }
      }
      const saved = await ctx.prisma.channelNotificationSetting.upsert({
        where: { userId_channelId: { userId, channelId } },
        create: {
          userId,
          channelId,
          level: 'NONE',
          mutedUntil: mutedUntilDate,
        },
        update: {
          level: 'NONE',
          mutedUntil: mutedUntilDate,
        },
      });
      setting = toChannelNotificationSettingDTO(saved);
    } else {
      const saved = await ctx.prisma.channelNotificationSetting.upsert({
        where: { userId_channelId: { userId, channelId } },
        create: {
          userId,
          channelId,
          level: body.level,
          mutedUntil: null,
        },
        update: {
          level: body.level,
          mutedUntil: null,
        },
      });
      setting = toChannelNotificationSettingDTO(saved);
    }

    await ctx.bus.publish({
      op: 'CHANNEL_NOTIFICATION_UPDATE',
      d: { setting },
      audience: { type: 'user', userId },
    });

    return { setting };
  });

  /** One-click toggle to mute/unmute all notifications from the entire guild. */
  app.patch('/api/guild/notifications/mute', { preHandler: requireAuth }, async (req) => {
    const userId = req.auth!.user.id;
    const body = parse(muteGuildSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();

    const updated = await ctx.prisma.guildMember.update({
      where: { guildId_userId: { guildId, userId } },
      data: { notificationsMuted: body.muted },
      include: { user: true, roles: { select: { id: true } } },
    });

    const statusMap = await ctx.presence.getStatuses([userId]);
    const status = statusMap.get(userId) ?? 'offline';

    // Broadcast member update so UI immediately reflects muted badge if applicable
    await ctx.bus.publish({
      op: 'MEMBER_UPDATE',
      d: { member: toMemberDTO(updated, status) },
      audience: { type: 'all' },
    });

    return { muted: updated.notificationsMuted };
  });

  /** Lists the authenticated user's private uploaded notification sounds, preferences, and active limits. */
  app.get('/api/notifications/sounds', { preHandler: requireAuth }, async (req) => {
    const userId = req.auth!.user.id;
    const [state, limits] = await Promise.all([
      getUserNotificationSoundState(ctx.prisma, userId),
      ctx.guild.getLimits(),
    ]);
    return {
      ...state,
      limits: toNotificationSoundLimitsDTO(limits),
    };
  });

  /** Uploads a private custom notification sound clip for the authenticated user. */
  app.post(
    '/api/notifications/sounds',
    {
      preHandler: requireAuth,
      bodyLimit: 8 * 1024 * 1024,
    },
    async (req, reply) => {
      const userId = req.auth!.user.id;
      const input = parse(uploadNotificationSoundSchema, req.body);
      const limits = await ctx.guild.getLimits();

      const existingCount = await ctx.prisma.userNotificationSound.count({
        where: { userId },
      });
      if (existingCount >= limits.maxNotificationSoundsPerUser) {
        throw new HttpError(
          400,
          `Custom sound library is full (maximum ${limits.maxNotificationSoundsPerUser} sounds per user).`,
        );
      }

      const buffer = Buffer.from(input.dataBase64, 'base64');
      if (buffer.byteLength === 0) {
        throw new HttpError(400, 'Audio file cannot be empty');
      }
      const maxBytes = limits.maxNotificationSoundKb * 1024;
      if (buffer.byteLength > maxBytes) {
        throw new HttpError(
          413,
          `Sound exceeds ${limits.maxNotificationSoundKb} KB limit (${Math.round(buffer.byteLength / 1024)} KB)`,
        );
      }
      if (input.durationSec > limits.maxNotificationSoundDurationSec) {
        throw new HttpError(
          400,
          `Sound duration exceeds ${limits.maxNotificationSoundDurationSec.toFixed(1)}s limit (${input.durationSec.toFixed(1)}s)`,
        );
      }
      if (!validateAudioMagicBytes(buffer, input.mimeType)) {
        throw new HttpError(400, 'File content does not match a valid supported audio format');
      }

      const ext = NOTIFICATION_SOUND_EXT_BY_MIME[input.mimeType] ?? '.mp3';
      const storageKey = `notif_${randomUUID()}${ext}`;
      const soundsDir = getNotificationSoundsDir(ctx.config.uploadDir);
      await mkdir(soundsDir, { recursive: true });
      const filePath = path.join(soundsDir, storageKey);
      await writeFile(filePath, buffer);

      // Cross-check header duration on disk for supported formats (WAV, MP3, OGG, FLAC).
      const headerDuration = await getAudioFileDuration(filePath, buffer.byteLength);
      if (
        headerDuration !== undefined &&
        headerDuration > limits.maxNotificationSoundDurationSec + 1
      ) {
        await unlink(filePath).catch(() => undefined);
        throw new HttpError(
          400,
          `Audio duration exceeds ${limits.maxNotificationSoundDurationSec.toFixed(1)}s limit`,
        );
      }

      let created;
      try {
        created = await ctx.prisma.userNotificationSound.create({
          data: {
            userId,
            name: input.name,
            storageKey,
            mimeType: input.mimeType,
            sizeBytes: buffer.byteLength,
            durationSec: Number(input.durationSec.toFixed(2)),
          },
        });
      } catch (err) {
        await unlink(filePath).catch(() => undefined);
        throw err;
      }

      const state = await getUserNotificationSoundState(ctx.prisma, userId);
      await ctx.bus.publish({
        op: 'NOTIFICATION_SOUNDS_UPDATE',
        d: state,
        audience: { type: 'user', userId },
      });

      return reply.code(201).send({
        sound: toUserNotificationSoundDTO(created),
        ...state,
      });
    },
  );

  /** Renames an uploaded private notification sound owned by the authenticated user. */
  app.patch('/api/notifications/sounds/:soundId', { preHandler: requireAuth }, async (req) => {
    const userId = req.auth!.user.id;
    const { soundId } = parse(z.object({ soundId: z.string().uuid() }), req.params);
    const input = parse(renameNotificationSoundSchema, req.body);

    const existing = await ctx.prisma.userNotificationSound.findUnique({ where: { id: soundId } });
    if (!existing || existing.userId !== userId) {
      throw new HttpError(404, 'Notification sound not found');
    }

    const updated = await ctx.prisma.userNotificationSound.update({
      where: { id: soundId },
      data: { name: input.name },
    });

    const state = await getUserNotificationSoundState(ctx.prisma, userId);
    await ctx.bus.publish({
      op: 'NOTIFICATION_SOUNDS_UPDATE',
      d: state,
      audience: { type: 'user', userId },
    });

    return {
      sound: toUserNotificationSoundDTO(updated),
      ...state,
    };
  });

  /** Deletes a private uploaded notification sound and reverts any events using it to default. */
  app.delete('/api/notifications/sounds/:soundId', { preHandler: requireAuth }, async (req) => {
    const userId = req.auth!.user.id;
    const { soundId } = parse(z.object({ soundId: z.string().uuid() }), req.params);

    const existing = await ctx.prisma.userNotificationSound.findUnique({ where: { id: soundId } });
    if (!existing || existing.userId !== userId) {
      throw new HttpError(404, 'Notification sound not found');
    }

    await ctx.prisma.$transaction(async (tx) => {
      await tx.userNotificationSoundPreference.deleteMany({
        where: { userId, selection: `custom:${soundId}` },
      });
      await tx.userNotificationSound.delete({ where: { id: soundId } });
    });

    const filePath = path.join(
      getNotificationSoundsDir(ctx.config.uploadDir),
      path.basename(existing.storageKey),
    );
    await unlink(filePath).catch(() => undefined);

    const state = await getUserNotificationSoundState(ctx.prisma, userId);
    await ctx.bus.publish({
      op: 'NOTIFICATION_SOUNDS_UPDATE',
      d: state,
      audience: { type: 'user', userId },
    });

    return { ok: true, soundId, ...state };
  });

  /** Streams a private notification sound clip strictly to its owning user. */
  app.get('/api/notifications/sounds/:soundId/audio', { preHandler: requireAuth }, async (req, reply) => {
    const userId = req.auth!.user.id;
    const { soundId } = parse(z.object({ soundId: z.string().uuid() }), req.params);

    const sound = await ctx.prisma.userNotificationSound.findUnique({ where: { id: soundId } });
    if (!sound || sound.userId !== userId) {
      throw new HttpError(404, 'Notification sound not found');
    }

    const filePath = path.join(
      getNotificationSoundsDir(ctx.config.uploadDir),
      path.basename(sound.storageKey),
    );
    let bytes: Buffer;
    try {
      bytes = await readFile(filePath);
    } catch {
      throw new HttpError(404, 'Notification sound file missing from storage');
    }

    const ext =
      NOTIFICATION_SOUND_EXT_BY_MIME[sound.mimeType as AllowedNotificationSoundMimeType] ?? '.mp3';
    return reply
      .header('Content-Type', sound.mimeType)
      .header('Content-Length', bytes.byteLength)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', contentDisposition('inline', `${sound.name}${ext}`))
      .header('Cache-Control', 'private, max-age=86400, immutable')
      .send(bytes);
  });

  /** Updates per-event sound preferences (or resets all events to default) for the authenticated user. */
  app.put('/api/notifications/sounds/preferences', { preHandler: requireAuth }, async (req) => {
    const userId = req.auth!.user.id;
    const body = parse(updateNotificationSoundPreferencesSchema, req.body);

    if (body.resetAll) {
      await ctx.prisma.userNotificationSoundPreference.deleteMany({ where: { userId } });
    } else if (body.preferences) {
      const entries = Object.entries(body.preferences).filter(
        (entry): entry is [string, NonNullable<(typeof entry)[1]>] => entry[1] !== undefined,
      );

      const customIds = Array.from(
        new Set(
          entries
            .map(([, selection]) => parseCustomSoundId(selection))
            .filter((id): id is string => id !== null),
        ),
      );
      if (customIds.length > 0) {
        const ownedSounds = await ctx.prisma.userNotificationSound.findMany({
          where: { userId, id: { in: customIds } },
          select: { id: true },
        });
        const ownedSet = new Set(ownedSounds.map((s) => s.id));
        if (customIds.some((id) => !ownedSet.has(id))) {
          throw new HttpError(400, 'Selected custom sound was not found');
        }
      }

      await ctx.prisma.$transaction(async (tx) => {
        for (const [event, selection] of entries) {
          if (selection === 'default') {
            await tx.userNotificationSoundPreference.deleteMany({
              where: { userId, event },
            });
          } else {
            const customId = parseCustomSoundId(selection);
            const normalizedSelection = customId ? `custom:${customId}` : selection;
            await tx.userNotificationSoundPreference.upsert({
              where: { userId_event: { userId, event } },
              create: { userId, event, selection: normalizedSelection },
              update: { selection: normalizedSelection },
            });
          }
        }
      });
    }

    const state = await getUserNotificationSoundState(ctx.prisma, userId);
    await ctx.bus.publish({
      op: 'NOTIFICATION_SOUNDS_UPDATE',
      d: state,
      audience: { type: 'user', userId },
    });

    return { preferences: state.preferences };
  });
}
