import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  DEFAULT_MEMBER_PERMISSIONS,
  GatewayCloseCode,
  type ChannelDTO,
  type VoiceMusicTrackDTO,
} from '@guildly/shared';
import { Gateway, Connection } from '../src/gateway/gateway';
import { MemoryBus } from '../src/realtime/bus';
import { MemoryPresence } from '../src/realtime/presence';
import { VoiceRoomManager } from '../src/realtime/voice';
import { EMPTY_CHANNEL_CLEAR_DELAY_MS, VoiceMusicManager } from '../src/realtime/music';

describe('Realtime State Hardening & Socket Lifecycle', () => {
  let bus: MemoryBus;
  let presence: MemoryPresence;
  let voice: VoiceRoomManager;
  let music: VoiceMusicManager;
  let gateway: Gateway;
  let mockApp: any;
  let mockCtx: any;

  beforeEach(() => {
    bus = new MemoryBus();
    presence = new MemoryPresence();
    voice = new VoiceRoomManager();
    music = new VoiceMusicManager();

    mockApp = {
      log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
      get: vi.fn(),
    };

    mockCtx = {
      bus,
      presence,
      voice,
      music,
      guild: {
        getMemberContext: vi.fn().mockResolvedValue({ roleIds: [], permissions: 0n }),
        getChannelDTO: vi.fn().mockResolvedValue(null),
        channelAudience: vi.fn().mockReturnValue({ type: 'all' }),
      },
      prisma: {
        pushSubscription: { findMany: vi.fn().mockResolvedValue([]) },
      },
      config: {},
    };

    gateway = new Gateway(mockApp, mockCtx);
  });

  afterEach(async () => {
    await gateway.close();
    await bus.close();
  });

  function createMockConnection(userId: string, permissions: bigint = 0n) {
    const mockSocket = {
      readyState: 1, // OPEN
      OPEN: 1,
      CONNECTING: 0,
      CLOSING: 2,
      CLOSED: 3,
      send: vi.fn(),
      close: vi.fn(),
    };

    const conn = new Connection(mockSocket as any, undefined, () => {});
    conn.markIdentified(userId, 'session-1', [], permissions);
    (gateway as any).connections.add(conn);
    return { conn, mockSocket };
  }

  it('immediately evicts voice participant on socket disconnect even when user remains online in another tab', async () => {
    const userId = 'user-voice-1';
    const channelId = 'channel-stage-1';

    // User connects from two tabs
    const tab1 = createMockConnection(userId);
    const tab2 = createMockConnection(userId);

    await presence.connect(userId, tab1.conn.id);
    await presence.connect(userId, tab2.conn.id);

    // Tab 1 joins voice
    voice.join(userId, channelId);
    tab1.conn.voiceChannelId = channelId;

    expect(voice.getUserState(userId)?.channelId).toBe(channelId);

    const busPublishSpy = vi.spyOn(bus, 'publish');

    // Tab 1 disconnects (e.g. user closes Tab 1, but Tab 2 remains open)
    await (gateway as any).onClose(tab1.conn);

    // User is still online in presence via Tab 2
    const isWentOffline = await presence.disconnect(userId, tab1.conn.id);
    expect(isWentOffline).toBe(false);

    // But voice state was immediately cleared!
    expect(voice.getUserState(userId)).toBeUndefined();
    expect(tab1.conn.voiceChannelId).toBeNull();

    // Broadcast event was emitted
    expect(busPublishSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        op: 'VOICE_STATE_UPDATE',
        d: { states: [] },
      }),
    );
  });

  it('resolves auto-idle across multiple connections without overriding manual dnd', async () => {
    const userId = 'user-presence-1';
    const conn1 = createMockConnection(userId);
    const conn2 = createMockConnection(userId);

    await presence.connect(userId, conn1.conn.id);
    await presence.connect(userId, conn2.conn.id);

    const busPublishSpy = vi.spyOn(bus, 'publish');

    const sendFrame = (conn: any, frame: unknown) =>
      (gateway as any).onFrame(conn, Buffer.from(JSON.stringify(frame)), false);

    // Only conn1 goes idle: user stays online because conn2 is still active.
    await sendFrame(conn1.conn, { op: 'PRESENCE_ACTIVITY', d: { idle: true } });
    expect((await presence.getStatuses([userId])).get(userId)).toBe('online');
    expect(busPublishSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ op: 'PRESENCE_UPDATE' }),
    );

    // Both connections go idle: user transitions to idle.
    await sendFrame(conn2.conn, { op: 'PRESENCE_ACTIVITY', d: { idle: true } });
    expect((await presence.getStatuses([userId])).get(userId)).toBe('idle');
    expect(busPublishSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        op: 'PRESENCE_UPDATE',
        d: { userId, status: 'idle' },
      }),
    );

    // One connection becomes active again: user returns to online.
    await sendFrame(conn1.conn, { op: 'PRESENCE_ACTIVITY', d: { idle: false } });
    expect((await presence.getStatuses([userId])).get(userId)).toBe('online');
    expect(busPublishSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        op: 'PRESENCE_UPDATE',
        d: { userId, status: 'online' },
      }),
    );

    // Manual DND is preserved even if all connections are idle or active.
    await sendFrame(conn1.conn, { op: 'PRESENCE_SET', d: { status: 'dnd' } });
    await sendFrame(conn1.conn, { op: 'PRESENCE_ACTIVITY', d: { idle: true } });
    expect((await presence.getStatuses([userId])).get(userId)).toBe('dnd');
    await sendFrame(conn1.conn, { op: 'PRESENCE_ACTIVITY', d: { idle: false } });
    expect((await presence.getStatuses([userId])).get(userId)).toBe('dnd');
  });

  it('terminates and disconnects all active gateway sockets when GUILD_RESET is received', async () => {
    const user1 = createMockConnection('user-1');
    const user2 = createMockConnection('user-2');

    expect(gateway.size).toBe(2);

    // Broadcast GUILD_RESET
    await (gateway as any).dispatch({
      op: 'GUILD_RESET',
      d: { reason: 'Guild has been disbanded by the instance owner' },
      audience: { type: 'all' },
    });

    // Both sockets received GUILD_RESET frame
    expect(user1.mockSocket.send).toHaveBeenCalled();
    const sentFrame1 = JSON.parse(user1.mockSocket.send.mock.calls[0]![0]);
    expect(sentFrame1.op).toBe('GUILD_RESET');

    expect(user2.mockSocket.send).toHaveBeenCalled();
    const sentFrame2 = JSON.parse(user2.mockSocket.send.mock.calls[0]![0]);
    expect(sentFrame2.op).toBe('GUILD_RESET');

    // Both sockets were terminated with AUTHENTICATION_FAILED code
    expect(user1.mockSocket.close).toHaveBeenCalledWith(
      GatewayCloseCode.AUTHENTICATION_FAILED,
      'Guild has been disbanded by the instance owner',
    );
    expect(user2.mockSocket.close).toHaveBeenCalledWith(
      GatewayCloseCode.AUTHENTICATION_FAILED,
      'Guild has been disbanded by the instance owner',
    );
  });

  it('pauses music when the last member leaves or switches channels and clears the queue after 1 minute', async () => {
    vi.useFakeTimers();
    try {
      const stage1: ChannelDTO = {
        id: 'channel-stage-1',
        categoryId: 'cat-1',
        name: 'stage-one',
        topic: 'Stage',
        type: 'VOICE_STAGE',
        position: 0,
        isPrivate: false,
        allowAiAgents: true,
        participantIds: [],
        managerUserIds: [],
      };
      const stage2: ChannelDTO = {
        ...stage1,
        id: 'channel-stage-2',
        name: 'stage-two',
      };
      mockCtx.guild.getChannelDTO.mockImplementation(async (cid: string) => {
        if (cid === stage1.id) return stage1;
        if (cid === stage2.id) return stage2;
        return null;
      });

      const track1: VoiceMusicTrackDTO = {
        id: 'track-1',
        title: 'First Song',
        artist: 'Artist 1',
        filename: 'first.mp3',
        durationSec: 180,
        sizeBytes: 1000,
        mimeType: 'audio/mpeg',
      };
      const track2: VoiceMusicTrackDTO = {
        id: 'track-2',
        title: 'Second Song',
        artist: 'Artist 2',
        filename: 'second.mp3',
        durationSec: 200,
        sizeBytes: 1200,
        mimeType: 'audio/mpeg',
      };

      const user1 = createMockConnection('user-music-1', DEFAULT_MEMBER_PERMISSIONS);
      await (gateway as any).onVoiceJoin(user1.conn, { channelId: stage1.id });

      music.play(stage1.id, track1, { id: 'user-music-1', name: 'Listener' });
      music.addToQueue(stage1.id, track2);

      const busPublishSpy = vi.spyOn(bus, 'publish');

      // Switching directly to stage-2 empties stage-1: pauses immediately and clears after 60s
      await (gateway as any).onVoiceJoin(user1.conn, { channelId: stage2.id });

      expect(music.getState(stage1.id).status).toBe('paused');
      expect(music.getState(stage1.id).queue).toHaveLength(1);
      expect(busPublishSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          op: 'VOICE_MUSIC_UPDATE',
          d: expect.objectContaining({
            channelId: stage1.id,
            state: expect.objectContaining({ status: 'paused' }),
          }),
        }),
      );

      await vi.advanceTimersByTimeAsync(EMPTY_CHANNEL_CLEAR_DELAY_MS - 1);
      expect(music.getState(stage1.id).currentTrack?.id).toBe('track-1');
      expect(music.getState(stage1.id).queue).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(music.getState(stage1.id).status).toBe('stopped');
      expect(music.getState(stage1.id).currentTrack).toBeNull();
      expect(music.getState(stage1.id).queue).toEqual([]);
      expect(busPublishSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          op: 'VOICE_MUSIC_UPDATE',
          d: expect.objectContaining({
            channelId: stage1.id,
            state: expect.objectContaining({
              status: 'stopped',
              currentTrack: null,
              queue: [],
            }),
          }),
        }),
      );

      // Leave stage-2 cleanly
      await (gateway as any).onVoiceLeave(user1.conn);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels the 1-minute queue clear timer if someone joins the empty room before 60 seconds', async () => {
    vi.useFakeTimers();
    try {
      const stage1: ChannelDTO = {
        id: 'channel-stage-1',
        categoryId: 'cat-1',
        name: 'stage-one',
        topic: 'Stage',
        type: 'VOICE_STAGE',
        position: 0,
        isPrivate: false,
        allowAiAgents: true,
        participantIds: [],
        managerUserIds: [],
      };
      mockCtx.guild.getChannelDTO.mockResolvedValue(stage1);

      const track1: VoiceMusicTrackDTO = {
        id: 'track-1',
        title: 'First Song',
        artist: 'Artist 1',
        filename: 'first.mp3',
        durationSec: 180,
        sizeBytes: 1000,
        mimeType: 'audio/mpeg',
      };
      const track2: VoiceMusicTrackDTO = {
        id: 'track-2',
        title: 'Second Song',
        artist: 'Artist 2',
        filename: 'second.mp3',
        durationSec: 200,
        sizeBytes: 1200,
        mimeType: 'audio/mpeg',
      };

      const user1 = createMockConnection('user-music-1', DEFAULT_MEMBER_PERMISSIONS);
      const user2 = createMockConnection('user-music-2', DEFAULT_MEMBER_PERMISSIONS);

      await (gateway as any).onVoiceJoin(user1.conn, { channelId: stage1.id });
      music.play(stage1.id, track1, { id: 'user-music-1', name: 'Listener' });
      music.addToQueue(stage1.id, track2);

      await (gateway as any).onVoiceLeave(user1.conn);
      expect(music.getState(stage1.id).status).toBe('paused');

      await vi.advanceTimersByTimeAsync(45_000);
      await (gateway as any).onVoiceJoin(user2.conn, { channelId: stage1.id });

      await vi.advanceTimersByTimeAsync(EMPTY_CHANNEL_CLEAR_DELAY_MS);
      expect(music.getState(stage1.id).status).toBe('paused');
      expect(music.getState(stage1.id).currentTrack?.id).toBe('track-1');
      expect(music.getState(stage1.id).queue.map((t) => t.id)).toEqual(['track-2']);
    } finally {
      vi.useRealTimers();
    }
  });
});
