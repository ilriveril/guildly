import { describe, expect, it } from 'vitest';
import { disbandGuildSchema } from '@guildly/shared';
import { VoiceRoomManager } from '../src/realtime/voice';
import { VoiceMusicManager } from '../src/realtime/music';

describe('Disband Guild & Factory Reset', () => {
  it('validates disband guild schema confirmation phrase', () => {
    const valid = disbandGuildSchema.safeParse({ confirmPhrase: 'Homelab Guild' });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.confirmPhrase).toBe('Homelab Guild');
    }

    const empty = disbandGuildSchema.safeParse({ confirmPhrase: '   ' });
    expect(empty.success).toBe(false);

    const missing = disbandGuildSchema.safeParse({});
    expect(missing.success).toBe(false);
  });

  it('VoiceRoomManager.clear() flushes all voice states', () => {
    const vm = new VoiceRoomManager();
    vm.join('user-1', 'channel-1');
    vm.join('user-2', 'channel-1');
    expect(vm.getAllStates().length).toBe(2);

    vm.clear();
    expect(vm.getAllStates().length).toBe(0);
  });

  it('VoiceMusicManager.clear() flushes all active playback sessions', () => {
    const music = new VoiceMusicManager();
    music.getState('channel-1');
    expect(music.getAllStates().length).toBe(1);

    music.clear();
    expect(music.getAllStates().length).toBe(0);
  });
});
