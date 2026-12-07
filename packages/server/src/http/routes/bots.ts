import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { BotConfig, User } from '@prisma/client';
import {
  Permissions,
  canManageChannelBot,
  channelSupportsBotResponses,
  createBotSchema,
  normalizeProviderEndpoint,
  probeProviderSchema,
  updateBotSchema,
  updateChannelBotSchema,
  uploadImageAssetSchema,
  type AiProviderKind,
  type BotConfigDTO,
} from '@guildly/shared';
import type { AppContext } from '../../context';
import { encrypt } from '../../auth/crypto';
import { probeAiProvider } from '../../ai/providers';
import { aiToolRegistry } from '../../extensions/ai-tools';
import { saveUserAvatar, saveUserBanner } from '../../services/avatar-upload';
import { BUILTIN_ROLES, CHANNEL_ACCESS_INCLUDE } from '../../services/guild';
import { recordAuditLog } from '../../services/audit';
import { toChannelDTO, toMemberDTO } from '../../services/serializers';
import { HttpError, makeAuthGuards, parse } from '../auth';

function extractStringIds(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === 'string')
    : [];
}

const BOT_USER_SELECT = {
  username: true,
  displayName: true,
  avatarUrl: true,
  bannerUrl: true,
} as const;

function toBotConfigDTO(
  bot: BotConfig & { user: Pick<User, 'username' | 'displayName' | 'avatarUrl' | 'bannerUrl'> },
): BotConfigDTO {
  return {
    id: bot.id,
    userId: bot.userId,
    username: bot.user.username,
    displayName: bot.user.displayName,
    avatarUrl: bot.user.avatarUrl,
    bannerUrl: bot.user.bannerUrl ?? null,
    provider: (bot.provider as AiProviderKind) || 'builtin',
    modelName: bot.modelName,
    apiEndpoint: bot.apiEndpoint,
    hasApiKey: Boolean(bot.apiKeyEncrypted),
    systemPrompt: bot.systemPrompt ?? '',
    enabledTools: extractStringIds(bot.enabledTools),
    memoryIndexingEnabled: Boolean(bot.memoryIndexingEnabled),
    indexedChannelIds: extractStringIds(bot.indexedChannelIds),
    isEnabled: bot.isEnabled,
    isDefault: bot.isDefault,
    createdAt: bot.createdAt.toISOString(),
  };
}

export async function botRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requireAuth, requirePermission } = makeAuthGuards(ctx);

  /** Lists all configured AI bots in the guild. */
  app.get('/api/bots', { preHandler: requireAuth }, async () => {
    const guildId = await ctx.guild.ensureGuild();
    const rows = await ctx.prisma.botConfig.findMany({
      where: { guildId },
      include: { user: { select: BOT_USER_SELECT } },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    return {
      bots: rows.map(toBotConfigDTO),
      tools: aiToolRegistry.listDescriptors(),
    };
  });

  /**
   * Probes a local/LAN IP (e.g. Ollama on `192.168.1.50:11434`) or cloud endpoint
   * and returns the list of discovered models.
   */
  app.post('/api/bots/probe', { preHandler: requirePermission(Permissions.MANAGE_BOTS) }, async (req) => {
    const input = parse(probeProviderSchema, req.body);
    return probeAiProvider({
      provider: input.provider,
      apiEndpoint: input.apiEndpoint,
      apiKey: input.apiKey,
    });
  });

  /** Creates a new AI bot user + membership + BotConfig. */
  app.post('/api/bots', { preHandler: requirePermission(Permissions.MANAGE_BOTS) }, async (req, reply) => {
    const input = parse(createBotSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();

    const existingUser = await ctx.prisma.user.findUnique({ where: { username: input.username } });
    if (existingUser) {
      throw new HttpError(409, `Username @${input.username} is already taken`);
    }

    const normalizedEndpoint = normalizeProviderEndpoint(input.provider, input.apiEndpoint);
    const apiKeyEncrypted = input.apiKey ? encrypt(ctx.keys.botVault, input.apiKey) : null;

    const validChannels = input.indexedChannelIds.length
      ? await ctx.prisma.channel.findMany({
          where: {
            guildId,
            id: { in: input.indexedChannelIds },
            allowAiAgents: true,
            type: { notIn: ['DM', 'GROUP_DM'] },
          },
          select: { id: true },
        })
      : [];
    const validIndexedChannelIds = validChannels.map((c) => c.id);
    const initialTools =
      input.memoryIndexingEnabled && !input.enabledTools.includes('guild_memory')
        ? [...input.enabledTools, 'guild_memory']
        : input.enabledTools;

    const aiRole = await ctx.prisma.role.findFirst({
      where: { guildId, name: BUILTIN_ROLES.AI_AGENT },
    });
    const roleConnect = aiRole ? [{ id: aiRole.id }] : [];

    const result = await ctx.prisma.$transaction(async (tx) => {
      if (input.isDefault) {
        await tx.botConfig.updateMany({ where: { guildId }, data: { isDefault: false } });
      }

      const botUser = await tx.user.create({
        data: {
          username: input.username,
          displayName: input.displayName,
          passwordHash: '!bot-account-no-password-login!',
          avatarUrl: input.avatarUrl ?? null,
          bannerUrl: input.bannerUrl ?? null,
          isBot: true,
        },
      });

      const member = await tx.guildMember.create({
        data: {
          guildId,
          userId: botUser.id,
          roles: { connect: roleConnect },
        },
        include: { user: true, roles: { select: { id: true } } },
      });

      const botConfig = await tx.botConfig.create({
        data: {
          guildId,
          userId: botUser.id,
          name: input.displayName,
          provider: input.provider,
          modelName: input.modelName,
          apiEndpoint: normalizedEndpoint,
          apiKeyEncrypted,
          systemPrompt:
            input.systemPrompt ||
            `You are ${input.displayName} (@${input.username}), an AI assistant in this Guildly community.`,
          enabledTools: initialTools,
          memoryIndexingEnabled: input.memoryIndexingEnabled,
          indexedChannelIds: validIndexedChannelIds,
          isEnabled: true,
          isDefault: input.isDefault,
        },
        include: { user: { select: BOT_USER_SELECT } },
      });

      return { botConfig, member };
    });

    if (input.memoryIndexingEnabled && validIndexedChannelIds.length > 0) {
      void ctx.semanticMemory.backfillChannels(validIndexedChannelIds).catch((err) => {
        req.log.warn({ err, botId: result.botConfig.id }, 'Initial bot memory backfill failed');
      });
    }

    await ctx.bus.publish({
      op: 'MEMBER_JOIN',
      d: { member: toMemberDTO(result.member, 'online') },
      audience: { type: 'all' },
    });

    await ctx.bus.publish({
      op: 'BOTS_UPDATE',
      d: { bots: await ctx.guild.listBotSummaries(guildId) },
      audience: { type: 'all' },
    });

    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: req.auth!.user.id,
      action: 'BOT_CREATE',
      target: `@${input.username}`,
      details: { provider: input.provider, model: input.modelName, isDefault: input.isDefault },
      ipAddress: req.ip,
    });

    return reply.code(201).send({ bot: toBotConfigDTO(result.botConfig) });
  });

  /** Updates an existing AI bot's provider, LAN/cloud endpoint, model, tools, or API key. */
  app.patch('/api/bots/:botId', { preHandler: requirePermission(Permissions.MANAGE_BOTS) }, async (req) => {
    const { botId } = parse(z.object({ botId: z.string().uuid() }), req.params);
    const input = parse(updateBotSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();

    const existing = await ctx.prisma.botConfig.findFirst({
      where: { id: botId, guildId },
      include: { user: true },
    });
    if (!existing) throw new HttpError(404, 'Bot not found');

    if (input.isDefault === false && existing.isDefault) {
      const anotherDefault = await ctx.prisma.botConfig.findFirst({
        where: { guildId, id: { not: existing.id }, isDefault: true },
      });
      if (!anotherDefault) {
        throw new HttpError(400, 'Another bot must be set as default so the guild always has a default bot');
      }
    }

    const nextProvider = input.provider ?? (existing.provider as AiProviderKind);
    const nextEndpoint =
      input.apiEndpoint !== undefined
        ? normalizeProviderEndpoint(nextProvider, input.apiEndpoint)
        : existing.apiEndpoint;

    let nextApiKeyEncrypted = existing.apiKeyEncrypted;
    if (input.apiKey === null) {
      nextApiKeyEncrypted = null;
    } else if (typeof input.apiKey === 'string' && input.apiKey.length > 0) {
      nextApiKeyEncrypted = encrypt(ctx.keys.botVault, input.apiKey);
    }

    let nextIndexedChannelIds = extractStringIds(existing.indexedChannelIds);
    if (input.indexedChannelIds !== undefined) {
      const validChannels = input.indexedChannelIds.length
        ? await ctx.prisma.channel.findMany({
            where: {
              guildId,
              id: { in: input.indexedChannelIds },
              allowAiAgents: true,
              type: { notIn: ['DM', 'GROUP_DM'] },
            },
            select: { id: true },
          })
        : [];
      nextIndexedChannelIds = validChannels.map((c) => c.id);
    }

    const nextMemoryIndexingEnabled =
      input.memoryIndexingEnabled ?? existing.memoryIndexingEnabled;
    let nextEnabledTools = input.enabledTools;
    if (input.memoryIndexingEnabled === true && input.enabledTools === undefined) {
      const currentTools = extractStringIds(existing.enabledTools);
      if (!currentTools.includes('guild_memory')) {
        nextEnabledTools = [...currentTools, 'guild_memory'];
      }
    }

    const updated = await ctx.prisma.$transaction(async (tx) => {
      if (input.isDefault) {
        await tx.botConfig.updateMany({
          where: { guildId, id: { not: existing.id } },
          data: { isDefault: false },
        });
      }

      if (input.displayName || input.avatarUrl !== undefined || input.bannerUrl !== undefined) {
        await tx.user.update({
          where: { id: existing.userId },
          data: {
            ...(input.displayName ? { displayName: input.displayName } : {}),
            ...(input.avatarUrl !== undefined ? { avatarUrl: input.avatarUrl } : {}),
            ...(input.bannerUrl !== undefined ? { bannerUrl: input.bannerUrl } : {}),
          },
        });
      }

      return tx.botConfig.update({
        where: { id: existing.id },
        data: {
          ...(input.displayName ? { name: input.displayName } : {}),
          ...(input.provider ? { provider: input.provider } : {}),
          ...(input.modelName ? { modelName: input.modelName } : {}),
          apiEndpoint: nextEndpoint,
          apiKeyEncrypted: nextApiKeyEncrypted,
          ...(input.systemPrompt !== undefined ? { systemPrompt: input.systemPrompt } : {}),
          ...(nextEnabledTools !== undefined ? { enabledTools: nextEnabledTools } : {}),
          ...(input.memoryIndexingEnabled !== undefined
            ? { memoryIndexingEnabled: input.memoryIndexingEnabled }
            : {}),
          ...(input.indexedChannelIds !== undefined
            ? { indexedChannelIds: nextIndexedChannelIds }
            : {}),
          ...(input.isEnabled !== undefined ? { isEnabled: input.isEnabled } : {}),
          ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
        },
        include: { user: { select: BOT_USER_SELECT } },
      });
    });

    if (
      nextMemoryIndexingEnabled &&
      nextIndexedChannelIds.length > 0 &&
      (input.memoryIndexingEnabled === true || input.indexedChannelIds !== undefined)
    ) {
      void ctx.semanticMemory.backfillChannels(nextIndexedChannelIds).catch((err) => {
        req.log.warn({ err, botId }, 'Updated bot memory backfill failed');
      });
    }

    if (input.displayName || input.avatarUrl !== undefined || input.bannerUrl !== undefined) {
      const memberDto = await ctx.guild.getMemberDTO(existing.userId);
      if (memberDto) {
        await ctx.bus.publish({
          op: 'MEMBER_UPDATE',
          d: { member: { ...memberDto, status: 'online' } },
          audience: { type: 'all' },
        });
      }
    }

    await ctx.bus.publish({
      op: 'BOTS_UPDATE',
      d: { bots: await ctx.guild.listBotSummaries(guildId) },
      audience: { type: 'all' },
    });

    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: req.auth!.user.id,
      action: 'BOT_UPDATE',
      target: `@${existing.user.username}`,
      details: {
        provider: nextProvider,
        model: input.modelName,
        isEnabled: input.isEnabled,
        isDefault: input.isDefault,
      },
      ipAddress: req.ip,
    });

    return { bot: toBotConfigDTO(updated) };
  });

  /** Uploads and sets an AI bot's profile avatar. */
  app.post(
    '/api/bots/:botId/avatar',
    {
      preHandler: requirePermission(Permissions.MANAGE_BOTS),
      bodyLimit: 36 * 1024 * 1024,
    },
    async (req) => {
      const { botId } = parse(z.object({ botId: z.string().uuid() }), req.params);
      const input = parse(uploadImageAssetSchema, req.body);
      const guildId = await ctx.guild.ensureGuild();

      const existing = await ctx.prisma.botConfig.findFirst({
        where: { id: botId, guildId },
        include: { user: true },
      });
      if (!existing) throw new HttpError(404, 'Bot not found');

      const { avatarUrl } = await saveUserAvatar(ctx, {
        userId: existing.userId,
        currentAvatarUrl: existing.user.avatarUrl,
        dataBase64: input.dataBase64,
        mimeType: input.mimeType,
        presenceStatus: 'online',
      });

      const refreshed = await ctx.prisma.botConfig.findUnique({
        where: { id: existing.id },
        include: { user: { select: BOT_USER_SELECT } },
      });

      await ctx.bus.publish({
        op: 'BOTS_UPDATE',
        d: { bots: await ctx.guild.listBotSummaries(guildId) },
        audience: { type: 'all' },
      });

      return {
        avatarUrl,
        bot: refreshed ? toBotConfigDTO(refreshed) : null,
      };
    },
  );

  /** Uploads and sets an AI bot's profile banner. */
  app.post(
    '/api/bots/:botId/banner',
    {
      preHandler: requirePermission(Permissions.MANAGE_BOTS),
      bodyLimit: 72 * 1024 * 1024,
    },
    async (req) => {
      const { botId } = parse(z.object({ botId: z.string().uuid() }), req.params);
      const input = parse(uploadImageAssetSchema, req.body);
      const guildId = await ctx.guild.ensureGuild();

      const existing = await ctx.prisma.botConfig.findFirst({
        where: { id: botId, guildId },
        include: { user: true },
      });
      if (!existing) throw new HttpError(404, 'Bot not found');

      const { bannerUrl } = await saveUserBanner(ctx, {
        userId: existing.userId,
        currentBannerUrl: existing.user.bannerUrl,
        dataBase64: input.dataBase64,
        mimeType: input.mimeType,
        presenceStatus: 'online',
      });

      const refreshed = await ctx.prisma.botConfig.findUnique({
        where: { id: existing.id },
        include: { user: { select: BOT_USER_SELECT } },
      });

      return {
        bannerUrl,
        bot: refreshed ? toBotConfigDTO(refreshed) : null,
      };
    },
  );

  /**
   * Deletes an AI bot (including @guildly-ai), provided another bot in the guild
   * is currently set as the default bot.
   */
  app.delete('/api/bots/:botId', { preHandler: requirePermission(Permissions.MANAGE_BOTS) }, async (req) => {
    const { botId } = parse(z.object({ botId: z.string().uuid() }), req.params);
    const guildId = await ctx.guild.ensureGuild();

    const existing = await ctx.prisma.botConfig.findFirst({
      where: { id: botId, guildId },
      include: { user: { select: { username: true } } },
    });
    if (!existing) throw new HttpError(404, 'Bot not found');

    const otherDefaultBot = await ctx.prisma.botConfig.findFirst({
      where: { guildId, id: { not: existing.id }, isDefault: true },
    });
    if (!otherDefaultBot) {
      throw new HttpError(
        400,
        'Set another bot as the default bot before deleting this one',
      );
    }

    const affectedChannelIds = (
      await ctx.prisma.channel.findMany({
        where: { guildId, botId: existing.id },
        select: { id: true },
      })
    ).map((c) => c.id);

    // Delete BotConfig and remove guild memberships, but PRESERVE the User record
    // so historical chat messages authored by the bot remain in channels and continue
    // to support reactions, viewing, and individual/bulk deletion.
    await ctx.prisma.$transaction(async (tx) => {
      await tx.botConfig.delete({ where: { id: existing.id } });
      await tx.guildMember.deleteMany({ where: { userId: existing.userId, guildId } });
      await tx.channelParticipant.deleteMany({ where: { userId: existing.userId } });
      await tx.channelManager.deleteMany({ where: { userId: existing.userId } });
      await tx.channelPermissionOverwrite.deleteMany({
        where: { targetType: 'MEMBER', targetId: existing.userId },
      });
      await tx.session.deleteMany({ where: { userId: existing.userId } });

      // Free the original username handle so a bot with the same name can be created later,
      // while preserving displayName and avatarUrl for message history.
      await tx.user.update({
        where: { id: existing.userId },
        data: {
          username: `${existing.user.username}#deleted#${randomUUID().slice(0, 8)}`,
        },
      });
    });
    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: req.auth!.user.id,
      action: 'BOT_DELETE',
      target: `@${existing.user.username}`,
      ipAddress: req.ip,
    });
    await ctx.bus.publish({
      op: 'MEMBER_REMOVE',
      d: { userId: existing.userId },
      audience: { type: 'all' },
    });
    await ctx.bus.publish({
      op: 'BOTS_UPDATE',
      d: { bots: await ctx.guild.listBotSummaries(guildId) },
      audience: { type: 'all' },
    });
    if (affectedChannelIds.length > 0) {
      const updatedChannels = await ctx.prisma.channel.findMany({
        where: { id: { in: affectedChannelIds } },
        include: CHANNEL_ACCESS_INCLUDE,
      });
      for (const ch of updatedChannels) {
        const dto = toChannelDTO(ch);
        await ctx.bus.publish({
          op: 'CHANNEL_UPDATE',
          d: { channel: dto },
          audience: ctx.guild.channelAudience(dto),
        });
      }
    }

    return { ok: true };
  });

  /** Returns semantic memory index stats for a configured bot. */
  app.get('/api/bots/:botId/memory/stats', { preHandler: requireAuth }, async (req) => {
    const { botId } = parse(z.object({ botId: z.string().uuid() }), req.params);
    const guildId = await ctx.guild.ensureGuild();

    const bot = await ctx.prisma.botConfig.findFirst({
      where: { id: botId, guildId },
      select: { memoryIndexingEnabled: true, indexedChannelIds: true },
    });
    if (!bot) throw new HttpError(404, 'Bot not found');

    const indexedChannelIds = extractStringIds(bot.indexedChannelIds);
    const [messageEmbeddings, canvasEmbeddings] =
      indexedChannelIds.length > 0
        ? await Promise.all([
            ctx.prisma.messageEmbedding.count({
              where: { channelId: { in: indexedChannelIds } },
            }),
            ctx.prisma.canvasEmbedding.count({
              where: { channelId: { in: indexedChannelIds } },
            }),
          ])
        : [0, 0];

    return {
      memoryIndexingEnabled: bot.memoryIndexingEnabled,
      indexedChannelIds,
      messageEmbeddings,
      canvasEmbeddings,
    };
  });

  /** Triggers an immediate semantic memory backfill / re-index for a bot's selected channels. */
  app.post(
    '/api/bots/:botId/memory/reindex',
    { preHandler: requirePermission(Permissions.MANAGE_BOTS) },
    async (req) => {
      const { botId } = parse(z.object({ botId: z.string().uuid() }), req.params);
      const body = parse(
        z.object({
          channelIds: z.array(z.string().uuid()).optional(),
          force: z.boolean().default(false),
        }),
        req.body ?? {},
      );
      const guildId = await ctx.guild.ensureGuild();

      const bot = await ctx.prisma.botConfig.findFirst({
        where: { id: botId, guildId },
        select: { id: true, indexedChannelIds: true },
      });
      if (!bot) throw new HttpError(404, 'Bot not found');

      const targetIds = body.channelIds ?? extractStringIds(bot.indexedChannelIds);
      const result = await ctx.semanticMemory.backfillChannels(targetIds, { force: body.force });

      const [totalMessageEmbeddings, totalCanvasEmbeddings] =
        targetIds.length > 0
          ? await Promise.all([
              ctx.prisma.messageEmbedding.count({
                where: { channelId: { in: targetIds } },
              }),
              ctx.prisma.canvasEmbedding.count({
                where: { channelId: { in: targetIds } },
              }),
            ])
          : [0, 0];

      return {
        ok: true,
        ...result,
        totalMessageEmbeddings,
        totalCanvasEmbeddings,
      };
    },
  );

  /**
   * Configures a channel's assigned AI bot and Require @mention toggle.
   * Allowed for Admins, Manage Channels, Channel Managers (Stage Hosts), or Manage Bots.
   */
  app.patch('/api/channels/:channelId/bot', { preHandler: requireAuth }, async (req) => {
    const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
    const input = parse(updateChannelBotSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();

    const existing = await ctx.prisma.channel.findFirst({
      where: { id: channelId, guildId },
      include: CHANNEL_ACCESS_INCLUDE,
    });
    if (!existing) throw new HttpError(404, 'Channel not found');

    if (!channelSupportsBotResponses(existing.type)) {
      throw new HttpError(400, 'AI bots cannot be configured for this channel type');
    }

    const existingDto = toChannelDTO(existing);
    if (!canManageChannelBot(existingDto, req.auth!.user.id, req.auth!.member.permissions)) {
      throw new HttpError(403, 'Missing permission to configure channel AI bot');
    }

    let nextBotId: string | null | undefined = undefined;
    if (input.botId !== undefined) {
      if (input.botId === null) {
        nextBotId = null;
      } else {
        const botExists = await ctx.prisma.botConfig.findFirst({
          where: { id: input.botId, guildId },
          select: { id: true },
        });
        if (!botExists) throw new HttpError(400, 'Selected bot not found');
        nextBotId = botExists.id;
      }
    }

    const updated = await ctx.prisma.channel.update({
      where: { id: existing.id },
      data: {
        ...(nextBotId !== undefined ? { botId: nextBotId } : {}),
        ...(input.botRequireMention !== undefined
          ? { botRequireMention: input.botRequireMention }
          : {}),
      },
      include: CHANNEL_ACCESS_INCLUDE,
    });

    const dto = toChannelDTO(updated);

    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: req.auth!.user.id,
      action: 'CHANNEL_BOT_UPDATE',
      target: `#${updated.name}`,
      details: {
        botId: updated.botId,
        botRequireMention: updated.botRequireMention,
      },
      ipAddress: req.ip,
    });

    await ctx.bus.publish({
      op: 'CHANNEL_UPDATE',
      d: { channel: dto },
      audience: ctx.guild.channelAudience(dto),
    });

    return { channel: dto };
  });
}
