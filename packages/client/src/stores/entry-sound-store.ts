'use client';

import { create } from 'zustand';
import type {
  EntrySoundLimitsDTO,
  ServerPayloads,
  UploadEntrySoundInput,
  UserEntrySoundDTO,
} from '@guildly/shared';
import { api } from '@/lib/api';
import { soundboardAudio } from '@/lib/soundboard-audio';
import { useVoiceMediaStore } from '@/lib/webrtc-manager';
import { useSoundboardStore } from './soundboard-store';

const STORAGE_KEY_PLAY_OTHERS = 'guildly:voice:play-others-entry-clips';

function readStoredBool(key: string, fallback: boolean): boolean {
  if (typeof window === 'undefined') return fallback;
  try {
    const val = localStorage.getItem(key);
    return val !== null ? val === 'true' : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Tracks recently played entry clips per userId so WebRTC join-state reconciliation
 * knows whether to suppress the fallback local `join` chime.
 */
const recentEntrySoundJoins = new Map<string, number>();

export function consumeRecentEntrySoundJoin(userId: string, maxAgeMs = 4000): boolean {
  const ts = recentEntrySoundJoins.get(userId);
  if (ts === undefined) return false;
  recentEntrySoundJoins.delete(userId);
  return Date.now() - ts <= maxAgeMs;
}

export function clearRecentEntrySoundJoins(): void {
  recentEntrySoundJoins.clear();
}

interface EntrySoundState {
  entrySound: UserEntrySoundDTO | null;
  limits: EntrySoundLimitsDTO | null;
  loaded: boolean;
  playOthersEntryClips: boolean;
  previewing: boolean;

  hydrateEntrySound: (entrySound: UserEntrySoundDTO | null) => void;
  clearEntrySound: () => void;
  setPlayOthersEntryClips: (enabled: boolean) => void;
  fetchMyEntrySound: () => Promise<void>;
  uploadEntrySound: (input: UploadEntrySoundInput) => Promise<UserEntrySoundDTO>;
  setEntrySoundEnabled: (enabled: boolean) => Promise<UserEntrySoundDTO>;
  deleteMyEntrySound: () => Promise<void>;
  clearMemberEntrySound: (userId: string) => Promise<void>;
  previewEntrySound: () => void;
  stopPreview: () => void;
  onEntrySoundPlay: (
    payload: ServerPayloads['VOICE_ENTRY_SOUND_PLAY'],
    selfUserId?: string,
  ) => boolean;
}

export const useEntrySoundStore = create<EntrySoundState>()((set, get) => ({
  entrySound: null,
  limits: null,
  loaded: false,
  playOthersEntryClips: readStoredBool(STORAGE_KEY_PLAY_OTHERS, true),
  previewing: false,

  hydrateEntrySound: (entrySound) => {
    set({ entrySound, loaded: true });
  },

  clearEntrySound: () => {
    get().stopPreview();
    clearRecentEntrySoundJoins();
    set({ entrySound: null, limits: null, loaded: false, previewing: false });
  },

  setPlayOthersEntryClips: (enabled) => {
    try {
      localStorage.setItem(STORAGE_KEY_PLAY_OTHERS, String(enabled));
    } catch {}
    set({ playOthersEntryClips: enabled });
  },

  fetchMyEntrySound: async () => {
    const res = await api.get<{
      entrySound: UserEntrySoundDTO | null;
      limits: EntrySoundLimitsDTO;
    }>('/api/voice/entry-sound/me');
    set({
      entrySound: res.entrySound ?? null,
      limits: res.limits ?? null,
      loaded: true,
    });
  },

  uploadEntrySound: async (input) => {
    const res = await api.put<{
      entrySound: UserEntrySoundDTO;
      limits?: EntrySoundLimitsDTO;
    }>('/api/voice/entry-sound/me', input);
    set((st) => ({
      entrySound: res.entrySound,
      limits: res.limits ?? st.limits,
      loaded: true,
    }));
    return res.entrySound;
  },

  setEntrySoundEnabled: async (enabled) => {
    const res = await api.patch<{ entrySound: UserEntrySoundDTO }>('/api/voice/entry-sound/me', {
      enabled,
    });
    set({ entrySound: res.entrySound, loaded: true });
    return res.entrySound;
  },

  deleteMyEntrySound: async () => {
    get().stopPreview();
    await api.del<{ ok: boolean }>('/api/voice/entry-sound/me');
    set({ entrySound: null, loaded: true });
  },

  clearMemberEntrySound: async (userId) => {
    await api.del<{ ok: boolean; userId: string }>(`/api/voice/entry-sound/${userId}`);
  },

  previewEntrySound: () => {
    const clip = get().entrySound;
    if (!clip) return;
    const { personalVolume } = useSoundboardStore.getState();
    const vol = personalVolume > 0 ? personalVolume : 0.25;
    set({ previewing: true });
    soundboardAudio.playPreview({ id: clip.id, url: clip.url }, vol, () => {
      set({ previewing: false });
    });
  },

  stopPreview: () => {
    if (get().previewing) {
      soundboardAudio.stopPreview();
      set({ previewing: false });
    }
  },

  onEntrySoundPlay: (payload, selfUserId) => {
    const voiceState = useVoiceMediaStore.getState();
    if (voiceState.connectedChannelId !== payload.channelId) {
      return false;
    }

    // Always muted when deafened
    if (voiceState.deafened) {
      return false;
    }

    // Reuse Soundboard mute & volume settings; if muted, fall back to normal join chime
    const { muted, personalVolume } = useSoundboardStore.getState();
    if (muted || personalVolume <= 0) {
      return false;
    }

    // Respect listener's personal toggle for other members' entry clips
    const isSelf = Boolean(selfUserId && payload.userId === selfUserId);
    if (!isSelf && !get().playOthersEntryClips) {
      return false;
    }

    recentEntrySoundJoins.set(payload.userId, Date.now());
    void soundboardAudio.play({ id: payload.soundId, url: payload.url }, personalVolume);
    return true;
  },
}));
