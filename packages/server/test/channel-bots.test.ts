import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MEMBER_PERMISSIONS,
  Permissions,
  canManageChannelBot,
  canMemberAccessChannel,
  resolveChannelBot,
  serializePermissions,
  type ChannelDTO,
} from '@guildly/shared';
import type { AppContext } from '../src/context';
import { resolveTriggeredBot } from '../src/ai/bot-runner';
import { HttpError } from '../src/http/auth';
import { botRoutes } from '../src/http/routes/bots';
import { MemoryBus, type BusEvent } from '../src/realtime/bus';

const GUILD_ID = '00000000-0000-4000-8000-000000000001';
const USER_ALICE = '00000000-0000-4000-8000-000000000010';
const USER_BOB = '00000000-0000-4000-8000-000000000011';
const BOT_DEFAULT_ID = '00000000-0000-4000-8000-000000000101';
const BOT_DEFAULT_USER_ID = '00000000-0000-4000-8000-000000000201';
const BOT_CODER_ID = '00000000-0000-4000-8000-000000000102';
const BOT_CODER_USER_ID = '00000000-0000-4000-8000-000000000202';
const BOT_DISABLED_ID = '00000000-0000-4000-8000-000000000103';
const BOT_DISABLED_USER_ID = '00000000-0000-4000-8000-000000000203';
const CH_TEXT = '00000000-0000-4000-8000-000000000301';
const CH_ANNOUNCEMENT = '00000000-0000-4000-8000-000000000302';
const CH_DM = '00000000-0000-4000-8000-000000000303';
const CH_VOICE = '00000000-0000-4000-8000-000000000304';

const MSG_BOT_CODER = '00000000-0000-4000-8000-000000000401';
const MSG_HUMAN_BOB = '00000000-0000-4000-8000-000000000402';

function makeChannel(overrides: Partial<ChannelDTO> = {}): ChannelDTO {
  return {
    id: CH_TEXT,
    categoryId: '00000000-0000-4000-8000-000000000901',
    name: 'general',
    topic: null,
    type: 'TEXT',
    position: 0,
    isPrivate: false,
    allowAiAgents: true,
    botId: null,
    botRequireMention: true,
    participantIds: [],
    managerUserIds: [],
    permissionOverwrites: [],
    ...overrides,
  };
}

function makeBotRunnerCtx() {
  const bots = [
    {
      id: BOT_DEFAULT_ID,
      guildId: GUILD_ID,
      userId: BOT_DEFAULT_USER_ID,
      name: 'Guildly AI',
      isEnabled: true,
      isDefault: true,
      user: { username: 'guildly-ai' },
    },
    {
      id: BOT_CODER_ID,
      guildId: GUILD_ID,
      userId: BOT_CODER_USER_ID,
      name: 'Coder Bot',
      isEnabled: true,
      isDefault: false,
      user: { username: 'coder-bot' },
    },
    {
      id: BOT_DISABLED_ID,
      guildId: GUILD_ID,
      userId: BOT_DISABLED_USER_ID,
      name: 'Offline Bot',
      isEnabled: false,
      isDefault: false,
      user: { username: 'offline-bot' },
    },
  ];

  const messages: Record<
    string,
    { channelId: string; authorId: string; author: { isBot: boolean } }
  > = {
    [MSG_BOT_CODER]: {
      channelId: CH_TEXT,
      authorId: BOT_CODER_USER_ID,
      author: { isBot: true },
    },
    [MSG_HUMAN_BOB]: {
      channelId: CH_TEXT,
      authorId: USER_BOB,
      author: { isBot: false },
    },
  };

  const humanMembers = [
    { userId: USER_ALICE, username: 'alice' },
    { userId: USER_BOB, username: 'bob' },
  ];

  const ctx = {
    guild: {
      ensureGuild: vi.fn(async () => GUILD_ID),
    },
    prisma: {
      botConfig: {
        findMany: vi.fn(async ({ where }: { where: { isEnabled?: boolean } }) =>
          bots.filter((b) => (where.isEnabled ? b.isEnabled : true)),
        ),
      },
      message: {
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => messages[where.id] ?? null),
      },
      guildMember: {
        findFirst: vi.fn(
          async ({
            where,
          }: {
            where: {
              userId?: { not?: string };
              user?: { isBot?: boolean; username?: { in?: string[] } };
            };
          }) => {
            const names = where.user?.username?.in ?? [];
            const excluded = where.userId?.not;
            const match = humanMembers.find(
              (m) => m.userId !== excluded && names.includes(m.username),
            );
            return match ? { userId: match.userId } : null;
          },
        ),
      },
    },
  } as unknown as AppContext;

  return ctx;
}

describe('Channel AI bot trigger resolution', () => {
  it('routes to explicitly @mentioned bot even when another bot is set on the channel', async () => {
    const ctx = makeBotRunnerCtx();
    const channel = makeChannel({ botId: BOT_DEFAULT_ID, botRequireMention: false });
    const target = await resolveTriggeredBot(ctx, {
      channel,
      senderUserId: USER_ALICE,
      content: 'Hey @coder-bot review this snippet',
    });
    expect(target?.id).toBe(BOT_CODER_ID);
  });

  it('triggers the replied-to bot on direct reply even when Require @mention is ON', async () => {
    const ctx = makeBotRunnerCtx();
    const channel = makeChannel({ botId: BOT_DEFAULT_ID, botRequireMention: true });
    const target = await resolveTriggeredBot(ctx, {
      channel,
      senderUserId: USER_ALICE,
      content: 'Can you explain step 2?',
      replyToId: MSG_BOT_CODER,
    });
    expect(target?.id).toBe(BOT_CODER_ID);
  });

  it('does not trigger on unmentioned message when Require @mention is ON', async () => {
    const ctx = makeBotRunnerCtx();
    const channel = makeChannel({ botId: BOT_CODER_ID, botRequireMention: true });
    const target = await resolveTriggeredBot(ctx, {
      channel,
      senderUserId: USER_ALICE,
      content: 'Just chatting normally',
    });
    expect(target).toBeNull();
  });

  it('auto-replies with the channel-assigned bot when Require @mention is OFF', async () => {
    const ctx = makeBotRunnerCtx();
    const channel = makeChannel({ botId: BOT_CODER_ID, botRequireMention: false });
    const target = await resolveTriggeredBot(ctx, {
      channel,
      senderUserId: USER_ALICE,
      content: 'Write a quick regex for emails',
    });
    expect(target?.id).toBe(BOT_CODER_ID);
  });

  it('falls back to Guild Default Bot when assigned bot is disabled', async () => {
    const ctx = makeBotRunnerCtx();
    const channel = makeChannel({ botId: BOT_DISABLED_ID, botRequireMention: false });
    const target = await resolveTriggeredBot(ctx, {
      channel,
      senderUserId: USER_ALICE,
      content: 'Hello there',
    });
    expect(target?.id).toBe(BOT_DEFAULT_ID);
  });

  it('smart-skips attachment-only messages, replies to humans, and @mentions of other humans when auto-reply is ON', async () => {
    const ctx = makeBotRunnerCtx();
    const channel = makeChannel({ botId: BOT_CODER_ID, botRequireMention: false });

    // Empty / attachment-only
    expect(
      await resolveTriggeredBot(ctx, {
        channel,
        senderUserId: USER_ALICE,
        content: '   ',
      }),
    ).toBeNull();

    // Direct reply to human
    expect(
      await resolveTriggeredBot(ctx, {
        channel,
        senderUserId: USER_ALICE,
        content: 'Sounds good to me!',
        replyToId: MSG_HUMAN_BOB,
      }),
    ).toBeNull();

    // Mentioning another human
    expect(
      await resolveTriggeredBot(ctx, {
        channel,
        senderUserId: USER_ALICE,
        content: '@bob did you see the PR?',
      }),
    ).toBeNull();

    // Mentioning both a human AND a bot still triggers the bot
    const both = await resolveTriggeredBot(ctx, {
      channel,
      senderUserId: USER_ALICE,
      content: '@bob ask @coder-bot about this',
    });
    expect(both?.id).toBe(BOT_CODER_ID);

    // @everyone does not trigger human smart-skip
    const broadcast = await resolveTriggeredBot(ctx, {
      channel,
      senderUserId: USER_ALICE,
      content: '@everyone quick summary please',
    });
    expect(broadcast?.id).toBe(BOT_CODER_ID);
  });

  it('blocks bot responses in ANNOUNCEMENT, DM, and GROUP_DM channels', async () => {
    const ctx = makeBotRunnerCtx();
    for (const type of ['ANNOUNCEMENT', 'DM', 'GROUP_DM'] as const) {
      const channel = makeChannel({ type, allowAiAgents: true, botRequireMention: false });
      const target = await resolveTriggeredBot(ctx, {
        channel,
        senderUserId: USER_ALICE,
        content: '@guildly-ai hello',
      });
      expect(target).toBeNull();
    }
  });
});

describe('Shared channel bot helpers', () => {
  it('excludes AI bots from ANNOUNCEMENT channels in canMemberAccessChannel', () => {
    const roles = [
      { id: 'role-member', permissions: serializePermissions(DEFAULT_MEMBER_PERMISSIONS) },
    ];
    const announcement = makeChannel({ type: 'ANNOUNCEMENT', allowAiAgents: true });
    expect(
      canMemberAccessChannel({ userId: BOT_DEFAULT_USER_ID, roleIds: ['role-member'], isBot: true }, announcement, roles),
    ).toBe(false);
    expect(
      canMemberAccessChannel({ userId: USER_ALICE, roleIds: ['role-member'], isBot: false }, announcement, roles),
    ).toBe(true);
  });

  it('evaluates canManageChannelBot permissions correctly', () => {
    const text = makeChannel({ type: 'TEXT' });
    const voice = makeChannel({ type: 'VOICE_STAGE', managerUserIds: [USER_ALICE] });
    const announcement = makeChannel({ type: 'ANNOUNCEMENT' });

    expect(canManageChannelBot(text, USER_ALICE, Permissions.MANAGE_BOTS)).toBe(true);
    expect(canManageChannelBot(text, USER_ALICE, Permissions.MANAGE_CHANNELS)).toBe(true);
    expect(canManageChannelBot(text, USER_ALICE, DEFAULT_MEMBER_PERMISSIONS)).toBe(false);
    expect(canManageChannelBot(voice, USER_ALICE, DEFAULT_MEMBER_PERMISSIONS)).toBe(true);
    expect(canManageChannelBot(announcement, USER_ALICE, Permissions.ADMINISTRATOR)).toBe(false);
  });

  it('resolves assigned bot or falls back to guild default via resolveChannelBot', () => {
    const bots = [
      { id: BOT_DEFAULT_ID, isEnabled: true, isDefault: true },
      { id: BOT_CODER_ID, isEnabled: true, isDefault: false },
      { id: BOT_DISABLED_ID, isEnabled: false, isDefault: false },
    ];

    expect(resolveChannelBot({ botId: null }, bots)).toEqual({
      bot: bots[0],
      isGuildDefault: true,
      isFallback: false,
    });
    expect(resolveChannelBot({ botId: BOT_CODER_ID }, bots)).toEqual({
      bot: bots[1],
      isGuildDefault: false,
      isFallback: false,
    });
    expect(resolveChannelBot({ botId: BOT_DISABLED_ID }, bots)).toEqual({
      bot: bots[0],
      isGuildDefault: false,
      isFallback: true,
    });
  });
});

describe('PATCH /api/channels/:channelId/bot', () => {
  async function createBotRouteApp(activeUserId: string, activePermissions: bigint) {
    const bus = new MemoryBus();
    const published: BusEvent[] = [];
    bus.subscribe((ev) => published.push(ev));

    const channelRows: Record<string, {
      id: string;
      guildId: string;
      categoryId: string | null;
      name: string;
      topic: string | null;
      type: ChannelDTO['type'];
      position: number;
      isPrivate: boolean;
      allowAiAgents: boolean;
      botId: string | null;
      botRequireMention: boolean;
      createdAt: Date;
      participants: { userId: string }[];
      managers: { userId: string }[];
      permissionOverwrites: never[];
    }> = {
      [CH_TEXT]: {
        id: CH_TEXT,
        guildId: GUILD_ID,
        categoryId: '00000000-0000-4000-8000-000000000901',
        name: 'general',
        topic: null,
        type: 'TEXT',
        position: 0,
        isPrivate: false,
        allowAiAgents: true,
        botId: null,
        botRequireMention: true,
        createdAt: new Date(),
        participants: [],
        managers: [],
        permissionOverwrites: [],
      },
      [CH_VOICE]: {
        id: CH_VOICE,
        guildId: GUILD_ID,
        categoryId: '00000000-0000-4000-8000-000000000901',
        name: 'stage',
        topic: null,
        type: 'VOICE_STAGE',
        position: 1,
        isPrivate: false,
        allowAiAgents: true,
        botId: null,
        botRequireMention: true,
        createdAt: new Date(),
        participants: [],
        managers: [{ userId: USER_ALICE }],
        permissionOverwrites: [],
      },
      [CH_ANNOUNCEMENT]: {
        id: CH_ANNOUNCEMENT,
        guildId: GUILD_ID,
        categoryId: '00000000-0000-4000-8000-000000000901',
        name: 'announcements',
        topic: null,
        type: 'ANNOUNCEMENT',
        position: 2,
        isPrivate: false,
        allowAiAgents: true,
        botId: null,
        botRequireMention: true,
        createdAt: new Date(),
        participants: [],
        managers: [],
        permissionOverwrites: [],
      },
      [CH_DM]: {
        id: CH_DM,
        guildId: GUILD_ID,
        categoryId: null,
        name: 'dm',
        topic: null,
        type: 'DM',
        position: 0,
        isPrivate: true,
        allowAiAgents: false,
        botId: null,
        botRequireMention: true,
        createdAt: new Date(),
        participants: [{ userId: USER_ALICE }, { userId: USER_BOB }],
        managers: [],
        permissionOverwrites: [],
      },
    };

    const validBotIds = new Set([BOT_DEFAULT_ID, BOT_CODER_ID]);
    const auditLogs: Array<{ action: string; target: string; details?: unknown }> = [];

    const ctx = {
      bus,
      sessions: {
        resolve: vi.fn(async () => ({
          sessionId: 'sess-1',
          user: {
            id: activeUserId,
            username: 'alice',
            displayName: 'Alice',
            passwordHash: '',
            avatarUrl: null,
            bannerUrl: null,
            bio: null,
            totpSecret: null,
            totpEnabled: false,
            isInstanceAdmin: false,
            isBot: false,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        })),
      },
      guild: {
        ensureGuild: vi.fn(async () => GUILD_ID),
        getMemberContext: vi.fn(async (uid: string) => ({
          userId: uid,
          memberId: 'mem-1',
          roleIds: [],
          permissions: activePermissions,
        })),
        channelAudience: (ch: ChannelDTO) => ({
          type: 'channel' as const,
          channelId: ch.id,
          channelType: ch.type,
          isPrivate: ch.isPrivate,
          participantIds: ch.participantIds,
          managerUserIds: ch.managerUserIds,
          permissionOverwrites: ch.permissionOverwrites,
        }),
      },
      prisma: {
        channel: {
          findFirst: vi.fn(async ({ where }: { where: { id: string; guildId?: string } }) => {
            const row = channelRows[where.id];
            if (!row) return null;
            if (where.guildId && row.guildId !== where.guildId) return null;
            return row;
          }),
          update: vi.fn(
            async ({
              where,
              data,
            }: {
              where: { id: string };
              data: { botId?: string | null; botRequireMention?: boolean };
            }) => {
              const row = channelRows[where.id]!;
              if (data.botId !== undefined) row.botId = data.botId;
              if (data.botRequireMention !== undefined) row.botRequireMention = data.botRequireMention;
              return row;
            },
          ),
        },
        botConfig: {
          findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
            validBotIds.has(where.id) ? { id: where.id } : null,
          ),
        },
        auditLog: {
          create: vi.fn(async ({ data }: { data: { action: string; target: string; details?: unknown } }) => {
            auditLogs.push(data);
            return data;
          }),
        },
      },
    } as unknown as AppContext;

    const app = Fastify();
    await app.register(cookie);
    app.decorateRequest('auth', null);
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof HttpError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      return reply.code(500).send({ error: (err as Error).message });
    });

    await botRoutes(app, ctx);
    await app.ready();
    return { app, published, auditLogs };
  }

  it('allows MANAGE_BOTS user to assign a bot and toggle Require @mention with CHANNEL_UPDATE broadcast', async () => {
    const { app, published, auditLogs } = await createBotRouteApp(
      USER_ALICE,
      DEFAULT_MEMBER_PERMISSIONS | Permissions.MANAGE_BOTS,
    );

    const res = await app.inject({
      method: 'PATCH',
      url: `/api/channels/${CH_TEXT}/bot`,
      headers: { authorization: 'Bearer tok' },
      payload: { botId: BOT_CODER_ID, botRequireMention: false },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { channel: ChannelDTO };
    expect(body.channel.botId).toBe(BOT_CODER_ID);
    expect(body.channel.botRequireMention).toBe(false);
    expect(published.some((e) => e.op === 'CHANNEL_UPDATE')).toBe(true);
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0]?.action).toBe('CHANNEL_BOT_UPDATE');

    await app.close();
  });

  it('allows a Stage Host (Channel Manager) to configure their voice stage bot', async () => {
    const { app } = await createBotRouteApp(USER_ALICE, DEFAULT_MEMBER_PERMISSIONS);

    const res = await app.inject({
      method: 'PATCH',
      url: `/api/channels/${CH_VOICE}/bot`,
      headers: { authorization: 'Bearer tok' },
      payload: { botRequireMention: false },
    });

    expect(res.statusCode).toBe(200);
    expect((res.json() as { channel: ChannelDTO }).channel.botRequireMention).toBe(false);
    await app.close();
  });

  it('rejects regular members without channel or bot management permission', async () => {
    const { app } = await createBotRouteApp(USER_ALICE, DEFAULT_MEMBER_PERMISSIONS);

    const res = await app.inject({
      method: 'PATCH',
      url: `/api/channels/${CH_TEXT}/bot`,
      headers: { authorization: 'Bearer tok' },
      payload: { botRequireMention: false },
    });

    expect(res.statusCode).toBe(403);
    await app.close();
  });

  it('rejects ANNOUNCEMENT and DM channels', async () => {
    const { app } = await createBotRouteApp(USER_ALICE, Permissions.ADMINISTRATOR);

    const annRes = await app.inject({
      method: 'PATCH',
      url: `/api/channels/${CH_ANNOUNCEMENT}/bot`,
      headers: { authorization: 'Bearer tok' },
      payload: { botId: BOT_CODER_ID },
    });
    expect(annRes.statusCode).toBe(400);

    const dmRes = await app.inject({
      method: 'PATCH',
      url: `/api/channels/${CH_DM}/bot`,
      headers: { authorization: 'Bearer tok' },
      payload: { botId: BOT_CODER_ID },
    });
    expect(dmRes.statusCode).toBe(400);

    await app.close();
  });

  it('rejects unknown botId with 400', async () => {
    const { app } = await createBotRouteApp(USER_ALICE, Permissions.ADMINISTRATOR);

    const res = await app.inject({
      method: 'PATCH',
      url: `/api/channels/${CH_TEXT}/bot`,
      headers: { authorization: 'Bearer tok' },
      payload: { botId: '00000000-0000-4000-8000-000000000999' },
    });
    expect(res.statusCode).toBe(400);

    await app.close();
  });
});
