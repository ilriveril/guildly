import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_MEMBER_PERMISSIONS, type ChannelDTO } from '@guildly/shared';
import type { AppContext } from '../src/context';
import { HttpError } from '../src/http/auth';
import { settingsRoutes } from '../src/http/routes/settings';
import { MemoryBus, type BusEvent } from '../src/realtime/bus';

const GUILD_ID = '00000000-0000-4000-8000-000000000001';
const USER_A = '00000000-0000-4000-8000-000000000010';
const USER_B = '00000000-0000-4000-8000-000000000020';
const CH_GENERAL = '00000000-0000-4000-8000-000000000101';
const CH_RANDOM = '00000000-0000-4000-8000-000000000102';
const CH_PRIVATE = '00000000-0000-4000-8000-000000000103';
const CH_DM = '00000000-0000-4000-8000-000000000104';
const CAT_TEXT = '00000000-0000-4000-8000-000000000201';
const CAT_VOICE = '00000000-0000-4000-8000-000000000202';
const CAT_UNKNOWN = '00000000-0000-4000-8000-000000000299';

interface PrefRow {
  id: string;
  userId: string;
  channelId: string;
  hidden: boolean;
  position: number | null;
}

interface CatPrefRow {
  id: string;
  userId: string;
  categoryId: string;
  hidden: boolean;
  position: number | null;
}

function makeRawChannel(dto: ChannelDTO) {
  return {
    id: dto.id,
    guildId: GUILD_ID,
    categoryId: dto.categoryId,
    name: dto.name,
    topic: dto.topic,
    type: dto.type,
    position: dto.position,
    isPrivate: dto.isPrivate,
    allowAiAgents: dto.allowAiAgents,
    createdAt: new Date(),
    participants: dto.participantIds.map((userId) => ({ userId, hidden: false, clearedAt: null })),
    managers: dto.managerUserIds.map((userId) => ({ userId })),
    permissionOverwrites: [],
  };
}

async function createTestApp(activeUserId: string) {
  const channels: Record<string, ChannelDTO> = {
    [CH_GENERAL]: {
      id: CH_GENERAL,
      categoryId: '00000000-0000-4000-8000-000000000201',
      name: 'general',
      topic: null,
      type: 'TEXT',
      position: 0,
      isPrivate: false,
      allowAiAgents: true,
      participantIds: [],
      managerUserIds: [],
      permissionOverwrites: [],
    },
    [CH_RANDOM]: {
      id: CH_RANDOM,
      categoryId: '00000000-0000-4000-8000-000000000201',
      name: 'random',
      topic: null,
      type: 'TEXT',
      position: 1,
      isPrivate: false,
      allowAiAgents: true,
      participantIds: [],
      managerUserIds: [],
      permissionOverwrites: [],
    },
    [CH_PRIVATE]: {
      id: CH_PRIVATE,
      categoryId: '00000000-0000-4000-8000-000000000201',
      name: 'secret-room',
      topic: null,
      type: 'TEXT',
      position: 2,
      isPrivate: true,
      allowAiAgents: false,
      participantIds: [USER_B],
      managerUserIds: [],
      permissionOverwrites: [],
    },
    [CH_DM]: {
      id: CH_DM,
      categoryId: null,
      name: 'dm',
      topic: null,
      type: 'DM',
      position: 0,
      isPrivate: true,
      allowAiAgents: false,
      participantIds: [USER_A, USER_B],
      managerUserIds: [],
      permissionOverwrites: [],
    },
  };

  const prefs = new Map<string, PrefRow>();
  const catPrefs = new Map<string, CatPrefRow>();
  const key = (userId: string, channelId: string) => `${userId}:${channelId}`;
  const validCategories = new Set([CAT_TEXT, CAT_VOICE]);

  const bus = new MemoryBus();
  const events: BusEvent[] = [];
  await bus.subscribe((ev) => events.push(ev));

  let currentUserId = activeUserId;

  const prisma = {
    userChannelPreference: {
      findMany: vi.fn(async ({ where }: { where: { userId: string } }) =>
        Array.from(prefs.values()).filter((p) => p.userId === where.userId),
      ),
      findUnique: vi.fn(
        async ({ where }: { where: { userId_channelId: { userId: string; channelId: string } } }) =>
          prefs.get(key(where.userId_channelId.userId, where.userId_channelId.channelId)) ?? null,
      ),
      upsert: vi.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { userId_channelId: { userId: string; channelId: string } };
          create: { userId: string; channelId: string; hidden: boolean; position: number | null };
          update: { hidden?: boolean; position?: number | null };
        }) => {
          const k = key(where.userId_channelId.userId, where.userId_channelId.channelId);
          const existing = prefs.get(k);
          const row: PrefRow = existing
            ? {
                ...existing,
                ...(update.hidden !== undefined ? { hidden: update.hidden } : {}),
                ...(update.position !== undefined ? { position: update.position } : {}),
              }
            : { id: k, ...create };
          prefs.set(k, row);
          return row;
        },
      ),
      deleteMany: vi.fn(async ({ where }: { where: { userId: string; channelId?: string } }) => {
        let count = 0;
        for (const [k, row] of Array.from(prefs.entries())) {
          if (row.userId === where.userId && (!where.channelId || row.channelId === where.channelId)) {
            prefs.delete(k);
            count++;
          }
        }
        return { count };
      }),
    },
    userCategoryPreference: {
      findMany: vi.fn(async ({ where }: { where: { userId: string } }) =>
        Array.from(catPrefs.values()).filter((p) => p.userId === where.userId),
      ),
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: { userId_categoryId: { userId: string; categoryId: string } };
        }) =>
          catPrefs.get(
            key(where.userId_categoryId.userId, where.userId_categoryId.categoryId),
          ) ?? null,
      ),
      upsert: vi.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { userId_categoryId: { userId: string; categoryId: string } };
          create: { userId: string; categoryId: string; hidden: boolean; position: number | null };
          update: { hidden?: boolean; position?: number | null };
        }) => {
          const k = key(where.userId_categoryId.userId, where.userId_categoryId.categoryId);
          const existing = catPrefs.get(k);
          const row: CatPrefRow = existing
            ? {
                ...existing,
                ...(update.hidden !== undefined ? { hidden: update.hidden } : {}),
                ...(update.position !== undefined ? { position: update.position } : {}),
              }
            : { id: k, ...create };
          catPrefs.set(k, row);
          return row;
        },
      ),
      deleteMany: vi.fn(async ({ where }: { where: { userId: string; categoryId?: string } }) => {
        let count = 0;
        for (const [k, row] of Array.from(catPrefs.entries())) {
          if (row.userId === where.userId && (!where.categoryId || row.categoryId === where.categoryId)) {
            catPrefs.delete(k);
            count++;
          }
        }
        return { count };
      }),
    },
    category: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; guildId: string } }) =>
        where.guildId === GUILD_ID && validCategories.has(where.id) ? { id: where.id } : null,
      ),
      findMany: vi.fn(
        async ({ where }: { where: { guildId: string; id: { in: string[] } } }) =>
          where.guildId === GUILD_ID
            ? where.id.in.filter((id) => validCategories.has(id)).map((id) => ({ id }))
            : [],
      ),
    },
    channel: {
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: { id?: { in: string[] }; type?: { notIn?: string[] } };
        }) => {
          const ids = where.id?.in ?? Object.keys(channels);
          const excluded = new Set(where.type?.notIn ?? []);
          return ids
            .map((id) => channels[id])
            .filter((c): c is ChannelDTO => c !== undefined && !excluded.has(c.type))
            .map(makeRawChannel);
        },
      ),
    },
    $transaction: vi.fn(async (ops: Array<Promise<unknown>>) => Promise.all(ops)),
  };

  const ctx = {
    prisma,
    bus,
    guild: {
      ensureGuild: vi.fn(async () => GUILD_ID),
      getChannelDTO: vi.fn(async (id: string) => channels[id] ?? null),
    },
    sessions: {
      resolve: vi.fn(async () => ({
        sessionId: 'sess-1',
        user: {
          id: currentUserId,
          username: currentUserId === USER_A ? 'alice' : 'bob',
          displayName: currentUserId === USER_A ? 'Alice' : 'Bob',
          isInstanceAdmin: false,
          isBot: false,
        },
      })),
    },
  } as unknown as AppContext;

  // Wire getMemberContext onto ctx.guild
  (ctx.guild as unknown as Record<string, unknown>).getMemberContext = vi.fn(async (uid: string) => ({
    userId: uid,
    memberId: `member-${uid}`,
    roleIds: ['role-member'],
    defaultRoleId: 'role-default',
    permissions: DEFAULT_MEMBER_PERMISSIONS,
  }));

  const app = Fastify();
  await app.register(cookie);
  app.decorateRequest('auth', null);
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send({ error: err.message });
    }
    return reply.code(500).send({ error: err instanceof Error ? err.message : 'Internal error' });
  });
  await settingsRoutes(app, ctx);

  return {
    app,
    prefs,
    events,
    setActiveUser: (uid: string) => {
      currentUserId = uid;
    },
  };
}

describe('Per-user channel visibility & ordering preferences', () => {
  it('hides and unhides a channel for the authenticated user without affecting others', async () => {
    const { app, events, setActiveUser } = await createTestApp(USER_A);

    const hideRes = await app.inject({
      method: 'PATCH',
      url: `/api/me/channel-preferences/${CH_RANDOM}`,
      headers: { authorization: 'Bearer tok' },
      payload: { hidden: true },
    });
    expect(hideRes.statusCode).toBe(200);
    expect(hideRes.json()).toEqual({
      preferences: [{ channelId: CH_RANDOM, hidden: true, position: null }],
    });
    expect(events.at(-1)).toEqual({
      op: 'USER_CHANNEL_PREFERENCES_UPDATE',
      d: { preferences: [{ channelId: CH_RANDOM, hidden: true, position: null }] },
      audience: { type: 'user', userId: USER_A },
    });

    // User B is unaffected when hiding their own channel or resetting
    setActiveUser(USER_B);
    const hideB = await app.inject({
      method: 'PATCH',
      url: `/api/me/channel-preferences/${CH_GENERAL}`,
      headers: { authorization: 'Bearer tok' },
      payload: { hidden: true },
    });
    expect(hideB.statusCode).toBe(200);
    expect(hideB.json().preferences).toEqual([
      { channelId: CH_GENERAL, hidden: true, position: null },
    ]);

    // User A unhiding clears the default row completely
    setActiveUser(USER_A);
    const unhideRes = await app.inject({
      method: 'PATCH',
      url: `/api/me/channel-preferences/${CH_RANDOM}`,
      headers: { authorization: 'Bearer tok' },
      payload: { hidden: false },
    });
    expect(unhideRes.statusCode).toBe(200);
    expect(unhideRes.json()).toEqual({ preferences: [] });

    await app.close();
  });

  it('rejects hiding DM channels or inaccessible private channels', async () => {
    const { app } = await createTestApp(USER_A);

    const dmRes = await app.inject({
      method: 'PATCH',
      url: `/api/me/channel-preferences/${CH_DM}`,
      headers: { authorization: 'Bearer tok' },
      payload: { hidden: true },
    });
    expect(dmRes.statusCode).toBe(404);

    const privRes = await app.inject({
      method: 'PATCH',
      url: `/api/me/channel-preferences/${CH_PRIVATE}`,
      headers: { authorization: 'Bearer tok' },
      payload: { hidden: true },
    });
    expect(privRes.statusCode).toBe(404);

    await app.close();
  });

  it('reorders channels per user while preserving hidden flags and resets cleanly', async () => {
    const { app, events } = await createTestApp(USER_A);

    // Hide CH_RANDOM first
    await app.inject({
      method: 'PATCH',
      url: `/api/me/channel-preferences/${CH_RANDOM}`,
      headers: { authorization: 'Bearer tok' },
      payload: { hidden: true },
    });

    // Reorder [CH_RANDOM, CH_GENERAL]
    const reorderRes = await app.inject({
      method: 'PUT',
      url: '/api/me/channel-preferences/reorder',
      headers: { authorization: 'Bearer tok' },
      payload: { channelIds: [CH_RANDOM, CH_GENERAL] },
    });
    expect(reorderRes.statusCode).toBe(200);
    expect(reorderRes.json().preferences).toEqual([
      { channelId: CH_RANDOM, hidden: true, position: 0 },
      { channelId: CH_GENERAL, hidden: false, position: 1 },
    ]);

    // Reject duplicate channel IDs
    const dupRes = await app.inject({
      method: 'PUT',
      url: '/api/me/channel-preferences/reorder',
      headers: { authorization: 'Bearer tok' },
      payload: { channelIds: [CH_GENERAL, CH_GENERAL] },
    });
    expect(dupRes.statusCode).toBe(400);

    // Reject inaccessible private channel
    const privReorder = await app.inject({
      method: 'PUT',
      url: '/api/me/channel-preferences/reorder',
      headers: { authorization: 'Bearer tok' },
      payload: { channelIds: [CH_GENERAL, CH_PRIVATE] },
    });
    expect(privReorder.statusCode).toBe(400);

    // Reset all preferences
    const resetRes = await app.inject({
      method: 'DELETE',
      url: '/api/me/channel-preferences',
      headers: { authorization: 'Bearer tok' },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json()).toEqual({ preferences: [], categoryPreferences: [] });
    expect(events.slice(-2)).toEqual([
      {
        op: 'USER_CHANNEL_PREFERENCES_UPDATE',
        d: { preferences: [] },
        audience: { type: 'user', userId: USER_A },
      },
      {
        op: 'USER_CATEGORY_PREFERENCES_UPDATE',
        d: { preferences: [] },
        audience: { type: 'user', userId: USER_A },
      },
    ]);

    await app.close();
  });

  it('hides and unhides entire categories per user, rejects unknown categories, and clears on reset', async () => {
    const { app, events, setActiveUser } = await createTestApp(USER_A);

    const unknownRes = await app.inject({
      method: 'PATCH',
      url: `/api/me/category-preferences/${CAT_UNKNOWN}`,
      headers: { authorization: 'Bearer tok' },
      payload: { hidden: true },
    });
    expect(unknownRes.statusCode).toBe(404);

    const hideRes = await app.inject({
      method: 'PATCH',
      url: `/api/me/category-preferences/${CAT_TEXT}`,
      headers: { authorization: 'Bearer tok' },
      payload: { hidden: true },
    });
    expect(hideRes.statusCode).toBe(200);
    expect(hideRes.json()).toEqual({
      preferences: [{ categoryId: CAT_TEXT, hidden: true, position: null }],
    });
    expect(events.at(-1)).toEqual({
      op: 'USER_CATEGORY_PREFERENCES_UPDATE',
      d: { preferences: [{ categoryId: CAT_TEXT, hidden: true, position: null }] },
      audience: { type: 'user', userId: USER_A },
    });

    // Reorder categories personally for User A (preserves hidden flag on CAT_TEXT)
    const reorderRes = await app.inject({
      method: 'PUT',
      url: '/api/me/category-preferences/reorder',
      headers: { authorization: 'Bearer tok' },
      payload: { categoryIds: [CAT_VOICE, CAT_TEXT] },
    });
    expect(reorderRes.statusCode).toBe(200);
    expect(reorderRes.json().preferences).toEqual(
      expect.arrayContaining([
        { categoryId: CAT_VOICE, hidden: false, position: 0 },
        { categoryId: CAT_TEXT, hidden: true, position: 1 },
      ]),
    );

    // Reject unknown category in reorder
    const badReorder = await app.inject({
      method: 'PUT',
      url: '/api/me/category-preferences/reorder',
      headers: { authorization: 'Bearer tok' },
      payload: { categoryIds: [CAT_TEXT, CAT_UNKNOWN] },
    });
    expect(badReorder.statusCode).toBe(400);

    // User B is unaffected
    setActiveUser(USER_B);
    const unhideB = await app.inject({
      method: 'PATCH',
      url: `/api/me/category-preferences/${CAT_TEXT}`,
      headers: { authorization: 'Bearer tok' },
      payload: { hidden: false },
    });
    expect(unhideB.statusCode).toBe(200);
    expect(unhideB.json()).toEqual({ preferences: [] });

    // Reset for User A clears hidden & reordered categories too
    setActiveUser(USER_A);
    const resetRes = await app.inject({
      method: 'DELETE',
      url: '/api/me/channel-preferences',
      headers: { authorization: 'Bearer tok' },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json()).toEqual({ preferences: [], categoryPreferences: [] });

    await app.close();
  });
});
