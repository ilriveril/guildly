import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_INITIATE_PERMISSIONS,
  DEFAULT_MEMBER_PERMISSIONS,
  Permissions,
  createCalendarEventSchema,
  hasPermission,
  serializePermissions,
  updateCalendarEventSchema,
  type ChannelDTO,
} from '@guildly/shared';
import {
  expandCalendarEventOccurrences,
  getZonedParts,
  type CalendarEventWithRelations,
} from '../src/services/calendar-recurrence';
import { calendarEventsTool } from '../src/extensions/ai-tools/calendar-events.tool';
import { calendarRoutes } from '../src/http/routes/calendar';
import { HttpError } from '../src/http/auth';
import type { AppContext } from '../src/context';

function makeEvent(
  overrides: Partial<CalendarEventWithRelations> = {},
): CalendarEventWithRelations {
  const now = new Date('2026-03-01T12:00:00.000Z');
  return {
    id: '11111111-1111-4111-8111-111111111111',
    channelId: '22222222-2222-4222-8222-222222222222',
    creatorId: '33333333-3333-4333-8333-333333333333',
    title: 'Weekly Raid',
    description: 'Bring potions',
    startAt: new Date('2026-03-07T23:00:00.000Z'), // 18:00 EST (America/New_York)
    endAt: new Date('2026-03-08T01:00:00.000Z'), // 2 hours
    allDay: false,
    startDate: null,
    endDate: null,
    timezone: 'America/New_York',
    color: '#6366f1',
    locationText: null,
    linkedChannelId: null,
    rsvpEnabled: true,
    maxAttendees: 10,
    recurrenceFreq: 'NONE',
    recurrenceUntil: null,
    recurrenceCount: null,
    reminderMinutes: [15],
    createdAt: now,
    updatedAt: now,
    exceptions: [],
    rsvps: [],
    ...overrides,
  };
}

describe('Shared Calendar permissions & schemas', () => {
  it('grants MANAGE_CALENDAR to Member by default, but not Initiate', () => {
    expect(hasPermission(DEFAULT_MEMBER_PERMISSIONS, Permissions.MANAGE_CALENDAR)).toBe(true);
    expect(hasPermission(DEFAULT_INITIATE_PERMISSIONS, Permissions.MANAGE_CALENDAR)).toBe(false);
  });

  it('rejects endAt before startAt in createCalendarEventSchema', () => {
    const res = createCalendarEventSchema.safeParse({
      title: 'Invalid',
      startAt: '2026-05-01T15:00:00.000Z',
      endAt: '2026-05-01T14:00:00.000Z',
    });
    expect(res.success).toBe(false);
  });

  it('requires occurrenceDate when editing a single occurrence', () => {
    const res = updateCalendarEventSchema.safeParse({
      scope: 'single',
      title: 'Moved',
    });
    expect(res.success).toBe(false);
  });
});

describe('Calendar recurrence expansion', () => {
  it('preserves local wall-clock time across DST transitions (America/New_York)', () => {
    // March 7, 2026 18:00 EST (UTC-5 = 23:00Z) -> March 14, 2026 18:00 EDT (UTC-4 = 22:00Z)
    const event = makeEvent({
      recurrenceFreq: 'WEEKLY',
      recurrenceCount: 3,
    });

    const occurrences = expandCalendarEventOccurrences(
      event,
      new Date('2026-03-01T00:00:00.000Z'),
      new Date('2026-03-31T23:59:59.000Z'),
    );

    expect(occurrences).toHaveLength(3);
    expect(occurrences.map((o) => o.occurrenceDate)).toEqual([
      '2026-03-07',
      '2026-03-14',
      '2026-03-21',
    ]);

    // First occurrence before DST: 23:00Z (18:00 EST)
    expect(occurrences[0]!.startAt).toBe('2026-03-07T23:00:00.000Z');
    // Second occurrence after DST spring-forward: 22:00Z (still 18:00 EDT!)
    expect(occurrences[1]!.startAt).toBe('2026-03-14T22:00:00.000Z');
    const localAfterDst = getZonedParts(new Date(occurrences[1]!.startAt), 'America/New_York');
    expect(localAfterDst.hour).toBe(18);
    expect(localAfterDst.minute).toBe(0);
  });

  it('clamps MONTHLY recurrence on month-end dates (Jan 31 -> Feb 28 -> Mar 31)', () => {
    const event = makeEvent({
      startAt: new Date('2026-01-31T15:00:00.000Z'),
      endAt: new Date('2026-01-31T16:00:00.000Z'),
      timezone: 'UTC',
      recurrenceFreq: 'MONTHLY',
      recurrenceCount: 3,
    });

    const occurrences = expandCalendarEventOccurrences(
      event,
      new Date('2026-01-01T00:00:00.000Z'),
      new Date('2026-04-30T23:59:59.000Z'),
    );

    expect(occurrences.map((o) => o.occurrenceDate)).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
    ]);
  });

  it('applies single-occurrence cancellations, overrides, and per-occurrence RSVPs', () => {
    const now = new Date('2026-03-01T12:00:00.000Z');
    const event = makeEvent({
      recurrenceFreq: 'WEEKLY',
      recurrenceUntil: '2026-03-28',
      exceptions: [
        {
          id: 'ex-1',
          eventId: '11111111-1111-4111-8111-111111111111',
          occurrenceDate: '2026-03-14',
          isCancelled: true,
          title: null,
          description: null,
          hasDescriptionOverride: false,
          startAt: null,
          endAt: null,
          allDay: null,
          startDate: null,
          endDate: null,
          color: null,
          locationText: null,
          hasLocationOverride: false,
          linkedChannelId: null,
          hasLinkedChannelOverride: false,
          rsvpEnabled: null,
          maxAttendees: null,
          hasMaxAttendeesOverride: false,
          reminderMinutes: [],
          hasReminderOverride: false,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: 'ex-2',
          eventId: '11111111-1111-4111-8111-111111111111',
          occurrenceDate: '2026-03-21',
          isCancelled: false,
          title: 'Special Boss Raid',
          description: null,
          hasDescriptionOverride: false,
          startAt: null,
          endAt: null,
          allDay: null,
          startDate: null,
          endDate: null,
          color: '#f43f5e',
          locationText: null,
          hasLocationOverride: false,
          linkedChannelId: null,
          hasLinkedChannelOverride: false,
          rsvpEnabled: null,
          maxAttendees: 20,
          hasMaxAttendeesOverride: true,
          reminderMinutes: [60],
          hasReminderOverride: true,
          createdAt: now,
          updatedAt: now,
        },
      ],
      rsvps: [
        {
          id: 'rsvp-1',
          eventId: '11111111-1111-4111-8111-111111111111',
          occurrenceDate: '2026-03-21',
          userId: 'user-a',
          status: 'GOING',
          remindersMuted: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
    });

    const occurrences = expandCalendarEventOccurrences(
      event,
      new Date('2026-03-01T00:00:00.000Z'),
      new Date('2026-03-31T23:59:59.000Z'),
    );

    expect(occurrences.map((o) => o.occurrenceDate)).toEqual([
      '2026-03-07',
      '2026-03-21',
      '2026-03-28',
    ]);
    expect(occurrences[0]!.rsvps).toHaveLength(0);
    expect(occurrences[1]!.title).toBe('Special Boss Raid');
    expect(occurrences[1]!.color).toBe('#f43f5e');
    expect(occurrences[1]!.maxAttendees).toBe(20);
    expect(occurrences[1]!.reminderMinutes).toEqual([60]);
    expect(occurrences[1]!.isException).toBe(true);
    expect(occurrences[1]!.rsvps).toHaveLength(1);
    expect(occurrences[1]!.rsvps[0]!.userId).toBe('user-a');
  });

  it('expands floating multi-day all-day events properly', () => {
    const event = makeEvent({
      allDay: true,
      startDate: '2026-04-10',
      endDate: '2026-04-12',
      startAt: new Date('2026-04-10T00:00:00.000Z'),
      endAt: new Date('2026-04-12T23:59:59.999Z'),
      recurrenceFreq: 'NONE',
    });

    const occurrences = expandCalendarEventOccurrences(
      event,
      new Date('2026-04-01T00:00:00.000Z'),
      new Date('2026-04-30T23:59:59.000Z'),
    );

    expect(occurrences).toHaveLength(1);
    expect(occurrences[0]!.allDay).toBe(true);
    expect(occurrences[0]!.startDate).toBe('2026-04-10');
    expect(occurrences[0]!.endDate).toBe('2026-04-12');
  });

  it('omits RSVPs and maxAttendees when rsvpEnabled is false (holidays/informational dates)', () => {
    const event = makeEvent({
      title: 'Christmas Day',
      allDay: true,
      startDate: '2026-12-25',
      endDate: '2026-12-25',
      startAt: new Date('2026-12-25T00:00:00.000Z'),
      endAt: new Date('2026-12-25T23:59:59.999Z'),
      rsvpEnabled: false,
      maxAttendees: 50,
    });

    const occurrences = expandCalendarEventOccurrences(
      event,
      new Date('2026-12-01T00:00:00.000Z'),
      new Date('2026-12-31T23:59:59.000Z'),
    );

    expect(occurrences).toHaveLength(1);
    expect(occurrences[0]!.rsvpEnabled).toBe(false);
    expect(occurrences[0]!.maxAttendees).toBeNull();
    expect(occurrences[0]!.rsvps).toEqual([]);
  });
});

describe('calendar_events AI bot tool', () => {
  const GUILD_ID = '00000000-0000-4000-8000-000000000001';
  const USER_A = '00000000-0000-4000-8000-000000000010';
  const CAL_PUBLIC_1 = '00000000-0000-4000-8000-000000000101';
  const CAL_PUBLIC_2 = '00000000-0000-4000-8000-000000000102';
  const CAL_PRIVATE = '00000000-0000-4000-8000-000000000103';
  const ROLE_MEMBER = '00000000-0000-4000-8000-000000000201';

  function makeMockApp() {
    const channelMap: Record<string, ChannelDTO> = {
      [CAL_PUBLIC_1]: {
        id: CAL_PUBLIC_1,
        categoryId: null,
        name: 'raid-schedule',
        topic: null,
        type: 'CALENDAR',
        position: 0,
        isPrivate: false,
        allowAiAgents: true,
        participantIds: [],
        managerUserIds: [],
        permissionOverwrites: [],
      },
      [CAL_PUBLIC_2]: {
        id: CAL_PUBLIC_2,
        categoryId: null,
        name: 'movie-nights',
        topic: null,
        type: 'CALENDAR',
        position: 1,
        isPrivate: false,
        allowAiAgents: true,
        participantIds: [],
        managerUserIds: [],
        permissionOverwrites: [],
      },
      [CAL_PRIVATE]: {
        id: CAL_PRIVATE,
        categoryId: null,
        name: 'officer-calendar',
        topic: null,
        type: 'CALENDAR',
        position: 2,
        isPrivate: true,
        allowAiAgents: true,
        participantIds: [],
        managerUserIds: [],
        permissionOverwrites: [],
      },
    };

    const soonStart = new Date(Date.now() + 2 * 86_400_000);
    const soonEnd = new Date(soonStart.getTime() + 2 * 3_600_000);

    const allEvents: CalendarEventWithRelations[] = [
      makeEvent({
        id: 'ev-1',
        channelId: CAL_PUBLIC_1,
        creatorId: USER_A,
        title: 'Mythic Raid',
        startAt: soonStart,
        endAt: soonEnd,
        timezone: 'UTC',
        rsvps: [
          {
            id: 'r1',
            eventId: 'ev-1',
            occurrenceDate: soonStart.toISOString().slice(0, 10),
            userId: USER_A,
            status: 'GOING',
            remindersMuted: false,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      }),
      makeEvent({
        id: 'ev-2',
        channelId: CAL_PUBLIC_2,
        creatorId: USER_A,
        title: 'Sci-Fi Marathon',
        startAt: new Date(soonStart.getTime() + 86_400_000),
        endAt: new Date(soonEnd.getTime() + 86_400_000),
        timezone: 'UTC',
      }),
      makeEvent({
        id: 'ev-3',
        channelId: CAL_PRIVATE,
        creatorId: USER_A,
        title: 'Secret Officer Sync',
        startAt: soonStart,
        endAt: soonEnd,
        timezone: 'UTC',
      }),
    ];

    const app = {
      guild: {
        ensureGuild: vi.fn().mockResolvedValue(GUILD_ID),
        getChannelDTO: vi.fn(async (id: string) => channelMap[id] ?? null),
      },
      prisma: {
        guildMember: {
          findUnique: vi.fn().mockResolvedValue({
            userId: USER_A,
            roles: [{ id: ROLE_MEMBER, permissions: DEFAULT_MEMBER_PERMISSIONS }],
          }),
          findMany: vi.fn().mockResolvedValue([
            { userId: USER_A, nickname: 'Mike', user: { displayName: 'Mike', username: 'mike' } },
          ]),
        },
        role: {
          findFirst: vi.fn().mockResolvedValue({ id: 'role-default' }),
        },
        channel: {
          findMany: vi.fn(async ({ where }: { where: { type?: string; id?: { in: string[] } } }) => {
            if (where?.type === 'CALENDAR') {
              return [{ id: CAL_PUBLIC_1 }, { id: CAL_PUBLIC_2 }, { id: CAL_PRIVATE }];
            }
            return [];
          }),
        },
        calendarEvent: {
          findMany: vi.fn(async ({ where }: { where: { channelId: { in: string[] } } }) =>
            allEvents.filter((ev) => where.channelId.in.includes(ev.channelId)),
          ),
        },
      },
    } as unknown as AppContext;

    return { app, channelMap };
  }

  it('aggregates events across multiple accessible calendars and hides private calendars', async () => {
    const { app, channelMap } = makeMockApp();
    const result = await calendarEventsTool.execute({
      app,
      channel: channelMap[CAL_PUBLIC_1]!,
      invokerUserId: USER_A,
      prompt: 'What is on the calendar this week?',
    });

    expect(result).toBeTruthy();
    expect(result).toContain('#raid-schedule');
    expect(result).toContain('Mythic Raid');
    expect(result).toContain('Going (1/10): Mike');
    expect(result).toContain('#movie-nights');
    expect(result).toContain('Sci-Fi Marathon');
    expect(result).not.toContain('officer-calendar');
    expect(result).not.toContain('Secret Officer Sync');
  });

  it('filters to a specific calendar when the user mentions #channel-name', async () => {
    const { app, channelMap } = makeMockApp();
    const result = await calendarEventsTool.execute({
      app,
      channel: channelMap[CAL_PUBLIC_1]!,
      invokerUserId: USER_A,
      prompt: 'What is coming up in #raid-schedule?',
    });

    expect(result).toBeTruthy();
    expect(result).toContain('Mythic Raid');
    expect(result).not.toContain('Sci-Fi Marathon');
  });
});

describe('Calendar route MANAGE_CALENDAR permission enforcement', () => {
  const CHANNEL_ID = '00000000-0000-4000-8000-000000000501';
  const EVENT_ID = '00000000-0000-4000-8000-000000000601';
  const USER_ACTOR = '00000000-0000-4000-8000-000000000701';
  const USER_OTHER = '00000000-0000-4000-8000-000000000702';
  const ROLE_DEFAULT = '00000000-0000-4000-8000-000000000801';
  const ROLE_MOD = '00000000-0000-4000-8000-000000000802';

  async function buildCalendarTestApp(opts: {
    permissions: bigint;
    roleIds?: string[];
    overwrites?: ChannelDTO['permissionOverwrites'];
    eventCreatorId?: string;
  }) {
    const channel: ChannelDTO = {
      id: CHANNEL_ID,
      categoryId: null,
      name: 'events',
      topic: null,
      type: 'CALENDAR',
      position: 0,
      isPrivate: false,
      allowAiAgents: true,
      participantIds: [],
      managerUserIds: [],
      permissionOverwrites: opts.overwrites ?? [],
    };

    const existingEvent = makeEvent({
      id: EVENT_ID,
      channelId: CHANNEL_ID,
      creatorId: opts.eventCreatorId ?? USER_OTHER,
    });

    const ctx = {
      sessions: {
        resolve: vi.fn().mockResolvedValue({
          user: { id: USER_ACTOR, username: 'actor', displayName: 'Actor' },
          sessionId: 'sess-1',
        }),
      },
      guild: {
        getMemberContext: vi.fn().mockResolvedValue({
          userId: USER_ACTOR,
          memberId: 'mem-1',
          roleIds: opts.roleIds ?? [ROLE_DEFAULT],
          defaultRoleId: ROLE_DEFAULT,
          permissions: opts.permissions,
        }),
        getChannelDTO: vi.fn().mockResolvedValue(channel),
        channelAudience: vi.fn().mockReturnValue({ type: 'all' }),
      },
      bus: { publish: vi.fn().mockResolvedValue(undefined) },
      prisma: {
        calendarEvent: {
          create: vi.fn().mockResolvedValue(existingEvent),
          findFirst: vi.fn().mockResolvedValue(existingEvent),
          update: vi.fn().mockResolvedValue(existingEvent),
          delete: vi.fn().mockResolvedValue(existingEvent),
        },
      },
    } as unknown as AppContext;

    const app = Fastify();
    await app.register(cookie);
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof HttpError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      return reply.code(500).send({ error: err instanceof Error ? err.message : String(err) });
    });
    await calendarRoutes(app, ctx);
    return app;
  }

  it('blocks creating, editing, and deleting when MANAGE_CALENDAR is missing even if MANAGE_CHANNELS is granted', async () => {
    const app = await buildCalendarTestApp({
      permissions: Permissions.VIEW_CHANNEL | Permissions.MANAGE_CHANNELS,
      eventCreatorId: USER_ACTOR,
    });

    const createRes = await app.inject({
      method: 'POST',
      url: `/api/channels/${CHANNEL_ID}/calendar/events`,
      payload: {
        title: 'Blocked Event',
        startAt: '2026-06-01T18:00:00.000Z',
        endAt: '2026-06-01T19:00:00.000Z',
      },
    });
    expect(createRes.statusCode).toBe(403);

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/channels/${CHANNEL_ID}/calendar/events/${EVENT_ID}`,
      payload: { scope: 'series', title: 'Blocked Edit' },
    });
    expect(patchRes.statusCode).toBe(403);

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/channels/${CHANNEL_ID}/calendar/events/${EVENT_ID}?scope=series`,
    });
    expect(delRes.statusCode).toBe(403);

    await app.close();
  });

  it('blocks a Moderator when MANAGE_CALENDAR is explicitly denied via channel overwrite', async () => {
    const app = await buildCalendarTestApp({
      permissions: Permissions.VIEW_CHANNEL | Permissions.MANAGE_CHANNELS | Permissions.MANAGE_CALENDAR,
      roleIds: [ROLE_DEFAULT, ROLE_MOD],
      overwrites: [
        {
          targetType: 'ROLE',
          targetId: ROLE_MOD,
          allow: '0',
          deny: serializePermissions(Permissions.MANAGE_CALENDAR),
        },
      ],
      eventCreatorId: USER_OTHER,
    });

    const createRes = await app.inject({
      method: 'POST',
      url: `/api/channels/${CHANNEL_ID}/calendar/events`,
      payload: {
        title: 'Denied Mod Event',
        startAt: '2026-06-01T18:00:00.000Z',
        endAt: '2026-06-01T19:00:00.000Z',
      },
    });
    expect(createRes.statusCode).toBe(403);

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/channels/${CHANNEL_ID}/calendar/events/${EVENT_ID}`,
      payload: { scope: 'series', title: 'Denied Mod Edit' },
    });
    expect(patchRes.statusCode).toBe(403);

    await app.close();
  });

  it('allows a Moderator with both MANAGE_CHANNELS and MANAGE_CALENDAR to create and edit any event', async () => {
    const app = await buildCalendarTestApp({
      permissions: Permissions.VIEW_CHANNEL | Permissions.MANAGE_CHANNELS | Permissions.MANAGE_CALENDAR,
      roleIds: [ROLE_DEFAULT, ROLE_MOD],
      eventCreatorId: USER_OTHER,
    });

    const createRes = await app.inject({
      method: 'POST',
      url: `/api/channels/${CHANNEL_ID}/calendar/events`,
      payload: {
        title: 'Mod Event',
        startAt: '2026-06-01T18:00:00.000Z',
        endAt: '2026-06-01T19:00:00.000Z',
      },
    });
    expect(createRes.statusCode).toBe(201);

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/channels/${CHANNEL_ID}/calendar/events/${EVENT_ID}`,
      payload: { scope: 'series', title: 'Mod Edit' },
    });
    expect(patchRes.statusCode).toBe(200);

    await app.close();
  });
});
