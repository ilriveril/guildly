import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  Permissions,
  createWebhookSchema,
  incomingWebhookPayloadSchema,
  type IncomingWebhookPayload,
  type WebhookCardWidgetPayload,
  type WebhookDTO,
} from '@guildly/shared';
import type { AppContext } from '../../context';
import { randomToken, safeEqual, sha256 } from '../../auth/crypto';
import { recordAuditLog } from '../../services/audit';
import { createMessage } from '../../services/messages';
import { HttpError, makeAuthGuards, parse } from '../auth';

export async function webhookRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requirePermission } = makeAuthGuards(ctx);

  /** Lists all configured incoming webhooks for the guild. */
  app.get('/api/webhooks', { preHandler: requirePermission(Permissions.MANAGE_WEBHOOKS) }, async () => {
    const guildId = await ctx.guild.ensureGuild();
    const rows = await ctx.prisma.webhook.findMany({
      where: { guildId },
      include: { channel: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
    });

    const webhooks: WebhookDTO[] = rows.map((w) => ({
      id: w.id,
      channelId: w.channelId,
      channelName: w.channel.name,
      name: w.name,
      tokenPrefix: w.tokenPrefix,
      createdAt: w.createdAt.toISOString(),
      lastUsedAt: w.lastUsedAt?.toISOString() ?? null,
    }));

    return { webhooks };
  });

  /** Creates a new incoming webhook for a channel and returns the secret URL once. */
  app.post(
    '/api/webhooks',
    { preHandler: requirePermission(Permissions.MANAGE_WEBHOOKS) },
    async (req, reply) => {
      const input = parse(createWebhookSchema, req.body);
      const guildId = await ctx.guild.ensureGuild();

      const channel = await ctx.prisma.channel.findFirst({
        where: { id: input.channelId, guildId, type: { notIn: ['DM', 'GROUP_DM'] } },
      });
      if (!channel) throw new HttpError(404, 'Target channel not found');

      const rawToken = randomToken(24);
      const tokenHash = sha256(rawToken);
      const tokenPrefix = rawToken.slice(0, 8);

      const created = await ctx.prisma.webhook.create({
        data: {
          guildId,
          channelId: channel.id,
          createdById: req.auth!.user.id,
          name: input.name,
          tokenHash,
          tokenPrefix,
        },
      });

      const dto: WebhookDTO = {
        id: created.id,
        channelId: channel.id,
        channelName: channel.name,
        name: created.name,
        tokenPrefix: created.tokenPrefix,
        createdAt: created.createdAt.toISOString(),
        lastUsedAt: null,
      };

      const path = `/api/webhooks/incoming/${created.id}/${rawToken}`;
      await recordAuditLog(ctx.prisma, {
        guildId,
        actorId: req.auth!.user.id,
        action: 'WEBHOOK_CREATE',
        target: created.name,
        details: { channelName: channel.name, channelId: channel.id },
        ipAddress: req.ip,
      });
      return reply.code(201).send({
        webhook: dto,
        token: rawToken,
        path,
      });
    },
  );

  /** Deletes an incoming webhook. */
  app.delete(
    '/api/webhooks/:webhookId',
    { preHandler: requirePermission(Permissions.MANAGE_WEBHOOKS) },
    async (req) => {
      const { webhookId } = parse(z.object({ webhookId: z.string().uuid() }), req.params);
      const guildId = await ctx.guild.ensureGuild();
      const existing = await ctx.prisma.webhook.findFirst({ where: { id: webhookId, guildId } });
      if (!existing) throw new HttpError(404, 'Webhook not found');

      await ctx.prisma.webhook.delete({ where: { id: existing.id } });
      await recordAuditLog(ctx.prisma, {
        guildId,
        actorId: req.auth!.user.id,
        action: 'WEBHOOK_DELETE',
        target: existing.name,
        ipAddress: req.ip,
      });
      return { ok: true };
    },
  );

  /** 1-Click UI test button: dispatches a sample webhook card into the webhook's channel. */
  app.post(
    '/api/webhooks/:webhookId/test',
    { preHandler: requirePermission(Permissions.MANAGE_WEBHOOKS) },
    async (req) => {
      const { webhookId } = parse(z.object({ webhookId: z.string().uuid() }), req.params);
      const guildId = await ctx.guild.ensureGuild();
      const webhook = await ctx.prisma.webhook.findFirst({ where: { id: webhookId, guildId } });
      if (!webhook) throw new HttpError(404, 'Webhook not found');

      const message = await deliverWebhookEvent(ctx, webhook.id, webhook.channelId, webhook.name, {
        source: webhook.name,
        title: 'Webhook Verification Event',
        status: 'success',
        body: 'This test event was triggered from the Guildly Webhooks Studio.',
        fields: [
          { label: 'Environment', value: 'Sovereign Instance' },
          { label: 'Delivery', value: 'Real-Time WebSocket Gateway' },
        ],
      });

      return { ok: true, message };
    },
  );

  /**
   * Public incoming webhook receiver.
   * External services (GitHub, CI/CD, Uptime Kuma, Home Assistant, scripts) POST JSON here.
   */
  app.post(
    '/api/webhooks/incoming/:webhookId/:token',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { webhookId, token } = parse(
        z.object({
          webhookId: z.string().uuid(),
          token: z.string().min(8).max(128),
        }),
        req.params,
      );

      const webhook = await ctx.prisma.webhook.findUnique({ where: { id: webhookId } });
      if (!webhook) throw new HttpError(404, 'Webhook not found');

      if (!safeEqual(sha256(token), webhook.tokenHash)) {
        throw new HttpError(401, 'Invalid webhook token');
      }

      const payload = parse(incomingWebhookPayloadSchema, req.body ?? {});
      const message = await deliverWebhookEvent(
        ctx,
        webhook.id,
        webhook.channelId,
        webhook.name,
        payload,
      );

      return reply.code(201).send({ ok: true, messageId: message.id });
    },
  );
}

async function deliverWebhookEvent(
  ctx: AppContext,
  webhookId: string,
  channelId: string,
  webhookName: string,
  payload: IncomingWebhookPayload,
) {
  const guildId = await ctx.guild.ensureGuild();
  const bot = await ctx.guild.ensureDefaultBot(guildId);
  const channel = await ctx.guild.getChannelDTO(channelId);
  if (!channel) throw new HttpError(404, 'Target channel not found');

  const cardWidget: WebhookCardWidgetPayload = {
    id: randomUUID(),
    type: 'webhook-card',
    source: payload.source || webhookName,
    title: payload.title,
    status: payload.status,
    body: payload.body,
    url: payload.url,
    fields: payload.fields ?? [],
  };

  const message = await createMessage(ctx.prisma, {
    channelId: channel.id,
    authorId: bot.userId,
    content: payload.content || `🔔 **[${cardWidget.source}]** ${cardWidget.title}`,
    metadata: { widgets: [cardWidget] } as never,
  });

  await ctx.prisma.webhook.update({
    where: { id: webhookId },
    data: { lastUsedAt: new Date() },
  });

  await ctx.bus.publish({
    op: 'MESSAGE_CREATE',
    d: { message },
    audience: ctx.guild.channelMessageAudience(channel),
  });

  ctx.semanticMemory.scheduleMessageIndex(message.id);

  return message;
}
