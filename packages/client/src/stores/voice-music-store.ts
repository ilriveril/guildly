'use client';

import { create } from 'zustand';
import type {
  LocalMusicSearchField,
  LocalMusicSortBy,
  LocalMusicSortOrder,
  VoiceMusicTrackDTO,
} from '@guildly/shared';

const STORAGE_KEY_VOLUME = 'guildly_voice_music_volume';
const STORAGE_KEY_MUTED = 'guildly_voice_music_muted';

function getInitialVolume(): number {
  if (typeof window === 'undefined') return 20;
  try {
    const stored = localStorage.getItem(STORAGE_KEY_VOLUME);
    if (stored !== null) {
      const parsed = parseInt(stored, 10);
      if (!isNaN(parsed) && parsed >= 0 && parsed <= 100) return parsed;
    }
  } catch {}
  return 20;
}

function getInitialMuted(): boolean {
  if (typeof window === 'undefined') return false;
  return localStorage.getItem(STORAGE_KEY_MUTED) === 'true';
}

interface VoiceMusicStore {
  /** Individual user music volume in percent (0 - 100) */
  musicVolume: number;
  /** Whether the user has muted the music stream for themselves */
  musicMuted: boolean;
  isLibraryOpen: boolean;
  isQueueOpen: boolean;
  activeLibraryTab: 'local' | 'recent' | 'playlists';
  activePlaylistDetailId: string | null;
  addToPlaylistTargetTrack: VoiceMusicTrackDTO | null;
  saveQueueModalOpen: boolean;
  localSearchField: LocalMusicSearchField;
  localSortBy: LocalMusicSortBy;
  localSortOrder: LocalMusicSortOrder;
  localGenreFilter: string;
  localAlbumFilter: string;
  localFolderFilter: string;

  setMusicVolume: (volume: number) => void;
  toggleMusicMute: () => void;
  setLibraryOpen: (open: boolean) => void;
  setQueueOpen: (open: boolean) => void;
  setActiveLibraryTab: (tab: 'local' | 'recent' | 'playlists') => void;
  setActivePlaylistDetailId: (id: string | null) => void;
  setAddToPlaylistTargetTrack: (track: VoiceMusicTrackDTO | null) => void;
  setSaveQueueModalOpen: (open: boolean) => void;
  setLocalSearchField: (field: LocalMusicSearchField) => void;
  setLocalSortBy: (sortBy: LocalMusicSortBy) => void;
  setLocalSortOrder: (order: LocalMusicSortOrder) => void;
  toggleLocalSortOrder: () => void;
  setLocalGenreFilter: (genre: string) => void;
  setLocalAlbumFilter: (album: string) => void;
  setLocalFolderFilter: (folder: string) => void;
  resetLocalFilters: () => void;
}

export const useVoiceMusicStore = create<VoiceMusicStore>((set) => ({
  musicVolume: getInitialVolume(),
  musicMuted: getInitialMuted(),
  isLibraryOpen: false,
  isQueueOpen: false,
  activeLibraryTab: 'local',
  activePlaylistDetailId: null,
  addToPlaylistTargetTrack: null,
  saveQueueModalOpen: false,
  localSearchField: 'all',
  localSortBy: 'title',
  localSortOrder: 'asc',
  localGenreFilter: '',
  localAlbumFilter: '',
  localFolderFilter: '',

  setMusicVolume: (volume) => {
    const clamped = Math.max(0, Math.min(100, Math.round(volume)));
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(STORAGE_KEY_VOLUME, String(clamped));
      } catch {}
    }
    set({ musicVolume: clamped });
  },

  toggleMusicMute: () => {
    set((st) => {
      const next = !st.musicMuted;
      if (typeof window !== 'undefined') {
        localStorage.setItem(STORAGE_KEY_MUTED, String(next));
      }
      return { musicMuted: next };
    });
  },

  setLibraryOpen: (isLibraryOpen) => set({ isLibraryOpen }),
  setQueueOpen: (isQueueOpen) => set({ isQueueOpen }),
  setActiveLibraryTab: (activeLibraryTab) => set({ activeLibraryTab }),
  setActivePlaylistDetailId: (activePlaylistDetailId) => set({ activePlaylistDetailId }),
  setAddToPlaylistTargetTrack: (addToPlaylistTargetTrack) => set({ addToPlaylistTargetTrack }),
  setSaveQueueModalOpen: (saveQueueModalOpen) => set({ saveQueueModalOpen }),
  setLocalSearchField: (localSearchField) => set({ localSearchField }),
  setLocalSortBy: (localSortBy) => set({ localSortBy }),
  setLocalSortOrder: (localSortOrder) => set({ localSortOrder }),
  toggleLocalSortOrder: () =>
    set((st) => ({ localSortOrder: st.localSortOrder === 'asc' ? 'desc' : 'asc' })),
  setLocalGenreFilter: (localGenreFilter) => set({ localGenreFilter }),
  setLocalAlbumFilter: (localAlbumFilter) => set({ localAlbumFilter }),
  setLocalFolderFilter: (localFolderFilter) => set({ localFolderFilter }),
  resetLocalFilters: () =>
    set({
      localSearchField: 'all',
      localGenreFilter: '',
      localAlbumFilter: '',
      localFolderFilter: '',
    }),
}));
