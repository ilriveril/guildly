import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  Permissions,
  hasPermission,
  uploadSoundboardSoundSchema,
  type SoundboardSoundDTO,
} from '@guildly/shared';
import type { AppContext } from '../../context';
import { HttpError, makeAuthGuards, parse } from '../auth';

const EXT_BY_MIME: Record<string, string> = {
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/wave': '.wav',
  'audio/x-wav': '.wav',
  'audio/ogg': '.ogg',
  'audio/webm': '.webm',
  'audio/x-m4a': '.m4a',
  'audio/aac': '.aac',
};

export async function soundboardRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requireAuth } = makeAuthGuards(ctx);

  /**
   * List all soundboard sounds for the guild (both built-in and community uploads).
   */
  app.get('/api/guild/soundboard', { preHandler: requireAuth }, async () => {
    const guildId = await ctx.guild.ensureGuild();
    const customSounds = await ctx.prisma.soundboardSound.findMany({
      where: { guildId },
      include: {
        uploader: {
          select: {
            id: true,
            displayName: true,
            avatarUrl: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const sounds: SoundboardSoundDTO[] = customSounds.map((s) => ({
      id: s.id,
      guildId: s.guildId,
      uploaderId: s.uploaderId,
      name: s.name,
      url: `/api/soundboard/${s.id}/audio`,
      durationSec: s.durationSec,
      sizeBytes: s.sizeBytes,
      mimeType: s.mimeType,
      uploader: s.uploader,
      createdAt: s.createdAt.toISOString(),
    }));

    return {
      sounds,
    };
  });

  /**
   * Upload a new soundboard clip (requires MANAGE_SOUNDBOARD permission).
   */
  app.post(
    '/api/guild/soundboard',
    {
      preHandler: requireAuth,
      bodyLimit: 16 * 1024 * 1024,
    },
    async (req, reply) => {
      try {
        if (!hasPermission(req.auth!.member.permissions, Permissions.MANAGE_SOUNDBOARD)) {
          throw new HttpError(403, 'Missing MANAGE_SOUNDBOARD permission');
        }

        const input = parse(uploadSoundboardSoundSchema, req.body);
        const buffer = Buffer.from(input.dataBase64, 'base64');
        const limits = await ctx.guild.getLimits();
        const maxBytes = limits.maxSoundboardKb * 1024;

        if (buffer.byteLength === 0) {
          throw new HttpError(400, 'Audio file cannot be empty');
        }
        if (buffer.byteLength > maxBytes) {
          throw new HttpError(
            413,
            `Sound exceeds ${limits.maxSoundboardKb} KB limit (${Math.round(buffer.byteLength / 1024)} KB)`,
          );
        }
        if (input.durationSec > limits.maxSoundboardDurationSec) {
          throw new HttpError(
            400,
            `Sound duration exceeds ${limits.maxSoundboardDurationSec.toFixed(1)}s limit (${input.durationSec.toFixed(1)}s)`,
          );
        }

        const ext = EXT_BY_MIME[input.mimeType] ?? '.mp3';
        const storageKey = `sfx_${randomUUID()}${ext}`;
        const sfxDir = path.join(ctx.config.uploadDir, 'soundboard');
        await mkdir(sfxDir, { recursive: true });
        await writeFile(path.join(sfxDir, storageKey), buffer);

        const guildId = await ctx.guild.ensureGuild();
        const sound = await ctx.prisma.soundboardSound.create({
          data: {
            guildId,
            uploaderId: req.auth!.user.id,
            name: input.name,
            emoji: '',
            storageKey,
            mimeType: input.mimeType,
            sizeBytes: buffer.byteLength,
            durationSec: input.durationSec,
          },
          include: {
            uploader: {
              select: {
                id: true,
                displayName: true,
                avatarUrl: true,
              },
            },
          },
        });

        const soundDTO: SoundboardSoundDTO = {
          id: sound.id,
          guildId: sound.guildId,
          uploaderId: sound.uploaderId,
          name: sound.name,
          url: `/api/soundboard/${sound.id}/audio`,
          durationSec: sound.durationSec,
          sizeBytes: sound.sizeBytes,
          mimeType: sound.mimeType,
          uploader: sound.uploader,
          createdAt: sound.createdAt.toISOString(),
        };

        await ctx.bus.publish({
          op: 'SOUNDBOARD_SOUND_CREATE',
          d: { sound: soundDTO },
          audience: { type: 'all' },
        });

        return reply.code(201).send({ sound: soundDTO });
      } catch (err) {
        req.log.error({ err }, 'Error uploading soundboard sound');
        if (err instanceof HttpError) throw err;
        throw new HttpError(500, err instanceof Error ? err.message : 'Internal server error');
      }
    },
  );

  /**
   * Delete a custom soundboard sound.
   */
  app.delete('/api/guild/soundboard/:soundId', { preHandler: requireAuth }, async (req, reply) => {
    const { soundId } = parse(z.object({ soundId: z.string().uuid() }), req.params);
    const sound = await ctx.prisma.soundboardSound.findUnique({ where: { id: soundId } });
    if (!sound) throw new HttpError(404, 'Soundboard sound not found');

    const canManage = hasPermission(req.auth!.member.permissions, Permissions.MANAGE_SOUNDBOARD);
    const isOwner = sound.uploaderId === req.auth!.user.id;
    if (!canManage && !isOwner) {
      throw new HttpError(403, 'Missing permission to delete this sound');
    }

    await ctx.prisma.soundboardSound.delete({ where: { id: soundId } });

    const sfxPath = path.join(ctx.config.uploadDir, 'soundboard', sound.storageKey);
    await unlink(sfxPath).catch(() => undefined);

    await ctx.bus.publish({
      op: 'SOUNDBOARD_SOUND_DELETE',
      d: { soundId },
      audience: { type: 'all' },
    });

    return reply.send({ ok: true, soundId });
  });

  /**
   * Stream / serve soundboard audio file.
   */
  app.get('/api/soundboard/:soundId/audio', { preHandler: requireAuth }, async (req, reply) => {
    const { soundId } = parse(z.object({ soundId: z.string().uuid() }), req.params);
    const sound = await ctx.prisma.soundboardSound.findUnique({ where: { id: soundId } });
    if (!sound) throw new HttpError(404, 'Sound not found');

    const sfxPath = path.join(ctx.config.uploadDir, 'soundboard', sound.storageKey);
    let bytes: Buffer;
    try {
      bytes = await readFile(sfxPath);
    } catch {
      throw new HttpError(404, 'Sound file missing from storage');
    }

    reply
      .header('Content-Type', sound.mimeType)
      .header('Content-Length', bytes.byteLength)
      .header(
        'Content-Disposition',
        `inline; filename="${encodeURIComponent(sound.name)}${EXT_BY_MIME[sound.mimeType] ?? '.mp3'}"`,
      )
      .header('Cache-Control', 'public, max-age=86400, immutable');

    return reply.send(bytes);
  });
}
