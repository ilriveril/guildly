export class VoiceSoundboardManager {
  private userCooldowns = new Map<string, number>();
  private entrySoundCooldowns = new Map<string, number>();
  private channelActiveSounds = new Map<string, { soundId: string; expiresAt: number }[]>();
  private channelSoundboardDisabled = new Set<string>();

  canPlaySound(
    userId: string,
    channelId: string,
  ): { allowed: boolean; reason?: string; retryAfterMs?: number } {
    const now = Date.now();

    if (this.channelSoundboardDisabled.has(channelId)) {
      return {
        allowed: false,
        reason: 'Soundboard is currently disabled in this voice lounge by the host',
      };
    }

    const userCooldown = this.userCooldowns.get(userId);
    if (userCooldown && userCooldown > now) {
      return {
        allowed: false,
        reason: 'Please wait before playing another sound',
        retryAfterMs: userCooldown - now,
      };
    }

    // Check room concurrency cap (max 2 overlapping sounds room-wide)
    const active = (this.channelActiveSounds.get(channelId) ?? []).filter((s) => s.expiresAt > now);
    this.channelActiveSounds.set(channelId, active);

    if (active.length >= 2) {
      return {
        allowed: false,
        reason: 'Too many sounds playing at once in this room (maximum 2 overlapping)',
      };
    }

    return { allowed: true };
  }

  recordSoundPlay(userId: string, channelId: string, soundId: string, durationSec: number): void {
    const now = Date.now();
    // 3 second user cooldown
    this.userCooldowns.set(userId, now + 3000);

    const active = (this.channelActiveSounds.get(channelId) ?? []).filter((s) => s.expiresAt > now);
    active.push({ soundId, expiresAt: now + Math.min(Math.max(durationSec, 0.5), 5.0) * 1000 });
    this.channelActiveSounds.set(channelId, active);
  }

  canPlayEntrySound(
    userId: string,
    channelId: string,
  ): { allowed: boolean; reason?: string; retryAfterMs?: number } {
    const now = Date.now();

    if (this.channelSoundboardDisabled.has(channelId)) {
      return {
        allowed: false,
        reason: 'Soundboard is disabled in this voice lounge',
      };
    }

    const cooldownKey = `${userId}:${channelId}`;
    const cooldownUntil = this.entrySoundCooldowns.get(cooldownKey);
    if (cooldownUntil && cooldownUntil > now) {
      return {
        allowed: false,
        reason: 'Entry sound is on cooldown',
        retryAfterMs: cooldownUntil - now,
      };
    }

    // Shares room concurrency cap (max 2 overlapping sounds room-wide)
    const active = (this.channelActiveSounds.get(channelId) ?? []).filter((s) => s.expiresAt > now);
    this.channelActiveSounds.set(channelId, active);

    if (active.length >= 2) {
      return {
        allowed: false,
        reason: 'Too many sounds playing at once in this room',
      };
    }

    return { allowed: true };
  }

  recordEntrySoundPlay(userId: string, channelId: string, soundId: string, durationSec: number): void {
    const now = Date.now();
    // 10 second per-user, per-channel anti-spam cooldown on rapid leave/rejoin
    this.entrySoundCooldowns.set(`${userId}:${channelId}`, now + 10_000);

    const active = (this.channelActiveSounds.get(channelId) ?? []).filter((s) => s.expiresAt > now);
    active.push({ soundId, expiresAt: now + Math.min(Math.max(durationSec, 0.5), 15.0) * 1000 });
    this.channelActiveSounds.set(channelId, active);
  }

  setChannelSoundboardEnabled(channelId: string, enabled: boolean): void {
    if (enabled) {
      this.channelSoundboardDisabled.delete(channelId);
    } else {
      this.channelSoundboardDisabled.add(channelId);
    }
  }

  isChannelSoundboardEnabled(channelId: string): boolean {
    return !this.channelSoundboardDisabled.has(channelId);
  }

  clearChannel(channelId: string): void {
    this.channelActiveSounds.delete(channelId);
    this.channelSoundboardDisabled.delete(channelId);
  }

  clear(): void {
    this.userCooldowns.clear();
    this.entrySoundCooldowns.clear();
    this.channelActiveSounds.clear();
    this.channelSoundboardDisabled.clear();
  }
}
