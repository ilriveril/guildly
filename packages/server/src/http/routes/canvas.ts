import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  Permissions,
  canViewChannel,
  canvasActionSchema,
  hasChannelPermission,
  type CanvasBookmark,
  type CanvasStateDTO,
  type CanvasTaskCard,
} from '@guildly/shared';
import type { AppContext } from '../../context';
import { HttpError, makeAuthGuards, parse } from '../auth';

interface RawCanvasState {
  notes?: string;
  tasks?: CanvasTaskCard[];
  bookmarks?: CanvasBookmark[];
}

function defaultCanvasState(): Required<RawCanvasState> {
  const now = new Date().toISOString();
  return {
    notes:
      '### 📋 Sovereign Project Canvas\nUse this live board to coordinate tasks, share reference links, and keep real-time notes alongside the channel chat.',
    tasks: [
      {
        id: 'starter-1',
        title: 'Configure AI Bot Studio (Ollama LAN IP or Cloud)',
        column: 'done',
        priority: 'high',
        authorName: 'System',
        createdAt: now,
      },
      {
        id: 'starter-2',
        title: 'Invite core members with signed HMAC links',
        column: 'in_progress',
        priority: 'medium',
        authorName: 'System',
        createdAt: now,
      },
      {
        id: 'starter-3',
        title: 'Connect incoming webhooks for CI/CD alerts',
        column: 'todo',
        priority: 'low',
        authorName: 'System',
        createdAt: now,
      },
    ],
    bookmarks: [
      {
        id: 'bm-1',
        title: 'Guildly Architecture Guide',
        url: 'https://github.com/ilriveril/guildly',
        category: 'Docs',
        addedBy: 'System',
      },
    ],
  };
}

function normalizeState(channelId: string, raw: unknown, updatedAt: Date): CanvasStateDTO {
  const obj = raw && typeof raw === 'object' ? (raw as RawCanvasState) : {};
  const defaults = defaultCanvasState();
  return {
    channelId,
    notes: typeof obj.notes === 'string' ? obj.notes : defaults.notes,
    tasks: Array.isArray(obj.tasks) ? obj.tasks : defaults.tasks,
    bookmarks: Array.isArray(obj.bookmarks) ? obj.bookmarks : defaults.bookmarks,
    updatedAt: updatedAt.toISOString(),
  };
}

export async function canvasRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requireAuth } = makeAuthGuards(ctx);

  /** Fetches (or initializes) the live state of a Canvas channel. */
  app.get('/api/channels/:channelId/canvas', { preHandler: requireAuth }, async (req) => {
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

    let row = await ctx.prisma.channelCanvas.findUnique({ where: { channelId } });
    if (!row) {
      row = await ctx.prisma.channelCanvas.create({
        data: {
          channelId,
          state: defaultCanvasState() as never,
        },
      });
    }

    return { canvas: normalizeState(channelId, row.state, row.updatedAt) };
  });

  /** Applies an interactive action to the Canvas board and broadcasts CANVAS_UPDATE. */
  app.post('/api/channels/:channelId/canvas/action', { preHandler: requireAuth }, async (req) => {
    const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
    const input = parse(canvasActionSchema, req.body);

    const channel = await ctx.guild.getChannelDTO(channelId);
    const viewer = {
      userId: req.auth!.user.id,
      roleIds: req.auth!.member.roleIds,
      defaultRoleId: req.auth!.member.defaultRoleId,
    };
    if (!channel || !canViewChannel(req.auth!.member.permissions, channel, viewer)) {
      throw new HttpError(404, 'Channel not found');
    }

    if (
      !hasChannelPermission(
        req.auth!.member.permissions,
        channel,
        Permissions.MANAGE_CANVAS,
        viewer,
      )
    ) {
      throw new HttpError(403, 'Missing MANAGE_CANVAS permission');
    }

    const actorName = req.auth!.user.displayName;
    const upserted = await ctx.prisma.$transaction(async (tx) => {
      // Lock the parent channel row so concurrent first/subsequent canvas writes serialize cleanly
      await tx.$queryRaw`SELECT id FROM "Channel" WHERE id = ${channelId} FOR UPDATE`;
      const existing = await tx.channelCanvas.findUnique({ where: { channelId } });
      const current = normalizeState(
        channelId,
        existing?.state ?? defaultCanvasState(),
        existing?.updatedAt ?? new Date(),
      );

      let nextTasks = [...current.tasks];
      let nextBookmarks = [...current.bookmarks];
      let nextNotes = current.notes;

      switch (input.action) {
        case 'add_task':
          nextTasks.push({
            id: randomUUID(),
            title: input.title,
            column: input.column,
            priority: input.priority,
            authorName: actorName,
            createdAt: new Date().toISOString(),
          });
          break;
        case 'move_task':
          nextTasks = nextTasks.map((t) =>
            t.id === input.taskId ? { ...t, column: input.column } : t,
          );
          break;
        case 'delete_task':
          nextTasks = nextTasks.filter((t) => t.id !== input.taskId);
          break;
        case 'add_bookmark':
          nextBookmarks.push({
            id: randomUUID(),
            title: input.title,
            url: input.url,
            category: input.category,
            addedBy: actorName,
          });
          break;
        case 'delete_bookmark':
          nextBookmarks = nextBookmarks.filter((b) => b.id !== input.bookmarkId);
          break;
        case 'update_notes':
          nextNotes = input.notes;
          break;
      }

      const nextRaw: RawCanvasState = {
        notes: nextNotes,
        tasks: nextTasks,
        bookmarks: nextBookmarks,
      };

      return tx.channelCanvas.upsert({
        where: { channelId },
        create: { channelId, state: nextRaw as never },
        update: { state: nextRaw as never },
      });
    });

    const dto = normalizeState(channelId, upserted.state, upserted.updatedAt);

    await ctx.bus.publish({
      op: 'CANVAS_UPDATE',
      d: { channelId, canvas: dto },
      audience: ctx.guild.channelAudience(channel),
    });

    ctx.semanticMemory.scheduleCanvasIndex(channelId);

    return { canvas: dto };
  });
}
