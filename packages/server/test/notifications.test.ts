import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MEMBER_PERMISSIONS,
  Permissions,
  checkMessageMention,
  isChannelMuteActive,
  resolveEffectiveNotificationLevel,
  shouldNotifyForMessage,
  type ChannelDTO,
  type MessageDTO,
} from '@guildly/shared';
import type { AppContext } from '../src/context';
import { HttpError } from '../src/http/auth';
import { notificationRoutes } from '../src/http/routes/notifications';
import { MemoryBus, type BusEvent } from '../src/realtime/bus';
import { resolveMessagePushTargetUserIds } from '../src/gateway/gateway';

describe('checkMessageMention', () => {
  const selfUser = {
    id: 'user-1',
    username: 'alice',
    displayName: 'Alice Cooper',
  };

  it('returns false when self is null', () => {
    expect(checkMessageMention('Hello @alice', null)).toEqual({
      isMentioned: false,
      isEveryone: false,
      mentionType: null,
    });
  });

  it('detects @username match (case-insensitive)', () => {
    expect(checkMessageMention('Hey @alice how are you?', selfUser)).toEqual({
      isMentioned: true,
      isEveryone: false,
      mentionType: 'mention',
    });

    expect(checkMessageMention('@ALICE', selfUser)).toEqual({
      isMentioned: true,
      isEveryone: false,
      mentionType: 'mention',
    });
  });

  it('detects @displayName match (case-insensitive)', () => {
    expect(checkMessageMention('Hello @Alice Cooper check this', selfUser)).toEqual({
      isMentioned: true,
      isEveryone: false,
      mentionType: 'mention',
    });
  });

  it('detects guild nickname match', () => {
    expect(checkMessageMention('Ping @Ace', selfUser, 'Ace')).toEqual({
      isMentioned: true,
      isEveryone: false,
      mentionType: 'mention',
    });
  });

  it('detects @everyone and @here', () => {
    expect(checkMessageMention('@everyone announcement time', selfUser)).toEqual({
      isMentioned: true,
      isEveryone: true,
      mentionType: 'everyone',
    });

    expect(checkMessageMention('Join voice @here', selfUser)).toEqual({
      isMentioned: true,
      isEveryone: true,
      mentionType: 'everyone',
    });
  });

  it('detects @username with punctuation (e.g., @alice! or @alice,)', () => {
    expect(checkMessageMention('Hello @alice!', selfUser)).toEqual({
      isMentioned: true,
      isEveryone: false,
      mentionType: 'mention',
    });

    expect(checkMessageMention('Thanks, @alice, for your help', selfUser)).toEqual({
      isMentioned: true,
      isEveryone: false,
      mentionType: 'mention',
    });
  });

  it('does not false positive on email addresses or non-mentions', () => {
    expect(checkMessageMention('Send to alice@example.com', selfUser)).toEqual({
      isMentioned: false,
      isEveryone: false,
      mentionType: null,
    });

    expect(checkMessageMention('Hey @bob and @charlie', selfUser)).toEqual({
      isMentioned: false,
      isEveryone: false,
      mentionType: null,
    });
  });
});

describe('Per-Channel Notification Resolution & Guild Mute Override', () => {
  const nowMs = Date.parse('2026-11-19T12:00:00.000Z');
  const futureIso = '2026-11-19T13:00:00.000Z';
  const pastIso = '2026-11-19T11:00:00.000Z';

  it('isChannelMuteActive detects indefinite and timed mutes accurately', () => {
    expect(isChannelMuteActive(null, nowMs)).toBe(false);
    expect(isChannelMuteActive({ level: 'DEFAULT', mutedUntil: null }, nowMs)).toBe(false);
    expect(isChannelMuteActive({ level: 'ALL', mutedUntil: null }, nowMs)).toBe(false);
    expect(isChannelMuteActive({ level: 'MENTIONS', mutedUntil: null }, nowMs)).toBe(false);
    expect(isChannelMuteActive({ level: 'NONE', mutedUntil: null }, nowMs)).toBe(true);
    expect(isChannelMuteActive({ level: 'NONE', mutedUntil: futureIso }, nowMs)).toBe(true);
    expect(isChannelMuteActive({ level: 'NONE', mutedUntil: pastIso }, nowMs)).toBe(false);
    expect(isChannelMuteActive({ level: 'NONE', mutedUntil: new Date(nowMs).toISOString() }, nowMs)).toBe(false);
  });

  it('resolves channel defaults by channel type when guild is not muted', () => {
    expect(
      resolveEffectiveNotificationLevel({ setting: null, guildMuted: false, channelType: 'TEXT', nowMs }),
    ).toBe('MENTIONS');
    expect(
      resolveEffectiveNotificationLevel({ setting: null, guildMuted: false, channelType: 'VOICE_STAGE', nowMs }),
    ).toBe('MENTIONS');
    expect(
      resolveEffectiveNotificationLevel({ setting: null, guildMuted: false, channelType: 'DM', nowMs }),
    ).toBe('ALL');
    expect(
      resolveEffectiveNotificationLevel({ setting: null, guildMuted: false, channelType: 'GROUP_DM', nowMs }),
    ).toBe('ALL');
  });

  it('evaluates per-channel overrides and expires timed mutes back to default', () => {
    expect(
      resolveEffectiveNotificationLevel({
        setting: { level: 'ALL', mutedUntil: null },
        guildMuted: false,
        channelType: 'TEXT',
        nowMs,
      }),
    ).toBe('ALL');

    expect(
      resolveEffectiveNotificationLevel({
        setting: { level: 'MENTIONS', mutedUntil: null },
        guildMuted: false,
        channelType: 'DM',
        nowMs,
      }),
    ).toBe('MENTIONS');

    expect(
      resolveEffectiveNotificationLevel({
        setting: { level: 'NONE', mutedUntil: futureIso },
        guildMuted: false,
        channelType: 'TEXT',
        nowMs,
      }),
    ).toBe('NONE');

    expect(
      resolveEffectiveNotificationLevel({
        setting: { level: 'NONE', mutedUntil: pastIso },
        guildMuted: false,
        channelType: 'TEXT',
        nowMs,
      }),
    ).toBe('MENTIONS');

    expect(
      resolveEffectiveNotificationLevel({
        setting: { level: 'NONE', mutedUntil: pastIso },
        guildMuted: false,
        channelType: 'DM',
        nowMs,
      }),
    ).toBe('ALL');
  });

  it('global guild mute overrides all per-channel settings including ALL and MENTIONS', () => {
    expect(
      resolveEffectiveNotificationLevel({
        setting: { level: 'ALL', mutedUntil: null },
        guildMuted: true,
        channelType: 'TEXT',
        nowMs,
      }),
    ).toBe('NONE');

    expect(
      resolveEffectiveNotificationLevel({
        setting: { level: 'MENTIONS', mutedUntil: null },
        guildMuted: true,
        channelType: 'TEXT',
        nowMs,
      }),
    ).toBe('NONE');

    expect(
      shouldNotifyForMessage({
        setting: { level: 'ALL', mutedUntil: null },
        guildMuted: true,
        channelType: 'DM',
        isMentioned: true,
        nowMs,
      }),
    ).toEqual({ notify: false, effectiveLevel: 'NONE' });
  });

  it('Do Not Disturb (dnd) overrides all per-channel settings just like global guild mute', () => {
    expect(
      resolveEffectiveNotificationLevel({
        setting: { level: 'ALL', mutedUntil: null },
        guildMuted: false,
        dnd: true,
        channelType: 'TEXT',
        nowMs,
      }),
    ).toBe('NONE');

    expect(
      resolveEffectiveNotificationLevel({
        setting: { level: 'MENTIONS', mutedUntil: null },
        guildMuted: false,
        dnd: true,
        channelType: 'TEXT',
        nowMs,
      }),
    ).toBe('NONE');

    expect(
      resolveEffectiveNotificationLevel({
        setting: null,
        guildMuted: false,
        dnd: true,
        channelType: 'DM',
        nowMs,
      }),
    ).toBe('NONE');

    expect(
      shouldNotifyForMessage({
        setting: { level: 'ALL', mutedUntil: null },
        guildMuted: false,
        dnd: true,
        channelType: 'TEXT',
        isMentioned: true,
        nowMs,
      }),
    ).toEqual({ notify: false, effectiveLevel: 'NONE' });
  });

  it('shouldNotifyForMessage enforces ALL, MENTIONS, and NONE accurately', () => {
    expect(
      shouldNotifyForMessage({
        setting: { level: 'ALL', mutedUntil: null },
        guildMuted: false,
        channelType: 'TEXT',
        isMentioned: false,
        nowMs,
      }),
    ).toEqual({ notify: true, effectiveLevel: 'ALL' });

    expect(
      shouldNotifyForMessage({
        setting: { level: 'MENTIONS', mutedUntil: null },
        guildMuted: false,
        channelType: 'DM',
        isMentioned: false,
        nowMs,
      }),
    ).toEqual({ notify: false, effectiveLevel: 'MENTIONS' });

    expect(
      shouldNotifyForMessage({
        setting: { level: 'MENTIONS', mutedUntil: null },
        guildMuted: false,
        channelType: 'DM',
        isMentioned: true,
        nowMs,
      }),
    ).toEqual({ notify: true, effectiveLevel: 'MENTIONS' });

    expect(
      shouldNotifyForMessage({
        setting: { level: 'NONE', mutedUntil: null },
        guildMuted: false,
        channelType: 'TEXT',
        isMentioned: true,
        nowMs,
      }),
    ).toEqual({ notify: false, effectiveLevel: 'NONE' });
  });
});

describe('PUT /api/channels/:channelId/notifications & Preferences Route', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const publicChannelId = '22222222-2222-4222-8222-222222222222';
  const hiddenPrivateChannelId = '33333333-3333-4333-8333-333333333333';
  const guildId = '44444444-4444-4444-8444-444444444444';

  function makeTestServer() {
    const store = new Map<
      string,
      { userId: string; channelId: string; level: 'DEFAULT' | 'ALL' | 'MENTIONS' | 'NONE'; mutedUntil: Date | null }
    >();
    const bus = new MemoryBus();
    const publishedEvents: BusEvent[] = [];
    bus.subscribe((ev) => publishedEvents.push(ev));

    const channelsById = new Map<string, ChannelDTO>([
      [
        publicChannelId,
        {
          id: publicChannelId,
          categoryId: null,
          name: 'general',
          topic: null,
          type: 'TEXT',
          position: 0,
          isPrivate: false,
          allowAiAgents: true,
          participantIds: [],
          managerUserIds: [],
        },
      ],
      [
        hiddenPrivateChannelId,
        {
          id: hiddenPrivateChannelId,
          categoryId: null,
          name: 'secret-room',
          topic: null,
          type: 'TEXT',
          position: 1,
          isPrivate: true,
          allowAiAgents: false,
          participantIds: [],
          managerUserIds: [],
        },
      ],
    ]);

    const mockPrisma = {
      guildMember: {
        findUnique: vi.fn(async () => ({ notificationsMuted: false })),
      },
      channelNotificationSetting: {
        findMany: vi.fn(async () => Array.from(store.values())),
        deleteMany: vi.fn(async ({ where }: { where: { userId: string; channelId: string } }) => {
          store.delete(`${where.userId}:${where.channelId}`);
          return { count: 1 };
        }),
        upsert: vi.fn(
          async ({
            where,
            create,
            update,
          }: {
            where: { userId_channelId: { userId: string; channelId: string } };
            create: { userId: string; channelId: string; level: 'ALL' | 'MENTIONS' | 'NONE'; mutedUntil: Date | null };
            update: { level: 'ALL' | 'MENTIONS' | 'NONE'; mutedUntil: Date | null };
          }) => {
            const key = `${where.userId_channelId.userId}:${where.userId_channelId.channelId}`;
            const existing = store.get(key);
            const next = existing
              ? { ...existing, level: update.level, mutedUntil: update.mutedUntil }
              : { userId: create.userId, channelId: create.channelId, level: create.level, mutedUntil: create.mutedUntil };
            store.set(key, next);
            return next;
          },
        ),
      },
    };

    const mockCtx = {
      prisma: mockPrisma,
      bus,
      sessions: {
        resolve: vi.fn(async (token?: string) =>
          token === 'valid-token'
            ? {
                sessionId: 'sess-1',
                user: { id: userId, username: 'alice', displayName: 'Alice' },
              }
            : null,
        ),
      },
      guild: {
        ensureGuild: vi.fn(async () => guildId),
        getMemberContext: vi.fn(async () => ({
          userId,
          memberId: 'member-1',
          roleIds: ['role-member'],
          permissions: DEFAULT_MEMBER_PERMISSIONS,
        })),
        getChannelDTO: vi.fn(async (cid: string) => channelsById.get(cid) ?? null),
      },
    } as unknown as AppContext;

    const app = Fastify({ logger: false });
    app.register(cookie);
    app.setErrorHandler((err: Error & { statusCode?: number; extra?: Record<string, unknown> }, _req, reply) => {
      if (err instanceof HttpError) {
        return reply.code(err.statusCode).send({ error: err.message, ...err.extra });
      }
      return reply.code(err.statusCode ?? 500).send({ error: err.message });
    });
    app.register(async (instance) => {
      await notificationRoutes(instance, mockCtx);
    });

    return { app, store, publishedEvents };
  }

  it('persists ALL, MENTIONS, timed NONE, and clears on DEFAULT with user-scoped event broadcast', async () => {
    const { app, store, publishedEvents } = makeTestServer();
    await app.ready();

    // 1. Set ALL
    const allRes = await app.inject({
      method: 'PUT',
      url: `/api/channels/${publicChannelId}/notifications`,
      headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' },
      payload: { level: 'ALL' },
    });
    expect(allRes.statusCode).toBe(200);
    expect(allRes.json()).toEqual({
      setting: { userId, channelId: publicChannelId, level: 'ALL', mutedUntil: null },
    });
    expect(store.size).toBe(1);

    // Allow microtask MemoryBus delivery
    await new Promise((r) => setTimeout(r, 10));
    expect(publishedEvents.at(-1)).toEqual({
      op: 'CHANNEL_NOTIFICATION_UPDATE',
      d: { setting: { userId, channelId: publicChannelId, level: 'ALL', mutedUntil: null } },
      audience: { type: 'user', userId },
    });

    // 2. Set timed NONE
    const futureMutedUntil = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const muteRes = await app.inject({
      method: 'PUT',
      url: `/api/channels/${publicChannelId}/notifications`,
      headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' },
      payload: { level: 'NONE', mutedUntil: futureMutedUntil },
    });
    expect(muteRes.statusCode).toBe(200);
    expect(muteRes.json()).toEqual({
      setting: { userId, channelId: publicChannelId, level: 'NONE', mutedUntil: futureMutedUntil },
    });

    // 3. Preferences GET includes active override and ignores expired mutes
    const expiredId = '55555555-5555-4555-8555-555555555555';
    store.set(`${userId}:${expiredId}`, {
      userId,
      channelId: expiredId,
      level: 'NONE',
      mutedUntil: new Date(Date.now() - 60_000),
    });
    const prefRes = await app.inject({
      method: 'GET',
      url: '/api/guild/notifications/preferences',
      headers: { authorization: 'Bearer valid-token' },
    });
    expect(prefRes.statusCode).toBe(200);
    expect(prefRes.json()).toEqual({
      muted: false,
      channels: [{ userId, channelId: publicChannelId, level: 'NONE', mutedUntil: futureMutedUntil }],
    });

    // 4. Reset to DEFAULT deletes persisted override
    const defaultRes = await app.inject({
      method: 'PUT',
      url: `/api/channels/${publicChannelId}/notifications`,
      headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' },
      payload: { level: 'DEFAULT' },
    });
    expect(defaultRes.statusCode).toBe(200);
    expect(defaultRes.json()).toEqual({
      setting: { userId, channelId: publicChannelId, level: 'DEFAULT', mutedUntil: null },
    });
    expect(store.has(`${userId}:${publicChannelId}`)).toBe(false);

    await app.close();
  });

  it('rejects past mutedUntil with 400 and inaccessible private channels with 404', async () => {
    const { app } = makeTestServer();
    await app.ready();

    const pastRes = await app.inject({
      method: 'PUT',
      url: `/api/channels/${publicChannelId}/notifications`,
      headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' },
      payload: { level: 'NONE', mutedUntil: new Date(Date.now() - 10_000).toISOString() },
    });
    expect(pastRes.statusCode).toBe(400);

    const hiddenRes = await app.inject({
      method: 'PUT',
      url: `/api/channels/${hiddenPrivateChannelId}/notifications`,
      headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' },
      payload: { level: 'ALL' },
    });
    expect(hiddenRes.statusCode).toBe(404);

    await app.close();
  });
});

describe('Gateway Web Push Dispatcher (resolveMessagePushTargetUserIds)', () => {
  const guildId = 'guild-1';
  const authorId = 'user-author';
  const bobId = 'user-bob';
  const carolId = 'user-carol';
  const daveId = 'user-dave';
  const erinId = 'user-erin';

  const textChannel: ChannelDTO = {
    id: 'chan-text',
    categoryId: null,
    name: 'general',
    topic: null,
    type: 'TEXT',
    position: 0,
    isPrivate: false,
    allowAiAgents: true,
    participantIds: [],
    managerUserIds: [],
  };

  function makeMessage(content: string): MessageDTO {
    return {
      id: 'msg-1',
      channelId: textChannel.id,
      author: {
        id: authorId,
        username: 'alice',
        displayName: 'Alice',
        avatarUrl: null,
        isBot: false,
      },
      content,
      replyToId: null,
      replyTo: null,
      reactions: [],
      isPinned: false,
      isEdited: false,
      metadata: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  it('evaluates ChannelNotificationSetting (ALL, NONE, expired timed mute) and enforces GuildMember.notificationsMuted override', async () => {
    const nowMs = Date.parse('2026-11-19T12:00:00.000Z');
    const mockMembers = [
      { userId: bobId, nickname: null, notificationsMuted: false, user: { username: 'bob', displayName: 'Bob' } },
      { userId: carolId, nickname: null, notificationsMuted: false, user: { username: 'carol', displayName: 'Carol' } },
      { userId: daveId, nickname: null, notificationsMuted: true, user: { username: 'dave', displayName: 'Dave' } },
      { userId: erinId, nickname: null, notificationsMuted: false, user: { username: 'erin', displayName: 'Erin' } },
    ];

    const settingRows = [
      // Bob wants ALL messages
      { userId: bobId, channelId: textChannel.id, level: 'ALL' as const, mutedUntil: null },
      // Carol muted this channel indefinitely
      { userId: carolId, channelId: textChannel.id, level: 'NONE' as const, mutedUntil: null },
      // Dave set ALL on the channel, BUT globally muted the guild -> must NOT be notified
      { userId: daveId, channelId: textChannel.id, level: 'ALL' as const, mutedUntil: null },
      // Erin had a timed mute that already expired -> falls back to MENTIONS
      {
        userId: erinId,
        channelId: textChannel.id,
        level: 'NONE' as const,
        mutedUntil: new Date(nowMs - 60_000),
      },
    ];

    const mockPrisma = {
      channelNotificationSetting: {
        findMany: vi.fn(async () => settingRows),
      },
      guildMember: {
        findMany: vi.fn(async ({ where }: { where: { userId?: { in?: string[]; not?: string }; notificationsMuted?: boolean } }) => {
          return mockMembers.filter((m) => {
            if (where.notificationsMuted === false && m.notificationsMuted) return false;
            if (where.userId?.in && !where.userId.in.includes(m.userId)) return false;
            if (where.userId?.not && m.userId === where.userId.not) return false;
            return true;
          });
        }),
      },
    };

    const mockGuild = {
      ensureGuild: vi.fn(async () => guildId),
      getMemberContext: vi.fn(async (uid: string) => ({
        userId: uid,
        memberId: `mem-${uid}`,
        roleIds: ['role-member'],
        permissions: Permissions.VIEW_CHANNEL | DEFAULT_MEMBER_PERMISSIONS,
      })),
    };

    const mockPresence = {
      getStatuses: vi.fn(async () => new Map<string, 'offline'>()),
    };

    // 1. Non-mention message: only Bob (ALL, unmuted guild) should receive push; Dave (guild muted) is overridden.
    const nonMentionTargets = await resolveMessagePushTargetUserIds({
      prisma: mockPrisma as never,
      guild: mockGuild as never,
      presence: mockPresence as never,
      channel: textChannel,
      message: makeMessage('Hello everyone without at sign'),
      connectedUserIds: new Set(),
      nowMs,
    });
    expect(nonMentionTargets).toEqual([bobId]);

    // 2. @everyone message: Bob (ALL) and Erin (expired mute -> MENTIONS) receive push; Carol (NONE) and Dave (guild muted) do not.
    const mentionTargets = await resolveMessagePushTargetUserIds({
      prisma: mockPrisma as never,
      guild: mockGuild as never,
      presence: mockPresence as never,
      channel: textChannel,
      message: makeMessage('@everyone standup time!'),
      connectedUserIds: new Set(),
      nowMs,
    });
    expect(mentionTargets).toEqual([bobId, erinId]);
  });

  it('suppresses Web Push for offline users whose preferred presence status is Do Not Disturb (dnd)', async () => {
    const nowMs = Date.parse('2026-11-19T12:00:00.000Z');
    const mockMembers = [
      { userId: bobId, nickname: null, notificationsMuted: false, user: { username: 'bob', displayName: 'Bob' } },
      { userId: erinId, nickname: null, notificationsMuted: false, user: { username: 'erin', displayName: 'Erin' } },
    ];

    const mockPrisma = {
      channelNotificationSetting: {
        findMany: vi.fn(async () => [
          { userId: bobId, channelId: textChannel.id, level: 'ALL' as const, mutedUntil: null },
        ]),
      },
      guildMember: {
        findMany: vi.fn(async () => mockMembers),
      },
    };

    const mockGuild = {
      ensureGuild: vi.fn(async () => guildId),
      getMemberContext: vi.fn(async (uid: string) => ({
        userId: uid,
        memberId: `mem-${uid}`,
        roleIds: ['role-member'],
        permissions: Permissions.VIEW_CHANNEL | DEFAULT_MEMBER_PERMISSIONS,
      })),
    };

    const mockPresence = {
      getStatuses: vi.fn(async () => new Map<string, 'offline'>()),
      getPreferredStatuses: vi.fn(
        async () =>
          new Map<string, 'online' | 'idle' | 'dnd'>([
            [bobId, 'dnd'],
            [erinId, 'online'],
          ]),
      ),
    };

    const targets = await resolveMessagePushTargetUserIds({
      prisma: mockPrisma as never,
      guild: mockGuild as never,
      presence: mockPresence as never,
      channel: textChannel,
      message: makeMessage('@everyone check this out'),
      connectedUserIds: new Set(),
      nowMs,
    });

    // Bob is in DND (even with ALL override and @everyone), so only Erin receives push.
    expect(targets).toEqual([erinId]);
  });
});
