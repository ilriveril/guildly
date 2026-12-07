import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  Permissions,
  bootstrapRestoreSchema,
  canReadChannelMessages,
  canViewChannel,
  channelSupportsBotResponses,
  createCategorySchema,
  createChannelSchema,
  createInviteSchema,
  hasChannelPermission,
  hasPermission,
  isChannelManager,
  reorderCategoriesSchema,
  updateCategorySchema,
  type InstanceInfo,
} from '@guildly/shared';
import type { AppContext } from '../../context';
import { createInviteCode, isInviteSignatureValid } from '../../auth/invites';
import { recordAuditLog } from '../../services/audit';
import { CHANNEL_ACCESS_INCLUDE, resolveValidChannelOverwrites } from '../../services/guild';
import { listMessages, listPinnedMessages, purgeMessages, searchAccessibleMessages } from '../../services/messages';
import { toCategoryDTO, toChannelDTO } from '../../services/serializers';
import { HttpError, makeAuthGuards, parse, resolvePublicBaseUrl, safeRestoreErrorMessage } from '../auth';

export async function guildRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requireAuth, requirePermission } = makeAuthGuards(ctx);

  app.get('/api/health', async () => ({
    ok: true,
    bus: ctx.bus.kind,
    time: new Date().toISOString(),
  }));

  app.get('/api/instance', async (): Promise<InstanceInfo> => {
    const guildId = await ctx.guild.ensureGuild();
    const [guild, humans] = await Promise.all([
      ctx.prisma.guild.findUniqueOrThrow({ where: { id: guildId }, select: { name: true } }),
      ctx.prisma.user.count({ where: { isBot: false } }),
    ]);
    return { guildName: guild.name, needsSetup: humans === 0, registration: ctx.config.registration };
  });

  /**
   * Disaster recovery restoration during initial instance setup (when needsSetup is true).
   * Unauthenticated, but strictly guarded: only allowed if no human accounts exist.
   */
  app.post(
    '/api/instance/restore-upload',
    {
      bodyLimit: 700 * 1024 * 1024, // accommodates up to 500 MB binary in base64 JSON
    },
    async (req) => {
      const humans = await ctx.prisma.user.count({ where: { isBot: false } });
      if (humans > 0) {
        throw new HttpError(403, 'Bootstrap restore is only permitted when the instance has no registered accounts.');
      }

      const input = parse(bootstrapRestoreSchema, req.body);
      let archiveBuffer: Buffer;
      try {
        archiveBuffer = Buffer.from(input.archiveBase64, 'base64');
      } catch {
        throw new HttpError(400, 'Invalid archive file encoding.');
      }

      const limits = await ctx.guild.getLimits();
      if (archiveBuffer.byteLength > limits.maxBackupUploadMb * 1024 * 1024) {
        throw new HttpError(
          413,
          `Backup archive exceeds the ${limits.maxBackupUploadMb} MB upload limit.`,
        );
      }

      try {
        const result = await ctx.backup.restoreBootstrap(archiveBuffer, input.passphrase);
        return result;
      } catch (err: unknown) {
        req.log.error({ err }, 'Bootstrap backup restoration failed');
        throw new HttpError(400, safeRestoreErrorMessage(err, 'Restoration failed.'));
      }
    },
  );

  app.get('/api/guild', { preHandler: requireAuth }, async (req) => {
    return ctx.guild.buildSnapshot(req.auth!.user, req.auth!.member);
  });

  app.get('/api/channels/:channelId/messages', { preHandler: requireAuth }, async (req) => {
    const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
    const { before, limit } = parse(
      z.object({
        before: z.string().uuid().optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
      }),
      req.query,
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
    if (!canReadChannelMessages(req.auth!.member.permissions, channel, viewer)) {
      throw new HttpError(403, 'Connect to Voice permission is required to read messages in this voice room');
    }
    const isDm = channel.type === 'DM' || channel.type === 'GROUP_DM';
    const participant = isDm
      ? await ctx.prisma.channelParticipant.findUnique({
          where: { channelId_userId: { channelId, userId: req.auth!.user.id } },
          select: { clearedAt: true },
        })
      : null;
    const messages = await listMessages(ctx.prisma, channelId, {
      before,
      limit,
      viewerUserId: req.auth!.user.id,
      clearedAt: participant?.clearedAt ?? null,
    });
    return { messages, hasMore: messages.length === limit };
  });

  /**
   * Purges the most recent N messages in a channel, optionally filtered by user ID.
   * Requires MANAGE_MESSAGES permission or channel manager.
   */
  app.post('/api/channels/:channelId/messages/purge', { preHandler: requireAuth }, async (req) => {
    const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
    const { count, userId } = parse(
      z.object({
        count: z.coerce.number().int().min(1).max(100).default(10),
        userId: z.string().uuid().optional(),
      }),
      req.body,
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
    if (!canReadChannelMessages(req.auth!.member.permissions, channel, viewer)) {
      throw new HttpError(403, 'Connect to Voice permission is required to read messages in this voice room');
    }

    if (channel.type === 'DM' || channel.type === 'GROUP_DM') {
      throw new HttpError(400, 'Bulk purge is not available in direct messages');
    }

    const canPurge =
      hasChannelPermission(
        req.auth!.member.permissions,
        channel,
        Permissions.MANAGE_MESSAGES,
        viewer,
      ) || isChannelManager(channel, req.auth!.user.id, req.auth!.member.permissions);

    if (!canPurge) {
      throw new HttpError(403, 'Manage Messages permission is required to purge messages');
    }

    const messageIds = await purgeMessages(ctx.prisma, {
      channelId,
      count,
      userId,
      uploadDir: ctx.config.uploadDir,
    });

    if (messageIds.length > 0) {
      await ctx.bus.publish({
        op: 'MESSAGE_BULK_DELETE',
        d: { channelId, messageIds },
        audience: ctx.guild.channelMessageAudience(channel),
      });

      await recordAuditLog(ctx.prisma, {
        guildId: await ctx.guild.ensureGuild(),
        actorId: req.auth!.user.id,
        action: 'MESSAGES_PURGE',
        target: `#${channel.name}`,
        details: { count: messageIds.length, targetUserId: userId },
        ipAddress: req.ip,
      });
    }

    return { purgedCount: messageIds.length, messageIds };
  });

  app.get('/api/channels/:channelId/pins', { preHandler: requireAuth }, async (req) => {
    const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
    const channel = await ctx.guild.getChannelDTO(channelId);
    const viewer = {
      userId: req.auth!.user.id,
      roleIds: req.auth!.member.roleIds,
      defaultRoleId: req.auth!.member.defaultRoleId,
    };
    if (!channel || !canViewChannel(req.auth!.member.permissions, channel, viewer)) {
      throw new HttpError(404, 'Channel not found');
    }
    if (!canReadChannelMessages(req.auth!.member.permissions, channel, viewer)) {
      throw new HttpError(403, 'Connect to Voice permission is required to read messages in this voice room');
    }
    const isDm = channel.type === 'DM' || channel.type === 'GROUP_DM';
    const participant = isDm
      ? await ctx.prisma.channelParticipant.findUnique({
          where: { channelId_userId: { channelId, userId: req.auth!.user.id } },
          select: { clearedAt: true },
        })
      : null;
    const pins = await listPinnedMessages(ctx.prisma, channelId, {
      viewerUserId: req.auth!.user.id,
      clearedAt: participant?.clearedAt ?? null,
    });
    return { messages: pins };
  });

  app.get('/api/messages/search', { preHandler: requireAuth }, async (req) => {
    const { q, channelId, limit } = parse(
      z.object({
        q: z.string().trim().min(1).max(120),
        channelId: z.string().uuid().optional(),
        limit: z.coerce.number().int().min(1).max(50).default(25),
      }),
      req.query,
    );

    const guildId = await ctx.guild.ensureGuild();
    const allChannels = await ctx.prisma.channel.findMany({
      where: { guildId, ...(channelId ? { id: channelId } : {}) },
      include: CHANNEL_ACCESS_INCLUDE,
    });

    const viewer = {
      userId: req.auth!.user.id,
      roleIds: req.auth!.member.roleIds,
      defaultRoleId: req.auth!.member.defaultRoleId,
    };
    const accessibleChannels = allChannels.filter((raw) => {
      if (
        (raw.type === 'DM' || raw.type === 'GROUP_DM') &&
        raw.participants.some((p) => p.userId === viewer.userId && p.hidden)
      ) {
        return false;
      }
      return canReadChannelMessages(req.auth!.member.permissions, toChannelDTO(raw), viewer);
    });
    const accessibleIds = accessibleChannels.map((c) => c.id);
    const clearedAtByChannelId = new Map<string, Date>();
    for (const ch of accessibleChannels) {
      if (ch.type === 'DM' || ch.type === 'GROUP_DM') {
        const participant = ch.participants.find((p) => p.userId === viewer.userId);
        if (participant?.clearedAt) {
          clearedAtByChannelId.set(ch.id, participant.clearedAt);
        }
      }
    }

    const messages = await searchAccessibleMessages(ctx.prisma, {
      channelIds: accessibleIds,
      query: q,
      limit,
      viewerUserId: viewer.userId,
      clearedAtByChannelId,
    });
    return { messages };
  });

  app.post('/api/channels', { preHandler: requirePermission(Permissions.MANAGE_CHANNELS) }, async (req, reply) => {
    const input = parse(createChannelSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();
    const cat = await ctx.prisma.category.findFirst({ where: { id: input.categoryId, guildId } });
    if (!cat) throw new HttpError(400, 'Unknown category');

    const position = await ctx.prisma.channel.count({ where: { guildId, categoryId: input.categoryId } });

    const uniqueUserIds = Array.from(new Set(input.participantIds ?? []));
    const uniqueManagerIds =
      input.type === 'VOICE_STAGE' && input.managerUserIds
        ? Array.from(new Set(input.managerUserIds))
        : [];
    const validOverwrites = input.permissionOverwrites?.length
      ? await resolveValidChannelOverwrites(ctx.prisma, guildId, input.permissionOverwrites)
      : [];

    const supportsBots = channelSupportsBotResponses(input.type);
    let resolvedBotId: string | null = null;
    if (supportsBots && input.botId) {
      const botExists = await ctx.prisma.botConfig.findFirst({
        where: { id: input.botId, guildId },
        select: { id: true },
      });
      if (!botExists) throw new HttpError(400, 'Selected bot not found');
      resolvedBotId = botExists.id;
    }
    const resolvedRequireMention = supportsBots
      ? (input.botRequireMention ?? true)
      : true;

    const channel = await ctx.prisma.channel.create({
      data: {
        guildId,
        name: input.name,
        topic: input.topic,
        type: input.type,
        isPrivate: input.isPrivate,
        allowAiAgents: input.allowAiAgents ?? !input.isPrivate,
        botId: resolvedBotId,
        botRequireMention: resolvedRequireMention,
        categoryId: input.categoryId,
        position,
        ...(uniqueUserIds.length > 0
          ? {
              participants: {
                createMany: {
                  data: uniqueUserIds.map((userId) => ({ userId })),
                },
              },
            }
          : {}),
        ...(uniqueManagerIds.length > 0
          ? {
              managers: {
                createMany: {
                  data: uniqueManagerIds.map((userId) => ({ userId })),
                },
              },
            }
          : {}),
        ...(validOverwrites.length > 0
          ? {
              permissionOverwrites: {
                createMany: {
                  data: validOverwrites.map((o) => ({
                    targetType: o.targetType,
                    targetId: o.targetId,
                    allow: o.allow,
                    deny: o.deny,
                  })),
                },
              },
            }
          : {}),
      },
      include: CHANNEL_ACCESS_INCLUDE,
    });
    const dto = toChannelDTO(channel);
    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: req.auth!.user.id,
      action: 'CHANNEL_CREATE',
      target: `#${channel.name}`,
      details: { type: channel.type, isPrivate: channel.isPrivate },
      ipAddress: req.ip,
    });
    await ctx.bus.publish({
      op: 'CHANNEL_CREATE',
      d: { channel: dto },
      audience: ctx.guild.channelAudience(dto),
    });
    return reply.code(201).send({ channel: dto });
  });

  /* ----------------------------- Categories ----------------------------- */

  app.post('/api/categories', { preHandler: requirePermission(Permissions.MANAGE_CHANNELS) }, async (req, reply) => {
    const input = parse(createCategorySchema, req.body);
    const guildId = await ctx.guild.ensureGuild();
    const position = await ctx.prisma.category.count({ where: { guildId } });

    const category = await ctx.prisma.category.create({
      data: {
        guildId,
        name: input.name,
        position,
      },
    });

    const dto = toCategoryDTO(category);
    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: req.auth!.user.id,
      action: 'CATEGORY_CREATE',
      target: category.name,
      ipAddress: req.ip,
    });
    await ctx.bus.publish({
      op: 'CATEGORY_UPSERT',
      d: { category: dto },
      audience: { type: 'all' },
    });
    return reply.code(201).send({ category: dto });
  });

  app.patch('/api/categories/reorder', { preHandler: requirePermission(Permissions.MANAGE_CHANNELS) }, async (req) => {
    const input = parse(reorderCategoriesSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();

    const existingCategories = await ctx.prisma.category.findMany({
      where: { guildId },
      select: { id: true },
    });
    const existingIds = new Set(existingCategories.map((c) => c.id));
    const allValid =
      input.categoryIds.length === existingCategories.length &&
      input.categoryIds.every((id) => existingIds.has(id));
    if (!allValid) {
      throw new HttpError(400, 'Invalid category list: must contain all guild categories');
    }

    await ctx.prisma.$transaction(
      input.categoryIds.map((id, index) =>
        ctx.prisma.category.update({
          where: { id },
          data: { position: index },
        }),
      ),
    );

    const updated = await ctx.prisma.category.findMany({
      where: { guildId },
      orderBy: { position: 'asc' },
    });
    const dtos = updated.map(toCategoryDTO);

    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: req.auth!.user.id,
      action: 'CATEGORY_REORDER',
      target: 'Categories reordered',
      ipAddress: req.ip,
    });
    await ctx.bus.publish({
      op: 'CATEGORIES_REORDER',
      d: { categories: dtos },
      audience: { type: 'all' },
    });

    return { categories: dtos };
  });

  app.patch('/api/categories/:categoryId', { preHandler: requirePermission(Permissions.MANAGE_CHANNELS) }, async (req) => {
    const { categoryId } = parse(z.object({ categoryId: z.string().uuid() }), req.params);
    const input = parse(updateCategorySchema, req.body);
    const guildId = await ctx.guild.ensureGuild();

    const existing = await ctx.prisma.category.findFirst({
      where: { id: categoryId, guildId },
    });
    if (!existing) throw new HttpError(404, 'Category not found');

    const updated = await ctx.prisma.category.update({
      where: { id: categoryId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.position !== undefined ? { position: input.position } : {}),
      },
    });

    const dto = toCategoryDTO(updated);
    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: req.auth!.user.id,
      action: 'CATEGORY_UPDATE',
      target: updated.name,
      ipAddress: req.ip,
    });
    await ctx.bus.publish({
      op: 'CATEGORY_UPSERT',
      d: { category: dto },
      audience: { type: 'all' },
    });

    return { category: dto };
  });

  app.delete('/api/categories/:categoryId', { preHandler: requirePermission(Permissions.MANAGE_CHANNELS) }, async (req) => {
    const { categoryId } = parse(z.object({ categoryId: z.string().uuid() }), req.params);
    const guildId = await ctx.guild.ensureGuild();

    const totalCategories = await ctx.prisma.category.count({ where: { guildId } });
    if (totalCategories <= 1) {
      throw new HttpError(400, 'Cannot delete the only category in the guild');
    }

    const existing = await ctx.prisma.category.findFirst({
      where: { id: categoryId, guildId },
    });
    if (!existing) throw new HttpError(404, 'Category not found');

    const targetCategory = await ctx.prisma.category.findFirst({
      where: { guildId, id: { not: categoryId } },
      orderBy: { position: 'asc' },
    });

    if (targetCategory) {
      await ctx.prisma.channel.updateMany({
        where: { guildId, categoryId },
        data: { categoryId: targetCategory.id },
      });
    }

    await ctx.prisma.category.delete({ where: { id: categoryId } });

    const fallbackCategoryId = targetCategory?.id ?? null;

    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: req.auth!.user.id,
      action: 'CATEGORY_DELETE',
      target: existing.name,
      ipAddress: req.ip,
    });
    await ctx.bus.publish({
      op: 'CATEGORY_DELETE',
      d: { categoryId, fallbackCategoryId },
      audience: { type: 'all' },
    });

    return { ok: true, fallbackCategoryId };
  });

  /* ----------------------------- Invites ----------------------------- */

  app.post('/api/invites', { preHandler: requirePermission(Permissions.CREATE_INVITES) }, async (req, reply) => {
    const input = parse(createInviteSchema, req.body ?? {});
    const guildId = await ctx.guild.ensureGuild();
    const invite = await ctx.prisma.invite.create({
      data: {
        guildId,
        code: createInviteCode(ctx.keys.invite),
        creatorId: req.auth!.user.id,
        maxUses: input.maxUses ?? null,
        expiresAt: input.expiresInHours ? new Date(Date.now() + input.expiresInHours * 3_600_000) : null,
      },
    });

    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: req.auth!.user.id,
      action: 'INVITE_CREATE',
      target: invite.code.slice(0, 10) + '...',
      details: { maxUses: invite.maxUses, expiresInHours: input.expiresInHours },
      ipAddress: req.ip,
    });

    const baseUrl = resolvePublicBaseUrl(req, ctx);

    return reply.code(201).send({
      code: invite.code,
      url: `${baseUrl}/register?invite=${encodeURIComponent(invite.code)}`,
      maxUses: invite.maxUses,
      expiresAt: invite.expiresAt?.toISOString() ?? null,
    });
  });

  app.get(
    '/api/invites/:code',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req) => {
      const { code } = parse(z.object({ code: z.string().max(256) }), req.params);
      const invalid = { valid: false as const };
      if (!isInviteSignatureValid(ctx.keys.invite, code)) return invalid;
      const invite = await ctx.prisma.invite.findUnique({ where: { code }, include: { guild: { select: { name: true } } } });
      if (
        !invite ||
        invite.revokedAt ||
        (invite.expiresAt && invite.expiresAt <= new Date()) ||
        (invite.maxUses !== null && invite.uses >= invite.maxUses)
      ) {
        return invalid;
      }
      return { valid: true as const, guildName: invite.guild.name };
    },
  );

  // Exposed for future admin tooling: quick permission probe.
  app.get('/api/permissions/me', { preHandler: requireAuth }, async (req) => {
    const perms = req.auth!.member.permissions;
    return Object.fromEntries(Object.entries(Permissions).map(([k, bit]) => [k, hasPermission(perms, bit)]));
  });
}
