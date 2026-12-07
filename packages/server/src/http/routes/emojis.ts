import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  Permissions,
  hasPermission,
  renameCustomEmojiSchema,
  uploadCustomEmojiSchema,
} from '@guildly/shared';
import type { AppContext } from '../../context';
import { recordAuditLog } from '../../services/audit';
import {
  detectAnimatedImage,
  listGuildCustomEmojis,
  toCustomEmojiDTO,
} from '../../services/emojis';
import { HttpError, makeAuthGuards, parse } from '../auth';

const EXT_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/webp': '.webp',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
};

export async function emojiRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requireAuth } = makeAuthGuards(ctx);

  /**
   * List all custom emojis for the guild.
   */
  app.get('/api/guild/emojis', { preHandler: requireAuth }, async () => {
    const guildId = await ctx.guild.ensureGuild();
    const emojis = await listGuildCustomEmojis(ctx.prisma, guildId);
    return { emojis };
  });

  /**
   * Upload a new custom emoji (requires MANAGE_EMOJIS permission).
   */
  app.post(
    '/api/guild/emojis',
    {
      preHandler: requireAuth,
      bodyLimit: 6 * 1024 * 1024,
    },
    async (req, reply) => {
      if (!hasPermission(req.auth!.member.permissions, Permissions.MANAGE_EMOJIS)) {
        throw new HttpError(403, 'Missing MANAGE_EMOJIS permission');
      }

      const input = parse(uploadCustomEmojiSchema, req.body);
      const buffer = Buffer.from(input.dataBase64, 'base64');
      if (buffer.byteLength === 0) {
        throw new HttpError(400, 'Emoji image cannot be empty');
      }

      const limits = await ctx.guild.getLimits();
      const maxBytes = limits.maxCustomEmojiKb * 1024;
      if (buffer.byteLength > maxBytes) {
        throw new HttpError(
          413,
          `Emoji exceeds ${limits.maxCustomEmojiKb} KB limit (${Math.ceil(buffer.byteLength / 1024)} KB)`,
        );
      }

      const ext = EXT_BY_MIME[input.mimeType];
      if (!ext) {
        throw new HttpError(400, 'Unsupported emoji image format');
      }

      const guildId = await ctx.guild.ensureGuild();

      const [existingCount, existingName] = await Promise.all([
        ctx.prisma.customEmoji.count({ where: { guildId } }),
        ctx.prisma.customEmoji.findUnique({
          where: { guildId_name: { guildId, name: input.name } },
          select: { id: true },
        }),
      ]);

      if (existingCount >= limits.maxCustomEmojis) {
        throw new HttpError(
          400,
          `Guild custom emoji limit reached (${limits.maxCustomEmojis})`,
        );
      }
      if (existingName) {
        throw new HttpError(409, `An emoji named :${input.name}: already exists`);
      }

      const storageKey = `${randomUUID()}${ext}`;
      const emojiDir = path.join(ctx.config.uploadDir, 'emojis');
      await mkdir(emojiDir, { recursive: true });
      await writeFile(path.join(emojiDir, storageKey), buffer);

      const isAnimated = detectAnimatedImage(buffer, input.mimeType);

      let created;
      try {
        created = await ctx.prisma.customEmoji.create({
          data: {
            guildId,
            uploaderId: req.auth!.user.id,
            name: input.name,
            storageKey,
            mimeType: input.mimeType,
            sizeBytes: buffer.byteLength,
            isAnimated,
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
      } catch (err) {
        await unlink(path.join(emojiDir, storageKey)).catch(() => undefined);
        throw err;
      }

      const emoji = toCustomEmojiDTO(created);

      await recordAuditLog(ctx.prisma, {
        guildId,
        actorId: req.auth!.user.id,
        action: 'EMOJI_CREATE',
        target: `:${emoji.name}:`,
        details: { emojiId: emoji.id, name: emoji.name, isAnimated: emoji.isAnimated },
        ipAddress: req.ip,
      });

      await ctx.bus.publish({
        op: 'EMOJI_CREATE',
        d: { emoji },
        audience: { type: 'all' },
      });

      return reply.code(201).send({ emoji });
    },
  );

  /**
   * Rename an existing custom emoji (requires MANAGE_EMOJIS permission).
   */
  app.patch('/api/guild/emojis/:emojiId', { preHandler: requireAuth }, async (req) => {
    if (!hasPermission(req.auth!.member.permissions, Permissions.MANAGE_EMOJIS)) {
      throw new HttpError(403, 'Missing MANAGE_EMOJIS permission');
    }

    const { emojiId } = parse(z.object({ emojiId: z.string().uuid() }), req.params);
    const input = parse(renameCustomEmojiSchema, req.body);

    const existing = await ctx.prisma.customEmoji.findUnique({ where: { id: emojiId } });
    if (!existing) {
      throw new HttpError(404, 'Custom emoji not found');
    }

    if (existing.name !== input.name) {
      const conflict = await ctx.prisma.customEmoji.findUnique({
        where: { guildId_name: { guildId: existing.guildId, name: input.name } },
        select: { id: true },
      });
      if (conflict) {
        throw new HttpError(409, `An emoji named :${input.name}: already exists`);
      }
    }

    const updated = await ctx.prisma.customEmoji.update({
      where: { id: emojiId },
      data: { name: input.name },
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

    const emoji = toCustomEmojiDTO(updated);

    await recordAuditLog(ctx.prisma, {
      guildId: existing.guildId,
      actorId: req.auth!.user.id,
      action: 'EMOJI_UPDATE',
      target: `:${emoji.name}:`,
      details: { emojiId: emoji.id, previousName: existing.name, name: emoji.name },
      ipAddress: req.ip,
    });

    await ctx.bus.publish({
      op: 'EMOJI_UPDATE',
      d: { emoji },
      audience: { type: 'all' },
    });

    return { emoji };
  });

  /**
   * Delete a custom emoji (requires MANAGE_EMOJIS permission).
   */
  app.delete('/api/guild/emojis/:emojiId', { preHandler: requireAuth }, async (req) => {
    if (!hasPermission(req.auth!.member.permissions, Permissions.MANAGE_EMOJIS)) {
      throw new HttpError(403, 'Missing MANAGE_EMOJIS permission');
    }

    const { emojiId } = parse(z.object({ emojiId: z.string().uuid() }), req.params);
    const existing = await ctx.prisma.customEmoji.findUnique({ where: { id: emojiId } });
    if (!existing) {
      throw new HttpError(404, 'Custom emoji not found');
    }

    await ctx.prisma.customEmoji.delete({ where: { id: emojiId } });

    const emojiPath = path.join(ctx.config.uploadDir, 'emojis', path.basename(existing.storageKey));
    await unlink(emojiPath).catch(() => undefined);

    await recordAuditLog(ctx.prisma, {
      guildId: existing.guildId,
      actorId: req.auth!.user.id,
      action: 'EMOJI_DELETE',
      target: `:${existing.name}:`,
      details: { emojiId: existing.id, name: existing.name },
      ipAddress: req.ip,
    });

    await ctx.bus.publish({
      op: 'EMOJI_DELETE',
      d: { emojiId: existing.id },
      audience: { type: 'all' },
    });

    return { ok: true };
  });
}
