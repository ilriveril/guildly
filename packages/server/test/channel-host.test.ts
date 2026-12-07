import { describe, expect, it, beforeEach } from 'vitest';
import {
  DEFAULT_MEMBER_PERMISSIONS,
  Permissions,
  canMemberAccessChannel,
  canMoveVoiceMember,
  canViewChannel,
  isChannelManager,
  serializePermissions,
  type ChannelDTO,
} from '@guildly/shared';
import { VoiceRoomManager } from '../src/realtime/voice';

describe('Stage Channel Host & Permissions', () => {
  const dummyVoiceChannel: ChannelDTO = {
    id: '11111111-1111-1111-1111-111111111111',
    categoryId: '22222222-2222-2222-2222-222222222222',
    name: 'keynote-stage',
    topic: 'Weekly community keynote',
    type: 'VOICE_STAGE',
    position: 1,
    isPrivate: true,
    allowAiAgents: false,
    participantIds: [],
    managerUserIds: ['user-host-1', 'user-host-2'],
  };

  describe('isChannelManager evaluation', () => {
    it('grants host status to administrator regardless of managerUserIds', () => {
      const isHost = isChannelManager(dummyVoiceChannel, 'user-admin', Permissions.ADMINISTRATOR);
      expect(isHost).toBe(true);
    });

    it('grants host status to members with MANAGE_CHANNELS permission', () => {
      const isHost = isChannelManager(dummyVoiceChannel, 'user-mod', Permissions.MANAGE_CHANNELS);
      expect(isHost).toBe(true);
    });

    it('grants host status to designated managerUserIds without guild-level permissions', () => {
      const isHost = isChannelManager(dummyVoiceChannel, 'user-host-1', 0n);
      expect(isHost).toBe(true);
      const isHost2 = isChannelManager(dummyVoiceChannel, 'user-host-2', 0n);
      expect(isHost2).toBe(true);
    });

    it('denies host status to regular members not in managerUserIds', () => {
      const isHost = isChannelManager(dummyVoiceChannel, 'user-regular', 0n);
      expect(isHost).toBe(false);
    });

    it('returns false when channel is missing or userId is empty', () => {
      expect(isChannelManager(null, 'user-host-1', 0n)).toBe(false);
      expect(isChannelManager(dummyVoiceChannel, null, 0n)).toBe(false);
    });
  });

  describe('canViewChannel with Channel Manager access', () => {
    it('allows designated channel managers to view private channels', () => {
      const canView = canViewChannel(
        Permissions.VIEW_CHANNEL,
        dummyVoiceChannel,
        { userId: 'user-host-1' },
      );
      expect(canView).toBe(true);
    });

    it('blocks regular users without permissions or whitelist from viewing private channels', () => {
      const canView = canViewChannel(
        Permissions.VIEW_CHANNEL,
        dummyVoiceChannel,
        { userId: 'user-regular' },
      );
      expect(canView).toBe(false);
    });

    it('filters guild member list and AI bots via canMemberAccessChannel', () => {
      const roles = [
        { id: 'role-admin', permissions: serializePermissions(Permissions.ADMINISTRATOR) },
        { id: 'role-member', permissions: serializePermissions(DEFAULT_MEMBER_PERMISSIONS) },
      ];
      const privateNoAi: ChannelDTO = {
        ...dummyVoiceChannel,
        participantIds: ['user-allowed'],
        allowAiAgents: false,
      };
      const privateWithAi: ChannelDTO = {
        ...privateNoAi,
        allowAiAgents: true,
      };

      expect(
        canMemberAccessChannel({ userId: 'user-admin', roleIds: ['role-admin'], isBot: false }, privateNoAi, roles),
      ).toBe(true);
      expect(
        canMemberAccessChannel({ userId: 'user-host-1', roleIds: ['role-member'], isBot: false }, privateNoAi, roles),
      ).toBe(true);
      expect(
        canMemberAccessChannel({ userId: 'user-allowed', roleIds: ['role-member'], isBot: false }, privateNoAi, roles),
      ).toBe(true);
      expect(
        canMemberAccessChannel({ userId: 'user-denied', roleIds: ['role-member'], isBot: false }, privateNoAi, roles),
      ).toBe(false);
      expect(
        canMemberAccessChannel({ userId: 'bot-1', roleIds: ['role-member'], isBot: true }, privateNoAi, roles),
      ).toBe(false);
      expect(
        canMemberAccessChannel({ userId: 'bot-1', roleIds: ['role-member'], isBot: true }, privateWithAi, roles),
      ).toBe(true);
    });
  });

  describe('VoiceRoomManager server-mute enforcement', () => {
    let voice: VoiceRoomManager;

    beforeEach(() => {
      voice = new VoiceRoomManager();
    });

    it('joins with serverMuted=false by default', () => {
      const states = voice.join('user-speaker', dummyVoiceChannel.id, { muted: false });
      const user = states.find((s) => s.userId === 'user-speaker');
      expect(user).toBeDefined();
      expect(user?.serverMuted).toBe(false);
      expect(user?.muted).toBe(false);
    });

    it('applies enforced server-mute and forces muted=true and speaking=false', () => {
      voice.join('user-speaker', dummyVoiceChannel.id, { muted: false });
      voice.updateState('user-speaker', { speaking: true });

      const updated = voice.serverMute('user-speaker', true);
      const user = updated?.find((s) => s.userId === 'user-speaker');
      expect(user?.serverMuted).toBe(true);
      expect(user?.muted).toBe(true);
      expect(user?.speaking).toBe(false);
    });

    it('prevents a server-muted user from unmuting or speaking via updateState', () => {
      voice.join('user-speaker', dummyVoiceChannel.id);
      voice.serverMute('user-speaker', true);

      // Attempt to unmute
      const states = voice.updateState('user-speaker', { muted: false, speaking: true });
      const user = states?.find((s) => s.userId === 'user-speaker');
      expect(user?.muted).toBe(true);
      expect(user?.speaking).toBe(false);
      expect(user?.serverMuted).toBe(true);
    });

    it('allows unmuting once server-mute is lifted by the host', () => {
      voice.join('user-speaker', dummyVoiceChannel.id);
      voice.serverMute('user-speaker', true);

      // Host un-server-mutes
      voice.serverMute('user-speaker', false);

      // Participant can now unmute
      const states = voice.updateState('user-speaker', { muted: false, speaking: true });
      const user = states?.find((s) => s.userId === 'user-speaker');
      expect(user?.muted).toBe(false);
      expect(user?.speaking).toBe(true);
      expect(user?.serverMuted).toBe(false);
    });

    it('removes participant correctly on leave', () => {
      voice.join('user-speaker', dummyVoiceChannel.id);
      const { removed, states } = voice.leave('user-speaker');
      expect(removed).toBe(true);
      expect(states.some((s) => s.userId === 'user-speaker')).toBe(false);
    });

    it('moves participant to another voice channel while preserving mute/deafen and resetting streams', () => {
      const targetChannelId = '33333333-3333-3333-3333-333333333333';
      voice.join('user-speaker', dummyVoiceChannel.id, { muted: true, deafened: false });
      voice.updateState('user-speaker', { videoEnabled: true, screenSharing: true });
      voice.serverMute('user-speaker', true);

      const moved = voice.move('user-speaker', targetChannelId);
      const user = moved?.find((s) => s.userId === 'user-speaker');
      expect(user).toBeDefined();
      expect(user?.channelId).toBe(targetChannelId);
      expect(user?.muted).toBe(true);
      expect(user?.deafened).toBe(false);
      expect(user?.videoEnabled).toBe(false);
      expect(user?.screenSharing).toBe(false);
      expect(user?.serverMuted).toBe(false);
      expect(user?.speaking).toBe(false);
    });

    it('forces muted=true when forceMuted is passed to move()', () => {
      const targetChannelId = '33333333-3333-3333-3333-333333333333';
      voice.join('user-speaker', dummyVoiceChannel.id, { muted: false, deafened: false });

      const moved = voice.move('user-speaker', targetChannelId, { forceMuted: true });
      const user = moved?.find((s) => s.userId === 'user-speaker');
      expect(user?.channelId).toBe(targetChannelId);
      expect(user?.muted).toBe(true);
    });

    it('returns null from move() when user is not connected', () => {
      expect(voice.move('nonexistent', '33333333-3333-3333-3333-333333333333')).toBeNull();
    });
  });

  describe('canMoveVoiceMember evaluation', () => {
    const secondVoiceChannel: ChannelDTO = {
      ...dummyVoiceChannel,
      id: '33333333-3333-3333-3333-333333333333',
      name: 'breakout-stage',
      managerUserIds: ['user-host-1'],
    };
    const textChannel: ChannelDTO = {
      ...dummyVoiceChannel,
      id: '44444444-4444-4444-4444-444444444444',
      name: 'general',
      type: 'TEXT',
    };

    it('allows ADMINISTRATOR, MANAGE_CHANNELS, and MODERATE_MEMBERS', () => {
      expect(
        canMoveVoiceMember(dummyVoiceChannel, secondVoiceChannel, 'u1', Permissions.ADMINISTRATOR),
      ).toBe(true);
      expect(
        canMoveVoiceMember(dummyVoiceChannel, secondVoiceChannel, 'u2', Permissions.MANAGE_CHANNELS),
      ).toBe(true);
      expect(
        canMoveVoiceMember(dummyVoiceChannel, secondVoiceChannel, 'u3', Permissions.MODERATE_MEMBERS),
      ).toBe(true);
    });

    it('allows Stage Hosts only when they manage both source and destination channels', () => {
      expect(canMoveVoiceMember(dummyVoiceChannel, secondVoiceChannel, 'user-host-1', 0n)).toBe(
        true,
      );
      expect(canMoveVoiceMember(dummyVoiceChannel, secondVoiceChannel, 'user-host-2', 0n)).toBe(
        false,
      );
    });

    it('denies regular members, same-channel moves, and non-voice channels', () => {
      expect(
        canMoveVoiceMember(dummyVoiceChannel, secondVoiceChannel, 'user-regular', DEFAULT_MEMBER_PERMISSIONS),
      ).toBe(false);
      expect(
        canMoveVoiceMember(dummyVoiceChannel, dummyVoiceChannel, 'u1', Permissions.ADMINISTRATOR),
      ).toBe(false);
      expect(
        canMoveVoiceMember(dummyVoiceChannel, textChannel, 'u1', Permissions.ADMINISTRATOR),
      ).toBe(false);
    });
  });
});
