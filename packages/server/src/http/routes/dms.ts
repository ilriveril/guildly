import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { addDmParticipantsSchema, createDmSchema, renameGroupDmSchema } from '@guildly/shared';
import type { AppContext } from '../../context';
import { CHANNEL_ACCESS_INCLUDE } from '../../services/guild';
import { toChannelDTO } from '../../services/serializers';
import { deleteAttachmentsForChannel } from '../../services/attachments';
import { hideOrDeleteDmMessage } from '../../services/messages';
import { HttpError, makeAuthGuards, parse } from '../auth';

function resolveGroupDmName(
  members: Array<{ user: { id: string; displayName: string } }>,
  selfId: string,
  explicitName?: string,
): string {
  const trimmed = explicitName?.trim();
  if (trimmed) return trimmed.slice(0, 64);
  const others = members.filter((m) => m.user.id !== selfId).map((m) => m.user.displayName);
  return others.join(', ').slice(0, 64) || 'Group DM';
}

export async function dmRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requireAuth } = makeAuthGuards(ctx);

  app.post('/api/dms', { preHandler: requireAuth }, async (req, reply) => {
    const input = parse(createDmSchema, req.body);
    const selfId = req.auth!.user.id;
    const guildId = await ctx.guild.ensureGuild();

    const participantIds = Array.from(new Set([selfId, ...input.recipientIds]));
    if (participantIds.length < 2) {
      throw new HttpError(400, 'Select at least one other member to message');
    }

    // Verify all recipients are members of this guild and not AI bots.
    const validMembers = await ctx.prisma.guildMember.findMany({
      where: { guildId, userId: { in: participantIds } },
      include: { user: { select: { id: true, username: true, displayName: true, isBot: true } } },
    });
    if (validMembers.length !== participantIds.length) {
      throw new HttpError(404, 'One or more recipients are not members of this guild');
    }
    if (validMembers.some((m) => m.user.isBot)) {
      throw new HttpError(400, 'Direct messages cannot be opened with AI agents');
    }

    // For a 1-on-1 DM, reuse the existing conversation if one already exists.
    if (participantIds.length === 2) {
      const existing = await ctx.prisma.channel.findFirst({
        where: {
          guildId,
          type: 'DM',
          AND: participantIds.map((uid) => ({ participants: { some: { userId: uid } } })),
        },
        include: CHANNEL_ACCESS_INCLUDE,
      });
      if (existing) {
        const dto = toChannelDTO(existing);
        const wasHidden = existing.participants.some((p) => p.userId === selfId && p.hidden);
        if (wasHidden) {
          await ctx.prisma.channelParticipant.updateMany({
            where: { channelId: existing.id, userId: selfId },
            data: { hidden: false },
          });
          await ctx.bus.publish({
            op: 'CHANNEL_CREATE',
            d: { channel: dto },
            audience: { type: 'user', userId: selfId },
          });
        }
        return reply.send({ channel: dto, existing: true });
      }
    }

    const defaultName = resolveGroupDmName(validMembers, selfId, input.name);
    const type = participantIds.length === 2 ? 'DM' : 'GROUP_DM';

    const created = await ctx.prisma.channel.create({
      data: {
        guildId,
        name: defaultName,
        type,
        isPrivate: true,
        participants: {
          createMany: {
            data: participantIds.map((userId) => ({
              userId,
              hidden: userId !== selfId,
            })),
          },
        },
      },
      include: CHANNEL_ACCESS_INCLUDE,
    });

    const dto = toChannelDTO(created);
    await ctx.bus.publish({
      op: 'CHANNEL_CREATE',
      d: { channel: dto },
      audience: { type: 'user', userId: selfId },
    });
    return reply.code(201).send({ channel: dto, existing: false });
  });

  /**
   * Adds one or more guild members to a Group DM, or creates a brand-new Group DM
   * when called from a 2-person DM (preserving the 2-person DM and its history).
   */
  app.post('/api/dms/:channelId/participants', { preHandler: requireAuth }, async (req, reply) => {
    const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
    const input = parse(addDmParticipantsSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();

    const channel = await ctx.prisma.channel.findFirst({
      where: {
        id: channelId,
        guildId,
        type: { in: ['DM', 'GROUP_DM'] },
      },
      include: CHANNEL_ACCESS_INCLUDE,
    });
    if (!channel) throw new HttpError(404, 'DM conversation not found');

    const selfId = req.auth!.user.id;
    const existingIds = new Set(channel.participants.map((p) => p.userId));
    if (!existingIds.has(selfId)) {
      throw new HttpError(403, 'You are not a participant in this DM');
    }

    const newUserIds = Array.from(new Set(input.recipientIds)).filter((id) => !existingIds.has(id));
    if (newUserIds.length === 0) {
      throw new HttpError(400, 'Selected members are already in this conversation');
    }

    const allParticipantIds = Array.from(new Set([...existingIds, ...newUserIds]));
    const validMembers = await ctx.prisma.guildMember.findMany({
      where: { guildId, userId: { in: allParticipantIds } },
      include: { user: { select: { id: true, username: true, displayName: true, isBot: true } } },
    });
    const validNewMembers = validMembers.filter((m) => newUserIds.includes(m.userId));
    if (validNewMembers.length !== newUserIds.length) {
      throw new HttpError(404, 'One or more recipients are not members of this guild');
    }
    if (validNewMembers.some((m) => m.user.isBot)) {
      throw new HttpError(400, 'Direct messages cannot be opened with AI agents');
    }

    // 2-person DMs never upgrade in place or expose prior history; branch into a fresh Group DM instead.
    if (channel.type === 'DM') {
      if (input.includeHistory) {
        throw new HttpError(400, 'Cannot share message history from a 2-person DM');
      }

      const groupName = resolveGroupDmName(validMembers, selfId, input.name);
      const created = await ctx.prisma.channel.create({
        data: {
          guildId,
          name: groupName,
          type: 'GROUP_DM',
          isPrivate: true,
          participants: {
            createMany: {
              data: allParticipantIds.map((userId) => ({
                userId,
                hidden: userId !== selfId,
              })),
            },
          },
        },
        include: CHANNEL_ACCESS_INCLUDE,
      });

      const dto = toChannelDTO(created);
      await ctx.bus.publish({
        op: 'CHANNEL_CREATE',
        d: { channel: dto },
        audience: { type: 'user', userId: selfId },
      });

      return reply.code(201).send({ channel: dto, createdNewGroup: true });
    }

    const existingMessages = await ctx.prisma.message.findMany({
      where: { channelId: channel.id },
      select: { id: true, hiddenForUserIds: true },
    });
    const hasMessages = existingMessages.length > 0;

    const now = new Date();
    await ctx.prisma.channelParticipant.createMany({
      data: newUserIds.map((userId) => ({
        channelId: channel.id,
        userId,
        hidden: !hasMessages,
        clearedAt: input.includeHistory ? null : now,
      })),
      skipDuplicates: true,
    });

    for (const m of existingMessages) {
      if (!input.includeHistory) {
        if (newUserIds.some((uid) => !m.hiddenForUserIds.includes(uid))) {
          await ctx.prisma.message.update({
            where: { id: m.id },
            data: {
              hiddenForUserIds: Array.from(new Set([...m.hiddenForUserIds, ...newUserIds])),
            },
          });
        }
      } else if (m.hiddenForUserIds.some((uid) => newUserIds.includes(uid))) {
        await ctx.prisma.message.update({
          where: { id: m.id },
          data: {
            hiddenForUserIds: m.hiddenForUserIds.filter((uid) => !newUserIds.includes(uid)),
          },
        });
      }
    }

    const updated = await ctx.prisma.channel.findUniqueOrThrow({
      where: { id: channel.id },
      include: CHANNEL_ACCESS_INCLUDE,
    });
    const dto = toChannelDTO(updated);

    if (hasMessages) {
      await ctx.bus.publish({
        op: 'CHANNEL_CREATE',
        d: { channel: dto },
        audience: { type: 'users', userIds: newUserIds },
      });
    }

    const visibleExistingIds = Array.from(
      new Set([
        selfId,
        ...channel.participants.filter((p) => !p.hidden).map((p) => p.userId),
      ]),
    );
    await ctx.bus.publish({
      op: 'CHANNEL_UPDATE',
      d: { channel: dto },
      audience: { type: 'users', userIds: visibleExistingIds },
    });

    return reply.send({ channel: dto, createdNewGroup: false });
  });

  /** Renames an existing Group DM. Any current participant may rename the group. */
  app.patch('/api/dms/:channelId', { preHandler: requireAuth }, async (req) => {
    const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
    const input = parse(renameGroupDmSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();

    const channel = await ctx.prisma.channel.findFirst({
      where: {
        id: channelId,
        guildId,
        type: { in: ['DM', 'GROUP_DM'] },
      },
      include: CHANNEL_ACCESS_INCLUDE,
    });
    if (!channel) throw new HttpError(404, 'DM conversation not found');
    if (channel.type !== 'GROUP_DM') {
      throw new HttpError(400, 'Only Group DMs can be renamed');
    }

    const selfId = req.auth!.user.id;
    if (!channel.participants.some((p) => p.userId === selfId)) {
      throw new HttpError(403, 'You are not a participant in this Group DM');
    }

    const updated = await ctx.prisma.channel.update({
      where: { id: channel.id },
      data: { name: input.name },
      include: CHANNEL_ACCESS_INCLUDE,
    });
    const dto = toChannelDTO(updated);

    const visibleParticipantIds = Array.from(
      new Set([
        selfId,
        ...updated.participants.filter((p) => !p.hidden).map((p) => p.userId),
      ]),
    );

    await ctx.bus.publish({
      op: 'CHANNEL_UPDATE',
      d: { channel: dto },
      audience: { type: 'users', userIds: visibleParticipantIds },
    });

    return { channel: dto };
  });

  /** Deletes/hides a 1-on-1 DM or Group DM for the caller, or leaves a Group DM when ?leave=true. */
  app.delete('/api/dms/:channelId', { preHandler: requireAuth }, async (req) => {
    const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
    const { leave } = parse(
      z.object({ leave: z.enum(['true', 'false', '1', '0']).optional() }),
      req.query ?? {},
    );
    const shouldLeave = leave === 'true' || leave === '1';
    const guildId = await ctx.guild.ensureGuild();

    const channel = await ctx.prisma.channel.findFirst({
      where: {
        id: channelId,
        guildId,
        type: { in: ['DM', 'GROUP_DM'] },
      },
      include: CHANNEL_ACCESS_INCLUDE,
    });
    if (!channel) throw new HttpError(404, 'DM conversation not found');

    const selfId = req.auth!.user.id;
    const isParticipant = channel.participants.some((p) => p.userId === selfId);
    if (!isParticipant) {
      throw new HttpError(403, 'You are not a participant in this DM');
    }

    const participantIds = channel.participants.map((p) => p.userId);

    if (shouldLeave) {
      if (channel.type !== 'GROUP_DM') {
        throw new HttpError(400, 'You can only leave a Group DM');
      }

      await ctx.prisma.channelParticipant.deleteMany({
        where: { channelId: channel.id, userId: selfId },
      });

      const remainingParticipantIds = participantIds.filter((id) => id !== selfId);
      if (remainingParticipantIds.length === 0) {
        await deleteAttachmentsForChannel(ctx.prisma, ctx.config.uploadDir, channel.id);
        await ctx.prisma.channel.delete({ where: { id: channel.id } });
        await ctx.bus.publish({
          op: 'CHANNEL_DELETE',
          d: { channelId: channel.id },
          audience: { type: 'user', userId: selfId },
        });
        return { ok: true, left: true };
      }

      const allMessages = await ctx.prisma.message.findMany({
        where: { channelId: channel.id },
        select: { id: true, metadata: true, hiddenForUserIds: true },
      });
      for (const m of allMessages) {
        await hideOrDeleteDmMessage(
          ctx.prisma,
          ctx.config.uploadDir,
          m,
          remainingParticipantIds,
          selfId,
        );
      }

      const updatedDto = toChannelDTO({
        ...channel,
        participants: channel.participants.filter((p) => p.userId !== selfId),
      });

      await ctx.bus.publish({
        op: 'CHANNEL_DELETE',
        d: { channelId: channel.id },
        audience: { type: 'user', userId: selfId },
      });
      await ctx.bus.publish({
        op: 'CHANNEL_UPDATE',
        d: { channel: updatedDto },
        audience: { type: 'users', userIds: remainingParticipantIds },
      });

      return { ok: true, left: true };
    }

    const now = new Date();

    // Hide the DM for the acting user and advance their clear boundary without deleting it for peers.
    await ctx.prisma.channelParticipant.updateMany({
      where: { channelId: channel.id, userId: selfId },
      data: { hidden: true, clearedAt: now },
    });

    // Mark all currently visible messages hidden for this user and garbage-collect any that all participants have deleted.
    const visibleMessages = await ctx.prisma.message.findMany({
      where: {
        channelId: channel.id,
        NOT: { hiddenForUserIds: { has: selfId } },
      },
      select: { id: true, metadata: true, hiddenForUserIds: true },
    });
    for (const m of visibleMessages) {
      await hideOrDeleteDmMessage(ctx.prisma, ctx.config.uploadDir, m, participantIds, selfId);
    }

    await ctx.bus.publish({
      op: 'CHANNEL_DELETE',
      d: { channelId: channel.id },
      audience: { type: 'user', userId: selfId },
    });

    return { ok: true };
  });
}
