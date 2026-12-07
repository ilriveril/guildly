import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  DEFAULT_MEMBER_PERMISSIONS,
  Permissions,
  clientFrameSchema,
  type ChannelDTO,
} from '@guildly/shared';
import { Gateway, Connection } from '../src/gateway/gateway';
import { MemoryBus } from '../src/realtime/bus';
import { MemoryPresence } from '../src/realtime/presence';
import { VoiceRoomManager } from '../src/realtime/voice';
import { VoiceMusicManager } from '../src/realtime/music';

const CHANNEL_A_ID = '11111111-1111-4111-8111-111111111111';
const CHANNEL_B_ID = '22222222-2222-4222-8222-222222222222';
const CHANNEL_LOCKED_ID = '33333333-3333-4333-8333-333333333333';
const CHANNEL_PRIVATE_ID = '44444444-4444-4444-8444-444444444444';
const MOD_USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TARGET_USER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const HOST_USER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ROLE_DEFAULT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

describe('Gateway Voice Move Moderation', () => {
  let bus: MemoryBus;
  let presence: MemoryPresence;
  let voice: VoiceRoomManager;
  let music: VoiceMusicManager;
  let gateway: Gateway;
  let channelsById: Map<string, ChannelDTO>;
  let memberContexts: Map<
    string,
    { userId: string; roleIds: string[]; defaultRoleId?: string; permissions: bigint }
  >;
  let mockCtx: any;

  beforeEach(() => {
    bus = new MemoryBus();
    presence = new MemoryPresence();
    voice = new VoiceRoomManager();
    music = new VoiceMusicManager();

    const channelA: ChannelDTO = {
      id: CHANNEL_A_ID,
      categoryId: null,
      name: 'Lounge A',
      topic: null,
      type: 'VOICE_STAGE',
      position: 0,
      isPrivate: false,
      allowAiAgents: false,
      participantIds: [],
      managerUserIds: [HOST_USER_ID],
    };

    const channelB: ChannelDTO = {
      id: CHANNEL_B_ID,
      categoryId: null,
      name: 'Lounge B',
      topic: null,
      type: 'VOICE_STAGE',
      position: 1,
      isPrivate: false,
      allowAiAgents: false,
      participantIds: [],
      managerUserIds: [HOST_USER_ID],
    };

    // Private room where target has VIEW_CHANNEL overwrite only (no CONNECT_VOICE)
    const channelLocked: ChannelDTO = {
      id: CHANNEL_LOCKED_ID,
      categoryId: null,
      name: 'VIP Stage',
      topic: null,
      type: 'VOICE_STAGE',
      position: 2,
      isPrivate: true,
      allowAiAgents: false,
      participantIds: [],
      managerUserIds: [],
      permissionOverwrites: [
        {
          targetType: 'MEMBER',
          targetId: TARGET_USER_ID,
          allow: Permissions.VIEW_CHANNEL.toString(),
          deny: '0',
        },
      ],
    };

    // Private room that target cannot view at all
    const channelPrivate: ChannelDTO = {
      id: CHANNEL_PRIVATE_ID,
      categoryId: null,
      name: 'Secret Room',
      topic: null,
      type: 'VOICE_STAGE',
      position: 3,
      isPrivate: true,
      allowAiAgents: false,
      participantIds: [],
      managerUserIds: [],
    };

    channelsById = new Map([
      [CHANNEL_A_ID, channelA],
      [CHANNEL_B_ID, channelB],
      [CHANNEL_LOCKED_ID, channelLocked],
      [CHANNEL_PRIVATE_ID, channelPrivate],
    ]);

    memberContexts = new Map([
      [
        TARGET_USER_ID,
        {
          userId: TARGET_USER_ID,
          roleIds: [ROLE_DEFAULT_ID],
          defaultRoleId: ROLE_DEFAULT_ID,
          permissions: DEFAULT_MEMBER_PERMISSIONS,
        },
      ],
    ]);

    const mockApp = {
      log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
      get: vi.fn(),
    };

    mockCtx = {
      bus,
      presence,
      voice,
      music,
      guild: {
        getMemberContext: vi.fn(async (uid: string) => memberContexts.get(uid) ?? null),
        getChannelDTO: vi.fn(async (cid: string) => channelsById.get(cid) ?? null),
        channelAudience: vi.fn().mockReturnValue({ type: 'all' }),
      },
      prisma: {
        pushSubscription: { findMany: vi.fn().mockResolvedValue([]) },
      },
      config: {},
    };

    gateway = new Gateway(mockApp as any, mockCtx);
  });

  afterEach(async () => {
    await gateway.close();
    await bus.close();
  });

  function createMockConnection(userId: string, permissions: bigint = 0n) {
    const mockSocket = {
      readyState: 1,
      OPEN: 1,
      CONNECTING: 0,
      CLOSING: 2,
      CLOSED: 3,
      send: vi.fn(),
      close: vi.fn(),
    };

    const conn = new Connection(mockSocket as any, undefined, () => {});
    conn.markIdentified(userId, 'session-1', [ROLE_DEFAULT_ID], permissions, ROLE_DEFAULT_ID);
    (gateway as any).connections.add(conn);
    return { conn, mockSocket };
  }

  it('validates clientFrameSchema for VOICE_MODERATION move action', () => {
    const valid = clientFrameSchema.safeParse({
      op: 'VOICE_MODERATION',
      d: {
        channelId: CHANNEL_A_ID,
        targetUserId: TARGET_USER_ID,
        action: 'move',
        targetChannelId: CHANNEL_B_ID,
      },
    });
    expect(valid.success).toBe(true);

    const missingTarget = clientFrameSchema.safeParse({
      op: 'VOICE_MODERATION',
      d: {
        channelId: CHANNEL_A_ID,
        targetUserId: TARGET_USER_ID,
        action: 'move',
      },
    });
    expect(missingTarget.success).toBe(false);
  });

  it('moves a connected member, updates socket voiceChannelId, and publishes VOICE_FORCE_MOVE before VOICE_STATE_UPDATE', async () => {
    const mod = createMockConnection(
      MOD_USER_ID,
      DEFAULT_MEMBER_PERMISSIONS | Permissions.MODERATE_MEMBERS,
    );
    const target = createMockConnection(TARGET_USER_ID, DEFAULT_MEMBER_PERMISSIONS);

    voice.join(TARGET_USER_ID, CHANNEL_A_ID, { muted: false, deafened: false });
    target.conn.voiceChannelId = CHANNEL_A_ID;

    const publishedOps: string[] = [];
    const publishSpy = vi.spyOn(bus, 'publish').mockImplementation(async (event) => {
      publishedOps.push(event.op);
    });

    await (gateway as any).onVoiceModeration(mod.conn, {
      channelId: CHANNEL_A_ID,
      targetUserId: TARGET_USER_ID,
      action: 'move',
      targetChannelId: CHANNEL_B_ID,
    });

    expect(voice.getUserState(TARGET_USER_ID)?.channelId).toBe(CHANNEL_B_ID);
    expect(voice.getUserState(TARGET_USER_ID)?.muted).toBe(false);
    expect(target.conn.voiceChannelId).toBe(CHANNEL_B_ID);
    expect(publishedOps.slice(0, 2)).toEqual(['VOICE_FORCE_MOVE', 'VOICE_STATE_UPDATE']);
    expect(publishSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        op: 'VOICE_FORCE_MOVE',
        d: expect.objectContaining({
          fromChannelId: CHANNEL_A_ID,
          toChannelId: CHANNEL_B_ID,
          movedByUserId: MOD_USER_ID,
        }),
        audience: { type: 'user', userId: TARGET_USER_ID },
      }),
    );
  });

  it('allows pulling a member into a view-only voice channel (bypassing CONNECT_VOICE) and forces muted=true', async () => {
    const admin = createMockConnection(MOD_USER_ID, Permissions.ADMINISTRATOR);
    const target = createMockConnection(TARGET_USER_ID, DEFAULT_MEMBER_PERMISSIONS);

    voice.join(TARGET_USER_ID, CHANNEL_A_ID, { muted: false, deafened: false });
    target.conn.voiceChannelId = CHANNEL_A_ID;

    await (gateway as any).onVoiceModeration(admin.conn, {
      channelId: CHANNEL_A_ID,
      targetUserId: TARGET_USER_ID,
      action: 'move',
      targetChannelId: CHANNEL_LOCKED_ID,
    });

    const movedState = voice.getUserState(TARGET_USER_ID);
    expect(movedState?.channelId).toBe(CHANNEL_LOCKED_ID);
    expect(movedState?.muted).toBe(true);
    expect(target.conn.voiceChannelId).toBe(CHANNEL_LOCKED_ID);
  });

  it('rejects moving a member into a private voice channel they cannot view', async () => {
    const admin = createMockConnection(MOD_USER_ID, Permissions.ADMINISTRATOR);
    const target = createMockConnection(TARGET_USER_ID, DEFAULT_MEMBER_PERMISSIONS);

    voice.join(TARGET_USER_ID, CHANNEL_A_ID, { muted: false, deafened: false });
    target.conn.voiceChannelId = CHANNEL_A_ID;

    await (gateway as any).onVoiceModeration(admin.conn, {
      channelId: CHANNEL_A_ID,
      targetUserId: TARGET_USER_ID,
      action: 'move',
      targetChannelId: CHANNEL_PRIVATE_ID,
    });

    expect(voice.getUserState(TARGET_USER_ID)?.channelId).toBe(CHANNEL_A_ID);
    expect(admin.mockSocket.send).toHaveBeenCalledWith(
      expect.stringContaining('"code":"TARGET_NO_ACCESS"'),
    );
  });

  it('rejects move attempts from regular members without moderation or dual-host permissions', async () => {
    const regular = createMockConnection(MOD_USER_ID, DEFAULT_MEMBER_PERMISSIONS);
    voice.join(TARGET_USER_ID, CHANNEL_A_ID, { muted: false, deafened: false });

    await (gateway as any).onVoiceModeration(regular.conn, {
      channelId: CHANNEL_A_ID,
      targetUserId: TARGET_USER_ID,
      action: 'move',
      targetChannelId: CHANNEL_B_ID,
    });

    expect(voice.getUserState(TARGET_USER_ID)?.channelId).toBe(CHANNEL_A_ID);
    expect(regular.mockSocket.send).toHaveBeenCalledWith(
      expect.stringContaining('"code":"MISSING_PERMISSION"'),
    );
  });

  it('allows a Stage Host who manages both channels to move a member', async () => {
    const host = createMockConnection(HOST_USER_ID, DEFAULT_MEMBER_PERMISSIONS);
    const target = createMockConnection(TARGET_USER_ID, DEFAULT_MEMBER_PERMISSIONS);
    voice.join(TARGET_USER_ID, CHANNEL_A_ID, { muted: false, deafened: false });
    target.conn.voiceChannelId = CHANNEL_A_ID;

    await (gateway as any).onVoiceModeration(host.conn, {
      channelId: CHANNEL_A_ID,
      targetUserId: TARGET_USER_ID,
      action: 'move',
      targetChannelId: CHANNEL_B_ID,
    });

    expect(voice.getUserState(TARGET_USER_ID)?.channelId).toBe(CHANNEL_B_ID);
  });
});
