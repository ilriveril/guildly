import type { VoiceParticipantState } from '@guildly/shared';

/**
 * Manages live WebRTC voice, video, and screen-sharing room state across the guild.
 */
export class VoiceRoomManager {
  private states = new Map<string, VoiceParticipantState>();

  join(
    userId: string,
    channelId: string,
    opts?: { muted?: boolean; deafened?: boolean },
  ): VoiceParticipantState[] {
    const existing = this.states.get(userId);
    const next: VoiceParticipantState = {
      userId,
      channelId,
      muted: opts?.muted ?? existing?.muted ?? false,
      deafened: opts?.deafened ?? existing?.deafened ?? false,
      speaking: false,
      videoEnabled: false,
      screenSharing: false,
      serverMuted: existing?.channelId === channelId ? (existing?.serverMuted ?? false) : false,
      joinedAt:
        existing && existing.channelId === channelId
          ? existing.joinedAt
          : new Date().toISOString(),
    };
    this.states.set(userId, next);
    return this.getAllStates();
  }

  leave(userId: string): { removed: boolean; states: VoiceParticipantState[] } {
    const removed = this.states.delete(userId);
    return { removed, states: this.getAllStates() };
  }

  updateState(
    userId: string,
    patch: Partial<
      Pick<
        VoiceParticipantState,
        'muted' | 'deafened' | 'speaking' | 'videoEnabled' | 'screenSharing'
      >
    >,
  ): VoiceParticipantState[] | null {
    const current = this.states.get(userId);
    if (!current) return null;
    const updated: VoiceParticipantState = {
      ...current,
      ...patch,
    };
    if (current.serverMuted) {
      updated.muted = true;
      updated.speaking = false;
    } else if (updated.deafened) {
      updated.muted = true;
      updated.speaking = false;
    } else if (updated.muted) {
      updated.speaking = false;
    }
    this.states.set(userId, updated);
    return this.getAllStates();
  }

  serverMute(userId: string, muted: boolean): VoiceParticipantState[] | null {
    const current = this.states.get(userId);
    if (!current) return null;
    const updated: VoiceParticipantState = {
      ...current,
      serverMuted: muted,
      muted: muted ? true : current.muted,
      speaking: muted ? false : current.speaking,
    };
    this.states.set(userId, updated);
    return this.getAllStates();
  }

  move(
    userId: string,
    targetChannelId: string,
    opts?: { forceMuted?: boolean },
  ): VoiceParticipantState[] | null {
    const current = this.states.get(userId);
    if (!current) return null;
    const deafened = current.deafened;
    const muted = Boolean(opts?.forceMuted) || deafened || current.muted;
    const updated: VoiceParticipantState = {
      ...current,
      channelId: targetChannelId,
      muted,
      deafened,
      speaking: false,
      videoEnabled: false,
      screenSharing: false,
      serverMuted: false,
      joinedAt: new Date().toISOString(),
    };
    this.states.set(userId, updated);
    return this.getAllStates();
  }

  getUserState(userId: string): VoiceParticipantState | undefined {
    return this.states.get(userId);
  }

  getAllStates(): VoiceParticipantState[] {
    return Array.from(this.states.values());
  }

  /** Counts total active video + screen share feeds in a voice channel. */
  countActiveStreamsInChannel(channelId: string): number {
    let count = 0;
    for (const st of this.states.values()) {
      if (st.channelId !== channelId) continue;
      if (st.videoEnabled) count += 1;
      if (st.screenSharing) count += 1;
    }
    return count;
  }

  removeChannel(channelId: string): VoiceParticipantState[] {
    for (const [uid, st] of this.states.entries()) {
      if (st.channelId === channelId) {
        this.states.delete(uid);
      }
    }
    return this.getAllStates();
  }

  clear(): void {
    this.states.clear();
  }
}
