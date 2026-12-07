import { describe, expect, it, beforeEach } from 'vitest';
import { VoiceSoundboardManager } from '../src/realtime/soundboard';
import {
  MAX_SOUNDBOARD_DURATION_SEC,
  MAX_SOUNDBOARD_SOUND_BYTES,
  Permissions,
  hasPermission,
} from '@guildly/shared';

describe('VoiceSoundboardManager', () => {
  let manager: VoiceSoundboardManager;
  const channelId = '11111111-1111-1111-1111-111111111111';
  const user1 = 'user-1';
  const user2 = 'user-2';
  const user3 = 'user-3';

  beforeEach(() => {
    manager = new VoiceSoundboardManager();
  });

  it('allows playing a sound when idle', () => {
    const check = manager.canPlaySound(user1, channelId);
    expect(check.allowed).toBe(true);
  });

  it('enforces per-user cooldown of 3 seconds', () => {
    const check1 = manager.canPlaySound(user1, channelId);
    expect(check1.allowed).toBe(true);

    manager.recordSoundPlay(user1, channelId, 'sound-clip-1', 1.8);

    const check2 = manager.canPlaySound(user1, channelId);
    expect(check2.allowed).toBe(false);
    expect(check2.reason).toContain('wait before playing another sound');
    expect(check2.retryAfterMs).toBeGreaterThan(0);

    // Another user in the same room should still be allowed
    const checkUser2 = manager.canPlaySound(user2, channelId);
    expect(checkUser2.allowed).toBe(true);
  });

  it('enforces maximum 2 overlapping sounds room-wide (concurrency cap)', () => {
    manager.recordSoundPlay(user1, channelId, 'sound-clip-1', 2.0);
    manager.recordSoundPlay(user2, channelId, 'sound-clip-2', 2.0);

    // Third user tries to play while 2 sounds are playing concurrently
    const check3 = manager.canPlaySound(user3, channelId);
    expect(check3.allowed).toBe(false);
    expect(check3.reason).toContain('maximum 2 overlapping');
  });

  it('honors host disabling the soundboard in a room', () => {
    manager.setChannelSoundboardEnabled(channelId, false);
    expect(manager.isChannelSoundboardEnabled(channelId)).toBe(false);

    const check = manager.canPlaySound(user1, channelId);
    expect(check.allowed).toBe(false);
    expect(check.reason).toContain('disabled in this voice lounge');

    manager.setChannelSoundboardEnabled(channelId, true);
    expect(manager.isChannelSoundboardEnabled(channelId)).toBe(true);
    expect(manager.canPlaySound(user1, channelId).allowed).toBe(true);
  });

  it('verifies permissions include USE_SOUNDBOARD and MANAGE_SOUNDBOARD', () => {
    expect(hasPermission(Permissions.ADMINISTRATOR, Permissions.USE_SOUNDBOARD)).toBe(true);
    expect(hasPermission(Permissions.ADMINISTRATOR, Permissions.MANAGE_SOUNDBOARD)).toBe(true);
    expect(hasPermission(Permissions.USE_SOUNDBOARD, Permissions.USE_SOUNDBOARD)).toBe(true);
    expect(hasPermission(Permissions.USE_SOUNDBOARD, Permissions.MANAGE_SOUNDBOARD)).toBe(false);
  });

  it('verifies constants conform to specification (< 10s / 2 MB)', () => {
    expect(MAX_SOUNDBOARD_DURATION_SEC).toBe(10.0);
    expect(MAX_SOUNDBOARD_SOUND_BYTES).toBe(2 * 1024 * 1024);
  });
});
