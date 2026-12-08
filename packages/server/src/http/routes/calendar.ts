import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  Permissions,
  canViewChannel,
  createCalendarEventSchema,
  deleteCalendarEventQuerySchema,
  hasChannelPermission,
  hasPermission,
  updateCalendarEventSchema,
  updateCalendarRsvpMuteSchema,
  upsertCalendarRsvpSchema,
  type ChannelDTO,
  type ViewerAccessContext,
} from '@guildly/shared';
import type { AppContext } from '../../context';
import { HttpError, makeAuthGuards, parse } from '../auth';
import {
  expandCalendarEventOccurrences,
  getBaseOccurrenceDate,
  normalizeTimezone,
} from '../../services/calendar-recurrence';

const MAX_RANGE_MS = 400 * 86_400_000;

function canManageAnyEvent(
  guildPermissions: bigint,
  channel: ChannelDTO,
  userId: string,
): boolean {
  if (hasPermission(guildPermissions, Permissions.ADMINISTRATOR)) return true;
  if (hasPermission(guildPermissions, Permissions.MANAGE_CHANNELS)) return true;
  if (channel.managerUserIds.includes(userId)) return true;
  return false;
}

function canEditOrDeleteEvent(
  guildPermissions: bigint,
  channel: ChannelDTO,
  viewer: ViewerAccessContext,
  userId: string,
  creatorId: string,
): boolean {
  if (canManageAnyEvent(guildPermissions, channel, userId)) return true;
  return (
    creatorId === userId &&
    hasChannelPermission(guildPermissions, channel, Permissions.MANAGE_CALENDAR, viewer)
  );
}

export async function calendarRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requireAuth } = makeAuthGuards(ctx);

  async function loadCalendarChannel(
    channelId: string,
    guildPermissions: bigint,
    viewer: ViewerAccessContext,
  ): Promise<ChannelDTO> {
    const channel = await ctx.guild.getChannelDTO(channelId);
    if (!channel || !canViewChannel(guildPermissions, channel, viewer)) {
      throw new HttpError(404, 'Channel not found');
    }
    if (channel.type !== 'CALENDAR') {
      throw new HttpError(400, 'Channel is not a calendar channel');
    }
    return channel;
  }

  /** Lists expanded calendar event occurrences for a date window [from, to]. */
  app.get('/api/channels/:channelId/calendar/events', { preHandler: requireAuth }, async (req) => {
    const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
    const query = parse(
      z.object({
        from: z.string().datetime({ offset: true }).optional(),
        to: z.string().datetime({ offset: true }).optional(),
      }),
      req.query,
    );

    const viewer: ViewerAccessContext = {
      userId: req.auth!.user.id,
      roleIds: req.auth!.member.roleIds,
      defaultRoleId: req.auth!.member.defaultRoleId,
    };
    await loadCalendarChannel(channelId, req.auth!.member.permissions, viewer);

    const now = new Date();
    const defaultFrom = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const defaultTo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 1));
    const rangeStart = query.from ? new Date(query.from) : defaultFrom;
    const rangeEnd = query.to ? new Date(query.to) : defaultTo;

    if (rangeEnd.getTime() < rangeStart.getTime()) {
      throw new HttpError(400, '"to" must be after "from"');
    }
    if (rangeEnd.getTime() - rangeStart.getTime() > MAX_RANGE_MS) {
      throw new HttpError(400, 'Date range cannot exceed 400 days');
    }

    const events = await ctx.prisma.calendarEvent.findMany({
      where: {
        channelId,
        OR: [
          {
            recurrenceFreq: 'NONE',
            endAt: { gte: rangeStart },
            startAt: { lte: rangeEnd },
          },
          {
            recurrenceFreq: { not: 'NONE' },
            startAt: { lte: rangeEnd },
          },
        ],
      },
      include: {
        exceptions: true,
        rsvps: true,
      },
      orderBy: { startAt: 'asc' },
    });

    const occurrences = events
      .flatMap((ev) => expandCalendarEventOccurrences(ev, rangeStart, rangeEnd))
      .sort((a, b) => a.startAt.localeCompare(b.startAt) || a.title.localeCompare(b.title));

    return { events: occurrences };
  });

  /** Creates a new calendar event. */
  app.post(
    '/api/channels/:channelId/calendar/events',
    { preHandler: requireAuth },
    async (req, reply) => {
      const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
      const input = parse(createCalendarEventSchema, req.body);

      const userId = req.auth!.user.id;
      const viewer: ViewerAccessContext = {
        userId,
        roleIds: req.auth!.member.roleIds,
        defaultRoleId: req.auth!.member.defaultRoleId,
      };
      const channel = await loadCalendarChannel(channelId, req.auth!.member.permissions, viewer);

      const allowed =
        canManageAnyEvent(req.auth!.member.permissions, channel, userId) ||
        hasChannelPermission(
          req.auth!.member.permissions,
          channel,
          Permissions.MANAGE_CALENDAR,
          viewer,
        );
      if (!allowed) {
        throw new HttpError(403, 'Missing MANAGE_CALENDAR permission');
      }

      if (input.linkedChannelId) {
        const linked = await ctx.guild.getChannelDTO(input.linkedChannelId);
        if (!linked || linked.type === 'DM' || linked.type === 'GROUP_DM') {
          throw new HttpError(400, 'Linked channel must be a valid guild channel');
        }
      }

      const tz = normalizeTimezone(input.timezone);
      const startAt = input.allDay && input.startDate
        ? new Date(`${input.startDate}T00:00:00.000Z`)
        : new Date(input.startAt);
      const endAt = input.allDay && input.endDate
        ? new Date(`${input.endDate}T23:59:59.999Z`)
        : new Date(input.endAt);

      const created = await ctx.prisma.calendarEvent.create({
        data: {
          channelId,
          creatorId: userId,
          title: input.title,
          description: input.description ?? null,
          startAt,
          endAt,
          allDay: input.allDay,
          startDate: input.allDay ? (input.startDate ?? null) : null,
          endDate: input.allDay ? (input.endDate ?? null) : null,
          timezone: tz,
          color: input.color,
          locationText: input.locationText ?? null,
          linkedChannelId: input.linkedChannelId ?? null,
          rsvpEnabled: input.rsvpEnabled,
          maxAttendees: input.rsvpEnabled ? (input.maxAttendees ?? null) : null,
          recurrenceFreq: input.recurrenceFreq,
          recurrenceUntil: input.recurrenceFreq === 'NONE' ? null : (input.recurrenceUntil ?? null),
          recurrenceCount: input.recurrenceFreq === 'NONE' ? null : (input.recurrenceCount ?? null),
          reminderMinutes: input.allDay || !input.rsvpEnabled ? [] : input.reminderMinutes,
        },
        include: {
          exceptions: true,
          rsvps: true,
        },
      });

      await ctx.bus.publish({
        op: 'CALENDAR_UPDATE',
        d: { channelId, eventId: created.id, action: 'created' },
        audience: ctx.guild.channelAudience(channel),
      });

      const [firstOccurrence] = expandCalendarEventOccurrences(
        created,
        new Date(created.startAt.getTime() - 86_400_000),
        new Date(created.endAt.getTime() + 86_400_000),
      );

      return reply.code(201).send({ eventId: created.id, occurrence: firstOccurrence ?? null });
    },
  );

  /** Updates a calendar event (either a single occurrence or the entire series). */
  app.patch(
    '/api/channels/:channelId/calendar/events/:eventId',
    { preHandler: requireAuth },
    async (req) => {
      const { channelId, eventId } = parse(
        z.object({ channelId: z.string().uuid(), eventId: z.string().uuid() }),
        req.params,
      );
      const input = parse(updateCalendarEventSchema, req.body);

      const userId = req.auth!.user.id;
      const viewer: ViewerAccessContext = {
        userId,
        roleIds: req.auth!.member.roleIds,
        defaultRoleId: req.auth!.member.defaultRoleId,
      };
      const channel = await loadCalendarChannel(channelId, req.auth!.member.permissions, viewer);

      const existing = await ctx.prisma.calendarEvent.findFirst({
        where: { id: eventId, channelId },
      });
      if (!existing) {
        throw new HttpError(404, 'Event not found');
      }

      if (!canEditOrDeleteEvent(req.auth!.member.permissions, channel, viewer, userId, existing.creatorId)) {
        throw new HttpError(403, 'You do not have permission to edit this event');
      }

      if (input.linkedChannelId) {
        const linked = await ctx.guild.getChannelDTO(input.linkedChannelId);
        if (!linked || linked.type === 'DM' || linked.type === 'GROUP_DM') {
          throw new HttpError(400, 'Linked channel must be a valid guild channel');
        }
      }

      const effectiveScope = existing.recurrenceFreq === 'NONE' ? 'series' : input.scope;

      if (effectiveScope === 'single') {
        const occurrenceDate = input.occurrenceDate!;
        const startAt =
          input.allDay && input.startDate
            ? new Date(`${input.startDate}T00:00:00.000Z`)
            : input.startAt
              ? new Date(input.startAt)
              : undefined;
        const endAt =
          input.allDay && input.endDate
            ? new Date(`${input.endDate}T23:59:59.999Z`)
            : input.endAt
              ? new Date(input.endAt)
              : undefined;

        if (startAt && endAt && endAt.getTime() < startAt.getTime()) {
          throw new HttpError(400, 'End time must be after or equal to start time');
        }

        const overrideData = {
          isCancelled: false,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.description !== undefined
            ? { description: input.description, hasDescriptionOverride: true }
            : {}),
          ...(startAt !== undefined ? { startAt } : {}),
          ...(endAt !== undefined ? { endAt } : {}),
          ...(input.allDay !== undefined ? { allDay: input.allDay } : {}),
          ...(input.startDate !== undefined ? { startDate: input.startDate } : {}),
          ...(input.endDate !== undefined ? { endDate: input.endDate } : {}),
          ...(input.color !== undefined ? { color: input.color } : {}),
          ...(input.locationText !== undefined
            ? { locationText: input.locationText, hasLocationOverride: true }
            : {}),
          ...(input.linkedChannelId !== undefined
            ? { linkedChannelId: input.linkedChannelId, hasLinkedChannelOverride: true }
            : {}),
          ...(input.rsvpEnabled !== undefined ? { rsvpEnabled: input.rsvpEnabled } : {}),
          ...(input.maxAttendees !== undefined
            ? {
                maxAttendees: input.rsvpEnabled === false ? null : input.maxAttendees,
                hasMaxAttendeesOverride: true,
              }
            : input.rsvpEnabled === false
              ? { maxAttendees: null, hasMaxAttendeesOverride: true }
              : {}),
          ...(input.reminderMinutes !== undefined
            ? {
                reminderMinutes:
                  input.allDay || input.rsvpEnabled === false ? [] : input.reminderMinutes,
                hasReminderOverride: true,
              }
            : input.rsvpEnabled === false
              ? { reminderMinutes: [], hasReminderOverride: true }
              : {}),
        };

        await ctx.prisma.calendarEventException.upsert({
          where: { eventId_occurrenceDate: { eventId, occurrenceDate } },
          create: {
            eventId,
            occurrenceDate,
            ...overrideData,
          },
          update: overrideData,
        });
      } else {
        const nextAllDay = input.allDay ?? existing.allDay;
        const nextStartDate = nextAllDay ? (input.startDate ?? existing.startDate) : null;
        const nextEndDate = nextAllDay ? (input.endDate ?? existing.endDate ?? nextStartDate) : null;
        const nextStartAt = nextAllDay && nextStartDate
          ? new Date(`${nextStartDate}T00:00:00.000Z`)
          : input.startAt
            ? new Date(input.startAt)
            : existing.startAt;
        const nextEndAt = nextAllDay && nextEndDate
          ? new Date(`${nextEndDate}T23:59:59.999Z`)
          : input.endAt
            ? new Date(input.endAt)
            : existing.endAt;

        if (nextEndAt.getTime() < nextStartAt.getTime()) {
          throw new HttpError(400, 'End time must be after or equal to start time');
        }
        if (nextAllDay && (!nextStartDate || !nextEndDate || nextEndDate < nextStartDate)) {
          throw new HttpError(400, 'All-day events require valid startDate and endDate');
        }

        const nextFreq = input.recurrenceFreq ?? existing.recurrenceFreq;
        const nextRsvpEnabled = input.rsvpEnabled ?? existing.rsvpEnabled;

        await ctx.prisma.calendarEvent.update({
          where: { id: eventId },
          data: {
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            startAt: nextStartAt,
            endAt: nextEndAt,
            allDay: nextAllDay,
            startDate: nextStartDate,
            endDate: nextEndDate,
            ...(input.timezone !== undefined ? { timezone: normalizeTimezone(input.timezone) } : {}),
            ...(input.color !== undefined ? { color: input.color } : {}),
            ...(input.locationText !== undefined ? { locationText: input.locationText } : {}),
            ...(input.linkedChannelId !== undefined ? { linkedChannelId: input.linkedChannelId } : {}),
            rsvpEnabled: nextRsvpEnabled,
            ...(!nextRsvpEnabled
              ? { maxAttendees: null }
              : input.maxAttendees !== undefined
                ? { maxAttendees: input.maxAttendees }
                : {}),
            recurrenceFreq: nextFreq,
            recurrenceUntil:
              nextFreq === 'NONE'
                ? null
                : input.recurrenceUntil !== undefined
                  ? input.recurrenceUntil
                  : existing.recurrenceUntil,
            recurrenceCount:
              nextFreq === 'NONE'
                ? null
                : input.recurrenceCount !== undefined
                  ? input.recurrenceCount
                  : existing.recurrenceCount,
            ...(nextAllDay || !nextRsvpEnabled
              ? { reminderMinutes: [] }
              : input.reminderMinutes !== undefined
                ? { reminderMinutes: input.reminderMinutes }
                : {}),
          },
        });
      }

      await ctx.bus.publish({
        op: 'CALENDAR_UPDATE',
        d: { channelId, eventId, action: 'updated' },
        audience: ctx.guild.channelAudience(channel),
      });

      return { ok: true, eventId };
    },
  );

  /** Deletes a calendar event series or cancels a single occurrence. */
  app.delete(
    '/api/channels/:channelId/calendar/events/:eventId',
    { preHandler: requireAuth },
    async (req) => {
      const { channelId, eventId } = parse(
        z.object({ channelId: z.string().uuid(), eventId: z.string().uuid() }),
        req.params,
      );
      const query = parse(deleteCalendarEventQuerySchema, req.query);

      const userId = req.auth!.user.id;
      const viewer: ViewerAccessContext = {
        userId,
        roleIds: req.auth!.member.roleIds,
        defaultRoleId: req.auth!.member.defaultRoleId,
      };
      const channel = await loadCalendarChannel(channelId, req.auth!.member.permissions, viewer);

      const existing = await ctx.prisma.calendarEvent.findFirst({
        where: { id: eventId, channelId },
      });
      if (!existing) {
        throw new HttpError(404, 'Event not found');
      }

      if (!canEditOrDeleteEvent(req.auth!.member.permissions, channel, viewer, userId, existing.creatorId)) {
        throw new HttpError(403, 'You do not have permission to delete this event');
      }

      if (existing.recurrenceFreq !== 'NONE' && query.scope === 'single') {
        const occurrenceDate = query.occurrenceDate!;
        await ctx.prisma.calendarEventException.upsert({
          where: { eventId_occurrenceDate: { eventId, occurrenceDate } },
          create: {
            eventId,
            occurrenceDate,
            isCancelled: true,
          },
          update: {
            isCancelled: true,
          },
        });
      } else {
        await ctx.prisma.calendarEvent.delete({ where: { id: eventId } });
      }

      await ctx.bus.publish({
        op: 'CALENDAR_UPDATE',
        d: { channelId, eventId, action: 'deleted' },
        audience: ctx.guild.channelAudience(channel),
      });

      return { ok: true };
    },
  );

  /** Sets or updates the current user's RSVP for a specific occurrence. */
  app.put(
    '/api/channels/:channelId/calendar/events/:eventId/rsvp',
    { preHandler: requireAuth },
    async (req) => {
      const { channelId, eventId } = parse(
        z.object({ channelId: z.string().uuid(), eventId: z.string().uuid() }),
        req.params,
      );
      const input = parse(upsertCalendarRsvpSchema, req.body);

      const userId = req.auth!.user.id;
      const viewer: ViewerAccessContext = {
        userId,
        roleIds: req.auth!.member.roleIds,
        defaultRoleId: req.auth!.member.defaultRoleId,
      };
      const channel = await loadCalendarChannel(channelId, req.auth!.member.permissions, viewer);

      const rsvp = await ctx.prisma.$transaction(async (tx) => {
        // Lock the parent event row to enforce maxAttendees atomically under concurrent RSVPs
        await tx.$queryRaw`SELECT id FROM "CalendarEvent" WHERE id = ${eventId} FOR UPDATE`;
        const event = await tx.calendarEvent.findFirst({
          where: { id: eventId, channelId },
          include: {
            exceptions: {
              where: { occurrenceDate: input.occurrenceDate },
            },
          },
        });
        if (!event) {
          throw new HttpError(404, 'Event not found');
        }

        const occurrenceDate =
          event.recurrenceFreq === 'NONE' ? getBaseOccurrenceDate(event) : input.occurrenceDate;
        const ex = event.exceptions[0];
        if (ex?.isCancelled) {
          throw new HttpError(404, 'Event occurrence was cancelled');
        }

        const effectiveRsvpEnabled = ex?.rsvpEnabled ?? event.rsvpEnabled;
        if (!effectiveRsvpEnabled) {
          throw new HttpError(400, 'RSVPs are disabled for this event');
        }

        const effectiveMaxAttendees = ex?.hasMaxAttendeesOverride
          ? ex.maxAttendees
          : event.maxAttendees;

        if (input.status === 'GOING' && effectiveMaxAttendees != null) {
          const otherGoingCount = await tx.calendarEventRsvp.count({
            where: {
              eventId,
              occurrenceDate,
              status: 'GOING',
              userId: { not: userId },
            },
          });
          if (otherGoingCount >= effectiveMaxAttendees) {
            throw new HttpError(409, 'This event has reached its maximum attendee capacity');
          }
        }

        return tx.calendarEventRsvp.upsert({
          where: {
            eventId_occurrenceDate_userId: { eventId, occurrenceDate, userId },
          },
          create: {
            eventId,
            occurrenceDate,
            userId,
            status: input.status,
            remindersMuted: input.remindersMuted ?? false,
          },
          update: {
            status: input.status,
            ...(input.remindersMuted !== undefined ? { remindersMuted: input.remindersMuted } : {}),
          },
        });
      });

      await ctx.bus.publish({
        op: 'CALENDAR_UPDATE',
        d: { channelId, eventId, action: 'rsvp' },
        audience: ctx.guild.channelAudience(channel),
      });

      return {
        rsvp: {
          userId: rsvp.userId,
          status: rsvp.status,
          remindersMuted: rsvp.remindersMuted,
          updatedAt: rsvp.updatedAt.toISOString(),
        },
      };
    },
  );

  /** Removes the current user's RSVP for a specific occurrence. */
  app.delete(
    '/api/channels/:channelId/calendar/events/:eventId/rsvp',
    { preHandler: requireAuth },
    async (req) => {
      const { channelId, eventId } = parse(
        z.object({ channelId: z.string().uuid(), eventId: z.string().uuid() }),
        req.params,
      );
      const { occurrenceDate } = parse(
        z.object({ occurrenceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
        req.query,
      );

      const userId = req.auth!.user.id;
      const viewer: ViewerAccessContext = {
        userId,
        roleIds: req.auth!.member.roleIds,
        defaultRoleId: req.auth!.member.defaultRoleId,
      };
      const channel = await loadCalendarChannel(channelId, req.auth!.member.permissions, viewer);

      const event = await ctx.prisma.calendarEvent.findFirst({
        where: { id: eventId, channelId },
      });
      if (!event) {
        throw new HttpError(404, 'Event not found');
      }

      const resolvedDate =
        event.recurrenceFreq === 'NONE' ? getBaseOccurrenceDate(event) : occurrenceDate;

      await ctx.prisma.calendarEventRsvp.deleteMany({
        where: { eventId, occurrenceDate: resolvedDate, userId },
      });

      await ctx.bus.publish({
        op: 'CALENDAR_UPDATE',
        d: { channelId, eventId, action: 'rsvp' },
        audience: ctx.guild.channelAudience(channel),
      });

      return { ok: true };
    },
  );

  /** Toggles per-event reminder mute on the current user's RSVP. */
  app.patch(
    '/api/channels/:channelId/calendar/events/:eventId/rsvp/mute',
    { preHandler: requireAuth },
    async (req) => {
      const { channelId, eventId } = parse(
        z.object({ channelId: z.string().uuid(), eventId: z.string().uuid() }),
        req.params,
      );
      const input = parse(updateCalendarRsvpMuteSchema, req.body);

      const userId = req.auth!.user.id;
      const viewer: ViewerAccessContext = {
        userId,
        roleIds: req.auth!.member.roleIds,
        defaultRoleId: req.auth!.member.defaultRoleId,
      };
      const channel = await loadCalendarChannel(channelId, req.auth!.member.permissions, viewer);

      const event = await ctx.prisma.calendarEvent.findFirst({
        where: { id: eventId, channelId },
      });
      if (!event) {
        throw new HttpError(404, 'Event not found');
      }

      const resolvedDate =
        event.recurrenceFreq === 'NONE' ? getBaseOccurrenceDate(event) : input.occurrenceDate;

      const existingRsvp = await ctx.prisma.calendarEventRsvp.findUnique({
        where: {
          eventId_occurrenceDate_userId: { eventId, occurrenceDate: resolvedDate, userId },
        },
      });
      if (!existingRsvp) {
        throw new HttpError(404, 'RSVP not found for this event occurrence');
      }

      const updated = await ctx.prisma.calendarEventRsvp.update({
        where: { id: existingRsvp.id },
        data: { remindersMuted: input.remindersMuted },
      });

      await ctx.bus.publish({
        op: 'CALENDAR_UPDATE',
        d: { channelId, eventId, action: 'rsvp' },
        audience: ctx.guild.channelAudience(channel),
      });

      return {
        rsvp: {
          userId: updated.userId,
          status: updated.status,
          remindersMuted: updated.remindersMuted,
          updatedAt: updated.updatedAt.toISOString(),
        },
      };
    },
  );
}
