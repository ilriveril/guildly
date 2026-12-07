import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  Permissions,
  canReadChannelMessages,
  canViewChannel,
  computeChannelPermissions,
  hasPermission,
  isChannelManager,
  uploadAttachmentSchema,
  uploadImageAssetSchema,
  type AttachmentWidgetPayload,
  type GuildDTO,
} from '@guildly/shared';
import type { AppContext } from '../../context';
import { saveUserAvatar, saveUserBanner } from '../../services/avatar-upload';
import { toSelfUser } from '../../services/serializers';
import {
  buildAttachmentStorageKey,
  deleteAttachment,
  resolveAttachmentPath,
} from '../../services/attachments';
import { HttpError, contentDisposition, makeAuthGuards, parse } from '../auth';

const EXT_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/wave': '.wav',
  'audio/x-wav': '.wav',
  'audio/ogg': '.ogg',
  'audio/flac': '.flac',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/aac': '.aac',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'application/json': '.json',
  'application/zip': '.zip',
};

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

function sanitizeFilename(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^_+/, '');
  return cleaned.slice(0, 120) || 'attachment';
}

function resolveAttachmentExtension(safeFilename: string, mimeType: string): string {
  const rawExt = path.extname(safeFilename).toLowerCase();
  if (/^\.[a-z0-9]{1,16}$/.test(rawExt)) {
    return rawExt;
  }
  return EXT_BY_MIME[mimeType] ?? '.bin';
}

export function toAttachmentWidget(att: {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}): AttachmentWidgetPayload {
  const safeName = encodeURIComponent(att.filename);
  const isImage = att.mimeType.startsWith('image/');
  const isVideo =
    att.mimeType.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(att.filename);
  const isAudio =
    att.mimeType.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|aac|flac)$/i.test(att.filename);
  return {
    id: `att-${att.id}`,
    type: 'attachment',
    attachmentId: att.id,
    filename: att.filename,
    mimeType: att.mimeType,
    sizeBytes: att.sizeBytes,
    sha256: att.sha256,
    url: `/api/uploads/${att.id}/${safeName}`,
    isImage,
    isVideo,
    isAudio,
  };
}

export async function uploadRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requireAuth, requirePermission } = makeAuthGuards(ctx);

  /** Uploads and sets the current user's profile picture. */
  app.post(
    '/api/profile/avatar',
    {
      preHandler: requireAuth,
      bodyLimit: 36 * 1024 * 1024,
    },
    async (req) => {
      const input = parse(uploadImageAssetSchema, req.body);
      const { avatarUrl, updatedUser, memberDto } = await saveUserAvatar(ctx, {
        userId: req.auth!.user.id,
        currentAvatarUrl: req.auth!.user.avatarUrl,
        dataBase64: input.dataBase64,
        mimeType: input.mimeType,
      });

      return {
        avatarUrl,
        self: toSelfUser(updatedUser),
        member: memberDto,
      };
    },
  );

  /** Uploads and sets the current user's profile banner. */
  app.post(
    '/api/profile/banner',
    {
      preHandler: requireAuth,
      bodyLimit: 72 * 1024 * 1024,
    },
    async (req) => {
      const input = parse(uploadImageAssetSchema, req.body);
      const { bannerUrl, updatedUser, memberDto } = await saveUserBanner(ctx, {
        userId: req.auth!.user.id,
        currentBannerUrl: req.auth!.user.bannerUrl,
        dataBase64: input.dataBase64,
        mimeType: input.mimeType,
      });

      return {
        bannerUrl,
        self: toSelfUser(updatedUser),
        member: memberDto,
      };
    },
  );

  /** Uploads and sets the guild's top-left banner image (owner/guild manager only). */
  app.post(
    '/api/guild/banner',
    {
      preHandler: requirePermission(Permissions.MANAGE_GUILD),
      bodyLimit: 72 * 1024 * 1024,
    },
    async (req) => {
      const input = parse(uploadImageAssetSchema, req.body);
      const buffer = Buffer.from(input.dataBase64, 'base64');
      if (buffer.byteLength === 0) {
        throw new HttpError(400, 'Banner file cannot be empty');
      }
      const limits = await ctx.guild.getLimits();
      if (buffer.byteLength > limits.maxBannerMb * 1024 * 1024) {
        throw new HttpError(413, `Guild banner exceeds the ${limits.maxBannerMb} MB limit`);
      }

      const ext = EXT_BY_MIME[input.mimeType] ?? '.png';
      const storageKey = `${randomUUID()}${ext}`;
      const bannersDir = path.join(ctx.config.uploadDir, 'banners');
      await mkdir(bannersDir, { recursive: true });
      await writeFile(path.join(bannersDir, storageKey), buffer);

      const iconUrl = `/api/uploads/banners/${storageKey}`;
      const guildId = await ctx.guild.ensureGuild();

      // Clean up previous guild banner from disk if it was stored locally
      const prevGuild = await ctx.prisma.guild.findUnique({
        where: { id: guildId },
        select: { iconUrl: true },
      });
      const oldIcon = prevGuild?.iconUrl?.replace('/api/uploads/banners/', '');
      if (oldIcon && !oldIcon.includes('/') && !oldIcon.includes('\\')) {
        await unlink(path.join(bannersDir, path.basename(oldIcon))).catch(() => undefined);
      }

      const updated = await ctx.prisma.guild.update({
        where: { id: guildId },
        data: { iconUrl },
      });

      const dto: GuildDTO = {
        id: updated.id,
        name: updated.name,
        description: updated.description,
        iconUrl: updated.iconUrl,
        limits,
      };

      await ctx.bus.publish({
        op: 'GUILD_UPDATE',
        d: { guild: dto },
        audience: { type: 'all' },
      });

      return {
        iconUrl,
        guild: dto,
      };
    },
  );

  /** Serves an uploaded profile picture. */
  app.get('/api/uploads/avatars/:filename', { preHandler: requireAuth }, async (req, reply) => {
    const { filename } = parse(
      z.object({ filename: z.string().regex(/^[a-zA-Z0-9._-]+$/) }),
      req.params,
    );
    const filePath = path.join(ctx.config.uploadDir, 'avatars', path.basename(filename));
    let bytes: Buffer;
    try {
      bytes = await readFile(filePath);
    } catch {
      throw new HttpError(404, 'Avatar not found');
    }
    const ext = path.extname(filename).toLowerCase();
    const mime = MIME_BY_EXT[ext] ?? 'image/png';
    return reply
      .header('Content-Type', mime)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, max-age=86400')
      .send(bytes);
  });

  /** Serves an uploaded guild banner. */
  app.get('/api/uploads/banners/:filename', { preHandler: requireAuth }, async (req, reply) => {
    const { filename } = parse(
      z.object({ filename: z.string().regex(/^[a-zA-Z0-9._-]+$/) }),
      req.params,
    );
    const filePath = path.join(ctx.config.uploadDir, 'banners', path.basename(filename));
    let bytes: Buffer;
    try {
      bytes = await readFile(filePath);
    } catch {
      throw new HttpError(404, 'Banner not found');
    }
    const ext = path.extname(filename).toLowerCase();
    const mime = MIME_BY_EXT[ext] ?? 'image/png';
    return reply
      .header('Content-Type', mime)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, max-age=86400')
      .send(bytes);
  });

  /** Serves an uploaded custom emoji image. */
  app.get('/api/uploads/emojis/:filename', { preHandler: requireAuth }, async (req, reply) => {
    const { filename } = parse(
      z.object({ filename: z.string().regex(/^[a-zA-Z0-9._-]+$/) }),
      req.params,
    );
    const filePath = path.join(ctx.config.uploadDir, 'emojis', path.basename(filename));
    let bytes: Buffer;
    try {
      bytes = await readFile(filePath);
    } catch {
      throw new HttpError(404, 'Emoji not found');
    }
    const ext = path.extname(filename).toLowerCase();
    const mime = MIME_BY_EXT[ext] ?? 'image/png';
    return reply
      .header('Content-Type', mime)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, max-age=31536000, immutable')
      .send(bytes);
  });

  /** Uploads a file into the local sovereign disk vault (.data/uploads). */
  app.post(
    '/api/channels/:channelId/attachments',
    {
      preHandler: requireAuth,
      bodyLimit: 700 * 1024 * 1024, // accommodates up to 500 MB binary in base64 JSON
    },
    async (req, reply) => {
      const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
      const input = parse(uploadAttachmentSchema, req.body);

      const channel = await ctx.guild.getChannelDTO(channelId);
      const viewer = {
        userId: req.auth!.user.id,
        roleIds: req.auth!.member.roleIds,
        defaultRoleId: req.auth!.member.defaultRoleId,
      };
      if (!channel || !canViewChannel(req.auth!.member.permissions, channel, viewer)) {
        throw new HttpError(404, 'Channel not found');
      }

      const channelPerms = computeChannelPermissions(req.auth!.member.permissions, channel, viewer);
      const required = Permissions.SEND_MESSAGES | Permissions.ATTACH_FILES;
      if (!hasPermission(channelPerms, required)) {
        throw new HttpError(403, 'Missing ATTACH_FILES permission in this channel');
      }

      const buffer = Buffer.from(input.dataBase64, 'base64');
      if (buffer.byteLength === 0) {
        throw new HttpError(400, 'Attachment file cannot be empty');
      }
      const limits = await ctx.guild.getLimits();
      if (buffer.byteLength > limits.maxAttachmentMb * 1024 * 1024) {
        throw new HttpError(413, `Attachment exceeds the ${limits.maxAttachmentMb} MB limit`);
      }

      const safeFilename = sanitizeFilename(input.filename);
      const ext = resolveAttachmentExtension(safeFilename, input.mimeType);
      const storageKey = buildAttachmentStorageKey(channel.type, channel.id, ext);
      const sha256 = createHash('sha256').update(buffer).digest('hex');

      const filePath = resolveAttachmentPath(ctx.config.uploadDir, storageKey);
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, buffer);

      const guildId = await ctx.guild.ensureGuild();
      const created = await ctx.prisma.attachment.create({
        data: {
          guildId,
          channelId: channel.id,
          uploaderId: req.auth!.user.id,
          filename: safeFilename,
          storageKey,
          mimeType: input.mimeType,
          sizeBytes: buffer.byteLength,
          sha256,
        },
      });

      return reply.code(201).send({
        attachment: toAttachmentWidget(created),
      });
    },
  );

  /** Serves an uploaded file after verifying the viewer has access to its channel. */
  app.get('/api/uploads/:attachmentId/:filename', { preHandler: requireAuth }, async (req, reply) => {
    const { attachmentId } = parse(
      z.object({
        attachmentId: z.string().uuid(),
        filename: z.string().max(256).optional(),
      }),
      req.params,
    );

    const att = await ctx.prisma.attachment.findUnique({ where: { id: attachmentId } });
    if (!att) throw new HttpError(404, 'Attachment not found');

    const channel = await ctx.guild.getChannelDTO(att.channelId);
    const viewer = {
      userId: req.auth!.user.id,
      roleIds: req.auth!.member.roleIds,
      defaultRoleId: req.auth!.member.defaultRoleId,
    };
    if (!channel || !canReadChannelMessages(req.auth!.member.permissions, channel, viewer)) {
      throw new HttpError(404, 'Attachment not found');
    }

    let filePath: string;
    try {
      filePath = resolveAttachmentPath(ctx.config.uploadDir, att.storageKey);
    } catch {
      throw new HttpError(404, 'Attachment not found');
    }
    let fileSize: number;
    try {
      const info = await stat(filePath);
      fileSize = info.size;
    } catch {
      throw new HttpError(404, 'Attachment file missing on disk');
    }

    const isSafeInlineMedia =
      (att.mimeType.startsWith('image/') && att.mimeType !== 'image/svg+xml') ||
      att.mimeType.startsWith('video/') ||
      att.mimeType.startsWith('audio/');
    reply
      .header('Content-Type', att.mimeType)
      .header('Accept-Ranges', 'bytes')
      .header('X-Content-Type-Options', 'nosniff')
      .header(
        'Content-Disposition',
        contentDisposition(isSafeInlineMedia ? 'inline' : 'attachment', att.filename),
      )
      .header('Cache-Control', 'private, max-age=3600');

    const rangeHeader = req.headers.range;
    if (rangeHeader && fileSize > 0) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
      if (match) {
        const start = match[1] ? parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(parseInt(match[2], 10), fileSize - 1) : fileSize - 1;
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= fileSize) {
          return reply.code(416).header('Content-Range', `bytes */${fileSize}`).send();
        }
        reply
          .code(206)
          .header('Content-Range', `bytes ${start}-${end}/${fileSize}`)
          .header('Content-Length', end - start + 1);
        return reply.send(createReadStream(filePath, { start, end }));
      }
    }

    reply.header('Content-Length', fileSize);
    return reply.send(createReadStream(filePath));
  });

  /** Permanently deletes an uploaded attachment from disk and the database. */
  app.delete(
    '/api/channels/:channelId/attachments/:attachmentId',
    { preHandler: requireAuth },
    async (req, reply) => {
      const { channelId, attachmentId } = parse(
        z.object({
          channelId: z.string().uuid(),
          attachmentId: z.string().uuid(),
        }),
        req.params,
      );

      const channel = await ctx.guild.getChannelDTO(channelId);
      const viewer = {
        userId: req.auth!.user.id,
        roleIds: req.auth!.member.roleIds,
        defaultRoleId: req.auth!.member.defaultRoleId,
      };
      if (!channel || !canViewChannel(req.auth!.member.permissions, channel, viewer)) {
        throw new HttpError(404, 'Channel not found');
      }

      const att = await ctx.prisma.attachment.findUnique({
        where: { id: attachmentId },
      });
      if (!att || att.channelId !== channelId) {
        throw new HttpError(404, 'Attachment not found');
      }

      const channelPerms = computeChannelPermissions(req.auth!.member.permissions, channel, viewer);
      const canManage =
        hasPermission(channelPerms, Permissions.MANAGE_MESSAGES) ||
        isChannelManager(channel, req.auth!.user.id, req.auth!.member.permissions);
      const isOwner = att.uploaderId === req.auth!.user.id;

      if (!canManage && !isOwner) {
        throw new HttpError(403, 'Missing permission to delete this attachment');
      }

      await deleteAttachment(ctx.prisma, ctx.config.uploadDir, att.id);

      return reply.send({ ok: true, attachmentId });
    },
  );
}
