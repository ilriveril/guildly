import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  Permissions,
  canViewChannel,
  computeChannelPermissions,
  extractMessageWidgets,
  hasPermission,
  widgetActionSchema,
  type MessageMetadataEnvelope,
} from '@guildly/shared';
import type { AppContext } from '../../context';
import { aiToolRegistry } from '../../extensions/ai-tools';
import { widgetActionRegistry } from '../../extensions/widgets';
import { updateMessagePayload } from '../../services/messages';
import { HttpError, makeAuthGuards, parse } from '../auth';

export async function extensionRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requireAuth } = makeAuthGuards(ctx);

  /** Returns all registered AI tools for studio UI. */
  app.get('/api/extensions', { preHandler: requireAuth }, async () => ({
    tools: aiToolRegistry.listDescriptors(),
  }));

  /** Dispatches an interactive in-chat widget action (e.g. dismissing a link preview). */
  app.post('/api/messages/:messageId/widget-action', { preHandler: requireAuth }, async (req) => {
    const { messageId } = parse(z.object({ messageId: z.string().uuid() }), req.params);
    const input = parse(widgetActionSchema, req.body);

    const initialMsg = await ctx.prisma.message.findUnique({
      where: { id: messageId },
      select: { id: true, channelId: true },
    });
    if (!initialMsg) throw new HttpError(404, 'Message not found');

    const channel = await ctx.guild.getChannelDTO(initialMsg.channelId);
    const viewer = {
      userId: req.auth!.user.id,
      roleIds: req.auth!.member.roleIds,
      defaultRoleId: req.auth!.member.defaultRoleId,
    };
    if (!channel || !canViewChannel(req.auth!.member.permissions, channel, viewer)) {
      throw new HttpError(404, 'Channel not found');
    }
    const channelPerms = computeChannelPermissions(req.auth!.member.permissions, channel, viewer);
    if (!hasPermission(channelPerms, Permissions.INTERACT_WIDGETS)) {
      throw new HttpError(403, 'You cannot interact with widgets in this channel');
    }

    const updatedMessage = await ctx.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Message" WHERE id = ${messageId} FOR UPDATE`;
      const msg = await tx.message.findUnique({
        where: { id: messageId },
        select: { id: true, metadata: true },
      });
      if (!msg) throw new HttpError(404, 'Message not found');

      const widgets = extractMessageWidgets(msg.metadata);
      const idx = widgets.findIndex((w) => w.id === input.widgetId);
      if (idx === -1) throw new HttpError(404, 'Widget not found on this message');

      const targetWidget = widgets[idx]!;
      const handler = widgetActionRegistry.get(targetWidget.type);
      if (!handler) {
        throw new HttpError(400, `Widget type "${targetWidget.type}" does not support actions`);
      }

      const updatedWidget = await handler.handleAction({
        app: ctx,
        userId: req.auth!.user.id,
        userPermissions: channelPerms,
        widget: targetWidget,
        action: input.action,
        payload: input.payload,
      });

      const nextWidgets =
        updatedWidget === null
          ? widgets.filter((w) => w.id !== input.widgetId)
          : widgets.map((w) => (w.id === input.widgetId ? updatedWidget : w));

      const existingEnvelope =
        msg.metadata && typeof msg.metadata === 'object'
          ? (msg.metadata as MessageMetadataEnvelope)
          : {};
      const nextMetadata: MessageMetadataEnvelope = {
        ...existingEnvelope,
        widgets: nextWidgets,
      };

      return updateMessagePayload(tx, msg.id, {
        metadata: nextMetadata as never,
      });
    });

    await ctx.bus.publish({
      op: 'MESSAGE_UPDATE',
      d: { message: updatedMessage },
      audience: ctx.guild.channelAudience(channel),
    });

    return { message: updatedMessage };
  });
}
