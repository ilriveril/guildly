import type {
  VoiceMusicStateDTO,
  VoiceMusicTrackDTO,
} from '@guildly/shared';

interface ChannelSession {
  channelId: string;
  currentTrack: VoiceMusicTrackDTO | null;
  status: 'playing' | 'paused' | 'stopped';
  positionSec: number;
  updatedAt: number;
  queue: VoiceMusicTrackDTO[];
  history: VoiceMusicTrackDTO[];
  startedBy?: { id: string; name: string };
  activePlaylistTitle?: string;
}

export const EMPTY_CHANNEL_CLEAR_DELAY_MS = 60_000;

export class VoiceMusicManager {
  private sessions = new Map<string, ChannelSession>();
  private emptyTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly emptyClearDelayMs: number = EMPTY_CHANNEL_CLEAR_DELAY_MS) {}

  hasActiveContent(channelId: string): boolean {
    const session = this.sessions.get(channelId);
    return Boolean(
      session &&
        (session.currentTrack !== null ||
          session.queue.length > 0 ||
          session.status !== 'stopped'),
    );
  }

  cancelEmptyChannelTimer(channelId: string): void {
    const timer = this.emptyTimers.get(channelId);
    if (timer) {
      clearTimeout(timer);
      this.emptyTimers.delete(channelId);
    }
  }

  cancelAllEmptyChannelTimers(): void {
    for (const timer of this.emptyTimers.values()) {
      clearTimeout(timer);
    }
    this.emptyTimers.clear();
  }

  clearEmptyChannel(channelId: string): VoiceMusicStateDTO | null {
    this.cancelEmptyChannelTimer(channelId);
    const session = this.sessions.get(channelId);
    if (!session || !this.hasActiveContent(channelId)) {
      return null;
    }

    session.status = 'stopped';
    session.positionSec = 0;
    session.updatedAt = Date.now();
    session.currentTrack = null;
    session.queue = [];
    session.history = [];
    session.activePlaylistTitle = undefined;
    session.startedBy = undefined;

    return this.toDTO(session);
  }

  scheduleEmptyChannelClear(
    channelId: string,
    onCleared: (state: VoiceMusicStateDTO) => void | Promise<void>,
    shouldClear?: () => boolean,
  ): boolean {
    this.cancelEmptyChannelTimer(channelId);
    if (!this.hasActiveContent(channelId)) {
      return false;
    }

    const timer = setTimeout(() => {
      this.emptyTimers.delete(channelId);
      if (shouldClear && !shouldClear()) {
        return;
      }
      const cleared = this.clearEmptyChannel(channelId);
      if (cleared) {
        void Promise.resolve(onCleared(cleared)).catch(() => undefined);
      }
    }, this.emptyClearDelayMs);

    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    this.emptyTimers.set(channelId, timer);
    return true;
  }

  private getOrCreateSession(channelId: string): ChannelSession {
    let session = this.sessions.get(channelId);
    if (!session) {
      session = {
        channelId,
        currentTrack: null,
        status: 'stopped',
        positionSec: 0,
        updatedAt: Date.now(),
        queue: [],
        history: [],
      };
      this.sessions.set(channelId, session);
    }
    return session;
  }

  private computeCurrentPosition(session: ChannelSession): number {
    if (session.status !== 'playing' || !session.currentTrack) {
      return session.positionSec;
    }
    const elapsed = (Date.now() - session.updatedAt) / 1000;
    return Math.max(0, session.positionSec + elapsed);
  }

  private toDTO(session: ChannelSession): VoiceMusicStateDTO {
    return {
      channelId: session.channelId,
      currentTrack: session.currentTrack,
      status: session.status,
      positionSec: this.computeCurrentPosition(session),
      updatedAt: Date.now(),
      queue: [...session.queue],
      startedBy: session.startedBy,
      activePlaylistTitle: session.activePlaylistTitle,
    };
  }

  getState(channelId: string): VoiceMusicStateDTO {
    const session = this.getOrCreateSession(channelId);
    return this.toDTO(session);
  }

  getAllStates(): VoiceMusicStateDTO[] {
    return Array.from(this.sessions.values()).map((s) => this.toDTO(s));
  }

  getAllStatesRecord(): Record<string, VoiceMusicStateDTO> {
    const rec: Record<string, VoiceMusicStateDTO> = {};
    for (const [cid, session] of this.sessions.entries()) {
      if (session.currentTrack || session.queue.length > 0) {
        rec[cid] = this.toDTO(session);
      }
    }
    return rec;
  }

  play(
    channelId: string,
    track: VoiceMusicTrackDTO,
    startedBy?: { id: string; name: string },
  ): VoiceMusicStateDTO {
    this.cancelEmptyChannelTimer(channelId);
    const session = this.getOrCreateSession(channelId);

    // If a track was already playing, push it to history
    if (session.currentTrack && session.currentTrack.id !== track.id) {
      session.history.push(session.currentTrack);
      if (session.history.length > 30) session.history.shift();
    }

    session.currentTrack = track;
    session.status = 'playing';
    session.positionSec = 0;
    session.updatedAt = Date.now();
    session.activePlaylistTitle = undefined;
    if (startedBy) session.startedBy = startedBy;

    return this.toDTO(session);
  }

  pause(channelId: string): VoiceMusicStateDTO {
    const session = this.getOrCreateSession(channelId);
    if (session.status === 'playing') {
      session.positionSec = this.computeCurrentPosition(session);
      session.status = 'paused';
      session.updatedAt = Date.now();
    }
    return this.toDTO(session);
  }

  resume(channelId: string): VoiceMusicStateDTO {
    this.cancelEmptyChannelTimer(channelId);
    const session = this.getOrCreateSession(channelId);
    if (session.status === 'paused' && session.currentTrack) {
      session.status = 'playing';
      session.updatedAt = Date.now();
    }
    return this.toDTO(session);
  }

  stop(channelId: string): VoiceMusicStateDTO {
    this.cancelEmptyChannelTimer(channelId);
    const session = this.getOrCreateSession(channelId);
    session.status = 'stopped';
    session.positionSec = 0;
    session.updatedAt = Date.now();
    session.currentTrack = null;
    session.queue = [];
    session.activePlaylistTitle = undefined;
    return this.toDTO(session);
  }

  skip(channelId: string): VoiceMusicStateDTO {
    const session = this.getOrCreateSession(channelId);
    const prevTrack = session.currentTrack;

    if (prevTrack) {
      session.history.push(prevTrack);
      if (session.history.length > 30) session.history.shift();
    }

    if (session.queue.length > 0) {
      const next = session.queue.shift()!;
      session.currentTrack = next;
      session.status = 'playing';
      session.positionSec = 0;
      session.updatedAt = Date.now();
    } else {
      session.currentTrack = null;
      session.status = 'stopped';
      session.positionSec = 0;
      session.updatedAt = Date.now();
    }

    return this.toDTO(session);
  }

  previous(channelId: string): VoiceMusicStateDTO {
    const session = this.getOrCreateSession(channelId);
    if (session.history.length > 0) {
      const prev = session.history.pop()!;
      if (session.currentTrack) {
        session.queue.unshift(session.currentTrack);
      }
      session.currentTrack = prev;
      session.status = 'playing';
      session.positionSec = 0;
      session.updatedAt = Date.now();
    } else if (session.currentTrack) {
      // Replay current track from start
      session.positionSec = 0;
      session.updatedAt = Date.now();
    }
    return this.toDTO(session);
  }

  seek(channelId: string, positionSec: number, trackId?: string): VoiceMusicStateDTO {
    const session = this.getOrCreateSession(channelId);
    if (session.currentTrack) {
      if (trackId && session.currentTrack.id !== trackId) {
        return this.toDTO(session);
      }
      const cleanPos = typeof positionSec === 'number' && !isNaN(positionSec) ? Math.max(0, positionSec) : 0;
      const maxSec =
        session.currentTrack.durationSec > 0
          ? Math.max(0, session.currentTrack.durationSec - 1)
          : cleanPos;
      session.positionSec = Math.max(0, Math.min(cleanPos, maxSec));
      session.updatedAt = Date.now();
    }
    return this.toDTO(session);
  }

  addToQueue(channelId: string, track: VoiceMusicTrackDTO): VoiceMusicStateDTO {
    this.cancelEmptyChannelTimer(channelId);
    const session = this.getOrCreateSession(channelId);
    // If stopped or no track playing, immediately play it!
    if (session.status === 'stopped' || !session.currentTrack) {
      return this.play(channelId, track);
    }
    session.queue.push(track);
    return this.toDTO(session);
  }

  addTracksToQueue(channelId: string, tracks: VoiceMusicTrackDTO[]): VoiceMusicStateDTO {
    this.cancelEmptyChannelTimer(channelId);
    const session = this.getOrCreateSession(channelId);
    if (!tracks || tracks.length === 0) return this.toDTO(session);

    if (session.status === 'stopped' || !session.currentTrack) {
      const [first, ...rest] = tracks;
      if (first) {
        this.play(channelId, first);
        session.queue.push(...rest);
        return this.toDTO(session);
      }
    }

    session.queue.push(...tracks);
    return this.toDTO(session);
  }

  playPlaylist(
    channelId: string,
    tracks: VoiceMusicTrackDTO[],
    startedBy?: { id: string; name: string },
    startTrackId?: string,
    playlistTitle?: string,
  ): VoiceMusicStateDTO {
    this.cancelEmptyChannelTimer(channelId);
    const session = this.getOrCreateSession(channelId);
    if (!tracks || tracks.length === 0) return this.toDTO(session);

    let startIdx = 0;
    if (startTrackId) {
      const found = tracks.findIndex((t) => t.id === startTrackId);
      if (found !== -1) startIdx = found;
    }

    const firstTrack = tracks[startIdx]!;
    const remaining = [
      ...tracks.slice(startIdx + 1),
      ...tracks.slice(0, startIdx),
    ];

    if (session.currentTrack && session.currentTrack.id !== firstTrack.id) {
      session.history.push(session.currentTrack);
      if (session.history.length > 30) session.history.shift();
    }

    session.currentTrack = firstTrack;
    session.status = 'playing';
    session.positionSec = 0;
    session.updatedAt = Date.now();
    session.activePlaylistTitle = playlistTitle;
    if (startedBy) session.startedBy = startedBy;
    session.queue = [...remaining];

    return this.toDTO(session);
  }

  shuffleQueue(channelId: string): VoiceMusicStateDTO {
    const session = this.getOrCreateSession(channelId);
    if (session.queue.length > 1) {
      for (let i = session.queue.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const temp = session.queue[i]!;
        session.queue[i] = session.queue[j]!;
        session.queue[j] = temp;
      }
    }
    return this.toDTO(session);
  }

  removeFromQueue(channelId: string, trackId: string): VoiceMusicStateDTO {
    const session = this.getOrCreateSession(channelId);
    const idx = session.queue.findIndex((t) => t.id === trackId);
    if (idx !== -1) {
      session.queue.splice(idx, 1);
    }
    return this.toDTO(session);
  }

  playFromQueue(
    channelId: string,
    trackId?: string,
    index?: number,
    startedBy?: { id: string; name: string },
  ): VoiceMusicStateDTO {
    this.cancelEmptyChannelTimer(channelId);
    const session = this.getOrCreateSession(channelId);

    let idx = -1;
    if (
      typeof index === 'number' &&
      Number.isInteger(index) &&
      index >= 0 &&
      index < session.queue.length &&
      (!trackId || session.queue[index]!.id === trackId)
    ) {
      idx = index;
    } else if (trackId) {
      idx = session.queue.findIndex((t) => t.id === trackId);
    }

    if (idx === -1) {
      return this.toDTO(session);
    }

    const [selected] = session.queue.splice(idx, 1);
    if (!selected) {
      return this.toDTO(session);
    }

    session.currentTrack = selected;
    session.status = 'playing';
    session.positionSec = 0;
    session.updatedAt = Date.now();
    if (startedBy) session.startedBy = startedBy;

    return this.toDTO(session);
  }

  reorderQueue(channelId: string, fromIndex: number, toIndex: number): VoiceMusicStateDTO {
    const session = this.getOrCreateSession(channelId);
    if (
      !Number.isInteger(fromIndex) ||
      !Number.isInteger(toIndex) ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= session.queue.length ||
      toIndex >= session.queue.length ||
      fromIndex === toIndex
    ) {
      return this.toDTO(session);
    }

    const [moved] = session.queue.splice(fromIndex, 1);
    if (moved) {
      session.queue.splice(toIndex, 0, moved);
    }
    return this.toDTO(session);
  }

  clearQueue(channelId: string): VoiceMusicStateDTO {
    const session = this.getOrCreateSession(channelId);
    session.queue = [];
    return this.toDTO(session);
  }

  syncDuration(channelId: string, trackId: string, durationSec: number): VoiceMusicStateDTO {
    const session = this.getOrCreateSession(channelId);
    if (durationSec > 0) {
      if (session.currentTrack && session.currentTrack.id === trackId) {
        session.currentTrack.durationSec = durationSec;
      }
      for (const t of session.queue) {
        if (t.id === trackId) {
          t.durationSec = durationSec;
        }
      }
    }
    return this.toDTO(session);
  }

  handleTrackEnd(channelId: string, trackId?: string): VoiceMusicStateDTO {
    const session = this.getOrCreateSession(channelId);

    // If trackId is provided, verify it matches current playing track to prevent stale/duplicate requests
    if (trackId && session.currentTrack && session.currentTrack.id !== trackId) {
      return this.toDTO(session);
    }

    const ended = session.currentTrack;
    if (ended) {
      session.history.push(ended);
      if (session.history.length > 30) session.history.shift();
    }

    if (session.queue.length > 0) {
      session.currentTrack = session.queue.shift()!;
      session.positionSec = 0;
      session.updatedAt = Date.now();
      session.status = 'playing';
    } else {
      session.currentTrack = null;
      session.status = 'stopped';
      session.positionSec = 0;
      session.updatedAt = Date.now();
    }

    return this.toDTO(session);
  }

  handleEmptyChannel(channelId: string): VoiceMusicStateDTO | null {
    const session = this.sessions.get(channelId);
    if (!session || session.status === 'stopped') return null;

    // Pause playback when room is empty to avoid wasting resources
    session.positionSec = this.computeCurrentPosition(session);
    session.status = 'paused';
    session.updatedAt = Date.now();
    return this.toDTO(session);
  }

  clear(): void {
    this.cancelAllEmptyChannelTimers();
    this.sessions.clear();
  }
}
