import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { describe, expect, it, vi } from 'vitest';
import {
  ALL_PERMISSIONS,
  CHANNEL_OVERWRITE_PERMISSIONS,
  DEFAULT_INITIATE_PERMISSIONS,
  DEFAULT_MEMBER_PERMISSIONS,
  DEFAULT_MODERATOR_PERMISSIONS,
  Permissions,
  canMemberAccessChannel,
  canReadChannelMessages,
  canViewChannel,
  computeChannelPermissions,
  hasChannelPermission,
  hasPermission,
  serializePermissions,
  type ChannelDTO,
} from '@guildly/shared';
import { HttpError } from '../src/http/auth';
import { roleRoutes } from '../src/http/routes/roles';
import { settingsRoutes } from '../src/http/routes/settings';

const ROLE_INITIATE = '10000000-0000-4000-8000-000000000001';
const ROLE_MEMBER = '10000000-0000-4000-8000-000000000002';
const ROLE_WRITERS = '10000000-0000-4000-8000-000000000003';
const ROLE_MUTED = '10000000-0000-4000-8000-000000000004';
const ROLE_ADMIN = '10000000-0000-4000-8000-000000000005';

const USER_ALICE = '20000000-0000-4000-8000-000000000001';
const USER_BOB = '20000000-0000-4000-8000-000000000002';
const USER_ADMIN = '20000000-0000-4000-8000-000000000003';

function makeChannel(overrides: Partial<ChannelDTO> = {}): ChannelDTO {
  return {
    id: '30000000-0000-4000-8000-000000000001',
    categoryId: '40000000-0000-4000-8000-000000000001',
    name: 'rules',
    topic: 'Community guidelines',
    type: 'TEXT',
    position: 0,
    isPrivate: false,
    allowAiAgents: true,
    participantIds: [],
    managerUserIds: [],
    permissionOverwrites: [],
    ...overrides,
  };
}

describe('ChannelPermissionOverwrite resolution', () => {
  it('enforces read-only TEXT channel via default role DENY SEND_MESSAGES with role/member overrides', () => {
    const channel = makeChannel({
      permissionOverwrites: [
        {
          targetType: 'ROLE',
          targetId: ROLE_INITIATE,
          allow: '0',
          deny: serializePermissions(Permissions.SEND_MESSAGES),
        },
        {
          targetType: 'ROLE',
          targetId: ROLE_WRITERS,
          allow: serializePermissions(Permissions.SEND_MESSAGES),
          deny: '0',
        },
        {
          targetType: 'MEMBER',
          targetId: USER_BOB,
          allow: '0',
          deny: serializePermissions(Permissions.SEND_MESSAGES),
        },
        {
          targetType: 'MEMBER',
          targetId: USER_ALICE,
          allow: serializePermissions(Permissions.SEND_MESSAGES),
          deny: '0',
        },
      ],
    });

    // Regular member (Initiate + Member): can view, cannot send
    const regularViewer = {
      userId: '20000000-0000-4000-8000-000000000099',
      roleIds: [ROLE_INITIATE, ROLE_MEMBER],
      defaultRoleId: ROLE_INITIATE,
    };
    expect(canViewChannel(DEFAULT_MEMBER_PERMISSIONS, channel, regularViewer)).toBe(true);
    expect(
      hasChannelPermission(DEFAULT_MEMBER_PERMISSIONS, channel, Permissions.SEND_MESSAGES, regularViewer),
    ).toBe(false);

    // Writer role overrides default role deny
    const writerViewer = {
      userId: '20000000-0000-4000-8000-000000000098',
      roleIds: [ROLE_INITIATE, ROLE_WRITERS],
      defaultRoleId: ROLE_INITIATE,
    };
    expect(
      hasChannelPermission(DEFAULT_MEMBER_PERMISSIONS, channel, Permissions.SEND_MESSAGES, writerViewer),
    ).toBe(true);

    // Member-level DENY (Bob) overrides Writers role ALLOW
    const bobViewer = {
      userId: USER_BOB,
      roleIds: [ROLE_INITIATE, ROLE_WRITERS],
      defaultRoleId: ROLE_INITIATE,
    };
    expect(
      hasChannelPermission(DEFAULT_MEMBER_PERMISSIONS, channel, Permissions.SEND_MESSAGES, bobViewer),
    ).toBe(false);

    // Member-level ALLOW (Alice) overrides default role DENY
    const aliceViewer = {
      userId: USER_ALICE,
      roleIds: [ROLE_INITIATE],
      defaultRoleId: ROLE_INITIATE,
    };
    expect(
      hasChannelPermission(DEFAULT_INITIATE_PERMISSIONS, channel, Permissions.SEND_MESSAGES, aliceViewer),
    ).toBe(true);
  });

  it('applies default role before other roles, and resolves peer role conflicts as allow-beats-deny', () => {
    // Default role allows SEND_MESSAGES, Muted role denies SEND_MESSAGES -> denied
    const mutedChannel = makeChannel({
      permissionOverwrites: [
        {
          targetType: 'ROLE',
          targetId: ROLE_INITIATE,
          allow: serializePermissions(Permissions.SEND_MESSAGES),
          deny: '0',
        },
        {
          targetType: 'ROLE',
          targetId: ROLE_MUTED,
          allow: '0',
          deny: serializePermissions(Permissions.SEND_MESSAGES),
        },
      ],
    });
    expect(
      hasChannelPermission(DEFAULT_MEMBER_PERMISSIONS, mutedChannel, Permissions.SEND_MESSAGES, {
        userId: USER_BOB,
        roleIds: [ROLE_INITIATE, ROLE_MUTED],
        defaultRoleId: ROLE_INITIATE,
      }),
    ).toBe(false);

    // Two non-default roles: Muted denies, Writers allows -> allow wins
    const conflictChannel = makeChannel({
      permissionOverwrites: [
        {
          targetType: 'ROLE',
          targetId: ROLE_MUTED,
          allow: '0',
          deny: serializePermissions(Permissions.SEND_MESSAGES),
        },
        {
          targetType: 'ROLE',
          targetId: ROLE_WRITERS,
          allow: serializePermissions(Permissions.SEND_MESSAGES),
          deny: '0',
        },
      ],
    });
    expect(
      hasChannelPermission(DEFAULT_MEMBER_PERMISSIONS, conflictChannel, Permissions.SEND_MESSAGES, {
        userId: USER_BOB,
        roleIds: [ROLE_INITIATE, ROLE_MUTED, ROLE_WRITERS],
        defaultRoleId: ROLE_INITIATE,
      }),
    ).toBe(true);
  });

  it('always allows ADMINISTRATOR to bypass channel overwrites and ignores guild-only bits in overwrites', () => {
    const lockedChannel = makeChannel({
      isPrivate: true,
      permissionOverwrites: [
        {
          targetType: 'ROLE',
          targetId: ROLE_INITIATE,
          allow: serializePermissions(Permissions.ADMINISTRATOR | Permissions.MANAGE_GUILD | Permissions.MANAGE_ROLES),
          deny: serializePermissions(Permissions.VIEW_CHANNEL | Permissions.SEND_MESSAGES),
        },
      ],
    });

    // Admin still gets ALL_PERMISSIONS
    expect(
      computeChannelPermissions(ALL_PERMISSIONS, lockedChannel, {
        userId: USER_ADMIN,
        roleIds: [ROLE_INITIATE, ROLE_ADMIN],
        defaultRoleId: ROLE_INITIATE,
      }),
    ).toBe(ALL_PERMISSIONS);

    // Regular user cannot escalate to ADMINISTRATOR / MANAGE_GUILD via channel overwrites
    const publicEscalation = makeChannel({
      permissionOverwrites: [
        {
          targetType: 'MEMBER',
          targetId: USER_BOB,
          allow: serializePermissions(ALL_PERMISSIONS),
          deny: '0',
        },
      ],
    });
    const bobPerms = computeChannelPermissions(DEFAULT_INITIATE_PERMISSIONS, publicEscalation, {
      userId: USER_BOB,
      roleIds: [ROLE_INITIATE],
      defaultRoleId: ROLE_INITIATE,
    });
    expect(hasPermission(bobPerms, Permissions.ADMINISTRATOR)).toBe(false);
    expect(hasPermission(bobPerms, Permissions.MANAGE_GUILD)).toBe(false);
    expect(hasPermission(bobPerms, Permissions.MANAGE_ROLES)).toBe(false);
    expect((bobPerms & CHANNEL_OVERWRITE_PERMISSIONS) === CHANNEL_OVERWRITE_PERMISSIONS).toBe(true);
  });

  it('supports VIEW_CHANNEL overwrites for hiding public channels and role-granting private channels', () => {
    // Public channel hidden from Muted role
    const hiddenPublic = makeChannel({
      isPrivate: false,
      permissionOverwrites: [
        {
          targetType: 'ROLE',
          targetId: ROLE_MUTED,
          allow: '0',
          deny: serializePermissions(Permissions.VIEW_CHANNEL),
        },
      ],
    });
    const mutedViewer = {
      userId: USER_BOB,
      roleIds: [ROLE_INITIATE, ROLE_MUTED],
      defaultRoleId: ROLE_INITIATE,
    };
    expect(canViewChannel(DEFAULT_MEMBER_PERMISSIONS, hiddenPublic, mutedViewer)).toBe(false);
    // Zero permissions when cannot view channel
    expect(computeChannelPermissions(DEFAULT_MEMBER_PERMISSIONS, hiddenPublic, mutedViewer)).toBe(0n);

    // Moderators (MANAGE_CHANNELS) cannot be locked out of viewing
    expect(
      canViewChannel(DEFAULT_MODERATOR_PERMISSIONS, hiddenPublic, {
        userId: USER_ALICE,
        roleIds: [ROLE_INITIATE, ROLE_MUTED],
        defaultRoleId: ROLE_INITIATE,
      }),
    ).toBe(true);

    // Private channel accessible to Writers role via ALLOW VIEW_CHANNEL overwrite
    const rolePrivate = makeChannel({
      isPrivate: true,
      participantIds: [],
      permissionOverwrites: [
        {
          targetType: 'ROLE',
          targetId: ROLE_WRITERS,
          allow: serializePermissions(Permissions.VIEW_CHANNEL),
          deny: '0',
        },
      ],
    });
    const roles = [
      { id: ROLE_INITIATE, permissions: serializePermissions(DEFAULT_INITIATE_PERMISSIONS), isDefault: true },
      { id: ROLE_WRITERS, permissions: serializePermissions(DEFAULT_MEMBER_PERMISSIONS), isDefault: false },
    ];
    expect(
      canMemberAccessChannel(
        { userId: USER_ALICE, roleIds: [ROLE_INITIATE, ROLE_WRITERS], isBot: false },
        rolePrivate,
        roles,
      ),
    ).toBe(true);
    expect(
      canMemberAccessChannel(
        { userId: USER_BOB, roleIds: [ROLE_INITIATE], isBot: false },
        rolePrivate,
        roles,
      ),
    ).toBe(false);
  });

  it('defaults ANNOUNCEMENT channels to read-only for members while allowing explicit SEND_MESSAGES overwrites', () => {
    const announcement = makeChannel({
      name: 'announcements',
      type: 'ANNOUNCEMENT',
      permissionOverwrites: [
        {
          targetType: 'ROLE',
          targetId: ROLE_WRITERS,
          allow: serializePermissions(Permissions.SEND_MESSAGES),
          deny: '0',
        },
      ],
    });

    // Regular member cannot send or upload in ANNOUNCEMENT
    expect(
      hasChannelPermission(DEFAULT_MEMBER_PERMISSIONS, announcement, Permissions.SEND_MESSAGES, {
        userId: USER_BOB,
        roleIds: [ROLE_INITIATE, ROLE_MEMBER],
        defaultRoleId: ROLE_INITIATE,
      }),
    ).toBe(false);

    // Moderator with MANAGE_CHANNELS can still post by default
    expect(
      hasChannelPermission(DEFAULT_MODERATOR_PERMISSIONS, announcement, Permissions.SEND_MESSAGES, {
        userId: USER_ALICE,
        roleIds: [ROLE_INITIATE],
        defaultRoleId: ROLE_INITIATE,
      }),
    ).toBe(true);

    // Writer role with explicit ALLOW SEND_MESSAGES overwrite can post in ANNOUNCEMENT
    expect(
      hasChannelPermission(DEFAULT_MEMBER_PERMISSIONS, announcement, Permissions.SEND_MESSAGES, {
        userId: USER_BOB,
        roleIds: [ROLE_INITIATE, ROLE_WRITERS],
        defaultRoleId: ROLE_INITIATE,
      }),
    ).toBe(true);
  });

  it('enforces per-channel canvas and voice overwrites', () => {
    const readOnlyCanvas = makeChannel({
      type: 'CANVAS_WIDGET',
      permissionOverwrites: [
        {
          targetType: 'ROLE',
          targetId: ROLE_INITIATE,
          allow: '0',
          deny: serializePermissions(Permissions.MANAGE_CANVAS | Permissions.SEND_MESSAGES),
        },
      ],
    });
    expect(
      hasChannelPermission(DEFAULT_MODERATOR_PERMISSIONS, readOnlyCanvas, Permissions.MANAGE_CANVAS, {
        userId: USER_BOB,
        roleIds: [ROLE_INITIATE],
        defaultRoleId: ROLE_INITIATE,
      }),
    ).toBe(false);

    const listenOnlyVoice = makeChannel({
      type: 'VOICE_STAGE',
      permissionOverwrites: [
        {
          targetType: 'ROLE',
          targetId: ROLE_INITIATE,
          allow: '0',
          deny: serializePermissions(Permissions.SPEAK_VOICE | Permissions.STREAM_VIDEO),
        },
      ],
    });
    const voicePerms = computeChannelPermissions(DEFAULT_MEMBER_PERMISSIONS, listenOnlyVoice, {
      userId: USER_BOB,
      roleIds: [ROLE_INITIATE, ROLE_MEMBER],
      defaultRoleId: ROLE_INITIATE,
    });
    expect(hasPermission(voicePerms, Permissions.CONNECT_VOICE)).toBe(true);
    expect(hasPermission(voicePerms, Permissions.SPEAK_VOICE)).toBe(false);
    expect(hasPermission(voicePerms, Permissions.STREAM_VIDEO)).toBe(false);
  });

  it('withholds CONNECT_VOICE and voice room chat when only VIEW_CHANNEL is granted on a private VOICE_STAGE', () => {
    const privateStage = makeChannel({
      name: 'vip-lounge',
      type: 'VOICE_STAGE',
      isPrivate: true,
      permissionOverwrites: [
        {
          targetType: 'ROLE',
          targetId: ROLE_INITIATE,
          allow: serializePermissions(Permissions.VIEW_CHANNEL),
          deny: '0',
        },
      ],
    });
    const viewer = {
      userId: USER_ALICE,
      roleIds: [ROLE_INITIATE],
      defaultRoleId: ROLE_INITIATE,
    };

    // Initiate can see the room & its roster, but cannot connect, speak, or read/send room chat
    expect(canViewChannel(DEFAULT_INITIATE_PERMISSIONS, privateStage, viewer)).toBe(true);
    expect(canReadChannelMessages(DEFAULT_INITIATE_PERMISSIONS, privateStage, viewer)).toBe(false);
    const viewOnlyPerms = computeChannelPermissions(DEFAULT_INITIATE_PERMISSIONS, privateStage, viewer);
    expect(hasPermission(viewOnlyPerms, Permissions.VIEW_CHANNEL)).toBe(true);
    expect(hasPermission(viewOnlyPerms, Permissions.CONNECT_VOICE)).toBe(false);
    expect(hasPermission(viewOnlyPerms, Permissions.SPEAK_VOICE)).toBe(false);
    expect(hasPermission(viewOnlyPerms, Permissions.SEND_MESSAGES)).toBe(false);

    // Explicitly allowing CONNECT_VOICE alongside VIEW_CHANNEL unlocks joining and room chat
    const joinableStage = makeChannel({
      name: 'vip-lounge',
      type: 'VOICE_STAGE',
      isPrivate: true,
      permissionOverwrites: [
        {
          targetType: 'ROLE',
          targetId: ROLE_INITIATE,
          allow: serializePermissions(Permissions.VIEW_CHANNEL | Permissions.CONNECT_VOICE),
          deny: '0',
        },
      ],
    });
    expect(canReadChannelMessages(DEFAULT_INITIATE_PERMISSIONS, joinableStage, viewer)).toBe(true);
    const joinablePerms = computeChannelPermissions(DEFAULT_INITIATE_PERMISSIONS, joinableStage, viewer);
    expect(hasPermission(joinablePerms, Permissions.CONNECT_VOICE)).toBe(true);
    expect(hasPermission(joinablePerms, Permissions.SPEAK_VOICE)).toBe(true);
    expect(hasPermission(joinablePerms, Permissions.SEND_MESSAGES)).toBe(true);

    // Public VOICE_STAGE with CONNECT_VOICE denied is also view-only (no room chat)
    const publicNoConnect = makeChannel({
      name: 'stage-preview',
      type: 'VOICE_STAGE',
      isPrivate: false,
      permissionOverwrites: [
        {
          targetType: 'ROLE',
          targetId: ROLE_INITIATE,
          allow: '0',
          deny: serializePermissions(Permissions.CONNECT_VOICE),
        },
      ],
    });
    expect(canViewChannel(DEFAULT_INITIATE_PERMISSIONS, publicNoConnect, viewer)).toBe(true);
    expect(canReadChannelMessages(DEFAULT_INITIATE_PERMISSIONS, publicNoConnect, viewer)).toBe(false);
    expect(
      hasChannelPermission(DEFAULT_INITIATE_PERMISSIONS, publicNoConnect, Permissions.SEND_MESSAGES, viewer),
    ).toBe(false);
  });

  it('grants designated Stage Hosts full channel-scoped permissions and overwrite bypass in their hosted channel only', () => {
    const lockedStage = makeChannel({
      name: 'keynote-stage',
      type: 'VOICE_STAGE',
      isPrivate: true,
      managerUserIds: [USER_ALICE],
      permissionOverwrites: [
        {
          targetType: 'ROLE',
          targetId: ROLE_INITIATE,
          allow: '0',
          deny: serializePermissions(CHANNEL_OVERWRITE_PERMISSIONS),
        },
        {
          targetType: 'MEMBER',
          targetId: USER_ALICE,
          allow: '0',
          deny: serializePermissions(Permissions.SEND_MESSAGES | Permissions.SPEAK_VOICE),
        },
      ],
    });

    // Alice (regular Initiate, no guild admin perms) is Stage Host -> has ALL channel permissions
    const aliceStagePerms = computeChannelPermissions(DEFAULT_INITIATE_PERMISSIONS, lockedStage, {
      userId: USER_ALICE,
      roleIds: [ROLE_INITIATE],
      defaultRoleId: ROLE_INITIATE,
    });
    expect((aliceStagePerms & CHANNEL_OVERWRITE_PERMISSIONS) === CHANNEL_OVERWRITE_PERMISSIONS).toBe(true);
    expect(hasPermission(aliceStagePerms, Permissions.SEND_MESSAGES)).toBe(true);
    expect(hasPermission(aliceStagePerms, Permissions.SPEAK_VOICE)).toBe(true);
    expect(hasPermission(aliceStagePerms, Permissions.STREAM_VIDEO)).toBe(true);
    expect(hasPermission(aliceStagePerms, Permissions.MANAGE_MESSAGES)).toBe(true);
    expect(hasPermission(aliceStagePerms, Permissions.MANAGE_VOICE_MUSIC)).toBe(true);
    expect(hasPermission(aliceStagePerms, Permissions.USE_SOUNDBOARD)).toBe(true);
    // Does NOT gain guild-wide admin privileges
    expect(hasPermission(aliceStagePerms, Permissions.ADMINISTRATOR)).toBe(false);
    expect(hasPermission(aliceStagePerms, Permissions.MANAGE_GUILD)).toBe(false);
    expect(hasPermission(aliceStagePerms, Permissions.MANAGE_CHANNELS)).toBe(false);

    // Bob (not a Stage Host) is blocked by the overwrites
    const bobStagePerms = computeChannelPermissions(DEFAULT_MEMBER_PERMISSIONS, lockedStage, {
      userId: USER_BOB,
      roleIds: [ROLE_INITIATE, ROLE_MEMBER],
      defaultRoleId: ROLE_INITIATE,
    });
    expect(bobStagePerms).toBe(0n);

    // Alice on a DIFFERENT channel where she is NOT host does not get bypass
    const otherChannel = makeChannel({
      id: '30000000-0000-4000-8000-000000000099',
      name: 'other-stage',
      type: 'VOICE_STAGE',
      managerUserIds: [],
      permissionOverwrites: [
        {
          targetType: 'ROLE',
          targetId: ROLE_INITIATE,
          allow: '0',
          deny: serializePermissions(Permissions.SEND_MESSAGES | Permissions.SPEAK_VOICE),
        },
      ],
    });
    expect(
      hasChannelPermission(DEFAULT_INITIATE_PERMISSIONS, otherChannel, Permissions.SPEAK_VOICE, {
        userId: USER_ALICE,
        roleIds: [ROLE_INITIATE],
        defaultRoleId: ROLE_INITIATE,
      }),
    ).toBe(false);
  });
});

describe('PUT /api/channels/:channelId/access & role delete overwrite cleanup', () => {
  it('persists sanitized permissionOverwrites, filters invalid targets, and cleans up on role delete', async () => {
    const guildId = '50000000-0000-4000-8000-000000000001';
    const channelId = '50000000-0000-4000-8000-000000000002';
    const customRoleId = '50000000-0000-4000-8000-000000000003';
    const unknownRoleId = '50000000-0000-4000-8000-000000000099';

    let storedOverwrites: Array<{
      channelId: string;
      targetType: 'ROLE' | 'MEMBER';
      targetId: string;
      allow: bigint;
      deny: bigint;
    }> = [];

    const txMock = {
      channelParticipant: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      channelManager: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      channelPermissionOverwrite: {
        deleteMany: vi.fn().mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
          if (where.channelId) {
            storedOverwrites = storedOverwrites.filter((o) => o.channelId !== where.channelId);
          } else if (where.targetType && where.targetId) {
            storedOverwrites = storedOverwrites.filter(
              (o) => !(o.targetType === where.targetType && o.targetId === where.targetId),
            );
          }
          return { count: 1 };
        }),
        createMany: vi.fn().mockImplementation(async ({ data }: { data: typeof storedOverwrites }) => {
          storedOverwrites.push(...data);
          return { count: data.length };
        }),
      },
      role: {
        findMany: vi.fn().mockResolvedValue([{ id: ROLE_INITIATE }, { id: customRoleId }]),
        delete: vi.fn().mockResolvedValue({ id: customRoleId }),
      },
      guildMember: {
        findMany: vi.fn().mockResolvedValue([{ userId: USER_ALICE }]),
      },
      channel: {
        update: vi.fn().mockImplementation(async () => ({
          id: channelId,
          guildId,
          categoryId: '40000000-0000-4000-8000-000000000001',
          name: 'rules',
          topic: null,
          type: 'TEXT',
          position: 0,
          isPrivate: false,
          allowAiAgents: true,
          participants: [],
          managers: [],
          permissionOverwrites: storedOverwrites,
        })),
      },
    };

    const published: unknown[] = [];
    const prismaMock = {
      ...txMock,
      channel: {
        ...txMock.channel,
        findUnique: vi.fn().mockResolvedValue({
          id: channelId,
          type: 'TEXT',
          managers: [],
        }),
      },
      role: {
        ...txMock.role,
        findUnique: vi.fn().mockResolvedValue({
          id: customRoleId,
          guildId,
          name: 'Writers',
          isDefault: false,
        }),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
      },
      $transaction: vi.fn().mockImplementation(async (fn: (tx: typeof txMock) => unknown) => fn(txMock)),
    };

    const app = Fastify();
    await app.register(cookie);
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof HttpError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      throw err;
    });

    const ctx = {
      prisma: prismaMock,
      sessions: {
        resolve: vi.fn().mockResolvedValue({
          sessionId: 'sess-1',
          user: { id: USER_ADMIN, username: 'admin', isBot: false },
        }),
      },
      guild: {
        ensureGuild: vi.fn().mockResolvedValue(guildId),
        getMemberContext: vi.fn().mockResolvedValue({
          userId: USER_ADMIN,
          memberId: 'mem-admin',
          roleIds: [ROLE_ADMIN],
          defaultRoleId: ROLE_INITIATE,
          permissions: ALL_PERMISSIONS,
        }),
      },
      bus: {
        publish: vi.fn().mockImplementation(async (ev: unknown) => {
          published.push(ev);
        }),
      },
    };

    await roleRoutes(app, ctx as never);

    const res = await app.inject({
      method: 'PUT',
      url: `/api/channels/${channelId}/access`,
      headers: { authorization: 'Bearer test-token' },
      payload: {
        isPrivate: false,
        allowAiAgents: true,
        participantIds: [],
        permissionOverwrites: [
          {
            // Deny SEND_MESSAGES, also try to inject guild-only ADMINISTRATOR bit (must be stripped)
            targetType: 'ROLE',
            targetId: ROLE_INITIATE,
            allow: serializePermissions(Permissions.ADMINISTRATOR),
            deny: serializePermissions(Permissions.SEND_MESSAGES),
          },
          {
            // Valid custom role overwrite
            targetType: 'ROLE',
            targetId: customRoleId,
            allow: serializePermissions(Permissions.SEND_MESSAGES),
            deny: '0',
          },
          {
            // Unknown role ID (must be ignored)
            targetType: 'ROLE',
            targetId: unknownRoleId,
            allow: serializePermissions(Permissions.SEND_MESSAGES),
            deny: '0',
          },
          {
            // Valid human member overwrite
            targetType: 'MEMBER',
            targetId: USER_ALICE,
            allow: serializePermissions(Permissions.ATTACH_FILES),
            deny: '0',
          },
          {
            // No-op overwrite (must be dropped)
            targetType: 'MEMBER',
            targetId: USER_BOB,
            allow: '0',
            deny: '0',
          },
        ],
      },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as { channel: ChannelDTO };
    expect(body.channel.permissionOverwrites).toEqual([
      {
        targetType: 'ROLE',
        targetId: ROLE_INITIATE,
        allow: '0',
        deny: serializePermissions(Permissions.SEND_MESSAGES),
      },
      {
        targetType: 'ROLE',
        targetId: customRoleId,
        allow: serializePermissions(Permissions.SEND_MESSAGES),
        deny: '0',
      },
      {
        targetType: 'MEMBER',
        targetId: USER_ALICE,
        allow: serializePermissions(Permissions.ATTACH_FILES),
        deny: '0',
      },
    ]);
    expect(published).toHaveLength(1);

    // Deleting the custom role should also delete its channel permission overwrites
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/roles/${customRoleId}`,
      headers: { authorization: 'Bearer test-token' },
    });
    expect(delRes.statusCode).toBe(200);
    expect(storedOverwrites.some((o) => o.targetId === customRoleId)).toBe(false);
    expect(storedOverwrites).toHaveLength(2);
  });

  it('allows a Stage Host without MANAGE_CHANNELS to edit permissions, name, and topic of their hosted stage only', async () => {
    const guildId = '60000000-0000-4000-8000-000000000001';
    const hostedStageId = '60000000-0000-4000-8000-000000000002';
    const otherStageId = '60000000-0000-4000-8000-000000000003';
    const categoryId = '60000000-0000-4000-8000-000000000004';
    const otherCategoryId = '60000000-0000-4000-8000-000000000005';

    let storedOverwrites: Array<{
      channelId: string;
      targetType: 'ROLE' | 'MEMBER';
      targetId: string;
      allow: bigint;
      deny: bigint;
    }> = [];

    const channelsById = new Map([
      [
        hostedStageId,
        {
          id: hostedStageId,
          guildId,
          categoryId,
          name: 'townhall',
          topic: 'Old topic',
          type: 'VOICE_STAGE' as const,
          position: 0,
          isPrivate: false,
          allowAiAgents: true,
          managers: [{ userId: USER_ALICE }],
          participants: [],
        },
      ],
      [
        otherStageId,
        {
          id: otherStageId,
          guildId,
          categoryId,
          name: 'other-room',
          topic: null,
          type: 'VOICE_STAGE' as const,
          position: 1,
          isPrivate: false,
          allowAiAgents: true,
          managers: [],
          participants: [],
        },
      ],
    ]);

    const txMock = {
      channelParticipant: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      channelManager: {
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      channelPermissionOverwrite: {
        deleteMany: vi.fn().mockImplementation(async ({ where }: { where: { channelId?: string } }) => {
          storedOverwrites = storedOverwrites.filter((o) => o.channelId !== where.channelId);
          return { count: 1 };
        }),
        createMany: vi.fn().mockImplementation(async ({ data }: { data: typeof storedOverwrites }) => {
          storedOverwrites.push(...data);
          return { count: data.length };
        }),
      },
      role: {
        findMany: vi.fn().mockResolvedValue([{ id: ROLE_INITIATE }]),
      },
      guildMember: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      channel: {
        update: vi.fn().mockImplementation(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const ch = channelsById.get(where.id)!;
          if (typeof data.name === 'string') ch.name = data.name;
          if (data.topic !== undefined) ch.topic = data.topic as string | null;
          if (typeof data.isPrivate === 'boolean') ch.isPrivate = data.isPrivate;
          return {
            ...ch,
            permissionOverwrites: storedOverwrites.filter((o) => o.channelId === ch.id),
          };
        }),
      },
    };

    const prismaMock = {
      ...txMock,
      channel: {
        ...txMock.channel,
        findUnique: vi.fn().mockImplementation(async ({ where }: { where: { id: string } }) => channelsById.get(where.id) ?? null),
        findFirst: vi.fn().mockImplementation(async ({ where }: { where: { id: string } }) => channelsById.get(where.id) ?? null),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({ id: 'audit-host-1' }),
      },
      $transaction: vi.fn().mockImplementation(async (fn: (tx: typeof txMock) => unknown) => fn(txMock)),
    };

    const app = Fastify();
    await app.register(cookie);
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof HttpError) {
        return reply.code(err.statusCode).send({ error: err.message });
      }
      throw err;
    });

    const ctx = {
      prisma: prismaMock,
      sessions: {
        resolve: vi.fn().mockResolvedValue({
          sessionId: 'sess-alice',
          user: { id: USER_ALICE, username: 'alice', isBot: false },
        }),
      },
      guild: {
        ensureGuild: vi.fn().mockResolvedValue(guildId),
        getMemberContext: vi.fn().mockResolvedValue({
          userId: USER_ALICE,
          memberId: 'mem-alice',
          roleIds: [ROLE_INITIATE],
          defaultRoleId: ROLE_INITIATE,
          permissions: DEFAULT_INITIATE_PERMISSIONS,
        }),
        channelAudience: vi.fn().mockReturnValue({ type: 'all' }),
      },
      bus: {
        publish: vi.fn().mockResolvedValue(undefined),
      },
    };

    await roleRoutes(app, ctx as never);
    await settingsRoutes(app, ctx as never);

    // 1. Stage Host can update permissionOverwrites on their hosted stage
    const accessRes = await app.inject({
      method: 'PUT',
      url: `/api/channels/${hostedStageId}/access`,
      headers: { authorization: 'Bearer alice-token' },
      payload: {
        isPrivate: false,
        allowAiAgents: true,
        participantIds: [],
        permissionOverwrites: [
          {
            targetType: 'ROLE',
            targetId: ROLE_INITIATE,
            allow: '0',
            deny: serializePermissions(Permissions.SPEAK_VOICE | Permissions.SEND_MESSAGES),
          },
        ],
      },
    });
    expect(accessRes.statusCode).toBe(200);
    const updatedAccess = accessRes.json() as { channel: ChannelDTO };
    expect(updatedAccess.channel.permissionOverwrites).toHaveLength(1);

    // 2. Stage Host can update name & topic on their hosted stage
    const patchOk = await app.inject({
      method: 'PATCH',
      url: `/api/channels/${hostedStageId}`,
      headers: { authorization: 'Bearer alice-token' },
      payload: { name: 'keynote-live', topic: 'Q&A session' },
    });
    expect(patchOk.statusCode).toBe(200);
    expect((patchOk.json() as { channel: ChannelDTO }).channel.name).toBe('keynote-live');

    // 3. Stage Host cannot change channel type or move categories
    const patchTypeForbidden = await app.inject({
      method: 'PATCH',
      url: `/api/channels/${hostedStageId}`,
      headers: { authorization: 'Bearer alice-token' },
      payload: { type: 'TEXT' },
    });
    expect(patchTypeForbidden.statusCode).toBe(403);

    const patchCatForbidden = await app.inject({
      method: 'PATCH',
      url: `/api/channels/${hostedStageId}`,
      headers: { authorization: 'Bearer alice-token' },
      payload: { categoryId: otherCategoryId },
    });
    expect(patchCatForbidden.statusCode).toBe(403);

    // 4. Stage Host cannot modify another stage channel they do NOT host
    const otherAccessRes = await app.inject({
      method: 'PUT',
      url: `/api/channels/${otherStageId}/access`,
      headers: { authorization: 'Bearer alice-token' },
      payload: { isPrivate: true, participantIds: [], permissionOverwrites: [] },
    });
    expect(otherAccessRes.statusCode).toBe(403);

    const otherPatchRes = await app.inject({
      method: 'PATCH',
      url: `/api/channels/${otherStageId}`,
      headers: { authorization: 'Bearer alice-token' },
      payload: { topic: 'hijack' },
    });
    expect(otherPatchRes.statusCode).toBe(403);
  });
});
