'use client';

import { create } from 'zustand';
import {
  isBuiltinPresetSelection,
  parseCustomSoundId,
  type BuiltinSoundPresetId,
  type NotificationSoundPreferences,
  type SoundEffectType,
  type SoundSelection,
  type UploadNotificationSoundInput,
  type UserNotificationSoundDTO,
} from '@guildly/shared';
import { api } from './api';
import { audioAutoplayManager } from './audio-autoplay-manager';
import { applySinkIdSafe, MultiSinkAudioBus } from './audio-output-router';
import { getEffectiveOutputSinkIds } from '@/stores/audio-devices-store';

export type { SoundEffectType };

interface SoundSettingsState {
  enabled: boolean;
  volume: number; // 0.0 - 1.0
  voiceSounds: boolean;
  mentionSounds: boolean;
  customSounds: UserNotificationSoundDTO[];
  preferences: NotificationSoundPreferences;
  soundsLoaded: boolean;
  setEnabled: (enabled: boolean) => void;
  setVolume: (volume: number) => void;
  setVoiceSounds: (voiceSounds: boolean) => void;
  setMentionSounds: (mentionSounds: boolean) => void;
  hydrateServerSounds: (
    sounds: UserNotificationSoundDTO[],
    preferences: NotificationSoundPreferences,
  ) => void;
  clearUserSounds: () => void;
  fetchServerSounds: () => Promise<void>;
  setEventSound: (event: SoundEffectType, selection: SoundSelection) => Promise<void>;
  resetAllEventSounds: () => Promise<void>;
  uploadCustomSound: (input: UploadNotificationSoundInput) => Promise<UserNotificationSoundDTO>;
  renameCustomSound: (soundId: string, name: string) => Promise<UserNotificationSoundDTO>;
  deleteCustomSound: (soundId: string) => Promise<void>;
}

const STORAGE_KEY_ENABLED = 'guildly:sound:enabled';
const STORAGE_KEY_VOL = 'guildly:sound:volume';
const STORAGE_KEY_VOICE = 'guildly:sound:voice';
const STORAGE_KEY_MENTION = 'guildly:sound:mention';

const VOICE_SOUND_TYPES = new Set<SoundEffectType>([
  'join',
  'leave',
  'mute',
  'unmute',
  'deafen',
  'undeafen',
]);

const NOTIFICATION_SOUND_TYPES = new Set<SoundEffectType>([
  'mention',
  'dm',
  'incomingMessage',
  'message',
]);

function readStoredBool(key: string, fallback: boolean): boolean {
  if (typeof window === 'undefined') return fallback;
  try {
    const val = localStorage.getItem(key);
    return val !== null ? val === 'true' : fallback;
  } catch {
    return fallback;
  }
}

function readStoredNum(key: string, fallback: number): number {
  if (typeof window === 'undefined') return fallback;
  try {
    const val = localStorage.getItem(key);
    if (val !== null) {
      const parsed = parseFloat(val);
      return Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : fallback;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export const useSoundSettingsStore = create<SoundSettingsState>()((set, get) => ({
  enabled: readStoredBool(STORAGE_KEY_ENABLED, true),
  volume: readStoredNum(STORAGE_KEY_VOL, 0.6),
  voiceSounds: readStoredBool(STORAGE_KEY_VOICE, true),
  mentionSounds: readStoredBool(STORAGE_KEY_MENTION, true),
  customSounds: [],
  preferences: {},
  soundsLoaded: false,

  setEnabled: (enabled) => {
    try {
      localStorage.setItem(STORAGE_KEY_ENABLED, String(enabled));
    } catch {}
    set({ enabled });
  },

  setVolume: (volume) => {
    const clamped = Math.max(0, Math.min(1, volume));
    try {
      localStorage.setItem(STORAGE_KEY_VOL, String(clamped));
    } catch {}
    set({ volume: clamped });
  },

  setVoiceSounds: (voiceSounds) => {
    try {
      localStorage.setItem(STORAGE_KEY_VOICE, String(voiceSounds));
    } catch {}
    set({ voiceSounds });
  },

  setMentionSounds: (mentionSounds) => {
    try {
      localStorage.setItem(STORAGE_KEY_MENTION, String(mentionSounds));
    } catch {}
    set({ mentionSounds });
  },

  hydrateServerSounds: (sounds, preferences) => {
    const prevSounds = get().customSounds;
    const nextUrls = new Set(sounds.map((s) => s.url));
    for (const prev of prevSounds) {
      if (!nextUrls.has(prev.url)) {
        soundFx.evictAudioCache(prev.url);
      }
    }
    set({
      customSounds: sounds,
      preferences,
      soundsLoaded: true,
    });
    soundFx.prewarmAssignedSounds();
  },

  clearUserSounds: () => {
    soundFx.stopPreview();
    soundFx.clearAudioCache();
    set({
      customSounds: [],
      preferences: {},
      soundsLoaded: false,
    });
  },

  fetchServerSounds: async () => {
    const res = await api.get<{
      sounds: UserNotificationSoundDTO[];
      preferences: NotificationSoundPreferences;
    }>('/api/notifications/sounds');
    get().hydrateServerSounds(res.sounds ?? [], res.preferences ?? {});
  },

  setEventSound: async (event, selection) => {
    const prevPrefs = get().preferences;
    const nextOptimistic: NotificationSoundPreferences = { ...prevPrefs };
    if (selection === 'default') {
      delete nextOptimistic[event];
    } else {
      nextOptimistic[event] = selection;
    }
    set({ preferences: nextOptimistic });

    try {
      const res = await api.put<{ preferences: NotificationSoundPreferences }>(
        '/api/notifications/sounds/preferences',
        { preferences: { [event]: selection } },
      );
      set({ preferences: res.preferences ?? nextOptimistic });
      soundFx.prewarmAssignedSounds();
    } catch (err) {
      set({ preferences: prevPrefs });
      throw err;
    }
  },

  resetAllEventSounds: async () => {
    const prevPrefs = get().preferences;
    set({ preferences: {} });
    try {
      const res = await api.put<{ preferences: NotificationSoundPreferences }>(
        '/api/notifications/sounds/preferences',
        { resetAll: true },
      );
      set({ preferences: res.preferences ?? {} });
    } catch (err) {
      set({ preferences: prevPrefs });
      throw err;
    }
  },

  uploadCustomSound: async (input) => {
    const res = await api.post<{
      sound: UserNotificationSoundDTO;
      sounds: UserNotificationSoundDTO[];
      preferences: NotificationSoundPreferences;
    }>('/api/notifications/sounds', input);
    get().hydrateServerSounds(res.sounds, res.preferences);
    return res.sound;
  },

  renameCustomSound: async (soundId, name) => {
    const res = await api.patch<{
      sound: UserNotificationSoundDTO;
      sounds: UserNotificationSoundDTO[];
      preferences: NotificationSoundPreferences;
    }>(`/api/notifications/sounds/${soundId}`, { name });
    get().hydrateServerSounds(res.sounds, res.preferences);
    return res.sound;
  },

  deleteCustomSound: async (soundId) => {
    const existing = get().customSounds.find((s) => s.id === soundId);
    const res = await api.del<{
      ok: boolean;
      soundId: string;
      sounds: UserNotificationSoundDTO[];
      preferences: NotificationSoundPreferences;
    }>(`/api/notifications/sounds/${soundId}`);
    if (existing) {
      soundFx.evictAudioCache(existing.url);
    }
    get().hydrateServerSounds(res.sounds, res.preferences);
  },
}));

type AudioLoadResult =
  | { status: 'ok'; buffer: AudioBuffer }
  | { status: 'decode-error' }
  | { status: 'fetch-error' };

interface ActiveHandle {
  stop: () => void;
}

/**
 * Web Audio API Sound Engine supporting procedural defaults, curated built-in
 * presets, silent overrides, and cached user-uploaded audio clips.
 */
class SoundFxEngine {
  private audioCtx: AudioContext | null = null;
  private audioBus: MultiSinkAudioBus | null = null;
  private userGestureUnlocked = false;
  private customAudioCache = new Map<string, AudioBuffer>();
  private inFlightLoads = new Map<string, Promise<AudioLoadResult>>();
  private previewHandle: ActiveHandle | null = null;
  private previewSeq = 0;

  constructor() {
    if (typeof window !== 'undefined') {
      const unlock = () => {
        if (!this.userGestureUnlocked) {
          this.userGestureUnlocked = true;
          this.getAudioContext();
          this.prewarmAssignedSounds();
        }
      };
      window.addEventListener('pointerdown', unlock, { once: true, passive: true });
      window.addEventListener('keydown', unlock, { once: true, passive: true });
    }
  }

  private getAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      this.audioBus?.dispose();
      this.audioBus = null;
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.audioCtx = new AudioCtx();
        this.audioBus = new MultiSinkAudioBus(this.audioCtx);
        audioAutoplayManager.registerAudioContext(this.audioCtx);
      }
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().catch(() => undefined);
    }
    return this.audioCtx;
  }

  resumeAudioContext(): void {
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().catch(() => undefined);
    }
  }

  evictAudioCache(url: string): void {
    this.customAudioCache.delete(url);
    this.inFlightLoads.delete(url);
  }

  clearAudioCache(): void {
    this.customAudioCache.clear();
    this.inFlightLoads.clear();
  }

  /** Pre-loads assigned custom sound clips into memory after user gesture unlock. */
  prewarmAssignedSounds(): void {
    if (!this.userGestureUnlocked) return;
    const ctx = this.getAudioContext();
    if (!ctx) return;

    const { preferences, customSounds } = useSoundSettingsStore.getState();
    const soundById = new Map(customSounds.map((s) => [s.id, s]));
    const urls = new Set<string>();

    for (const selection of Object.values(preferences)) {
      if (!selection) continue;
      const customId = parseCustomSoundId(selection);
      if (!customId) continue;
      const found = soundById.get(customId);
      if (found && !this.customAudioCache.has(found.url)) {
        urls.add(found.url);
      }
    }

    for (const url of urls) {
      void this.loadAudioBuffer(ctx, url);
    }
  }

  play(type: SoundEffectType, force = false): void {
    const state = useSoundSettingsStore.getState();
    if (!force) {
      if (!state.enabled) return;
      if (VOICE_SOUND_TYPES.has(type) && !state.voiceSounds) return;
      if (NOTIFICATION_SOUND_TYPES.has(type) && !state.mentionSounds) return;
    }

    const selection: SoundSelection = state.preferences[type] ?? 'default';
    if (selection === 'none') return;

    this.playResolvedSelection(selection, type, state.volume, false);
  }

  previewSelection(
    selection: SoundSelection,
    fallbackEvent: SoundEffectType = 'mention',
    onEnded?: () => void,
  ): void {
    this.stopPreview();
    if (selection === 'none') {
      onEnded?.();
      return;
    }
    const volume = useSoundSettingsStore.getState().volume;
    this.playResolvedSelection(selection, fallbackEvent, volume, true, onEnded);
  }

  stopPreview(): void {
    this.previewSeq += 1;
    if (this.previewHandle) {
      const handle = this.previewHandle;
      this.previewHandle = null;
      handle.stop();
    }
  }

  private playResolvedSelection(
    selection: SoundSelection,
    fallbackEvent: SoundEffectType,
    volume: number,
    isPreview: boolean,
    onEnded?: () => void,
  ): void {
    if (selection === 'none') {
      onEnded?.();
      return;
    }

    const customId = parseCustomSoundId(selection);
    if (customId) {
      const customSound = useSoundSettingsStore
        .getState()
        .customSounds.find((s) => s.id === customId);
      if (customSound) {
        void this.playCustomUrl(customSound.url, volume, fallbackEvent, isPreview, onEnded);
        return;
      }
      // Missing custom clip falls back to the event's procedural default.
    }

    const ctx = this.getAudioContext();
    if (!ctx) {
      onEnded?.();
      return;
    }

    this.playSynthSelection(ctx, selection, fallbackEvent, volume, isPreview, onEnded);
  }

  playOutputTestTone(): void {
    const ctx = this.getAudioContext();
    if (!ctx) return;
    const volume = Math.max(0.35, useSoundSettingsStore.getState().volume);
    const bus = this.audioBus;
    void (async () => {
      await bus?.whenReady();
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => undefined);
      }
      this.playSynthSelection(ctx, 'preset:crystal-bell', 'mention', volume, false);
    })();
  }

  private playSynthSelection(
    ctx: AudioContext,
    selection: SoundSelection,
    fallbackEvent: SoundEffectType,
    volume: number,
    isPreview: boolean,
    onEnded?: () => void,
  ): void {
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(Math.max(0, Math.min(1, volume)), ctx.currentTime);
    masterGain.connect(this.audioBus?.input ?? ctx.destination);

    const now = ctx.currentTime;
    let durationMs = 450;

    if (isBuiltinPresetSelection(selection)) {
      durationMs = this.playPreset(
        selection.slice('preset:'.length) as BuiltinSoundPresetId,
        ctx,
        masterGain,
        now,
      );
    } else {
      durationMs = this.playDefaultSynth(fallbackEvent, ctx, masterGain, now);
    }

    if (!isPreview && !onEnded) return;

    let finished = false;
    const finishOnce = () => {
      if (!finished) {
        finished = true;
        onEnded?.();
      }
    };

    const timer = window.setTimeout(() => {
      if (isPreview && this.previewHandle === handle) {
        this.previewHandle = null;
      }
      finishOnce();
    }, durationMs);

    const handle: ActiveHandle = {
      stop: () => {
        window.clearTimeout(timer);
        try {
          masterGain.disconnect();
        } catch {}
        finishOnce();
      },
    };

    if (isPreview) {
      this.previewHandle = handle;
    }
  }

  private async loadAudioBuffer(ctx: AudioContext, url: string): Promise<AudioLoadResult> {
    const cached = this.customAudioCache.get(url);
    if (cached) {
      return { status: 'ok', buffer: cached };
    }

    const inFlight = this.inFlightLoads.get(url);
    if (inFlight) {
      return inFlight;
    }

    const loadPromise = (async (): Promise<AudioLoadResult> => {
      try {
        const resp = await fetch(url, { credentials: 'same-origin' });
        if (!resp.ok) {
          return { status: 'fetch-error' };
        }
        const raw = await resp.arrayBuffer();
        try {
          const decoded = await ctx.decodeAudioData(raw.slice(0));
          this.customAudioCache.set(url, decoded);
          return { status: 'ok', buffer: decoded };
        } catch {
          return { status: 'decode-error' };
        }
      } catch {
        return { status: 'fetch-error' };
      } finally {
        this.inFlightLoads.delete(url);
      }
    })();

    this.inFlightLoads.set(url, loadPromise);
    return loadPromise;
  }

  private async playCustomUrl(
    url: string,
    volume: number,
    fallbackEvent: SoundEffectType,
    isPreview: boolean,
    onEnded?: () => void,
  ): Promise<void> {
    const seqAtStart = this.previewSeq;
    const ctx = this.getAudioContext();
    if (!ctx) {
      this.playHtmlAudioFallback(url, volume, fallbackEvent, isPreview, onEnded);
      return;
    }

    const result = await this.loadAudioBuffer(ctx, url);
    if (isPreview && seqAtStart !== this.previewSeq) {
      onEnded?.();
      return;
    }

    if (result.status === 'decode-error') {
      this.playHtmlAudioFallback(url, volume, fallbackEvent, isPreview, onEnded);
      return;
    }

    if (result.status === 'fetch-error') {
      this.playSynthSelection(ctx, 'default', fallbackEvent, volume, isPreview, onEnded);
      return;
    }

    try {
      const source = ctx.createBufferSource();
      source.buffer = result.buffer;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(Math.max(0, Math.min(1, volume)), ctx.currentTime);
      source.connect(gain);
      gain.connect(this.audioBus?.input ?? ctx.destination);

      let endedCalled = false;
      const callEndedOnce = () => {
        if (!endedCalled) {
          endedCalled = true;
          onEnded?.();
        }
      };

      const handle: ActiveHandle = {
        stop: () => {
          try {
            source.stop();
          } catch {}
          try {
            gain.disconnect();
          } catch {}
          callEndedOnce();
        },
      };

      if (isPreview) {
        this.previewHandle = handle;
      }

      source.onended = () => {
        if (isPreview && this.previewHandle === handle) {
          this.previewHandle = null;
        }
        callEndedOnce();
      };

      source.start(0);
    } catch {
      this.playHtmlAudioFallback(url, volume, fallbackEvent, isPreview, onEnded);
    }
  }

  private playHtmlAudioFallback(
    url: string,
    volume: number,
    fallbackEvent: SoundEffectType,
    isPreview: boolean,
    onEnded?: () => void,
  ): void {
    try {
      const audio = new Audio(url);
      audio.volume = Math.max(0, Math.min(1, volume));
      void applySinkIdSafe(audio, getEffectiveOutputSinkIds()[0] ?? '');

      let endedCalled = false;
      const callEndedOnce = () => {
        if (!endedCalled) {
          endedCalled = true;
          onEnded?.();
        }
      };

      const handle: ActiveHandle = {
        stop: () => {
          audio.pause();
          audio.currentTime = 0;
          callEndedOnce();
        },
      };

      if (isPreview) {
        this.previewHandle = handle;
      }

      audio.onended = () => {
        if (isPreview && this.previewHandle === handle) {
          this.previewHandle = null;
        }
        callEndedOnce();
      };

      audio.onerror = () => {
        if (isPreview && this.previewHandle === handle) {
          this.previewHandle = null;
        }
        const ctx = this.getAudioContext();
        if (ctx) {
          this.playSynthSelection(ctx, 'default', fallbackEvent, volume, isPreview, callEndedOnce);
        } else {
          callEndedOnce();
        }
      };

      void audio.play().catch(() => {
        const ctx = this.getAudioContext();
        if (ctx) {
          this.playSynthSelection(ctx, 'default', fallbackEvent, volume, isPreview, callEndedOnce);
        } else {
          callEndedOnce();
        }
      });
    } catch {
      const ctx = this.getAudioContext();
      if (ctx) {
        this.playSynthSelection(ctx, 'default', fallbackEvent, volume, isPreview, onEnded);
      } else {
        onEnded?.();
      }
    }
  }

  private playDefaultSynth(
    type: SoundEffectType,
    ctx: AudioContext,
    dest: GainNode,
    now: number,
  ): number {
    switch (type) {
      case 'mention':
        return this.synthMention(ctx, dest, now);
      case 'dm':
        return this.synthDm(ctx, dest, now);
      case 'incomingMessage':
        return this.synthIncomingMessage(ctx, dest, now);
      case 'message':
        return this.synthMessage(ctx, dest, now);
      case 'join':
        return this.synthJoin(ctx, dest, now);
      case 'leave':
        return this.synthLeave(ctx, dest, now);
      case 'mute':
        return this.synthMute(ctx, dest, now);
      case 'unmute':
        return this.synthUnmute(ctx, dest, now);
      case 'deafen':
        return this.synthDeafen(ctx, dest, now);
      case 'undeafen':
        return this.synthUndeafen(ctx, dest, now);
    }
  }

  private playPreset(
    presetId: BuiltinSoundPresetId,
    ctx: AudioContext,
    dest: GainNode,
    now: number,
  ): number {
    switch (presetId) {
      case 'classic-chime':
        return this.synthMention(ctx, dest, now);
      case 'crystal-bell':
        return this.synthCrystalBell(ctx, dest, now);
      case 'soft-pop':
        return this.synthMessage(ctx, dest, now);
      case 'digital-ping':
        return this.synthDigitalPing(ctx, dest, now);
      case 'warm-marimba':
        return this.synthWarmMarimba(ctx, dest, now);
      case 'ascending-chord':
        return this.synthJoin(ctx, dest, now);
      case 'descending-chord':
        return this.synthLeave(ctx, dest, now);
      case 'retro-blip':
        return this.synthRetroBlip(ctx, dest, now);
      case 'gentle-drop':
        return this.synthGentleDrop(ctx, dest, now);
      case 'tactile-click':
        return this.synthTactileClick(ctx, dest, now);
    }
  }

  /** Dual-tone crisp chime for @ mentions: D5 -> A5 + harmonic sparkle. */
  private synthMention(ctx: AudioContext, dest: GainNode, now: number): number {
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(587.33, now);
    gain1.gain.setValueAtTime(0, now);
    gain1.gain.linearRampToValueAtTime(0.3, now + 0.015);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc1.connect(gain1);
    gain1.connect(dest);
    osc1.start(now);
    osc1.stop(now + 0.25);

    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(880.0, now + 0.08);
    gain2.gain.setValueAtTime(0, now + 0.08);
    gain2.gain.linearRampToValueAtTime(0.35, now + 0.095);
    gain2.gain.exponentialRampToValueAtTime(0.0008, now + 0.42);
    osc2.connect(gain2);
    gain2.connect(dest);
    osc2.start(now + 0.08);
    osc2.stop(now + 0.45);

    const osc3 = ctx.createOscillator();
    const gain3 = ctx.createGain();
    osc3.type = 'sine';
    osc3.frequency.setValueAtTime(1760.0, now + 0.09);
    gain3.gain.setValueAtTime(0, now + 0.09);
    gain3.gain.linearRampToValueAtTime(0.12, now + 0.1);
    gain3.gain.exponentialRampToValueAtTime(0.0005, now + 0.35);
    osc3.connect(gain3);
    gain3.connect(dest);
    osc3.start(now + 0.09);
    osc3.stop(now + 0.38);
    return 460;
  }

  /** Warm companion chime for Direct Messages: C5 -> G5 with soft overtone. */
  private synthDm(ctx: AudioContext, dest: GainNode, now: number): number {
    const notes = [
      { freq: 523.25, time: 0, dur: 0.2, vol: 0.28, type: 'sine' as OscillatorType },
      { freq: 783.99, time: 0.075, dur: 0.32, vol: 0.3, type: 'triangle' as OscillatorType },
      { freq: 1567.98, time: 0.085, dur: 0.24, vol: 0.09, type: 'sine' as OscillatorType },
    ];
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = n.type;
      osc.frequency.setValueAtTime(n.freq, now + n.time);
      gain.gain.setValueAtTime(0, now + n.time);
      gain.gain.linearRampToValueAtTime(n.vol, now + n.time + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + n.time + n.dur);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(now + n.time);
      osc.stop(now + n.time + n.dur + 0.02);
    }
    return 420;
  }

  /** Gentle ping for incoming messages in subscribed channels: E5 -> G5. */
  private synthIncomingMessage(ctx: AudioContext, dest: GainNode, now: number): number {
    const notes = [
      { freq: 659.25, time: 0, dur: 0.11, vol: 0.18 },
      { freq: 783.99, time: 0.055, dur: 0.16, vol: 0.2 },
    ];
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.freq, now + n.time);
      gain.gain.setValueAtTime(0, now + n.time);
      gain.gain.linearRampToValueAtTime(n.vol, now + n.time + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, now + n.time + n.dur);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(now + n.time);
      osc.stop(now + n.time + n.dur + 0.02);
    }
    return 240;
  }

  /** Ascending melodic chime for voice room join: G4 -> C5 -> E5. */
  private synthJoin(ctx: AudioContext, dest: GainNode, now: number): number {
    const notes = [
      { freq: 392.0, time: 0, dur: 0.18, vol: 0.25 },
      { freq: 523.25, time: 0.08, dur: 0.22, vol: 0.28 },
      { freq: 659.25, time: 0.16, dur: 0.38, vol: 0.32 },
    ];
    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.time);
      gain.gain.setValueAtTime(0, now + note.time);
      gain.gain.linearRampToValueAtTime(note.vol, now + note.time + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + note.time + note.dur);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(now + note.time);
      osc.stop(now + note.time + note.dur + 0.02);
    }
    return 560;
  }

  /** Descending mellow tone for voice room leave: E5 -> C5 -> G4. */
  private synthLeave(ctx: AudioContext, dest: GainNode, now: number): number {
    const notes = [
      { freq: 659.25, time: 0, dur: 0.18, vol: 0.28 },
      { freq: 523.25, time: 0.08, dur: 0.22, vol: 0.25 },
      { freq: 392.0, time: 0.16, dur: 0.35, vol: 0.22 },
    ];
    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.time);
      gain.gain.setValueAtTime(0, now + note.time);
      gain.gain.linearRampToValueAtTime(note.vol, now + note.time + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + note.time + note.dur);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(now + note.time);
      osc.stop(now + note.time + note.dur + 0.02);
    }
    return 530;
  }

  /** Quick downward soft blip on mute. */
  private synthMute(ctx: AudioContext, dest: GainNode, now: number): number {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(220, now + 0.07);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.25, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.09);
    return 110;
  }

  /** Quick upward bright blip on unmute. */
  private synthUnmute(ctx: AudioContext, dest: GainNode, now: number): number {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(320, now);
    osc.frequency.exponentialRampToValueAtTime(620, now + 0.07);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.28, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.09);
    return 110;
  }

  /** Double muted click for deafen. */
  private synthDeafen(ctx: AudioContext, dest: GainNode, now: number): number {
    const clicks = [
      { freq: 360, endFreq: 240, time: 0 },
      { freq: 240, endFreq: 180, time: 0.08 },
    ];
    for (const c of clicks) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(c.freq, now + c.time);
      osc.frequency.exponentialRampToValueAtTime(c.endFreq, now + c.time + 0.05);
      gain.gain.setValueAtTime(0, now + c.time);
      gain.gain.linearRampToValueAtTime(0.22, now + c.time + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.001, now + c.time + 0.06);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(now + c.time);
      osc.stop(now + c.time + 0.07);
    }
    return 170;
  }

  /** Double bright chime for undeafen. */
  private synthUndeafen(ctx: AudioContext, dest: GainNode, now: number): number {
    const clicks = [
      { freq: 280, endFreq: 400, time: 0 },
      { freq: 400, endFreq: 640, time: 0.08 },
    ];
    for (const c of clicks) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(c.freq, now + c.time);
      osc.frequency.exponentialRampToValueAtTime(c.endFreq, now + c.time + 0.05);
      gain.gain.setValueAtTime(0, now + c.time);
      gain.gain.linearRampToValueAtTime(0.25, now + c.time + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.001, now + c.time + 0.06);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(now + c.time);
      osc.stop(now + c.time + 0.07);
    }
    return 170;
  }

  /** Subtle soft pop on message send. */
  private synthMessage(ctx: AudioContext, dest: GainNode, now: number): number {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(600, now);
    osc.frequency.exponentialRampToValueAtTime(320, now + 0.045);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.12, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.06);
    return 80;
  }

  /** Preset: Crystal Bell — bright glassy shimmer chord. */
  private synthCrystalBell(ctx: AudioContext, dest: GainNode, now: number): number {
    const partials = [
      { freq: 987.77, time: 0, dur: 0.42, vol: 0.22 },
      { freq: 1479.98, time: 0.04, dur: 0.46, vol: 0.18 },
      { freq: 1975.53, time: 0.07, dur: 0.44, vol: 0.1 },
    ];
    for (const p of partials) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(p.freq, now + p.time);
      gain.gain.setValueAtTime(0, now + p.time);
      gain.gain.linearRampToValueAtTime(p.vol, now + p.time + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0005, now + p.time + p.dur);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(now + p.time);
      osc.stop(now + p.time + p.dur + 0.02);
    }
    return 540;
  }

  /** Preset: HUD Sonar Ping — crisp atmospheric sonar pulse + soft echo. */
  private synthDigitalPing(ctx: AudioContext, dest: GainNode, now: number): number {
    const taps = [
      { freq: 1046.5, time: 0, dur: 0.22, vol: 0.26 },
      { freq: 1318.51, time: 0.11, dur: 0.25, vol: 0.14 },
    ];
    for (const t of taps) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(t.freq, now + t.time);
      gain.gain.setValueAtTime(0, now + t.time);
      gain.gain.linearRampToValueAtTime(t.vol, now + t.time + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + t.time + t.dur);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(now + t.time);
      osc.stop(now + t.time + t.dur + 0.02);
    }
    return 390;
  }

  /** Preset: Warm Marimba — mellow wooden two-note tap. */
  private synthWarmMarimba(ctx: AudioContext, dest: GainNode, now: number): number {
    const hits = [
      { freq: 349.23, time: 0, dur: 0.16, vol: 0.3 },
      { freq: 440.0, time: 0.075, dur: 0.2, vol: 0.28 },
    ];
    for (const h of hits) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(h.freq, now + h.time);
      gain.gain.setValueAtTime(0, now + h.time);
      gain.gain.linearRampToValueAtTime(h.vol, now + h.time + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.001, now + h.time + h.dur);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(now + h.time);
      osc.stop(now + h.time + h.dur + 0.02);
    }
    return 300;
  }

  /** Preset: Retro Blip — playful arcade arpeggio blip. */
  private synthRetroBlip(ctx: AudioContext, dest: GainNode, now: number): number {
    const steps = [
      { freq: 523.25, time: 0, dur: 0.055 },
      { freq: 783.99, time: 0.055, dur: 0.055 },
      { freq: 1046.5, time: 0.11, dur: 0.09 },
    ];
    for (const s of steps) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(s.freq, now + s.time);
      gain.gain.setValueAtTime(0, now + s.time);
      gain.gain.linearRampToValueAtTime(0.09, now + s.time + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.001, now + s.time + s.dur);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(now + s.time);
      osc.stop(now + s.time + s.dur + 0.015);
    }
    return 230;
  }

  /** Preset: Water Droplet — soft liquid pitch-bend tone. */
  private synthGentleDrop(ctx: AudioContext, dest: GainNode, now: number): number {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(980, now + 0.11);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.26, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.16);
    return 180;
  }

  /** Preset: Crisp Switch — clean mechanical toggle click. */
  private synthTactileClick(ctx: AudioContext, dest: GainNode, now: number): number {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1150, now);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.035);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.06);
    return 80;
  }
}

export const soundFx = new SoundFxEngine();
