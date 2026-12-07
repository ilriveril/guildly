import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  Permissions,
  banMemberSchema,
  canViewChannel,
  computePermissions,
  createPasswordResetSchema,
  disbandGuildSchema,
  reorderUserCategoriesSchema,
  reorderUserChannelsSchema,
  updateChannelSchema,
  updateGuildSchema,
  updateProfileSchema,
  updateUserCategoryPreferenceSchema,
  updateUserChannelPreferenceSchema,
  type GuildDTO,
  type GuildBanDTO,
  type GuildMemberAccountDTO,
  type GuildMemberAccountStatus,
  type PasswordResetLinkDTO,
  hasPermission,
} from '@guildly/shared';
import type { AppContext } from '../../context';
import { randomToken, sha256 } from '../../auth/crypto';
import { listAuditLogs, recordAuditLog } from '../../services/audit';
import { deleteAttachmentsForChannel } from '../../services/attachments';
import { CHANNEL_ACCESS_INCLUDE } from '../../services/guild';
import { deleteUserNotificationSoundFiles } from '../../services/notification-sounds';
import { deleteUserEntrySoundFiles } from '../../services/entry-sounds';
import {
  toChannelDTO,
  toSelfUser,
  toUserCategoryPreferenceDTO,
  toUserChannelPreferenceDTO,
} from '../../services/serializers';
import { HttpError, SESSION_COOKIE, makeAuthGuards, parse, resolvePublicBaseUrl } from '../auth';

export async function settingsRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requireAuth, requirePermission } = makeAuthGuards(ctx);

  /** Updates sovereign guild name, description, icon, and/or configurable limits. */
  app.patch('/api/guild', { preHandler: requirePermission(Permissions.MANAGE_GUILD) }, async (req) => {
    const input = parse(updateGuildSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();

    const updated = await ctx.prisma.guild.update({
      where: { id: guildId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.iconUrl !== undefined ? { iconUrl: input.iconUrl } : {}),
      },
    });

    const limits = input.limits
      ? await ctx.guild.updateLimits(input.limits)
      : await ctx.guild.getLimits();

    const dto: GuildDTO = {
      id: updated.id,
      name: updated.name,
      description: updated.description,
      iconUrl: updated.iconUrl,
      limits,
    };

    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: req.auth!.user.id,
      action: 'GUILD_UPDATE',
      target: updated.name,
      details: {
        name: updated.name,
        description: updated.description,
        iconUrl: updated.iconUrl,
        ...(input.limits ? { limits } : {}),
      },
      ipAddress: req.ip,
    });

    await ctx.bus.publish({
      op: 'GUILD_UPDATE',
      d: { guild: dto },
      audience: { type: 'all' },
    });

    return { guild: dto };
  });

  /**
   * Disbands the sovereign guild and resets the instance to factory initial setup.
   * Only the instance owner (isInstanceAdmin: true) can perform this.
   */
  app.post('/api/guild/disband', { preHandler: requireAuth }, async (req, reply) => {
    if (!req.auth!.user.isInstanceAdmin) {
      throw new HttpError(403, 'Only the instance owner can disband the guild');
    }

    const input = parse(disbandGuildSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();
    const currentGuild = await ctx.prisma.guild.findUniqueOrThrow({
      where: { id: guildId },
    });

    if (
      input.confirmPhrase.trim().toLowerCase() !== currentGuild.name.trim().toLowerCase() &&
      input.confirmPhrase.trim() !== 'DISBAND'
    ) {
      throw new HttpError(400, `Confirmation phrase must match "${currentGuild.name}" or "DISBAND"`);
    }

    // Record audit log before wiping (for syslog / stdout / console observers)
    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: req.auth!.user.id,
      action: 'GUILD_DISBAND',
      target: currentGuild.name,
      details: { resetBy: req.auth!.user.username },
      ipAddress: req.ip,
    }).catch(() => undefined);

    // Broadcast GUILD_RESET event to active WebSocket connections
    await ctx.bus
      .publish({
        op: 'GUILD_RESET',
        d: { reason: 'Guild has been disbanded by the instance owner' },
        audience: { type: 'all' },
      })
      .catch(() => undefined);

    // Perform complete instance factory reset
    await ctx.guild.disbandAndReset();

    // Clear session cookie so owner is logged out
    reply.clearCookie(SESSION_COOKIE, { path: '/' });

    return reply.send({ ok: true, needsSetup: true });
  });

  /** Updates a guild channel's general properties (name, topic, category, type). Stage hosts may edit name & topic of their hosted stage. */
  app.patch(
    '/api/channels/:channelId',
    { preHandler: requireAuth },
    async (req) => {
      const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
      const input = parse(updateChannelSchema, req.body);
      const guildId = await ctx.guild.ensureGuild();

      const existing = await ctx.prisma.channel.findFirst({
        where: { id: channelId, guildId, type: { notIn: ['DM', 'GROUP_DM'] } },
        include: { managers: { select: { userId: true } } },
      });
      if (!existing) throw new HttpError(404, 'Channel not found');

      const hasManageChannels =
        hasPermission(req.auth!.member.permissions, Permissions.ADMINISTRATOR) ||
        hasPermission(req.auth!.member.permissions, Permissions.MANAGE_CHANNELS);
      const isStageHost =
        existing.type === 'VOICE_STAGE' &&
        existing.managers.some((m) => m.userId === req.auth!.user.id);

      if (!hasManageChannels && !isStageHost) {
        throw new HttpError(403, 'Missing permission to update channel');
      }

      if (!hasManageChannels) {
        if (input.categoryId !== undefined && input.categoryId !== existing.categoryId) {
          throw new HttpError(403, 'Only guild channel managers can change channel category');
        }
        if (input.type !== undefined && input.type !== existing.type) {
          throw new HttpError(403, 'Only guild channel managers can change channel type');
        }
      }

      let nextPosition: number | undefined;
      if (input.categoryId !== undefined && input.categoryId !== existing.categoryId) {
        const cat = await ctx.prisma.category.findFirst({
          where: { id: input.categoryId, guildId },
        });
        if (!cat) throw new HttpError(400, 'Unknown category');
        nextPosition = await ctx.prisma.channel.count({
          where: { guildId, categoryId: input.categoryId },
        });
      }

      const nextTopic =
        input.topic !== undefined
          ? input.topic && input.topic.length > 0
            ? input.topic
            : null
          : undefined;

      const updated = await ctx.prisma.channel.update({
        where: { id: existing.id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(nextTopic !== undefined ? { topic: nextTopic } : {}),
          ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
          ...(nextPosition !== undefined ? { position: nextPosition } : {}),
          ...(input.type !== undefined ? { type: input.type } : {}),
          ...(input.type === 'ANNOUNCEMENT' ? { botId: null, botRequireMention: true } : {}),
        },
        include: CHANNEL_ACCESS_INCLUDE,
      });

      if (existing.type === 'VOICE_STAGE' && updated.type !== 'VOICE_STAGE') {
        const states = ctx.voice.removeChannel(existing.id);
        await ctx.bus.publish({
          op: 'VOICE_STATE_UPDATE',
          d: { states },
          audience: { type: 'all' },
        });
        const clearedMusic = ctx.music.clearEmptyChannel(existing.id);
        if (clearedMusic) {
          await ctx.bus.publish({
            op: 'VOICE_MUSIC_UPDATE',
            d: { channelId: existing.id, state: clearedMusic },
            audience: { type: 'all' },
          });
        }
      }

      const dto = toChannelDTO(updated);

      await recordAuditLog(ctx.prisma, {
        guildId,
        actorId: req.auth!.user.id,
        action: 'CHANNEL_UPDATE',
        target: `#${updated.name}`,
        details: {
          ...(input.name !== undefined ? { name: updated.name } : {}),
          ...(nextTopic !== undefined ? { topic: updated.topic } : {}),
          ...(input.categoryId !== undefined ? { categoryId: updated.categoryId } : {}),
          ...(input.type !== undefined ? { type: updated.type } : {}),
        },
        ipAddress: req.ip,
      });

      await ctx.bus.publish({
        op: 'CHANNEL_UPDATE',
        d: { channel: dto },
        audience: ctx.guild.channelAudience(dto),
      });

      return { channel: dto };
    },
  );

  /** Deletes a guild channel (excluding #general). */
  app.delete(
    '/api/channels/:channelId',
    { preHandler: requirePermission(Permissions.MANAGE_CHANNELS) },
    async (req) => {
      const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
      const guildId = await ctx.guild.ensureGuild();

      const existing = await ctx.prisma.channel.findFirst({
        where: { id: channelId, guildId, type: { notIn: ['DM', 'GROUP_DM'] } },
      });
      if (!existing) throw new HttpError(404, 'Channel not found');
      if (existing.name === 'general') {
        throw new HttpError(400, 'The default #general channel cannot be deleted');
      }

      // Clean up physical attachments on disk before database cascade deletes attachment rows
      await deleteAttachmentsForChannel(ctx.prisma, ctx.config.uploadDir, existing.id);

      await ctx.prisma.channel.delete({ where: { id: existing.id } });
      const states = ctx.voice.removeChannel(existing.id);
      ctx.music.clearEmptyChannel(existing.id);

      await recordAuditLog(ctx.prisma, {
        guildId,
        actorId: req.auth!.user.id,
        action: 'CHANNEL_DELETE',
        target: `#${existing.name}`,
        details: { type: existing.type },
        ipAddress: req.ip,
      });

      await ctx.bus.publish({
        op: 'CHANNEL_DELETE',
        d: { channelId: existing.id },
        audience: { type: 'all' },
      });
      await ctx.bus.publish({
        op: 'VOICE_STATE_UPDATE',
        d: { states },
        audience: { type: 'all' },
      });

      return { ok: true };
    },
  );

  /** Updates the current member's display name, bio, avatar, banner, and/or guild nickname. */
  app.patch('/api/profile', { preHandler: requireAuth }, async (req) => {
    const input = parse(updateProfileSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();
    const userId = req.auth!.user.id;

    const needsUserUpdate =
      input.displayName !== undefined ||
      input.bio !== undefined ||
      input.avatarUrl !== undefined ||
      input.bannerUrl !== undefined;
    const updatedUser = needsUserUpdate
      ? await ctx.prisma.user.update({
          where: { id: userId },
          data: {
            ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
            ...(input.bio !== undefined
              ? { bio: input.bio && input.bio.length > 0 ? input.bio : null }
              : {}),
            ...(input.avatarUrl !== undefined ? { avatarUrl: input.avatarUrl } : {}),
            ...(input.bannerUrl !== undefined ? { bannerUrl: input.bannerUrl } : {}),
          },
        })
      : req.auth!.user;

    if (input.nickname !== undefined) {
      await ctx.prisma.guildMember.update({
        where: { guildId_userId: { guildId, userId } },
        data: { nickname: input.nickname && input.nickname.length > 0 ? input.nickname : null },
      });
    }

    const memberDto = await ctx.guild.getMemberDTO(userId);
    if (memberDto) {
      await ctx.bus.publish({
        op: 'MEMBER_UPDATE',
        d: { member: memberDto },
        audience: { type: 'all' },
      });
    }

    return {
      self: toSelfUser(updatedUser),
      member: memberDto,
    };
  });

  async function listUserChannelPreferences(userId: string) {
    const rows = await ctx.prisma.userChannelPreference.findMany({
      where: { userId },
    });
    return rows.map(toUserChannelPreferenceDTO);
  }

  async function listUserCategoryPreferences(userId: string) {
    const rows = await ctx.prisma.userCategoryPreference.findMany({
      where: { userId },
    });
    return rows.map(toUserCategoryPreferenceDTO);
  }

  /** Updates a single channel's per-user visibility (hidden) and/or custom sort position. */
  app.patch('/api/me/channel-preferences/:channelId', { preHandler: requireAuth }, async (req) => {
    const userId = req.auth!.user.id;
    const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
    const input = parse(updateUserChannelPreferenceSchema, req.body);

    const channel = await ctx.guild.getChannelDTO(channelId);
    const viewer = {
      userId,
      roleIds: req.auth!.member.roleIds,
      defaultRoleId: req.auth!.member.defaultRoleId,
    };
    if (
      !channel ||
      channel.type === 'DM' ||
      channel.type === 'GROUP_DM' ||
      !canViewChannel(req.auth!.member.permissions, channel, viewer)
    ) {
      throw new HttpError(404, 'Channel not found');
    }

    const existing = await ctx.prisma.userChannelPreference.findUnique({
      where: { userId_channelId: { userId, channelId } },
    });
    const nextHidden = input.hidden ?? existing?.hidden ?? false;
    const nextPosition = input.position !== undefined ? input.position : (existing?.position ?? null);

    if (!nextHidden && nextPosition === null) {
      await ctx.prisma.userChannelPreference.deleteMany({
        where: { userId, channelId },
      });
    } else {
      await ctx.prisma.userChannelPreference.upsert({
        where: { userId_channelId: { userId, channelId } },
        create: {
          userId,
          channelId,
          hidden: nextHidden,
          position: nextPosition,
        },
        update: {
          hidden: nextHidden,
          position: nextPosition,
        },
      });
    }

    const preferences = await listUserChannelPreferences(userId);
    await ctx.bus.publish({
      op: 'USER_CHANNEL_PREFERENCES_UPDATE',
      d: { preferences },
      audience: { type: 'user', userId },
    });

    return { preferences };
  });

  /** Persists a custom per-user channel order for the provided guild channel IDs. */
  app.put('/api/me/channel-preferences/reorder', { preHandler: requireAuth }, async (req) => {
    const userId = req.auth!.user.id;
    const input = parse(reorderUserChannelsSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();

    const uniqueIds = Array.from(new Set(input.channelIds));
    if (uniqueIds.length !== input.channelIds.length) {
      throw new HttpError(400, 'Duplicate channel IDs are not allowed');
    }

    const rawChannels = await ctx.prisma.channel.findMany({
      where: {
        guildId,
        id: { in: uniqueIds },
        type: { notIn: ['DM', 'GROUP_DM'] },
      },
      include: CHANNEL_ACCESS_INCLUDE,
    });
    const viewer = {
      userId,
      roleIds: req.auth!.member.roleIds,
      defaultRoleId: req.auth!.member.defaultRoleId,
    };
    const viewableSet = new Set(
      rawChannels
        .map(toChannelDTO)
        .filter((c) => canViewChannel(req.auth!.member.permissions, c, viewer))
        .map((c) => c.id),
    );
    if (viewableSet.size !== uniqueIds.length) {
      throw new HttpError(400, 'One or more channels are invalid or inaccessible');
    }

    await ctx.prisma.$transaction(
      uniqueIds.map((channelId, index) =>
        ctx.prisma.userChannelPreference.upsert({
          where: { userId_channelId: { userId, channelId } },
          create: {
            userId,
            channelId,
            hidden: false,
            position: index,
          },
          update: {
            position: index,
          },
        }),
      ),
    );

    const preferences = await listUserChannelPreferences(userId);
    await ctx.bus.publish({
      op: 'USER_CHANNEL_PREFERENCES_UPDATE',
      d: { preferences },
      audience: { type: 'user', userId },
    });

    return { preferences };
  });

  /** Updates a category's per-user visibility (hidden) and/or custom sort position. */
  app.patch('/api/me/category-preferences/:categoryId', { preHandler: requireAuth }, async (req) => {
    const userId = req.auth!.user.id;
    const { categoryId } = parse(z.object({ categoryId: z.string().uuid() }), req.params);
    const input = parse(updateUserCategoryPreferenceSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();

    const category = await ctx.prisma.category.findFirst({
      where: { id: categoryId, guildId },
      select: { id: true },
    });
    if (!category) {
      throw new HttpError(404, 'Category not found');
    }

    const existing = await ctx.prisma.userCategoryPreference.findUnique({
      where: { userId_categoryId: { userId, categoryId } },
    });
    const nextHidden = input.hidden ?? existing?.hidden ?? false;
    const nextPosition =
      input.position !== undefined ? input.position : (existing?.position ?? null);

    if (!nextHidden && nextPosition === null) {
      await ctx.prisma.userCategoryPreference.deleteMany({
        where: { userId, categoryId },
      });
    } else {
      await ctx.prisma.userCategoryPreference.upsert({
        where: { userId_categoryId: { userId, categoryId } },
        create: {
          userId,
          categoryId,
          hidden: nextHidden,
          position: nextPosition,
        },
        update: {
          hidden: nextHidden,
          position: nextPosition,
        },
      });
    }

    const preferences = await listUserCategoryPreferences(userId);
    await ctx.bus.publish({
      op: 'USER_CATEGORY_PREFERENCES_UPDATE',
      d: { preferences },
      audience: { type: 'user', userId },
    });

    return { preferences };
  });

  /** Persists a custom per-user category order for the provided guild category IDs. */
  app.put('/api/me/category-preferences/reorder', { preHandler: requireAuth }, async (req) => {
    const userId = req.auth!.user.id;
    const input = parse(reorderUserCategoriesSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();

    const uniqueIds = Array.from(new Set(input.categoryIds));
    if (uniqueIds.length !== input.categoryIds.length) {
      throw new HttpError(400, 'Duplicate category IDs are not allowed');
    }

    const foundCategories = await ctx.prisma.category.findMany({
      where: { guildId, id: { in: uniqueIds } },
      select: { id: true },
    });
    if (foundCategories.length !== uniqueIds.length) {
      throw new HttpError(400, 'One or more categories are invalid');
    }

    await ctx.prisma.$transaction(
      uniqueIds.map((categoryId, index) =>
        ctx.prisma.userCategoryPreference.upsert({
          where: { userId_categoryId: { userId, categoryId } },
          create: {
            userId,
            categoryId,
            hidden: false,
            position: index,
          },
          update: {
            position: index,
          },
        }),
      ),
    );

    const preferences = await listUserCategoryPreferences(userId);
    await ctx.bus.publish({
      op: 'USER_CATEGORY_PREFERENCES_UPDATE',
      d: { preferences },
      audience: { type: 'user', userId },
    });

    return { preferences };
  });

  /** Resets all personal channel & category visibility and order overrides back to guild defaults. */
  app.delete('/api/me/channel-preferences', { preHandler: requireAuth }, async (req) => {
    const userId = req.auth!.user.id;
    await ctx.prisma.userChannelPreference.deleteMany({ where: { userId } });
    await ctx.prisma.userCategoryPreference.deleteMany({ where: { userId } });

    await ctx.bus.publish({
      op: 'USER_CHANNEL_PREFERENCES_UPDATE',
      d: { preferences: [] },
      audience: { type: 'user', userId },
    });
    await ctx.bus.publish({
      op: 'USER_CATEGORY_PREFERENCES_UPDATE',
      d: { preferences: [] },
      audience: { type: 'user', userId },
    });

    return { preferences: [], categoryPreferences: [] };
  });

  /** Lists recent security & administrative audit log events. */
  app.get(
    '/api/audit-logs',
    { preHandler: requirePermission(Permissions.MANAGE_GUILD) },
    async () => {
      const guildId = await ctx.guild.ensureGuild();
      const logs = await listAuditLogs(ctx.prisma, guildId, 100);
      return { logs };
    },
  );

  /** Lists banned members of the guild. */
  app.get(
    '/api/guild/bans',
    { preHandler: requirePermission(Permissions.MODERATE_MEMBERS) },
    async (): Promise<{ bans: GuildBanDTO[] }> => {
      const guildId = await ctx.guild.ensureGuild();
      const bans = await ctx.prisma.guildBan.findMany({
        where: { guildId },
        include: {
          user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
          createdBy: { select: { id: true, username: true, displayName: true } },
        },
        orderBy: { createdAt: 'desc' },
      });

      return {
        bans: bans.map((b) => ({
          id: b.id,
          userId: b.user.id,
          username: b.user.username,
          displayName: b.user.displayName,
          avatarUrl: b.user.avatarUrl,
          reason: b.reason,
          bannedBy: b.createdBy,
          createdAt: b.createdAt.toISOString(),
        })),
      };
    },
  );

  /** Kicks a member from the guild. */
  app.delete(
    '/api/members/:userId/kick',
    { preHandler: requirePermission(Permissions.MODERATE_MEMBERS) },
    async (req) => {
      const { userId: targetUserId } = parse(z.object({ userId: z.string().uuid() }), req.params);
      const guildId = await ctx.guild.ensureGuild();

      if (req.auth!.user.id === targetUserId) {
        throw new HttpError(400, 'You cannot kick yourself');
      }

      const targetUser = await ctx.prisma.user.findUnique({ where: { id: targetUserId } });
      if (!targetUser) throw new HttpError(404, 'User not found');
      if (targetUser.isInstanceAdmin) {
        throw new HttpError(403, 'Cannot kick an instance administrator');
      }
      if (targetUser.isBot) {
        throw new HttpError(403, 'Cannot kick an AI agent. Manage AI agents via Bot Studio.');
      }

      const existingMember = await ctx.prisma.guildMember.findUnique({
        where: { guildId_userId: { guildId, userId: targetUserId } },
      });
      if (!existingMember) throw new HttpError(404, 'User is not a member of this guild');

      // 1. Delete membership & active sessions
      await ctx.prisma.guildMember.delete({ where: { id: existingMember.id } });
      await ctx.prisma.session.deleteMany({ where: { userId: targetUserId } });

      // 2. Broadcast eviction across realtime gateway (evicts sockets)
      await ctx.bus.publish({
        op: 'MEMBER_REMOVE',
        d: { userId: targetUserId },
        audience: { type: 'all' },
      });

      // 3. Record audit log
      await recordAuditLog(ctx.prisma, {
        guildId,
        actorId: req.auth!.user.id,
        action: 'MEMBER_KICK',
        target: `@${targetUser.username}`,
        details: { userId: targetUserId, displayName: targetUser.displayName },
        ipAddress: req.ip,
      });

      return { ok: true };
    },
  );

  /** Bans a member from the guild and revokes all active sessions. */
  app.post(
    '/api/members/:userId/ban',
    { preHandler: requirePermission(Permissions.MODERATE_MEMBERS) },
    async (req) => {
      const { userId: targetUserId } = parse(z.object({ userId: z.string().uuid() }), req.params);
      const input = parse(banMemberSchema, req.body ?? {});
      const guildId = await ctx.guild.ensureGuild();

      if (req.auth!.user.id === targetUserId) {
        throw new HttpError(400, 'You cannot ban yourself');
      }

      const targetUser = await ctx.prisma.user.findUnique({ where: { id: targetUserId } });
      if (!targetUser) throw new HttpError(404, 'User not found');
      if (targetUser.isInstanceAdmin) {
        throw new HttpError(403, 'Cannot ban an instance administrator');
      }
      if (targetUser.isBot) {
        throw new HttpError(403, 'Cannot ban an AI agent. Manage AI agents via Bot Studio.');
      }

      // 1. Upsert GuildBan
      await ctx.prisma.guildBan.upsert({
        where: { guildId_userId: { guildId, userId: targetUserId } },
        create: {
          guildId,
          userId: targetUserId,
          createdById: req.auth!.user.id,
          reason: input.reason ?? null,
        },
        update: {
          reason: input.reason ?? null,
          createdById: req.auth!.user.id,
        },
      });

      // 2. Delete membership if present
      await ctx.prisma.guildMember.deleteMany({
        where: { guildId, userId: targetUserId },
      });

      // 3. Terminate all active sessions immediately
      await ctx.prisma.session.deleteMany({
        where: { userId: targetUserId },
      });

      // 4. Broadcast eviction across realtime gateway
      await ctx.bus.publish({
        op: 'MEMBER_REMOVE',
        d: { userId: targetUserId },
        audience: { type: 'all' },
      });

      // 5. Record audit log
      await recordAuditLog(ctx.prisma, {
        guildId,
        actorId: req.auth!.user.id,
        action: 'MEMBER_BAN',
        target: `@${targetUser.username}`,
        details: { userId: targetUserId, displayName: targetUser.displayName, reason: input.reason },
        ipAddress: req.ip,
      });

      return { ok: true };
    },
  );

  /** Unbans a previously banned user. */
  app.delete(
    '/api/guild/bans/:userId',
    { preHandler: requirePermission(Permissions.MODERATE_MEMBERS) },
    async (req) => {
      const { userId: targetUserId } = parse(z.object({ userId: z.string().uuid() }), req.params);
      const guildId = await ctx.guild.ensureGuild();

      const ban = await ctx.prisma.guildBan.findUnique({
        where: { guildId_userId: { guildId, userId: targetUserId } },
        include: { user: { select: { username: true } } },
      });
      if (!ban) throw new HttpError(404, 'Ban record not found');

      await ctx.prisma.guildBan.delete({ where: { id: ban.id } });

      await recordAuditLog(ctx.prisma, {
        guildId,
        actorId: req.auth!.user.id,
        action: 'MEMBER_UNBAN',
        target: `@${ban.user.username}`,
        details: { userId: targetUserId },
        ipAddress: req.ip,
      });

      return { ok: true };
    },
  );

  /** Lists all accounts on the instance for governance (active, kicked, banned). */
  app.get(
    '/api/guild/members/governance',
    { preHandler: requireAuth },
    async (req): Promise<{ members: GuildMemberAccountDTO[] }> => {
      const canGovern =
        hasPermission(req.auth!.member.permissions, Permissions.MODERATE_MEMBERS) ||
        hasPermission(req.auth!.member.permissions, Permissions.MANAGE_GUILD) ||
        req.auth!.user.isInstanceAdmin;

      if (!canGovern) {
        throw new HttpError(403, 'Missing permission to govern guild members');
      }

      const guildId = await ctx.guild.ensureGuild();
      const now = new Date();
      const users = await ctx.prisma.user.findMany({
        where: { isBot: false },
        include: {
          memberships: {
            where: { guildId },
            include: { roles: { select: { id: true, permissions: true } } },
          },
          bansReceived: {
            where: { guildId },
            include: { createdBy: { select: { id: true, username: true, displayName: true } } },
          },
          passwordResetTokens: {
            where: { usedAt: null, expiresAt: { gt: now } },
            orderBy: { expiresAt: 'desc' },
            take: 1,
            select: { expiresAt: true },
          },
        },
        orderBy: { createdAt: 'desc' },
      });

      const members: GuildMemberAccountDTO[] = users.map((u) => {
        const ban = u.bansReceived[0];
        const member = u.memberships[0];
        const effectivePerms = member
          ? computePermissions(member.roles.map((r) => r.permissions))
          : 0n;
        const hasAdminPermission =
          u.isInstanceAdmin || hasPermission(effectivePerms, Permissions.ADMINISTRATOR);
        const activeReset = u.passwordResetTokens[0];

        let status: GuildMemberAccountStatus = 'kicked';
        if (ban) {
          status = 'banned';
        } else if (member) {
          status = 'active';
        }

        return {
          id: u.id,
          username: u.username,
          displayName: u.displayName,
          avatarUrl: u.avatarUrl,
          status,
          isInstanceAdmin: u.isInstanceAdmin,
          hasAdminPermission,
          totpEnabled: u.totpEnabled,
          activePasswordResetExpiresAt: activeReset ? activeReset.expiresAt.toISOString() : null,
          isBot: u.isBot,
          createdAt: u.createdAt.toISOString(),
          joinedAt: member ? member.joinedAt.toISOString() : null,
          nickname: member ? member.nickname : null,
          roleIds: member ? member.roles.map((r) => r.id) : [],
          ban: ban
            ? {
                id: ban.id,
                reason: ban.reason,
                bannedBy: ban.createdBy,
                createdAt: ban.createdAt.toISOString(),
              }
            : null,
        };
      });

      return { members };
    },
  );

  /** Permanently purges/deletes a user account from the instance and frees the username. */
  app.delete(
    '/api/members/:userId/purge',
    { preHandler: requireAuth },
    async (req) => {
      const canPurge =
        hasPermission(req.auth!.member.permissions, Permissions.MANAGE_GUILD) ||
        req.auth!.user.isInstanceAdmin;
      if (!canPurge) {
        throw new HttpError(403, 'Only administrators can permanently purge accounts');
      }

      const { userId: targetUserId } = parse(z.object({ userId: z.string().uuid() }), req.params);
      if (req.auth!.user.id === targetUserId) {
        throw new HttpError(400, 'You cannot purge your own account');
      }

      const targetUser = await ctx.prisma.user.findUnique({ where: { id: targetUserId } });
      if (!targetUser) throw new HttpError(404, 'User not found');
      if (targetUser.isInstanceAdmin) {
        throw new HttpError(403, 'Cannot purge an instance administrator');
      }
      if (targetUser.isBot) {
        throw new HttpError(403, 'Cannot purge an AI agent via this endpoint. Use Bot Studio.');
      }

      const guildId = await ctx.guild.ensureGuild();

      // Clean up private notification & entry sound files on disk before cascading user delete
      await deleteUserNotificationSoundFiles(ctx.prisma, ctx.config.uploadDir, targetUserId);
      await deleteUserEntrySoundFiles(ctx.prisma, ctx.config.uploadDir, targetUserId);

      // Delete user: foreign keys with onDelete: Cascade will purge sessions, memberships, bans, push subscriptions, reactions, etc.
      await ctx.prisma.user.delete({ where: { id: targetUserId } });

      // Broadcast eviction across realtime gateway
      await ctx.bus.publish({
        op: 'MEMBER_REMOVE',
        d: { userId: targetUserId },
        audience: { type: 'all' },
      });

      // Record audit log
      await recordAuditLog(ctx.prisma, {
        guildId,
        actorId: req.auth!.user.id,
        action: 'MEMBER_PURGE',
        target: `@${targetUser.username}`,
        details: { userId: targetUserId, displayName: targetUser.displayName },
        ipAddress: req.ip,
      });

      return { ok: true, username: targetUser.username };
    },
  );

  /** Re-admits / restores a kicked user back into the guild. */
  app.post(
    '/api/members/:userId/restore',
    { preHandler: requireAuth },
    async (req) => {
      const canRestore =
        hasPermission(req.auth!.member.permissions, Permissions.MODERATE_MEMBERS) ||
        hasPermission(req.auth!.member.permissions, Permissions.MANAGE_GUILD) ||
        req.auth!.user.isInstanceAdmin;
      if (!canRestore) {
        throw new HttpError(403, 'Missing permission to restore guild members');
      }

      const { userId: targetUserId } = parse(z.object({ userId: z.string().uuid() }), req.params);
      const targetUser = await ctx.prisma.user.findUnique({ where: { id: targetUserId } });
      if (!targetUser) throw new HttpError(404, 'User not found');

      const guildId = await ctx.guild.ensureGuild();

      const ban = await ctx.prisma.guildBan.findUnique({
        where: { guildId_userId: { guildId, userId: targetUserId } },
      });
      if (ban) {
        throw new HttpError(400, 'User is currently banned. Revoke their ban before restoring.');
      }

      const existingMember = await ctx.prisma.guildMember.findUnique({
        where: { guildId_userId: { guildId, userId: targetUserId } },
      });
      if (existingMember) {
        throw new HttpError(400, 'User is already an active member of this guild');
      }

      // Add to guild with default role
      await ctx.guild.addMember(targetUser);

      const memberDto = await ctx.guild.getMemberDTO(targetUserId);
      if (memberDto) {
        await ctx.bus.publish({
          op: 'MEMBER_JOIN',
          d: { member: memberDto },
          audience: { type: 'all' },
        });
      }

      // Record audit log
      await recordAuditLog(ctx.prisma, {
        guildId,
        actorId: req.auth!.user.id,
        action: 'MEMBER_RESTORE',
        target: `@${targetUser.username}`,
        details: { userId: targetUserId, displayName: targetUser.displayName },
        ipAddress: req.ip,
      });

      return { ok: true, member: memberDto };
    },
  );

  /**
   * Generates a single-use, short-lived password reset link for a member.
   * - Instance Owner (`isInstanceAdmin`) may reset any non-bot, non-banned account (except self).
   * - Admins (`Permissions.ADMINISTRATOR`) may reset non-admin accounts only.
   */
  app.post(
    '/api/members/:userId/password-reset',
    { preHandler: requireAuth, config: { rateLimit: { max: 20, timeWindow: '15 minutes' } } },
    async (req, reply): Promise<PasswordResetLinkDTO> => {
      const callerIsOwner = req.auth!.user.isInstanceAdmin;
      const callerIsAdmin =
        callerIsOwner || hasPermission(req.auth!.member.permissions, Permissions.ADMINISTRATOR);
      if (!callerIsAdmin) {
        throw new HttpError(403, 'Only guild administrators can generate password reset links');
      }

      const { userId: targetUserId } = parse(z.object({ userId: z.string().uuid() }), req.params);
      const input = parse(createPasswordResetSchema, req.body ?? {});

      if (req.auth!.user.id === targetUserId) {
        throw new HttpError(400, 'You cannot generate a password reset link for your own account');
      }

      const guildId = await ctx.guild.ensureGuild();
      const targetUser = await ctx.prisma.user.findUnique({
        where: { id: targetUserId },
        include: {
          memberships: {
            where: { guildId },
            include: { roles: { select: { permissions: true } } },
          },
          bansReceived: { where: { guildId }, select: { id: true } },
        },
      });
      if (!targetUser) throw new HttpError(404, 'User not found');
      if (targetUser.isBot) {
        throw new HttpError(403, 'AI agents do not have user passwords');
      }
      if (targetUser.isInstanceAdmin) {
        throw new HttpError(
          403,
          'Cannot reset the instance owner password from the UI. Use the server CLI recovery script instead.',
        );
      }
      if (targetUser.bansReceived.length > 0) {
        throw new HttpError(400, 'User is currently banned. Revoke their ban before resetting their password.');
      }

      const targetMember = targetUser.memberships[0];
      const targetPerms = targetMember
        ? computePermissions(targetMember.roles.map((r) => r.permissions))
        : 0n;
      const targetIsAdmin = hasPermission(targetPerms, Permissions.ADMINISTRATOR);
      if (!callerIsOwner && targetIsAdmin) {
        throw new HttpError(403, 'Only the instance owner can reset passwords for administrators');
      }

      const rawToken = randomToken(32);
      const tokenHash = sha256(rawToken);
      const expiresAt = new Date(Date.now() + input.expiresInMinutes * 60_000);
      const effectiveClearTotp = Boolean(input.clearTotp && targetUser.totpEnabled);

      await ctx.prisma.$transaction(async (tx) => {
        await tx.passwordResetToken.deleteMany({
          where: { userId: targetUser.id, usedAt: null },
        });
        await tx.passwordResetToken.create({
          data: {
            userId: targetUser.id,
            createdById: req.auth!.user.id,
            tokenHash,
            clearTotp: effectiveClearTotp,
            expiresAt,
          },
        });
      });

      await recordAuditLog(ctx.prisma, {
        guildId,
        actorId: req.auth!.user.id,
        action: 'MEMBER_PASSWORD_RESET_LINK_CREATE',
        target: `@${targetUser.username}`,
        details: {
          userId: targetUser.id,
          expiresInMinutes: input.expiresInMinutes,
          expiresAt: expiresAt.toISOString(),
          clearTotp: effectiveClearTotp,
        },
        ipAddress: req.ip,
      });

      const baseUrl = resolvePublicBaseUrl(req, ctx);
      return reply.code(201).send({
        url: `${baseUrl}/reset-password?token=${encodeURIComponent(rawToken)}`,
        expiresAt: expiresAt.toISOString(),
        clearTotp: effectiveClearTotp,
        username: targetUser.username,
      });
    },
  );

  /** Revokes any active unused password reset links for a member. */
  app.delete(
    '/api/members/:userId/password-reset',
    { preHandler: requireAuth },
    async (req) => {
      const callerIsOwner = req.auth!.user.isInstanceAdmin;
      const callerIsAdmin =
        callerIsOwner || hasPermission(req.auth!.member.permissions, Permissions.ADMINISTRATOR);
      if (!callerIsAdmin) {
        throw new HttpError(403, 'Only guild administrators can revoke password reset links');
      }

      const { userId: targetUserId } = parse(z.object({ userId: z.string().uuid() }), req.params);
      const guildId = await ctx.guild.ensureGuild();
      const targetUser = await ctx.prisma.user.findUnique({
        where: { id: targetUserId },
        include: {
          memberships: {
            where: { guildId },
            include: { roles: { select: { permissions: true } } },
          },
        },
      });
      if (!targetUser) throw new HttpError(404, 'User not found');
      if (targetUser.isInstanceAdmin && !callerIsOwner) {
        throw new HttpError(403, 'Only the instance owner can manage reset links for the instance owner');
      }

      const targetMember = targetUser.memberships[0];
      const targetPerms = targetMember
        ? computePermissions(targetMember.roles.map((r) => r.permissions))
        : 0n;
      if (!callerIsOwner && hasPermission(targetPerms, Permissions.ADMINISTRATOR)) {
        throw new HttpError(403, 'Only the instance owner can manage reset links for administrators');
      }

      const deleted = await ctx.prisma.passwordResetToken.deleteMany({
        where: { userId: targetUser.id, usedAt: null },
      });

      if (deleted.count > 0) {
        await recordAuditLog(ctx.prisma, {
          guildId,
          actorId: req.auth!.user.id,
          action: 'MEMBER_PASSWORD_RESET_LINK_REVOKE',
          target: `@${targetUser.username}`,
          details: { userId: targetUser.id, revokedCount: deleted.count },
          ipAddress: req.ip,
        });
      }

      return { ok: true, revokedCount: deleted.count };
    },
  );
}
