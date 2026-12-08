import { canViewChannel, computePermissions, type ChannelDTO } from '@guildly/shared';
import {
  expandCalendarEventOccurrences,
  getZonedParts,
} from '../../services/calendar-recurrence';
import type { AiToolDefinition } from './registry';

const CHANNEL_MENTION_REGEX = /(?:^|\s)#([a-z0-9_-]{1,64})\b/gi;
const MAX_EVENTS_IN_CONTEXT = 25;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatEventTimeWindow(
  startAt: string,
  endAt: string,
  allDay: boolean,
  startDate: string | null,
  endDate: string | null,
  occurrenceDate: string,
  timezone: string,
): string {
  if (allDay) {
    const s = startDate || occurrenceDate;
    const e = endDate || s;
    return s === e ? `${s} (All day)` : `${s} to ${e} (All day)`;
  }

  const sp = getZonedParts(new Date(startAt), timezone);
  const ep = getZonedParts(new Date(endAt), timezone);
  const startDatePart = `${sp.year}-${pad2(sp.month)}-${pad2(sp.day)}`;
  const endDatePart = `${ep.year}-${pad2(ep.month)}-${pad2(ep.day)}`;
  const startClock = `${pad2(sp.hour)}:${pad2(sp.minute)}`;
  const endClock = `${pad2(ep.hour)}:${pad2(ep.minute)}`;

  if (startDatePart === endDatePart) {
    return `${startDatePart} ${startClock}–${endClock} (${timezone})`;
  }
  return `${startDatePart} ${startClock} to ${endDatePart} ${endClock} (${timezone})`;
}

function inferWindowDays(prompt: string): { daysBack: number; daysAhead: number } {
  const lower = prompt.toLowerCase();
  const daysBack =
    /\b(yesterday|last week|past|previous|earlier|ago)\b/.test(lower) ? 14 : 1;
  const daysAhead =
    /\b(year|annual|yearly)\b/.test(lower)
      ? 180
      : /\b(next month|months|upcoming|all events|schedule)\b/.test(lower)
        ? 60
        : 30;
  return { daysBack, daysAhead };
}

export const calendarEventsTool: AiToolDefinition = {
  name: 'calendar_events',
  label: 'Shared Calendar Events',
  description:
    'Reads upcoming and recent events, recurrence, locations, and RSVPs across all accessible Shared Calendar channels.',
  async execute({ app, invokerUserId, prompt, args }) {
    const guildId = await app.guild.ensureGuild();

    const [member, defaultRole, calendarRows] = await Promise.all([
      app.prisma.guildMember.findUnique({
        where: { guildId_userId: { guildId, userId: invokerUserId } },
        include: { roles: { select: { id: true, permissions: true } } },
      }),
      app.prisma.role.findFirst({
        where: { guildId, isDefault: true },
        select: { id: true },
      }),
      app.prisma.channel.findMany({
        where: { guildId, type: 'CALENDAR', allowAiAgents: true },
        orderBy: { position: 'asc' },
        select: { id: true },
      }),
    ]);

    if (!member || calendarRows.length === 0) return null;

    const perms = computePermissions(member.roles.map((r) => r.permissions));
    const viewer = {
      userId: invokerUserId,
      roleIds: member.roles.map((r) => r.id),
      defaultRoleId: defaultRole?.id,
    };

    const channelDtos = (
      await Promise.all(calendarRows.map((row) => app.guild.getChannelDTO(row.id)))
    ).filter((c): c is ChannelDTO => Boolean(c) && canViewChannel(perms, c!, viewer));

    if (channelDtos.length === 0) return null;

    // Optional channel filter from explicit tool args or #channel-name mention in prompt
    const requestedChannelNames = new Set<string>();
    if (typeof args?.channel_filter === 'string' && args.channel_filter.trim()) {
      requestedChannelNames.add(args.channel_filter.trim().replace(/^#/, '').toLowerCase());
    }
    for (const match of prompt.matchAll(CHANNEL_MENTION_REGEX)) {
      if (match[1]) requestedChannelNames.add(match[1].toLowerCase());
    }

    const matchedCalendars =
      requestedChannelNames.size > 0
        ? channelDtos.filter((c) => requestedChannelNames.has(c.name.toLowerCase()))
        : [];
    // Only narrow if the user explicitly mentioned an actual calendar channel name
    const targetCalendars = matchedCalendars.length > 0 ? matchedCalendars : channelDtos;
    const targetIds = targetCalendars.map((c) => c.id);
    const calendarById = new Map(targetCalendars.map((c) => [c.id, c]));

    const inferred = inferWindowDays(prompt);
    const daysBack =
      typeof args?.days_back === 'number' && Number.isFinite(args.days_back)
        ? Math.max(0, Math.min(30, Math.round(args.days_back)))
        : inferred.daysBack;
    const daysAhead =
      typeof args?.days_ahead === 'number' && Number.isFinite(args.days_ahead)
        ? Math.max(1, Math.min(180, Math.round(args.days_ahead)))
        : inferred.daysAhead;

    const now = new Date();
    const rangeStart = new Date(now.getTime() - daysBack * 86_400_000);
    const rangeEnd = new Date(now.getTime() + daysAhead * 86_400_000);

    const events = await app.prisma.calendarEvent.findMany({
      where: {
        channelId: { in: targetIds },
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
      .sort((a, b) => a.startAt.localeCompare(b.startAt) || a.title.localeCompare(b.title))
      .slice(0, MAX_EVENTS_IN_CONTEXT);

    const calendarListLabel = targetCalendars.map((c) => `#${c.name}`).join(', ');
    if (occurrences.length === 0) {
      return `Shared Calendars (${calendarListLabel}): No events scheduled between ${rangeStart.toISOString().slice(0, 10)} and ${rangeEnd.toISOString().slice(0, 10)}.`;
    }

    // Resolve member display names for RSVPs and linked channel names
    const userIds = new Set<string>();
    const linkedChannelIds = new Set<string>();
    for (const occ of occurrences) {
      userIds.add(occ.creatorId);
      for (const r of occ.rsvps) userIds.add(r.userId);
      if (occ.linkedChannelId) linkedChannelIds.add(occ.linkedChannelId);
    }

    const [members, linkedChannels] = await Promise.all([
      userIds.size > 0
        ? app.prisma.guildMember.findMany({
            where: { guildId, userId: { in: Array.from(userIds) } },
            include: { user: { select: { displayName: true, username: true } } },
          })
        : Promise.resolve([]),
      linkedChannelIds.size > 0
        ? app.prisma.channel.findMany({
            where: { id: { in: Array.from(linkedChannelIds) } },
            select: { id: true, name: true, type: true },
          })
        : Promise.resolve([]),
    ]);

    const nameByUserId = new Map(
      members.map((m) => [m.userId, m.nickname || m.user.displayName || m.user.username]),
    );
    const linkedById = new Map(linkedChannels.map((c) => [c.id, c]));

    const lines = occurrences.map((occ) => {
      const calName = calendarById.get(occ.channelId)?.name ?? 'calendar';
      const when = formatEventTimeWindow(
        occ.startAt,
        occ.endAt,
        occ.allDay,
        occ.startDate,
        occ.endDate,
        occ.occurrenceDate,
        occ.timezone,
      );
      const goingNames = occ.rsvps
        .filter((r) => r.status === 'GOING')
        .map((r) => nameByUserId.get(r.userId) ?? 'Member');
      const maybeNames = occ.rsvps
        .filter((r) => r.status === 'MAYBE')
        .map((r) => nameByUserId.get(r.userId) ?? 'Member');

      const parts: string[] = [
        `[#${calName}] "${occ.title}" — ${when}`,
      ];
      if (occ.isRecurring) {
        parts.push(`Recurring: ${occ.recurrenceFreq}`);
      }
      if (occ.linkedChannelId && linkedById.has(occ.linkedChannelId)) {
        const lc = linkedById.get(occ.linkedChannelId)!;
        parts.push(`Location: #${lc.name} (${lc.type === 'VOICE_STAGE' ? 'Voice' : 'Channel'})`);
      } else if (occ.locationText) {
        parts.push(`Location: ${occ.locationText}`);
      }

      if (occ.rsvpEnabled) {
        const capSuffix = occ.maxAttendees != null ? `/${occ.maxAttendees}` : '';
        const rsvpSummary: string[] = [];
        rsvpSummary.push(
          `Going (${goingNames.length}${capSuffix})${goingNames.length > 0 ? `: ${goingNames.join(', ')}` : ''}`,
        );
        if (maybeNames.length > 0) {
          rsvpSummary.push(`Maybe (${maybeNames.length}): ${maybeNames.join(', ')}`);
        }
        parts.push(rsvpSummary.join(' | '));
      } else {
        parts.push('Informational (no RSVP)');
      }

      if (occ.description) {
        const snippet = occ.description.replace(/\s+/g, ' ').trim().slice(0, 200);
        parts.push(`Notes: ${snippet}`);
      }

      return `- ${parts.join(' · ')}`;
    });

    return [
      `--- SHARED CALENDAR EVENTS (Calendars: ${calendarListLabel} | Current UTC: ${now.toISOString().slice(0, 16)}Z) ---`,
      ...lines,
    ].join('\n');
  },
};
