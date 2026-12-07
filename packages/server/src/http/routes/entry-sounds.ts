import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  Permissions,
  hasPermission,
  updateEntrySoundSchema,
  uploadEntrySoundSchema,
} from '@guildly/shared';
import type { AppContext } from '../../context';
import { recordAuditLog } from '../../services/audit';
import {
  ENTRY_SOUND_EXT_BY_MIME,
  deleteEntrySoundFile,
  getEntrySoundsDir,
  toEntrySoundLimitsDTO,
  toUserEntrySoundDTO,
} from '../../services/entry-sounds';
import { validateAudioMagicBytes } from '../../services/notification-sounds';
import { HttpError, makeAuthGuards, parse } from '../auth';

export async function entrySoundRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requireAuth } = makeAuthGuards(ctx);

  /**
   * Fetch the authenticated user's personal room entry clip and current guild limits.
   */
  app.get('/api/voice/entry-sound/me', { preHandler: requireAuth }, async (req) => {
    const [row, limits] = await Promise.all([
      ctx.prisma.userEntrySound.findUnique({ where: { userId: req.auth!.user.id } }),
      ctx.guild.getLimits(),
    ]);

    return {
      entrySound: row ? toUserEntrySoundDTO(row) : null,
      limits: toEntrySoundLimitsDTO(limits),
    };
  });

  /**
   * Upload or replace the authenticated user's personal room entry clip.
   * Requires USE_SOUNDBOARD permission.
   */
  app.put(
    '/api/voice/entry-sound/me',
    {
      preHandler: requireAuth,
      bodyLimit: 12 * 1024 * 1024,
    },
    async (req, reply) => {
      if (!hasPermission(req.auth!.member.permissions, Permissions.USE_SOUNDBOARD)) {
        throw new HttpError(403, 'Missing USE_SOUNDBOARD permission');
      }

      const input = parse(uploadEntrySoundSchema, req.body);
      const buffer = Buffer.from(input.dataBase64, 'base64');
      const limits = await ctx.guild.getLimits();
      const maxBytes = limits.maxEntrySoundKb * 1024;

      if (buffer.byteLength === 0) {
        throw new HttpError(400, 'Audio file cannot be empty');
      }
      if (buffer.byteLength > maxBytes) {
        throw new HttpError(
          413,
          `Entry clip exceeds ${limits.maxEntrySoundKb} KB limit (${Math.round(buffer.byteLength / 1024)} KB)`,
        );
      }
      if (input.durationSec > limits.maxEntrySoundDurationSec) {
        throw new HttpError(
          400,
          `Entry clip duration exceeds ${limits.maxEntrySoundDurationSec.toFixed(1)}s limit (${input.durationSec.toFixed(1)}s)`,
        );
      }
      if (!validateAudioMagicBytes(buffer, input.mimeType)) {
        throw new HttpError(400, 'Invalid or unsupported audio file payload');
      }

      const ext = ENTRY_SOUND_EXT_BY_MIME[input.mimeType] ?? '.mp3';
      const storageKey = `entry_${randomUUID()}${ext}`;
      const dir = getEntrySoundsDir(ctx.config.uploadDir);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, storageKey), buffer);

      const userId = req.auth!.user.id;
      const existing = await ctx.prisma.userEntrySound.findUnique({
        where: { userId },
        select: { id: true, storageKey: true, enabled: true },
      });

      let saved;
      try {
        if (existing) {
          // Delete old row and create fresh row so `id` changes and busts client audio caches cleanly.
          saved = await ctx.prisma.$transaction(async (tx) => {
            await tx.userEntrySound.delete({ where: { userId } });
            return tx.userEntrySound.create({
              data: {
                userId,
                name: input.name,
                storageKey,
                mimeType: input.mimeType,
                sizeBytes: buffer.byteLength,
                durationSec: input.durationSec,
                enabled: input.enabled ?? existing.enabled,
              },
            });
          });
        } else {
          saved = await ctx.prisma.userEntrySound.create({
            data: {
              userId,
              name: input.name,
              storageKey,
              mimeType: input.mimeType,
              sizeBytes: buffer.byteLength,
              durationSec: input.durationSec,
              enabled: input.enabled ?? true,
            },
          });
        }
      } catch (err) {
        await deleteEntrySoundFile(ctx.config.uploadDir, storageKey);
        throw err;
      }

      if (existing) {
        await deleteEntrySoundFile(ctx.config.uploadDir, existing.storageKey);
      }

      const dto = toUserEntrySoundDTO(saved);
      await ctx.bus.publish({
        op: 'USER_ENTRY_SOUND_UPDATE',
        d: { userId, hasEntrySound: true, entrySound: dto },
        audience: { type: 'all' },
      });

      return reply.code(existing ? 200 : 201).send({
        entrySound: dto,
        limits: toEntrySoundLimitsDTO(limits),
      });
    },
  );

  /**
   * Toggle enabled state or rename the authenticated user's personal entry clip.
   */
  app.patch('/api/voice/entry-sound/me', { preHandler: requireAuth }, async (req) => {
    const input = parse(updateEntrySoundSchema, req.body);
    const userId = req.auth!.user.id;

    if (input.enabled === true && !hasPermission(req.auth!.member.permissions, Permissions.USE_SOUNDBOARD)) {
      throw new HttpError(403, 'Missing USE_SOUNDBOARD permission');
    }

    const existing = await ctx.prisma.userEntrySound.findUnique({ where: { userId } });
    if (!existing) {
      throw new HttpError(404, 'No room entry clip uploaded');
    }

    const updated = await ctx.prisma.userEntrySound.update({
      where: { userId },
      data: {
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
      },
    });

    const dto = toUserEntrySoundDTO(updated);
    await ctx.bus.publish({
      op: 'USER_ENTRY_SOUND_UPDATE',
      d: { userId, hasEntrySound: true, entrySound: dto },
      audience: { type: 'all' },
    });

    return { entrySound: dto };
  });

  /**
   * Delete the authenticated user's own personal room entry clip.
   */
  app.delete('/api/voice/entry-sound/me', { preHandler: requireAuth }, async (req) => {
    const userId = req.auth!.user.id;
    const existing = await ctx.prisma.userEntrySound.findUnique({ where: { userId } });
    if (!existing) {
      return { ok: true };
    }

    await ctx.prisma.userEntrySound.delete({ where: { userId } });
    await deleteEntrySoundFile(ctx.config.uploadDir, existing.storageKey);

    await ctx.bus.publish({
      op: 'USER_ENTRY_SOUND_UPDATE',
      d: { userId, hasEntrySound: false, entrySound: null },
      audience: { type: 'all' },
    });

    return { ok: true };
  });

  /**
   * Moderator action: clear another member's personal room entry clip.
   * Requires MODERATE_MEMBERS or MANAGE_SOUNDBOARD permission.
   */
  app.delete('/api/voice/entry-sound/:userId', { preHandler: requireAuth }, async (req) => {
    const { userId } = parse(z.object({ userId: z.string().uuid() }), req.params);
    const perms = req.auth!.member.permissions;
    const canModerate =
      hasPermission(perms, Permissions.MODERATE_MEMBERS) ||
      hasPermission(perms, Permissions.MANAGE_SOUNDBOARD);
    if (!canModerate && userId !== req.auth!.user.id) {
      throw new HttpError(403, 'Missing MODERATE_MEMBERS or MANAGE_SOUNDBOARD permission');
    }

    const existing = await ctx.prisma.userEntrySound.findUnique({
      where: { userId },
      include: { user: { select: { username: true, displayName: true } } },
    });
    if (!existing) {
      throw new HttpError(404, 'Member does not have a room entry clip');
    }

    await ctx.prisma.userEntrySound.delete({ where: { userId } });
    await deleteEntrySoundFile(ctx.config.uploadDir, existing.storageKey);

    if (userId !== req.auth!.user.id) {
      const guildId = await ctx.guild.ensureGuild();
      await recordAuditLog(ctx.prisma, {
        guildId,
        actorId: req.auth!.user.id,
        action: 'ENTRY_SOUND_CLEAR',
        target: existing.user.displayName || existing.user.username,
        details: {
          targetUserId: userId,
          clipName: existing.name,
        },
        ipAddress: req.ip,
      });
    }

    await ctx.bus.publish({
      op: 'USER_ENTRY_SOUND_UPDATE',
      d: { userId, hasEntrySound: false, entrySound: null },
      audience: { type: 'all' },
    });

    return { ok: true, userId };
  });

  /**
   * Stream a member's room entry audio clip (authenticated guild members).
   */
  app.get('/api/voice/entry-sound/:userId/audio', { preHandler: requireAuth }, async (req, reply) => {
    const { userId } = parse(z.object({ userId: z.string().uuid() }), req.params);
    const sound = await ctx.prisma.userEntrySound.findUnique({ where: { userId } });
    if (!sound) {
      throw new HttpError(404, 'Entry clip not found');
    }

    const filePath = path.join(getEntrySoundsDir(ctx.config.uploadDir), sound.storageKey);
    let bytes: Buffer;
    try {
      bytes = await readFile(filePath);
    } catch {
      throw new HttpError(404, 'Entry clip file missing from storage');
    }

    const ext = ENTRY_SOUND_EXT_BY_MIME[sound.mimeType as keyof typeof ENTRY_SOUND_EXT_BY_MIME] ?? '.mp3';
    reply
      .header('Content-Type', sound.mimeType)
      .header('Content-Length', bytes.byteLength)
      .header('Content-Disposition', `inline; filename="${encodeURIComponent(sound.name)}${ext}"`)
      .header('Cache-Control', 'private, max-age=86400');

    return reply.send(bytes);
  });
}
