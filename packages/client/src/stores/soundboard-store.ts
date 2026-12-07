'use client';

import { create } from 'zustand';
import type { SoundboardSoundDTO, ServerPayloads } from '@guildly/shared';
import { api } from '@/lib/api';
import { soundboardAudio } from '@/lib/soundboard-audio';
import { useVoiceMediaStore } from '@/lib/webrtc-manager';

const STORAGE_KEY_VOL = 'guildly:soundboard:volume';
const STORAGE_KEY_MUTED = 'guildly:soundboard:muted';

function readStoredNum(key: string, fallback: number): number {
  if (typeof window === 'undefined') return fallback;
  try {
    const val = localStorage.getItem(key);
    if (val !== null) {
      const parsed = parseFloat(val);
      return Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : fallback;
    }
  } catch {}
  return fallback;
}

function readStoredBool(key: string, fallback: boolean): boolean {
  if (typeof window === 'undefined') return fallback;
  try {
    const val = localStorage.getItem(key);
    return val !== null ? val === 'true' : fallback;
  } catch {}
  return fallback;
}

export interface SoundboardTriggerToast {
  id: string;
  userId: string;
  soundName: string;
  triggeredAt: number;
}

interface SoundboardState {
  sounds: SoundboardSoundDTO[];
  personalVolume: number;
  muted: boolean;
  isOpen: boolean;
  userCooldownUntil: number;
  previewingSoundId: string | null;
  recentTriggers: SoundboardTriggerToast[];
  activeAvatarPulses: Record<string, boolean>;

  setPersonalVolume: (volume: number) => void;
  toggleMuted: () => void;
  setOpen: (open: boolean) => void;
  fetchSounds: () => Promise<void>;
  previewSound: (sound: { id: string; url?: string }) => void;
  stopPreview: () => void;
  setUserCooldown: (durationSec: number) => void;
  onSoundTriggered: (payload: ServerPayloads['VOICE_SOUNDBOARD_TRIGGER']) => void;
  addSound: (sound: SoundboardSoundDTO) => void;
  removeSound: (soundId: string) => void;
  deleteSound: (soundId: string) => Promise<boolean>;
}

export const useSoundboardStore = create<SoundboardState>()((set, get) => ({
  sounds: [],
  personalVolume: readStoredNum(STORAGE_KEY_VOL, 0.2),
  muted: readStoredBool(STORAGE_KEY_MUTED, false),
  isOpen: false,
  userCooldownUntil: 0,
  previewingSoundId: null,
  recentTriggers: [],
  activeAvatarPulses: {},

  setPersonalVolume: (volume) => {
    const clamped = Math.max(0, Math.min(1, volume));
    try {
      localStorage.setItem(STORAGE_KEY_VOL, String(clamped));
    } catch {}
    set({ personalVolume: clamped });
  },

  toggleMuted: () => {
    const next = !get().muted;
    try {
      localStorage.setItem(STORAGE_KEY_MUTED, String(next));
    } catch {}
    set({ muted: next });
    if (next) {
      soundboardAudio.stopAll();
    }
  },

  setOpen: (isOpen) => set({ isOpen }),

  fetchSounds: async () => {
    try {
      const res = await api.get<{ sounds: SoundboardSoundDTO[] }>('/api/guild/soundboard');
      if (res && res.sounds) {
        set({ sounds: res.sounds });
      }
    } catch {
      // ignore
    }
  },

  previewSound: (sound) => {
    const { personalVolume, muted } = get();
    if (muted) return;
    set({ previewingSoundId: sound.id });
    soundboardAudio.playPreview(sound, personalVolume, () => {
      if (get().previewingSoundId === sound.id) {
        set({ previewingSoundId: null });
      }
    });
  },

  stopPreview: () => {
    soundboardAudio.stopPreview();
    set({ previewingSoundId: null });
  },

  setUserCooldown: (durationSec: number) => {
    set({ userCooldownUntil: Date.now() + Math.max(durationSec, 3.0) * 1000 });
  },

  onSoundTriggered: (payload) => {
    const { personalVolume, muted } = get();
    const connectedChannelId = useVoiceMediaStore.getState().connectedChannelId;

    // Only play audio and show visual feedback if connected to this room
    if (connectedChannelId !== payload.channelId) return;

    if (!muted) {
      void soundboardAudio.play(
        {
          id: payload.soundId,
          url: payload.url,
        },
        personalVolume,
      );
    }

    // Add toast pill
    const toast: SoundboardTriggerToast = {
      id: `${payload.soundId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      userId: payload.userId,
      soundName: payload.name,
      triggeredAt: Date.now(),
    };

    set((st) => ({
      recentTriggers: [...st.recentTriggers.slice(-4), toast],
      activeAvatarPulses: {
        ...st.activeAvatarPulses,
        [payload.userId]: true,
      },
    }));

    // Clear pulse after 2.5s
    setTimeout(() => {
      set((st) => {
        const next = { ...st.activeAvatarPulses };
        delete next[payload.userId];
        return { activeAvatarPulses: next };
      });
    }, 2500);

    // Clear toast after 4s
    setTimeout(() => {
      set((st) => ({
        recentTriggers: st.recentTriggers.filter((t) => t.id !== toast.id),
      }));
    }, 4000);
  },

  addSound: (sound) => {
    set((st) => ({
      sounds: [sound, ...st.sounds.filter((s) => s.id !== sound.id)],
    }));
  },

  removeSound: (soundId) => {
    set((st) => ({
      sounds: st.sounds.filter((s) => s.id !== soundId),
    }));
  },

  deleteSound: async (soundId) => {
    try {
      await api.del(`/api/guild/soundboard/${soundId}`);
      get().removeSound(soundId);
      return true;
    } catch {
      return false;
    }
  },
}));
