import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ALL_PERMISSIONS,
  Permissions,
  channelSupportsBotResponses,
  createRoleSchema,
  hasPermission,
  parsePermissions,
  reorderRolesSchema,
  updateChannelAccessSchema,
  updateMemberRolesSchema,
  updateRoleSchema,
} from '@guildly/shared';
import type { AppContext } from '../../context';
import { recordAuditLog } from '../../services/audit';
import { BUILTIN_ROLES, CHANNEL_ACCESS_INCLUDE, resolveValidChannelOverwrites } from '../../services/guild';
import { toChannelDTO, toRoleDTO } from '../../services/serializers';
import { HttpError, makeAuthGuards, parse } from '../auth';

const PROTECTED_BUILTIN_ROLE_NAMES = new Set<string>([
  BUILTIN_ROLES.ADMIN,
  BUILTIN_ROLES.MODERATOR,
  BUILTIN_ROLES.MEMBER,
  BUILTIN_ROLES.INITIATE,
  BUILTIN_ROLES.AI_AGENT,
]);

export async function roleRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requireAuth, requirePermission } = makeAuthGuards(ctx);

  app.post('/api/roles', { preHandler: requirePermission(Permissions.MANAGE_ROLES) }, async (req, reply) => {
    const input = parse(createRoleSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();

    const dup = await ctx.prisma.role.findUnique({
      where: { guildId_name: { guildId, name: input.name } },
    });
    if (dup) throw new HttpError(409, 'A role with that name already exists');

    let assignedPosition = input.position;
    if (assignedPosition === undefined) {
      const existingCustom = await ctx.prisma.role.findMany({
        where: {
          guildId,
          isDefault: false,
          name: { notIn: Array.from(PROTECTED_BUILTIN_ROLE_NAMES) },
        },
        select: { position: true },
      });
      if (existingCustom.length === 0) {
        assignedPosition = 10;
      } else {
        const usedPositions = new Set(existingCustom.map((r) => r.position));
        const maxCustomPos = existingCustom.reduce(
          (m, r) => (r.position <= 49 ? Math.max(m, r.position) : m),
          0,
        );
        const minCustomPos = existingCustom.reduce(
          (m, r) => (r.position >= 1 && r.position <= 49 ? Math.min(m, r.position) : m),
          50,
        );
        if (maxCustomPos > 0 && maxCustomPos < 49 && !usedPositions.has(maxCustomPos + 1)) {
          assignedPosition = maxCustomPos + 1;
        } else if (minCustomPos > 1 && minCustomPos <= 49 && !usedPositions.has(minCustomPos - 1)) {
          assignedPosition = minCustomPos - 1;
        } else {
          assignedPosition = 1;
          for (let p = 49; p >= 1; p--) {
            if (!usedPositions.has(p)) {
              assignedPosition = p;
              break;
            }
          }
        }
      }
    }

    const role = await ctx.prisma.role.create({
      data: {
        guildId,
        name: input.name,
        color: input.color,
        position: assignedPosition,
        permissions: parsePermissions(input.permissions),
      },
    });
    const dto = toRoleDTO(role);
    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: req.auth!.user.id,
      action: 'ROLE_CREATE',
      target: role.name,
      details: { color: role.color, permissions: dto.permissions },
      ipAddress: req.ip,
    });
    await ctx.bus.publish({ op: 'ROLE_UPSERT', d: { role: dto }, audience: { type: 'all' } });
    return reply.code(201).send({ role: dto });
  });

  app.patch('/api/roles/reorder', { preHandler: requirePermission(Permissions.MANAGE_ROLES) }, async (req) => {
    const input = parse(reorderRolesSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();

    const guildRoles = await ctx.prisma.role.findMany({
      where: { guildId },
      select: { id: true, name: true, isDefault: true },
    });
    const customRoles = guildRoles.filter(
      (r) => !r.isDefault && !PROTECTED_BUILTIN_ROLE_NAMES.has(r.name),
    );
    const customIds = new Set(customRoles.map((r) => r.id));
    const uniqueInputIds = new Set(input.roleIds);
    const allValid =
      uniqueInputIds.size === customRoles.length &&
      input.roleIds.length === customRoles.length &&
      input.roleIds.every((id) => customIds.has(id));
    if (!allValid) {
      throw new HttpError(400, 'Invalid role list: must contain all custom guild roles');
    }

    const topPosition = Math.min(49, input.roleIds.length);
    await ctx.prisma.$transaction(
      input.roleIds.map((id, index) =>
        ctx.prisma.role.update({
          where: { id },
          data: { position: Math.max(1, topPosition - index) },
        }),
      ),
    );

    const updated = await ctx.prisma.role.findMany({
      where: { guildId },
      orderBy: [{ position: 'desc' }, { createdAt: 'asc' }],
    });
    const dtos = updated.map(toRoleDTO);

    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: req.auth!.user.id,
      action: 'ROLE_REORDER',
      target: 'Roles reordered',
      ipAddress: req.ip,
    });
    await ctx.bus.publish({
      op: 'ROLES_REORDER',
      d: { roles: dtos },
      audience: { type: 'all' },
    });

    return { roles: dtos };
  });

  app.patch('/api/roles/:roleId', { preHandler: requirePermission(Permissions.MANAGE_ROLES) }, async (req) => {
    const { roleId } = parse(z.object({ roleId: z.string().uuid() }), req.params);
    const input = parse(updateRoleSchema, req.body);

    const existing = await ctx.prisma.role.findUnique({ where: { id: roleId } });
    if (!existing) throw new HttpError(404, 'Role not found');

    // Built-in Admin role always retains full permissions.
    const nextPermissions =
      existing.name === BUILTIN_ROLES.ADMIN
        ? ALL_PERMISSIONS
        : input.permissions !== undefined
          ? parsePermissions(input.permissions)
          : existing.permissions;

    const updated = await ctx.prisma.role.update({
      where: { id: roleId },
      data: {
        ...(input.name !== undefined && !existing.isDefault && !PROTECTED_BUILTIN_ROLE_NAMES.has(existing.name)
          ? { name: input.name }
          : {}),
        ...(input.color !== undefined ? { color: input.color } : {}),
        ...(input.position !== undefined && !existing.isDefault && !PROTECTED_BUILTIN_ROLE_NAMES.has(existing.name)
          ? { position: input.position }
          : {}),
        permissions: nextPermissions,
      },
    });
    const dto = toRoleDTO(updated);
    const guildId = await ctx.guild.ensureGuild();
    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: req.auth!.user.id,
      action: 'ROLE_UPDATE',
      target: updated.name,
      details: { color: updated.color, permissions: dto.permissions },
      ipAddress: req.ip,
    });
    await ctx.bus.publish({ op: 'ROLE_UPSERT', d: { role: dto }, audience: { type: 'all' } });
    return { role: dto };
  });

  app.delete('/api/roles/:roleId', { preHandler: requirePermission(Permissions.MANAGE_ROLES) }, async (req) => {
    const { roleId } = parse(z.object({ roleId: z.string().uuid() }), req.params);
    const existing = await ctx.prisma.role.findUnique({ where: { id: roleId } });
    if (!existing) throw new HttpError(404, 'Role not found');
    if (existing.isDefault || PROTECTED_BUILTIN_ROLE_NAMES.has(existing.name)) {
      throw new HttpError(400, 'Built-in system roles cannot be deleted');
    }

    const guildId = await ctx.guild.ensureGuild();
    await ctx.prisma.$transaction(async (tx) => {
      await tx.channelPermissionOverwrite.deleteMany({
        where: { targetType: 'ROLE', targetId: roleId },
      });
      await tx.role.delete({ where: { id: roleId } });
    });
    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: req.auth!.user.id,
      action: 'ROLE_DELETE',
      target: existing.name,
      ipAddress: req.ip,
    });
    await ctx.bus.publish({ op: 'ROLE_DELETE', d: { roleId }, audience: { type: 'all' } });
    return { ok: true };
  });

  app.put('/api/members/:userId/roles', { preHandler: requirePermission(Permissions.MANAGE_ROLES) }, async (req) => {
    const { userId } = parse(z.object({ userId: z.string().uuid() }), req.params);
    const { roleIds } = parse(updateMemberRolesSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();

    const member = await ctx.prisma.guildMember.findUnique({
      where: { guildId_userId: { guildId, userId } },
      include: { user: true },
    });
    if (!member) throw new HttpError(404, 'Member not found');
    if (member.user.isBot) {
      throw new HttpError(400, 'AI agent roles are managed automatically');
    }

    // Always include the default Initiate role (+ Admin if the user is the instance owner), and never assign AI Agent to humans.
    const requiredRoles = await ctx.prisma.role.findMany({
      where: {
        guildId,
        name: { not: BUILTIN_ROLES.AI_AGENT },
        OR: [
          { isDefault: true },
          ...(member.user.isInstanceAdmin ? [{ name: BUILTIN_ROLES.ADMIN }] : []),
          ...(roleIds.length ? [{ id: { in: roleIds } }] : []),
        ],
      },
      select: { id: true, name: true },
    });

    await ctx.prisma.guildMember.update({
      where: { id: member.id },
      data: {
        roles: {
          set: requiredRoles.map((r) => ({ id: r.id })),
        },
      },
    });

    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: req.auth!.user.id,
      action: 'MEMBER_ROLE_UPDATE',
      target: `@${member.user.username}`,
      details: { roleNames: requiredRoles.map((r) => r.name) },
      ipAddress: req.ip,
    });

    const dto = await ctx.guild.getMemberDTO(userId);
    if (dto) {
      await ctx.bus.publish({ op: 'MEMBER_UPDATE', d: { member: dto }, audience: { type: 'all' } });
    }
    return { member: dto };
  });

  app.put(
    '/api/channels/:channelId/access',
    { preHandler: requireAuth },
    async (req) => {
      const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
      const input = parse(updateChannelAccessSchema, req.body);
      const guildId = await ctx.guild.ensureGuild();

      const existing = await ctx.prisma.channel.findUnique({
        where: { id: channelId },
        include: { managers: { select: { userId: true } } },
      });
      if (!existing || existing.type === 'DM' || existing.type === 'GROUP_DM') {
        throw new HttpError(404, 'Channel not found');
      }

      const hasManageChannels =
        hasPermission(req.auth!.member.permissions, Permissions.ADMINISTRATOR) ||
        hasPermission(req.auth!.member.permissions, Permissions.MANAGE_CHANNELS);
      const isManager =
        existing.type === 'VOICE_STAGE' && existing.managers.some((m) => m.userId === req.auth!.user.id);

      if (!hasManageChannels && !isManager) {
        throw new HttpError(403, 'Missing permission to configure channel access');
      }

      const supportsBots = channelSupportsBotResponses(existing.type);
      let validatedBotId: string | null | undefined = undefined;
      if (supportsBots && input.botId !== undefined) {
        if (input.botId === null) {
          validatedBotId = null;
        } else {
          const botExists = await ctx.prisma.botConfig.findFirst({
            where: { id: input.botId, guildId },
            select: { id: true },
          });
          if (!botExists) throw new HttpError(400, 'Selected bot not found');
          validatedBotId = botExists.id;
        }
      }

      const uniqueUserIds = Array.from(new Set(input.participantIds));

      const updated = await ctx.prisma.$transaction(async (tx) => {
        await tx.channelParticipant.deleteMany({ where: { channelId } });
        if (uniqueUserIds.length > 0) {
          const humanUsers = await tx.guildMember.findMany({
            where: { guildId, userId: { in: uniqueUserIds }, user: { isBot: false } },
            select: { userId: true },
          });
          if (humanUsers.length > 0) {
            await tx.channelParticipant.createMany({
              data: humanUsers.map((u) => ({ channelId, userId: u.userId })),
              skipDuplicates: true,
            });
          }
        }

        if (hasManageChannels && existing.type === 'VOICE_STAGE' && input.managerUserIds !== undefined) {
          const uniqueManagerIds = Array.from(new Set(input.managerUserIds));
          await tx.channelManager.deleteMany({ where: { channelId } });
          if (uniqueManagerIds.length > 0) {
            const humanManagers = await tx.guildMember.findMany({
              where: { guildId, userId: { in: uniqueManagerIds }, user: { isBot: false } },
              select: { userId: true },
            });
            if (humanManagers.length > 0) {
              await tx.channelManager.createMany({
                data: humanManagers.map((u) => ({ channelId, userId: u.userId })),
                skipDuplicates: true,
              });
            }
          }
        }

        if (input.permissionOverwrites !== undefined) {
          await tx.channelPermissionOverwrite.deleteMany({ where: { channelId } });
          const validOverwrites = await resolveValidChannelOverwrites(
            tx,
            guildId,
            input.permissionOverwrites,
          );
          if (validOverwrites.length > 0) {
            await tx.channelPermissionOverwrite.createMany({
              data: validOverwrites.map((o) => ({
                channelId,
                targetType: o.targetType,
                targetId: o.targetId,
                allow: o.allow,
                deny: o.deny,
              })),
              skipDuplicates: true,
            });
          }
        }

        return tx.channel.update({
          where: { id: channelId },
          data: {
            isPrivate: input.isPrivate,
            ...(input.allowAiAgents !== undefined ? { allowAiAgents: input.allowAiAgents } : {}),
            ...(validatedBotId !== undefined ? { botId: validatedBotId } : {}),
            ...(supportsBots && input.botRequireMention !== undefined
              ? { botRequireMention: input.botRequireMention }
              : {}),
          },
          include: CHANNEL_ACCESS_INCLUDE,
        });
      });

      const dto = toChannelDTO(updated);
      await ctx.bus.publish({
        op: 'CHANNEL_UPDATE',
        d: { channel: dto },
        audience: { type: 'all' },
      });
      return { channel: dto };
    },
  );
}
