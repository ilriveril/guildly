'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  hasPermission,
  isChannelManager,
  Permissions,
  type ChannelDTO,
  type VoiceMusicTrackDTO,
  type VoiceMusicPlaylistDTO,
  type CustomPlaylistDTO,
  type LocalMusicFacetsDTO,
  type LocalMusicSearchField,
  type LocalMusicSortBy,
  LOCAL_MUSIC_NONE_FILTER,
  LOCAL_MUSIC_ROOT_FOLDER_FILTER,
  filterAndSortLocalTracks,
  parseYouTubeUrl,
  parseYouTubePlaylistId,
  buildYouTubeTrackDTO,
} from '@guildly/shared';
import { useGuildStore } from '@/stores/guild-store';
import { buildSelfViewer, resolveChannelPermissions } from '@/lib/channel-access';
import { useVoiceMediaStore, voiceController } from '@/lib/webrtc-manager';
import { useVoiceMusicStore } from '@/stores/voice-music-store';
import { audioAutoplayManager } from '@/lib/audio-autoplay-manager';
import { useAudioOutputElement } from '@/lib/audio-output-router';
import { api } from '@/lib/api';
import { ModalBackdrop } from '@/components/modals/modal-backdrop';
import {
  VoiceMusicPlaylistsView,
  VoiceMusicAddToPlaylistModal,
  VoiceMusicSaveQueueModal,
} from './voice-music-playlists';
import {
  ShuffleIcon,
  PreviousIcon,
  PlayIcon,
  PauseIcon,
  NextIcon,
  StopIcon,
} from './voice-music-icons';

interface YouTubePlayer {
  mute(): void;
  unMute(): void;
  setVolume(volume: number): void;
  stopVideo(): void;
  playVideo(): void;
  pauseVideo(): void;
  destroy(): void;
  getDuration(): number;
  getCurrentTime(): number;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  loadVideoById(options: { videoId: string; startSeconds?: number }): void;
  cueVideoById(options: { videoId: string; startSeconds?: number }): void;
}

interface YouTubePlayerEvent<T = unknown> {
  target: YouTubePlayer;
  data: T;
}

interface YouTubeIframeApi {
  Player: new (
    elementId: string,
    options: {
      height?: string;
      width?: string;
      playerVars?: Record<string, string | number | undefined>;
      events?: {
        onReady?: (event: YouTubePlayerEvent<void>) => void;
        onStateChange?: (event: YouTubePlayerEvent<number>) => void;
        onError?: () => void;
      };
    },
  ) => YouTubePlayer;
}

declare global {
  interface Window {
    YT?: YouTubeIframeApi;
    onYouTubeIframeAPIReady?: () => void;
  }
}

function formatDuration(sec: number): string {
  if (isNaN(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/**
 * Accurately computes current playback position in seconds.
 * Uses localUpdatedAt (timestamp when state was received on this client)
 * to eliminate cross-device / client-server clock skew so songs start at 0:00
 * and seek bars remain synchronized across all participants.
 */
export function getPlaybackPosition(
  channelState: { currentTrack: VoiceMusicTrackDTO | null; status: string; positionSec: number; updatedAt: number; localUpdatedAt?: number } | undefined,
  nowMs: number = Date.now(),
): number {
  if (!channelState || channelState.status === 'stopped' || !channelState.currentTrack) {
    return 0;
  }
  const durationSec =
    channelState.currentTrack.durationSec > 0 ? channelState.currentTrack.durationSec : Infinity;

  if (channelState.status !== 'playing') {
    return Math.min(durationSec, Math.max(0, channelState.positionSec));
  }

  // localUpdatedAt is recorded locally when the server frame was received
  const baseline =
    typeof channelState.localUpdatedAt === 'number'
      ? channelState.localUpdatedAt
      : channelState.updatedAt;
  const elapsed = Math.max(0, (nowMs - baseline) / 1000);

  return Math.min(durationSec, Math.max(0, channelState.positionSec + elapsed));
}

/**
 * Loads the YouTube IFrame Player API script if not already loaded.
 */
function loadYouTubeIframeApi(): Promise<YouTubeIframeApi> {
  if (typeof window === 'undefined') return Promise.reject();
  if (window.YT && window.YT.Player) {
    return Promise.resolve(window.YT);
  }
  return new Promise((resolve) => {
    const existing = document.getElementById('guildly-yt-iframe-api');
    if (!existing) {
      const tag = document.createElement('script');
      tag.id = 'guildly-yt-iframe-api';
      tag.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(tag);
    }

    const checkInterval = setInterval(() => {
      if (window.YT && window.YT.Player) {
        clearInterval(checkInterval);
        resolve(window.YT);
      }
    }, 100);

    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof prev === 'function') prev();
      if (window.YT && window.YT.Player) {
        clearInterval(checkInterval);
        resolve(window.YT);
      }
    };

    setTimeout(() => {
      clearInterval(checkInterval);
      if (window.YT && window.YT.Player) {
        resolve(window.YT);
      }
    }, 10000);
  });
}

function canControlChannelMusic(
  channel: ChannelDTO | undefined,
  userId: string | undefined,
  permissions: bigint,
  members?: Record<string, { roleIds: readonly string[] }>,
  roles?: ReadonlyArray<{ id: string; isDefault?: boolean }>,
): boolean {
  const viewer =
    members && roles
      ? buildSelfViewer(userId ? { id: userId } : null, members, roles)
      : { userId };
  const channelPerms = resolveChannelPermissions(permissions, channel, viewer);
  return (
    hasPermission(channelPerms, Permissions.MANAGE_VOICE_MUSIC) ||
    isChannelManager(channel ?? null, userId, permissions)
  );
}

/**
 * Background audio renderer mounted persistently inside VoiceAudioRenderer at workspace root.
 * Ensures synchronized audio streaming continues while users navigate text channels or boards.
 * Supports both local sovereign audio files and YouTube / YouTube Music streams.
 */
export function VoiceMusicAudioPlayer() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  useAudioOutputElement(audioRef, { assumeSameOrigin: true });
  const ytPlayerRef = useRef<YouTubePlayer | null>(null);
  const activeYtVideoIdRef = useRef<string | null>(null);
  const isYtReadyRef = useRef<boolean>(false);
  const [, setYtTrigger] = useState(0);

  const connectedChannelId = useVoiceMediaStore((s) => s.connectedChannelId);
  const voiceMusicStates = useGuildStore((s) => s.voiceMusicStates);
  const musicVolume = useVoiceMusicStore((s) => s.musicVolume);
  const musicMuted = useVoiceMusicStore((s) => s.musicMuted);

  const channelState = connectedChannelId ? voiceMusicStates[connectedChannelId] : undefined;
  const currentTrack = channelState?.currentTrack;
  const status = channelState?.status ?? 'stopped';
  const isYouTube =
    currentTrack?.sourceType === 'youtube' ||
    Boolean(currentTrack?.id && currentTrack.id.startsWith('yt-'));

  const latestPlaybackRef = useRef({ connectedChannelId, status, isYouTube });
  useEffect(() => {
    latestPlaybackRef.current = { connectedChannelId, status, isYouTube };
  }, [connectedChannelId, status, isYouTube]);

  const handleEnded = () => {
    const channelId = useVoiceMediaStore.getState().connectedChannelId;
    if (!channelId) return;
    const { permissions, self, channels, members, roles, voiceMusicStates } = useGuildStore.getState();
    const channel = channels.find((c) => c.id === channelId);
    if (!canControlChannelMusic(channel, self?.id, permissions, members, roles)) return;
    const chanState = voiceMusicStates[channelId];
    const curTrack = chanState?.currentTrack;
    if (!curTrack) return;

    // Guard against premature skip if playback ended unexpectedly early
    if (curTrack.durationSec > 0 && chanState) {
      const curPos = getPlaybackPosition(chanState);
      if (curTrack.durationSec - curPos > 6) {
        return;
      }
    }

    void executeMusicCommand(channelId, {
      action: 'track_end',
      trackId: curTrack.id,
    });
  };
  const handleEndedRef = useRef(handleEnded);

  const syncTrackDuration = (trackId: string, durationSec: number) => {
    const channelId = useVoiceMediaStore.getState().connectedChannelId;
    if (!channelId || durationSec <= 0) return;
    const { permissions, self, channels, members, roles, voiceMusicStates } = useGuildStore.getState();
    const channel = channels.find((c) => c.id === channelId);
    if (!canControlChannelMusic(channel, self?.id, permissions, members, roles)) return;
    const curTrack = voiceMusicStates[channelId]?.currentTrack;
    if (curTrack && curTrack.id === trackId && curTrack.durationSec !== durationSec) {
      void executeMusicCommand(channelId, {
        action: 'sync_duration',
        trackId,
        durationSec,
      });
    }
  };
  const syncTrackDurationRef = useRef(syncTrackDuration);

  useEffect(() => {
    handleEndedRef.current = handleEnded;
    syncTrackDurationRef.current = syncTrackDuration;
  });

  // Initialize YouTube Iframe Player
  useEffect(() => {
    let isMounted = true;
    void loadYouTubeIframeApi().then((YT) => {
      if (!isMounted || ytPlayerRef.current) return;
      try {
        new YT.Player('guildly-yt-audio-container', {
          height: '200',
          width: '200',
          playerVars: {
            autoplay: 0,
            controls: 0,
            disablekb: 1,
            fs: 0,
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            origin: typeof window !== 'undefined' ? window.location.origin : undefined,
          },
          events: {
            onReady: (e: YouTubePlayerEvent<void>) => {
              if (!isMounted) return;
              ytPlayerRef.current = e.target;
              isYtReadyRef.current = true;
              setYtTrigger((v) => v + 1);
              try {
                const { musicMuted: isMusicMuted, musicVolume: curMusicVol } =
                  useVoiceMusicStore.getState();
                if (isMusicMuted) {
                  e.target.mute();
                } else {
                  e.target.unMute();
                  e.target.setVolume(curMusicVol);
                }
              } catch {}
            },
            onStateChange: (e: YouTubePlayerEvent<number>) => {
              // 0 = YT.PlayerState.ENDED
              if (e.data === 0) {
                try {
                  ytPlayerRef.current?.stopVideo?.();
                } catch {}
                handleEndedRef.current();
              } else if (e.data === 1 || e.data === 2 || e.data === 5) {
                // Video playing/paused/cued - sync real duration if available
                try {
                  const d = ytPlayerRef.current?.getDuration?.();
                  if (typeof d === 'number' && d > 0) {
                    const chanId = useVoiceMediaStore.getState().connectedChannelId;
                    const cTrack = chanId
                      ? useGuildStore.getState().voiceMusicStates[chanId]?.currentTrack
                      : null;
                    if (cTrack) {
                      syncTrackDurationRef.current(cTrack.id, Math.round(d));
                    }
                  }
                } catch {}
              }
            },
            onError: () => {
              handleEndedRef.current();
            },
          },
        });
      } catch {}
    });

    return () => {
      isMounted = false;
      try {
        ytPlayerRef.current?.destroy?.();
        ytPlayerRef.current = null;
        isYtReadyRef.current = false;
      } catch {}
    };
  }, []);

  // Manage volume & mute for both local audio element and YouTube player
  useEffect(() => {
    const el = audioRef.current;
    if (el) {
      el.muted = musicMuted;
      el.volume = Math.max(0, Math.min(1, musicVolume / 100));
    }
    const yt = ytPlayerRef.current;
    if (yt && isYtReadyRef.current) {
      try {
        if (musicMuted) {
          yt.mute();
        } else {
          yt.unMute();
          yt.setVolume(musicVolume);
        }
      } catch {}
    }
  }, [musicMuted, musicVolume]);

  // Synchronize playback source and time
  useEffect(() => {
    const el = audioRef.current;
    const yt = ytPlayerRef.current;

    if (!connectedChannelId || status === 'stopped' || !currentTrack) {
      if (el) {
        el.pause();
        if (el.hasAttribute('src') || el.src) {
          el.removeAttribute('src');
          el.load();
        }
      }
      if (yt && isYtReadyRef.current) {
        try {
          yt.stopVideo();
        } catch {}
        activeYtVideoIdRef.current = null;
      }
      return;
    }

    const now = Date.now();
    const targetPosition = getPlaybackPosition(channelState, now);

    // --- YOUTUBE PLAYBACK ---
    if (isYouTube) {
      if (el) {
        el.pause();
        if (el.hasAttribute('src') || el.src) {
          el.removeAttribute('src');
          el.load();
        }
      }

      if (!yt || !isYtReadyRef.current) return;

      const parsed = currentTrack.sourceUrl ? parseYouTubeUrl(currentTrack.sourceUrl) : null;
      const videoId = parsed?.videoId ?? currentTrack.id.replace(/^yt-/, '');

      const isDifferentVideo = activeYtVideoIdRef.current !== videoId;
      if (isDifferentVideo) {
        activeYtVideoIdRef.current = videoId;
        const maxDur = currentTrack.durationSec > 0 ? currentTrack.durationSec : 180;
        const safeStartSec =
          targetPosition > 1 && targetPosition < maxDur - 1 ? Math.floor(targetPosition) : 0;
        try {
          if (status === 'playing') {
            yt.loadVideoById({ videoId, startSeconds: safeStartSec });
          } else {
            yt.cueVideoById({ videoId, startSeconds: safeStartSec });
          }
        } catch {}
      } else {
        try {
          const cur = yt.getCurrentTime ? yt.getCurrentTime() : 0;
          if (Math.abs(cur - targetPosition) > 2.5) {
            yt.seekTo(targetPosition, true);
          }
          if (status === 'playing') {
            yt.playVideo();
          } else if (status === 'paused') {
            yt.pauseVideo();
          }
        } catch {}
      }
      return;
    }

    // --- LOCAL AUDIO PLAYBACK ---
    if (yt && isYtReadyRef.current) {
      try {
        yt.pauseVideo();
      } catch {}
      activeYtVideoIdRef.current = null;
    }

    if (!el) return;

    const unregister =
      status === 'playing'
        ? audioAutoplayManager.registerElement(el, () => {
            const latest = latestPlaybackRef.current;
            return Boolean(
              latest.connectedChannelId && latest.status === 'playing' && !latest.isYouTube,
            );
          })
        : undefined;
    const streamUrl = `/api/voice/music/tracks/${currentTrack.id}/stream`;
    const isDifferentTrack = el.getAttribute('src') !== streamUrl;

    if (isDifferentTrack) {
      el.src = streamUrl;
      el.load();
    }

    if (status !== 'playing') {
      el.pause();
    }

    const onCanPlay = () => {
      if (Math.abs(el.currentTime - targetPosition) > 1.5) {
        try {
          el.currentTime = targetPosition;
        } catch {}
      }
      const latest = latestPlaybackRef.current;
      if (status === 'playing' && latest.connectedChannelId && latest.status === 'playing' && !latest.isYouTube) {
        el.play()
          .then(() => {
            const cur = latestPlaybackRef.current;
            if (!cur.connectedChannelId || cur.status !== 'playing' || cur.isYouTube) {
              el.pause();
              return;
            }
            audioAutoplayManager.markUnblocked();
          })
          .catch((err: unknown) => {
            const error = err as { name?: string };
            if (error?.name === 'NotAllowedError') {
              audioAutoplayManager.markBlocked();
            }
          });
      } else {
        el.pause();
      }
    };

    const onError = () => {
      handleEndedRef.current();
    };

    if (el.readyState >= 2) {
      onCanPlay();
    } else {
      el.addEventListener('canplay', onCanPlay, { once: true });
    }
    el.addEventListener('error', onError, { once: true });

    return () => {
      unregister?.();
      el.removeEventListener('canplay', onCanPlay);
      el.removeEventListener('error', onError);
    };
  }, [
    connectedChannelId,
    channelState,
    currentTrack,
    status,
    isYouTube,
  ]);

  const onAudioLoadedMetadata = () => {
    const el = audioRef.current;
    if (!el || !currentTrack) return;
    const d = el.duration;
    if (typeof d === 'number' && isFinite(d) && d > 0) {
      syncTrackDurationRef.current(currentTrack.id, Math.round(d));
    }
  };

  // Periodic drift sync every 6 seconds
  useEffect(() => {
    const interval = setInterval(() => {
      if (status !== 'playing' || !channelState || !currentTrack) return;
      const expected = getPlaybackPosition(channelState, Date.now());
      const maxExpected = currentTrack.durationSec > 0 ? currentTrack.durationSec : Infinity;

      if (isYouTube && ytPlayerRef.current && isYtReadyRef.current) {
        try {
          const cur = ytPlayerRef.current.getCurrentTime ? ytPlayerRef.current.getCurrentTime() : 0;
          const d = ytPlayerRef.current.getDuration ? ytPlayerRef.current.getDuration() : 0;
          if (typeof d === 'number' && d > 0 && currentTrack.durationSec !== Math.round(d)) {
            syncTrackDurationRef.current(currentTrack.id, Math.round(d));
          }
          if (Math.abs(cur - expected) > 3 && expected < maxExpected - 2) {
            ytPlayerRef.current.seekTo(expected, true);
          }
        } catch {}
      } else if (audioRef.current) {
        if (Math.abs(audioRef.current.currentTime - expected) > 2.5 && expected < maxExpected - 2) {
          audioRef.current.currentTime = expected;
        }
      }
    }, 6000);

    return () => clearInterval(interval);
  }, [
    status,
    isYouTube,
    channelState,
    currentTrack,
  ]);

  return (
    <>
      <audio
        ref={audioRef}
        playsInline
        onEnded={() => handleEndedRef.current()}
        onLoadedMetadata={onAudioLoadedMetadata}
        className="hidden"
      />
      <div
        id="guildly-yt-audio-wrapper"
        aria-hidden="true"
        style={{
          position: 'fixed',
          bottom: 8,
          right: 8,
          width: 200,
          height: 150,
          opacity: 0.001,
          pointerEvents: 'none',
          zIndex: -9999,
        }}
      >
        <div id="guildly-yt-audio-container" />
      </div>
    </>
  );
}

async function executeMusicCommand(
  channelId: string,
  payload: {
    action:
      | 'play'
      | 'pause'
      | 'resume'
      | 'stop'
      | 'skip'
      | 'previous'
      | 'seek'
      | 'queue_add'
      | 'queue_remove'
      | 'queue_clear'
      | 'queue_play'
      | 'queue_reorder'
      | 'track_end'
      | 'playlist_play'
      | 'playlist_add'
      | 'shuffle'
      | 'sync_duration';
    trackId?: string;
    index?: number;
    fromIndex?: number;
    toIndex?: number;
    positionSec?: number;
    durationSec?: number;
    track?: VoiceMusicTrackDTO;
    tracks?: VoiceMusicTrackDTO[];
    url?: string;
    playlistId?: string;
    customPlaylistId?: string;
    playlistTitle?: string;
    shuffle?: boolean;
  },
) {
  if (payload.action === 'seek') {
    const rawPos = Number(payload.positionSec);
    payload.positionSec = isNaN(rawPos) || rawPos < 0 ? 0 : Math.round(rawPos);
  }
  const sent = voiceController.sendMusicCommand({
    channelId,
    ...payload,
  });
  if (!sent) {
    await api.post(`/api/channels/${channelId}/music/command`, payload).catch(() => undefined);
  }
}

/**
 * Resolves a single URL via server or fallback client parser, then sends play or queue command.
 */
async function handleResolveAndPlayUrl(
  channelId: string,
  rawUrl: string,
  action: 'play' | 'queue_add',
  onLoading?: (loading: boolean) => void,
  onError?: (err: string) => void,
): Promise<boolean> {
  const parsed = parseYouTubeUrl(rawUrl);
  if (!parsed || (!parsed.videoId && !parsed.listId)) {
    onError?.('Please provide a valid YouTube or YouTube Music link.');
    return false;
  }

  onLoading?.(true);
  try {
    let track: VoiceMusicTrackDTO | null = null;
    try {
      const res = await api.post<{ track: VoiceMusicTrackDTO; playlist?: VoiceMusicPlaylistDTO }>(
        '/api/voice/music/resolve-url',
        {
          url: rawUrl.trim(),
          channelId,
        },
      );
      track = res.track;
    } catch {
      if (parsed.videoId) {
        track = buildYouTubeTrackDTO(parsed.videoId);
      }
    }

    if (!track && parsed.videoId) {
      track = buildYouTubeTrackDTO(parsed.videoId);
    }

    if (!track) {
      throw new Error('Could not resolve track.');
    }

    await executeMusicCommand(channelId, {
      action,
      trackId: track.id,
      track,
      url: rawUrl.trim(),
    });
    return true;
  } catch (err: unknown) {
    onError?.(err instanceof Error && err.message ? err.message : 'Failed to play URL');
    return false;
  } finally {
    onLoading?.(false);
  }
}

/**
 * Resolves a playlist and enqueues / plays all tracks in batch.
 */
async function handleResolveAndPlayPlaylist(
  channelId: string,
  rawUrl: string,
  action: 'playlist_play' | 'playlist_add',
  onLoading?: (loading: boolean) => void,
  onError?: (err: string) => void,
): Promise<boolean> {
  const listId = parseYouTubePlaylistId(rawUrl);
  if (!listId) {
    onError?.('No playlist found in the provided URL.');
    return false;
  }

  onLoading?.(true);
  try {
    const res = await api.post<{ playlist: VoiceMusicPlaylistDTO }>(
      '/api/voice/music/resolve-playlist',
      {
        url: rawUrl.trim(),
        playlistId: listId,
        channelId,
      },
    );
    const playlist = res.playlist;
    if (!playlist || playlist.tracks.length === 0) {
      throw new Error('Playlist is empty or could not be loaded.');
    }

    const parsed = parseYouTubeUrl(rawUrl);
    const startTrackId = parsed?.videoId ? `yt-${parsed.videoId}` : undefined;

    await executeMusicCommand(channelId, {
      action,
      tracks: playlist.tracks,
      playlistId: listId,
      trackId: startTrackId,
      url: rawUrl.trim(),
    });
    return true;
  } catch (err: unknown) {
    onError?.(err instanceof Error && err.message ? err.message : 'Failed to load playlist');
    return false;
  } finally {
    onLoading?.(false);
  }
}

/**
 * Inline YouTube / Audio URL input bar with intelligent Playlist detection.
 */
function VoiceMusicUrlInputBar({
  channelId,
  canManage,
  disabledReason,
  onClose,
}: {
  channelId: string;
  canManage: boolean;
  disabledReason?: string;
  onClose?: () => void;
}) {
  const [url, setUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const listId = parseYouTubePlaylistId(url);
  const parsed = parseYouTubeUrl(url);
  const isPlaylist = Boolean(listId || parsed?.isPlaylist);
  const hasSpecificVideo = Boolean(parsed?.videoId);

  const submitSingle = (action: 'play' | 'queue_add') => {
    if (!url.trim()) return;
    setError('');
    void handleResolveAndPlayUrl(channelId, url, action, setLoading, (err) => {
      setError(err);
    }).then((success) => {
      if (success) {
        setUrl('');
        onClose?.();
      }
    });
  };

  const submitPlaylist = (action: 'playlist_play' | 'playlist_add') => {
    if (!url.trim()) return;
    setError('');
    void handleResolveAndPlayPlaylist(channelId, url, action, setLoading, (err) => {
      setError(err);
    }).then((success) => {
      if (success) {
        setUrl('');
        onClose?.();
      }
    });
  };

  return (
    <div className="rounded-xl border border-red-500/30 bg-[#141018] p-3 space-y-2.5 shadow-lg">
      <div className="flex items-center justify-between text-xs">
        <div className="flex items-center gap-1.5 font-medium text-white">
          <span className="text-red-500 font-bold">{isPlaylist ? '📜' : '▶'}</span>
          <span>{isPlaylist ? 'Play YouTube Playlist' : 'Play YouTube Music / URL'}</span>
          <span className="rounded bg-red-600/20 text-red-300 px-1.5 py-0.2 text-[10px]">
            {isPlaylist ? 'Batch Queue' : 'YT Music'}
          </span>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="text-[11px] text-[#8b95a7] hover:text-white cursor-pointer"
          >
            ✕
          </button>
        )}
      </div>

      <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
        <input
          type="text"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            setError('');
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && canManage) {
              if (isPlaylist) {
                submitPlaylist('playlist_play');
              } else {
                submitSingle('play');
              }
            }
          }}
          placeholder="Paste YouTube song or playlist URL (e.g. https://music.youtube.com/playlist?list=...)"
          className="w-full sm:w-auto sm:flex-1 sm:min-w-[200px] min-w-0 rounded-xl border border-[#2b2234] bg-[#0c0a10] px-3 py-1.5 text-xs text-white placeholder-[#5d5269] focus:border-red-500 focus:outline-hidden"
        />

        {isPlaylist ? (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={loading || !url.trim() || !canManage}
              onClick={() => submitPlaylist('playlist_play')}
              title={canManage ? 'Play playlist immediately' : (disabledReason ?? 'Requires Manage Voice Music')}
              className="rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-40 disabled:cursor-not-allowed px-3 py-1.5 text-xs font-semibold text-white shadow transition-colors cursor-pointer shrink-0"
            >
              {loading ? 'Resolving…' : '▶ Play Playlist'}
            </button>

            <button
              type="button"
              disabled={loading || !url.trim() || !canManage}
              onClick={() => submitPlaylist('playlist_add')}
              title={canManage ? 'Queue entire playlist' : (disabledReason ?? 'Requires Play & Manage Voice Music')}
              className="rounded-xl border border-[#2b2234] bg-[#1a1523] hover:bg-[#241d31] disabled:opacity-40 disabled:cursor-not-allowed px-3 py-1.5 text-xs font-medium text-[#c9c0d6] hover:text-white transition-colors cursor-pointer shrink-0"
            >
              + Queue Playlist
            </button>

            {hasSpecificVideo && (
              <button
                type="button"
                disabled={loading || !url.trim() || !canManage}
                onClick={() => submitSingle('play')}
                title={canManage ? 'Play only this song, skip the rest of the playlist' : (disabledReason ?? 'Requires Manage Voice Music')}
                className="rounded-xl border border-white/10 bg-[#161a24] hover:bg-[#202636] disabled:opacity-40 disabled:cursor-not-allowed px-2.5 py-1.5 text-xs text-[#a0acc0] hover:text-white transition-colors cursor-pointer shrink-0"
              >
                ▶ Song Only
              </button>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={loading || !url.trim() || !canManage}
              onClick={() => submitSingle('play')}
              title={canManage ? 'Play immediately' : (disabledReason ?? 'Requires Manage Voice Music')}
              className="rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-40 disabled:cursor-not-allowed px-3 py-1.5 text-xs font-semibold text-white shadow transition-colors cursor-pointer shrink-0"
            >
              {loading ? 'Resolving…' : '▶ Play'}
            </button>

            <button
              type="button"
              disabled={loading || !url.trim() || !canManage}
              onClick={() => submitSingle('queue_add')}
              title={canManage ? 'Add to queue' : (disabledReason ?? 'Requires Play & Manage Voice Music')}
              className="rounded-xl border border-[#2b2234] bg-[#1a1523] hover:bg-[#241d31] disabled:opacity-40 disabled:cursor-not-allowed px-3 py-1.5 text-xs font-medium text-[#c9c0d6] hover:text-white transition-colors cursor-pointer shrink-0"
            >
              + Queue
            </button>
          </div>
        )}
      </div>

      {error ? (
        <div className="text-[11px] text-rose-400">{error}</div>
      ) : (
        <div className="text-[10px] text-[#7d718a]">
          Supports individual songs & playlists from{' '}
          <code className="text-red-300">music.youtube.com</code> and{' '}
          <code className="text-red-300">youtube.com/playlist?list=...</code>
        </div>
      )}
    </div>
  );
}

/**
 * Main Music Player Widget displayed within VoiceStage.
 */
export function VoiceMusicPlayerPanel({ channelId }: { channelId: string }) {
  const permissions = useGuildStore((s) => s.permissions);
  const self = useGuildStore((s) => s.self);
  const channels = useGuildStore((s) => s.channels);
  const voiceMusicStates = useGuildStore((s) => s.voiceMusicStates);
  const channelState = voiceMusicStates[channelId];
  const channel = channels.find((c) => c.id === channelId);
  const channelName = channel?.name ?? 'this channel';

  const [isCollapsed, setIsCollapsed] = useState(false);
  const [urlInputChannelId, setUrlInputChannelId] = useState<string | null>(null);

  const isInChannel = useVoiceMediaStore((s) => s.connectedChannelId === channelId);
  const musicVolume = useVoiceMusicStore((s) => s.musicVolume);
  const musicMuted = useVoiceMusicStore((s) => s.musicMuted);
  const setMusicVolume = useVoiceMusicStore((s) => s.setMusicVolume);
  const toggleMusicMute = useVoiceMusicStore((s) => s.toggleMusicMute);
  const setLibraryOpen = useVoiceMusicStore((s) => s.setLibraryOpen);
  const setQueueOpen = useVoiceMusicStore((s) => s.setQueueOpen);

  const members = useGuildStore((s) => s.members);
  const roles = useGuildStore((s) => s.roles);
  const hasMusicPermission = canControlChannelMusic(channel, self?.id, permissions, members, roles);
  const canControl = hasMusicPermission && isInChannel;
  const controlDisabledReason = !hasMusicPermission
    ? 'Requires Manage Voice Music permission'
    : !isInChannel
      ? `Join #${channelName} to control music`
      : undefined;
  const showUrlInput = urlInputChannelId === channelId && canControl;

  const currentTrack = channelState?.currentTrack;
  const status = channelState?.status ?? 'stopped';
  const isPlaying = status === 'playing';
  const queue = channelState?.queue ?? [];
  const isYouTube =
    currentTrack?.sourceType === 'youtube' ||
    Boolean(currentTrack?.id && currentTrack.id.startsWith('yt-'));
  const hasTrack = Boolean(currentTrack);
  const canControlTrack = canControl && hasTrack;
  const canSkip = canControlTrack && queue.length > 0;
  const canShuffle = canControlTrack && queue.length >= 2;

  // Live progress timestamp updated by timer callback
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [seekingSec, setSeekingSec] = useState<number | null>(null);
  const [shuffledFeedbackCount, setShuffledFeedbackCount] = useState<number | null>(null);
  const [failedThumbnailUrl, setFailedThumbnailUrl] = useState<string | null>(null);
  const isDraggingRef = useRef(false);
  const seekDebounceRef = useRef<NodeJS.Timeout | null>(null);
  const shuffleFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (shuffleFeedbackTimerRef.current) {
        clearTimeout(shuffleFeedbackTimerRef.current);
      }
    };
  }, []);

  const handleShuffleQueue = () => {
    if (!canShuffle) return;
    const count = queue.length;
    void executeMusicCommand(channelId, { action: 'shuffle' });
    setShuffledFeedbackCount(count);
    if (shuffleFeedbackTimerRef.current) {
      clearTimeout(shuffleFeedbackTimerRef.current);
    }
    shuffleFeedbackTimerRef.current = setTimeout(() => {
      setShuffledFeedbackCount(null);
    }, 2400);
  };

  useEffect(() => {
    if (status !== 'playing') return;
    const timer = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(timer);
  }, [status]);

  const durationSec = currentTrack?.durationSec ?? 0;
  const currentSec = hasTrack ? getPlaybackPosition(channelState, nowMs) : 0;
  const displaySec = hasTrack && seekingSec !== null ? seekingSec : currentSec;
  const progressPercent =
    hasTrack && durationSec > 0
      ? Math.min(100, Math.max(0, (displaySec / durationSec) * 100))
      : 0;

  const handleSeekChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!canControlTrack || durationSec <= 0) return;
    const raw = Number(e.target.value);
    const safe = isNaN(raw) ? 0 : Math.max(0, Math.min(raw, durationSec));
    setSeekingSec(safe);
  };

  const handleSeekCommit = (seekVal?: number) => {
    if (!canControlTrack || !currentTrack || durationSec <= 0) return;
    isDraggingRef.current = false;
    const target = seekVal !== undefined ? seekVal : seekingSec;
    if (target === null || isNaN(target)) return;
    const safeTarget = Math.max(0, Math.min(Math.round(target), durationSec));
    void executeMusicCommand(channelId, {
      action: 'seek',
      trackId: currentTrack.id,
      positionSec: safeTarget,
    });
    // Brief settle timeout before clearing override
    setTimeout(() => {
      if (!isDraggingRef.current) {
        setSeekingSec(null);
      }
    }, 300);
  };

  return (
    <>
    <div className="workspace-panel relative z-10 shrink-0 border-b border-cyan-500/20 theme-divider bg-[#080f1a]/80 backdrop-blur-xl overflow-hidden">
      {/* Top Header Row — click anywhere on header to collapse/expand */}
      <div
        role="button"
        tabIndex={0}
        aria-expanded={!isCollapsed}
        title={isCollapsed ? 'Click to expand music player' : 'Click to collapse music player'}
        onClick={() => setIsCollapsed((v) => !v)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setIsCollapsed((v) => !v);
          }
        }}
        className="px-3 sm:px-4 py-2 flex items-center justify-between gap-2 sm:gap-3 flex-wrap cursor-pointer select-none hover:bg-cyan-950/25 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-400/60"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-base">🎵</span>
          <span className="text-xs font-semibold text-white tracking-wide">
            Voice Music Player
          </span>
          {isPlaying && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium text-indigo-300">
              <span className="h-1.5 w-1.5 rounded-full bg-indigo-400 animate-pulse" />
              <span>Playing in Room</span>
            </span>
          )}
          {channelState?.activePlaylistTitle && (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-purple-500/30 bg-purple-500/15 px-2 py-0.5 text-[10px] font-medium text-purple-300"
              title={`Playlist: ${channelState.activePlaylistTitle}`}
            >
              <span>📂</span>
              <span className="truncate max-w-[140px]">{channelState.activePlaylistTitle}</span>
            </span>
          )}
          {!isInChannel && hasMusicPermission && (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300"
              title={`Join #${channelName} to control music`}
            >
              <span>Join channel to control</span>
            </span>
          )}
        </div>

        {/* Action Buttons: Queue, Play URL, Music Library */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setQueueOpen(true);
            }}
            className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs transition-all duration-300 cursor-pointer ${
              shuffledFeedbackCount !== null
                ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-200 shadow-[0_0_10px_rgba(16,185,129,0.2)]'
                : 'border-cyan-500/30 bg-cyan-950/30 hover:bg-cyan-500/20 text-[#c2c9d6] hover:text-white'
            }`}
          >
            <span>📜</span>
            <span>Queue ({queue.length})</span>
          </button>

          <span className="inline-flex" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              disabled={!canControl}
              onClick={(e) => {
                e.stopPropagation();
                if (!canControl) return;
                setUrlInputChannelId((prev) => (prev === channelId ? null : channelId));
              }}
              title={canControl ? 'Play YouTube song or playlist URL' : controlDisabledReason}
              className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-medium disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer ${
                showUrlInput
                  ? 'border-red-500/60 bg-red-600/30 text-red-200'
                  : 'border-red-500/30 bg-red-600/15 hover:bg-red-600/25 text-red-200'
              }`}
            >
              <span>▶</span>
              <span>Play URL</span>
            </button>
          </span>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setLibraryOpen(true);
            }}
            title={
              canControl
                ? 'Browse sovereign music library and playlists'
                : 'Browse music library and personal playlists'
            }
            className="flex items-center gap-1.5 rounded-xl border border-cyan-500/30 bg-cyan-950/30 hover:bg-cyan-500/20 disabled:opacity-40 disabled:hover:bg-cyan-950/30 px-2.5 py-1 text-xs font-medium text-cyan-200 transition-colors cursor-pointer"
          >
            <span>🎵</span>
            <span>Music Library</span>
          </button>
        </div>
      </div>

      {(showUrlInput || !isCollapsed) && (
        <div>
          {/* Expandable YouTube URL input bar */}
          {showUrlInput && (
            <div className="border-t border-cyan-500/15 px-4 py-2.5">
              <VoiceMusicUrlInputBar
                channelId={channelId}
                canManage={canControl}
                disabledReason={controlDisabledReason}
                onClose={() => setUrlInputChannelId(null)}
              />
            </div>
          )}

          {/* Main Track Display (when not collapsed) */}
          {!isCollapsed && (
        <div className="border-t border-cyan-500/15 bg-[#071019]/75 px-3 sm:px-4 py-3 space-y-2.5">
          <div className="flex items-center gap-3 min-h-12">
            {currentTrack ? (
              <>
                {/* Artwork / Vinyl Disc */}
                <div
                  className={`relative h-12 w-12 rounded-xl overflow-hidden border ${
                    isYouTube ? 'border-red-500/40 bg-[#1d141b]' : 'border-indigo-500/40 bg-[#181d29]'
                  } flex items-center justify-center shrink-0 shadow-md`}
                >
                  {currentTrack.thumbnailUrl && failedThumbnailUrl !== currentTrack.thumbnailUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={currentTrack.thumbnailUrl}
                      alt={currentTrack.title}
                      onError={() => setFailedThumbnailUrl(currentTrack.thumbnailUrl ?? null)}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div
                      className={`h-full w-full flex items-center justify-center ${
                        isPlaying ? 'animate-[spin_4s_linear_infinite]' : ''
                      }`}
                    >
                      <span className="text-xl">💿</span>
                    </div>
                  )}
                  {isYouTube && (
                    <span className="absolute bottom-0 right-0 rounded-tl bg-red-600 px-1 py-0.2 text-[8px] font-bold text-white leading-none">
                      YT
                    </span>
                  )}
                </div>

                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    <span className="text-sm font-semibold text-white truncate">
                      {currentTrack.title}
                    </span>
                    {isYouTube && (
                      <span className="rounded bg-red-500/20 border border-red-500/30 px-1.5 py-0.2 text-[10px] text-red-300 shrink-0 flex items-center gap-1 font-medium">
                        <span className="h-1.5 w-1.5 rounded-full bg-red-400" />
                        YT Music
                      </span>
                    )}
                    {channelState?.startedBy && (
                      <span className="rounded bg-indigo-500/20 px-1.5 py-0.2 text-[10px] text-indigo-300 shrink-0">
                        added by {channelState.startedBy.name}
                      </span>
                    )}
                    {currentTrack.sourceUrl && (
                      <a
                        href={currentTrack.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open on YouTube"
                        className="text-xs text-[#8b95a7] hover:text-red-400 transition-colors shrink-0"
                      >
                        ↗
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => useVoiceMusicStore.getState().setAddToPlaylistTargetTrack(currentTrack)}
                      title="Add this song to a custom playlist"
                      className="rounded border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] text-[#8b95a7] hover:text-purple-300 px-1.5 py-0.2 text-[10px] transition-colors shrink-0 cursor-pointer"
                    >
                      + 📁
                    </button>
                  </div>
                  <div className="text-xs text-[#8b95a7] truncate flex items-center gap-2">
                    <span>{currentTrack.artist}</span>
                    {currentTrack.album && (
                      <>
                        <span>·</span>
                        <span className="truncate italic">{currentTrack.album}</span>
                      </>
                    )}
                  </div>
                </div>

                {/* Equalizer Visualizer Bars */}
                {isPlaying && (
                  <div className="flex items-end gap-1 h-5 px-2">
                    <div
                      className={`w-1 rounded-full animate-[pulse_0.6s_ease-in-out_infinite] h-3 ${
                        isYouTube ? 'bg-red-400' : 'bg-indigo-400'
                      }`}
                    />
                    <div
                      className={`w-1 rounded-full animate-[pulse_0.9s_ease-in-out_infinite_0.2s] h-5 ${
                        isYouTube ? 'bg-red-400' : 'bg-indigo-400'
                      }`}
                    />
                    <div
                      className={`w-1 rounded-full animate-[pulse_0.7s_ease-in-out_infinite_0.4s] h-4 ${
                        isYouTube ? 'bg-red-400' : 'bg-indigo-400'
                      }`}
                    />
                    <div
                      className={`w-1 rounded-full animate-[pulse_0.8s_ease-in-out_infinite_0.1s] h-2 ${
                        isYouTube ? 'bg-red-400' : 'bg-indigo-400'
                      }`}
                    />
                  </div>
                )}
              </>
            ) : (
              <>
                <div
                  aria-hidden="true"
                  className="relative h-12 w-12 rounded-xl overflow-hidden border border-dashed border-cyan-500/25 bg-[#0e1624] flex items-center justify-center shrink-0"
                >
                  <span className="text-xl opacity-45">🎵</span>
                </div>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    <span className="text-sm font-semibold text-white truncate">
                      No music currently playing
                    </span>
                  </div>
                  <div className="text-xs text-[#8b95a7] truncate">
                    Use Queue, Play URL, or Music Library above to start music for #{channelName}
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Progress Bar & Timers */}
          <div className="space-y-1">
            <div className="relative flex items-center">
              <input
                type="range"
                min={0}
                max={hasTrack && durationSec > 0 ? durationSec : 1}
                value={hasTrack && durationSec > 0 ? Math.floor(Math.min(displaySec, durationSec)) : 0}
                disabled={!canControlTrack}
                onPointerDown={(e) => {
                  if (!canControlTrack) return;
                  isDraggingRef.current = true;
                  try {
                    e.currentTarget.setPointerCapture(e.pointerId);
                  } catch {}
                }}
                onPointerUp={(e) => {
                  try {
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                      e.currentTarget.releasePointerCapture(e.pointerId);
                    }
                  } catch {}
                  handleSeekCommit();
                }}
                onPointerCancel={(e) => {
                  try {
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                      e.currentTarget.releasePointerCapture(e.pointerId);
                    }
                  } catch {}
                  handleSeekCommit();
                }}
                onChange={handleSeekChange}
                onKeyDown={(e) => {
                  if (!canControlTrack) return;
                  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                    isDraggingRef.current = true;
                  }
                }}
                onKeyUp={(e) => {
                  if (!canControlTrack) return;
                  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                    if (seekDebounceRef.current) clearTimeout(seekDebounceRef.current);
                    seekDebounceRef.current = setTimeout(() => {
                      handleSeekCommit();
                    }, 150);
                  }
                }}
                title={
                  controlDisabledReason ??
                  (!hasTrack ? 'No music currently playing' : 'Seek playback position')
                }
                className="w-full h-1.5 bg-[#232a3b] rounded-lg appearance-none cursor-pointer accent-indigo-500 disabled:opacity-60 disabled:cursor-not-allowed"
                style={{
                  background: `linear-gradient(to right, ${isYouTube ? '#ef4444' : '#6366f1'} ${progressPercent}%, #232a3b ${progressPercent}%)`,
                }}
              />
            </div>
            <div className="flex items-center justify-between text-[10px] text-[#6e778c] font-mono">
              <span>{formatDuration(displaySec)}</span>
              <span>{formatDuration(durationSec)}</span>
            </div>
          </div>

          {/* Playback Control Bar */}
          <div className="flex items-center justify-between pt-1 gap-2 flex-wrap">
            {/* Playback Buttons */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                disabled={!canShuffle}
                onClick={handleShuffleQueue}
                aria-label="Shuffle queue tracks"
                title={
                  controlDisabledReason ??
                  (!hasTrack
                    ? 'No music currently playing'
                    : queue.length < 2
                      ? 'Queue needs at least 2 tracks to shuffle'
                      : 'Shuffle queue tracks')
                }
                className={`flex items-center justify-center h-8 w-8 p-0.5 rounded-lg border disabled:opacity-40 disabled:cursor-not-allowed transition-all duration-300 cursor-pointer ${
                  shuffledFeedbackCount !== null
                    ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-300 shadow-[0_0_12px_rgba(16,185,129,0.3)] scale-105'
                    : 'border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] disabled:hover:bg-[#161a24] text-[#8b95a7] hover:text-white disabled:hover:text-[#8b95a7]'
                }`}
              >
                <ShuffleIcon
                  className={`h-full w-full transition-transform duration-300 ${
                    shuffledFeedbackCount !== null ? 'rotate-180' : ''
                  }`}
                />
              </button>

              <button
                type="button"
                disabled={!canControlTrack}
                onClick={() => {
                  if (!canControlTrack) return;
                  void executeMusicCommand(channelId, { action: 'previous' });
                }}
                aria-label="Previous track"
                title={
                  controlDisabledReason ??
                  (!hasTrack ? 'No music currently playing' : 'Previous track')
                }
                className="flex items-center justify-center h-8 w-8 p-0.5 rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] disabled:hover:bg-[#161a24] disabled:opacity-40 disabled:cursor-not-allowed text-white transition-colors cursor-pointer"
              >
                <PreviousIcon />
              </button>

              <button
                type="button"
                disabled={!canControlTrack}
                onClick={() => {
                  if (!canControlTrack) return;
                  void executeMusicCommand(channelId, {
                    action: isPlaying ? 'pause' : 'resume',
                  });
                }}
                title={
                  controlDisabledReason ??
                  (!hasTrack
                    ? 'No music currently playing'
                    : isPlaying
                      ? 'Pause'
                      : 'Resume')
                }
                className={`flex items-center justify-center gap-1.5 h-8 rounded-lg ${
                  isYouTube
                    ? 'bg-red-600 hover:bg-red-500 disabled:hover:bg-red-600'
                    : 'bg-indigo-600 hover:bg-indigo-500 disabled:hover:bg-indigo-600'
                } disabled:opacity-40 disabled:cursor-not-allowed px-3 text-xs font-semibold text-white shadow-md transition-colors cursor-pointer`}
              >
                {isPlaying ? (
                  <PauseIcon className="h-6 w-6 shrink-0" />
                ) : (
                  <PlayIcon className="h-6 w-6 shrink-0" />
                )}
                <span className="inline-grid text-center">
                  <span className="col-start-1 row-start-1">{isPlaying ? 'Pause' : 'Play'}</span>
                  <span className="col-start-1 row-start-1 invisible" aria-hidden="true">Pause</span>
                </span>
              </button>

              <button
                type="button"
                disabled={!canSkip}
                onClick={() => {
                  if (!canSkip) return;
                  void executeMusicCommand(channelId, { action: 'skip' });
                }}
                aria-label="Skip track"
                title={
                  controlDisabledReason ??
                  (!hasTrack
                    ? 'No music currently playing'
                    : queue.length === 0
                      ? 'No upcoming tracks in queue'
                      : 'Skip track')
                }
                className="flex items-center justify-center h-8 w-8 p-0.5 rounded-lg border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] disabled:hover:bg-[#161a24] disabled:opacity-40 disabled:cursor-not-allowed text-white transition-colors cursor-pointer"
              >
                <NextIcon />
              </button>

              <button
                type="button"
                disabled={!canControlTrack}
                onClick={() => {
                  if (!canControlTrack) return;
                  void executeMusicCommand(channelId, { action: 'stop' });
                }}
                aria-label="Stop playback"
                title={
                  controlDisabledReason ??
                  (!hasTrack ? 'No music currently playing' : 'Stop playback')
                }
                className="flex items-center justify-center h-8 w-8 p-0.5 rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 disabled:hover:bg-rose-500/10 disabled:opacity-40 disabled:cursor-not-allowed text-rose-300 hover:text-rose-200 disabled:hover:text-rose-300 transition-colors cursor-pointer"
              >
                <StopIcon />
              </button>

              {shuffledFeedbackCount !== null && (
                <span
                  role="status"
                  aria-live="polite"
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-300 shadow-sm transition-all duration-300"
                >
                  <svg
                    className="h-3.5 w-3.5 shrink-0"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M5 13l4 4L19 7" />
                  </svg>
                  <span>Shuffled {shuffledFeedbackCount} tracks</span>
                </span>
              )}
            </div>

            {/* Individual Volume Slider */}
            <div className="flex items-center gap-2 rounded-xl border border-[#232a3b] bg-[#161a24] px-3 py-1 text-xs">
              <button
                type="button"
                onClick={toggleMusicMute}
                title={musicMuted ? 'Unmute music' : 'Mute music'}
                className="text-[#8b95a7] hover:text-white transition-colors cursor-pointer"
              >
                {musicMuted || musicVolume === 0 ? '🔇' : musicVolume < 50 ? '🔉' : '🔊'}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                value={musicMuted ? 0 : musicVolume}
                onChange={(e) => {
                  if (musicMuted) toggleMusicMute();
                  setMusicVolume(Number(e.target.value));
                }}
                className={`w-20 sm:w-28 ${isYouTube ? 'accent-red-500' : 'accent-indigo-500'} cursor-pointer`}
              />
              <span className="w-8 text-right font-mono text-[11px] text-[#c2c9d6]">
                {musicMuted ? '0%' : `${musicVolume}%`}
              </span>
              <span
                className="text-[10px] text-[#5e6778] hidden sm:inline border-l border-[#232a3b] pl-2"
                title="This slider only changes the music volume for your own ears"
              >
                Your Volume
              </span>
            </div>
          </div>
        </div>
      )}
        </div>
      )}
    </div>

      {/* Library Browser Modal */}
      <VoiceMusicLibraryModal channelId={channelId} />

      {/* Queue Drawer Modal */}
      <VoiceMusicQueueDrawer channelId={channelId} />

      {/* Add To Playlist Modal */}
      <VoiceMusicAddToPlaylistModal />

      {/* Save Queue As Playlist Modal */}
      <VoiceMusicSaveQueueModal queue={queue} currentTrack={currentTrack ?? null} />
    </>
  );
}

const EMPTY_LOCAL_FACETS: LocalMusicFacetsDTO = {
  genres: [],
  albums: [],
  folders: [],
  hasRootFolderTracks: false,
  hasNoAlbumTracks: false,
  hasNoGenreTracks: false,
};

interface MusicLibraryApiResponse {
  tracks: VoiceMusicTrackDTO[];
  localTracks?: VoiceMusicTrackDTO[];
  recentTracks?: VoiceMusicTrackDTO[];
  facets?: LocalMusicFacetsDTO;
  totalLocal?: number;
  totalRecent?: number;
  total: number;
  directory: string;
}

/**
 * Music Library Modal: Search, preview, and queue songs + YouTube URL / Playlist bar.
 * Cleanly separated into Local Files (on server disk) and Recent Streams (YouTube).
 */
function VoiceMusicLibraryModal({ channelId }: { channelId: string }) {
  const isLibraryOpen = useVoiceMusicStore((s) => s.isLibraryOpen);
  const setLibraryOpen = useVoiceMusicStore((s) => s.setLibraryOpen);
  const permissions = useGuildStore((s) => s.permissions);
  const self = useGuildStore((s) => s.self);
  const channels = useGuildStore((s) => s.channels);
  const channel = channels.find((c) => c.id === channelId);
  const channelName = channel?.name ?? 'this channel';
  const isInChannel = useVoiceMediaStore((s) => s.connectedChannelId === channelId);

  const members = useGuildStore((s) => s.members);
  const roles = useGuildStore((s) => s.roles);
  const hasMusicPermission = canControlChannelMusic(channel, self?.id, permissions, members, roles);
  const canControl = hasMusicPermission && isInChannel;
  const canManageGlobalLibrary = hasPermission(permissions, Permissions.MANAGE_VOICE_MUSIC);
  const controlDisabledReason = !hasMusicPermission
    ? 'Requires Play & Manage Voice Music permission'
    : !isInChannel
      ? `Join #${channelName} to control music`
      : undefined;

  const activeTab = useVoiceMusicStore((s) => s.activeLibraryTab);
  const setActiveTab = useVoiceMusicStore((s) => s.setActiveLibraryTab);
  const localSearchField = useVoiceMusicStore((s) => s.localSearchField);
  const setLocalSearchField = useVoiceMusicStore((s) => s.setLocalSearchField);
  const localSortBy = useVoiceMusicStore((s) => s.localSortBy);
  const setLocalSortBy = useVoiceMusicStore((s) => s.setLocalSortBy);
  const localSortOrder = useVoiceMusicStore((s) => s.localSortOrder);
  const toggleLocalSortOrder = useVoiceMusicStore((s) => s.toggleLocalSortOrder);
  const localGenreFilter = useVoiceMusicStore((s) => s.localGenreFilter);
  const setLocalGenreFilter = useVoiceMusicStore((s) => s.setLocalGenreFilter);
  const localAlbumFilter = useVoiceMusicStore((s) => s.localAlbumFilter);
  const setLocalAlbumFilter = useVoiceMusicStore((s) => s.setLocalAlbumFilter);
  const localFolderFilter = useVoiceMusicStore((s) => s.localFolderFilter);
  const setLocalFolderFilter = useVoiceMusicStore((s) => s.setLocalFolderFilter);
  const resetLocalFilters = useVoiceMusicStore((s) => s.resetLocalFilters);

  const [query, setQuery] = useState('');
  const [localTracks, setLocalTracks] = useState<VoiceMusicTrackDTO[]>([]);
  const [recentTracks, setRecentTracks] = useState<VoiceMusicTrackDTO[]>([]);
  const [facets, setFacets] = useState<LocalMusicFacetsDTO>(EMPTY_LOCAL_FACETS);
  const [totalLocal, setTotalLocal] = useState(0);
  const [totalRecent, setTotalRecent] = useState(0);
  const [totalPlaylists, setTotalPlaylists] = useState(0);
  const [directory, setDirectory] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [clearingRecent, setClearingRecent] = useState(false);
  const [queuingAll, setQueuingAll] = useState(false);
  const [queuedAllCount, setQueuedAllCount] = useState<number | null>(null);
  const queuedAllTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (queuedAllTimerRef.current) {
        clearTimeout(queuedAllTimerRef.current);
      }
    };
  }, []);

  const libraryRequestUrl = useMemo(() => {
    const params = new URLSearchParams();
    if (query.trim()) params.set('q', query.trim());
    if (localSearchField !== 'all') params.set('searchField', localSearchField);
    if (localGenreFilter) params.set('genre', localGenreFilter);
    if (localAlbumFilter) params.set('album', localAlbumFilter);
    if (localFolderFilter) params.set('folder', localFolderFilter);
    params.set('sortBy', localSortBy);
    params.set('sortOrder', localSortOrder);
    const qs = params.toString();
    return `/api/voice/music/library${qs ? `?${qs}` : ''}`;
  }, [
    query,
    localSearchField,
    localGenreFilter,
    localAlbumFilter,
    localFolderFilter,
    localSortBy,
    localSortOrder,
  ]);

  useEffect(() => {
    if (!isLibraryOpen) return;
    let cancelled = false;

    api
      .get<MusicLibraryApiResponse>(libraryRequestUrl)
      .then((res) => {
        if (!cancelled) {
          setLocalTracks(res.localTracks ?? res.tracks);
          setRecentTracks(res.recentTracks ?? []);
          setFacets(res.facets ?? EMPTY_LOCAL_FACETS);
          setTotalLocal(res.totalLocal ?? res.total);
          setTotalRecent(res.totalRecent ?? (res.recentTracks?.length ?? 0));
          setDirectory(res.directory);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });

    api
      .get<{ playlists: CustomPlaylistDTO[] }>('/api/voice/music/playlists')
      .then((res) => {
        if (!cancelled) {
          setTotalPlaylists(res.playlists?.length ?? 0);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [isLibraryOpen, libraryRequestUrl]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await api.post<{ success: boolean; count: number }>('/api/voice/music/refresh', {});
      const res = await api.get<MusicLibraryApiResponse>(libraryRequestUrl);
      setLocalTracks(res.localTracks ?? res.tracks);
      setRecentTracks(res.recentTracks ?? []);
      setFacets(res.facets ?? EMPTY_LOCAL_FACETS);
      setTotalLocal(res.totalLocal ?? res.total);
      setTotalRecent(res.totalRecent ?? (res.recentTracks?.length ?? 0));
    } catch {
      // ignore
    } finally {
      setRefreshing(false);
    }
  };

  const handleClearRecent = async () => {
    setClearingRecent(true);
    try {
      await api.post<{ success: boolean }>('/api/voice/music/recent/clear', {});
      setRecentTracks([]);
      setTotalRecent(0);
    } catch {
      // ignore
    } finally {
      setClearingRecent(false);
    }
  };

  const handlePlayNow = (track: VoiceMusicTrackDTO) => {
    if (!canControl) return;
    void executeMusicCommand(channelId, {
      action: 'play',
      trackId: track.id,
      track,
    });
  };

  const handleQueue = (track: VoiceMusicTrackDTO) => {
    if (!canControl) return;
    void executeMusicCommand(channelId, {
      action: 'queue_add',
      trackId: track.id,
      track,
    });
  };

  const handleQueueAll = async (tracksToQueue: VoiceMusicTrackDTO[]) => {
    if (!canControl || tracksToQueue.length === 0 || queuingAll) return;
    setQueuingAll(true);
    try {
      await executeMusicCommand(channelId, {
        action: 'queue_add',
        tracks: tracksToQueue,
      });
      setQueuedAllCount(tracksToQueue.length);
      if (queuedAllTimerRef.current) {
        clearTimeout(queuedAllTimerRef.current);
      }
      queuedAllTimerRef.current = setTimeout(() => {
        setQueuedAllCount(null);
      }, 2000);
    } finally {
      setQueuingAll(false);
    }
  };

  const sortedLocalTracks = useMemo(
    () =>
      filterAndSortLocalTracks(localTracks, {
        sortBy: localSortBy,
        sortOrder: localSortOrder,
      }),
    [localTracks, localSortBy, localSortOrder],
  );

  if (!isLibraryOpen) return null;

  const hasActiveLocalFilters = Boolean(
    query.trim() ||
      localSearchField !== 'all' ||
      localGenreFilter ||
      localAlbumFilter ||
      localFolderFilter,
  );
  const currentTracks = activeTab === 'local' ? sortedLocalTracks : recentTracks;

  const handleClearLocalFilters = () => {
    setQuery('');
    resetLocalFilters();
  };

  const searchFieldPlaceholder: Record<LocalMusicSearchField, string> = {
    all: 'Search local tracks by title, artist, album, genre, or folder...',
    title: 'Filter local tracks by title...',
    artist: 'Filter local tracks by artist...',
    album: 'Filter local tracks by album...',
    genre: 'Filter local tracks by genre...',
    folder: 'Filter local tracks by folder...',
  };

  return (
    <ModalBackdrop
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
      onClose={() => setLibraryOpen(false)}
    >
      <div
        className="w-full max-w-2xl h-[640px] max-h-[85vh] overflow-hidden rounded-2xl border border-[#232a3b] bg-[#11141c] p-5 shadow-2xl flex flex-col space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between shrink-0">
          <div className="space-y-0.5 min-w-0">
            <h3 className="text-base font-semibold text-white flex flex-wrap items-center gap-2">
              <span>🎵</span>
              <span>Music Library</span>
              <span className="text-xs font-normal text-[#8b95a7]">
                ({totalLocal} local · {totalRecent} recent · {totalPlaylists}{' '}
                {totalPlaylists === 1 ? 'playlist' : 'playlists'})
              </span>
              {!isInChannel && hasMusicPermission && (
                <span className="inline-flex items-center rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                  Join #{channelName} to play or queue
                </span>
              )}
            </h3>
            {activeTab === 'local' ? (
              <p className="text-xs text-[#6e778c] truncate max-w-lg">
                Folder: <span className="font-mono text-[#8b95a7]">{directory || 'server storage'}</span>
              </p>
            ) : activeTab === 'recent' ? (
              <p className="text-xs text-[#6e778c] truncate max-w-lg">
                Online audio streams resolved and cached for this session
              </p>
            ) : (
              <p className="text-xs text-[#6e778c] truncate max-w-lg">
                Custom personal and guild-shared playlists
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setLibraryOpen(false)}
            className="rounded-lg p-1.5 text-xs text-[#8b95a7] hover:text-white hover:bg-[#1a1f2c] cursor-pointer shrink-0"
          >
            ✕
          </button>
        </div>

        {/* Tab Selector & Action Buttons */}
        <div className="flex items-center justify-between gap-2 flex-wrap border-b border-[#232a3b] pb-2 shrink-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => setActiveTab('local')}
              className={`flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'local'
                  ? 'bg-indigo-600 text-white shadow'
                  : 'text-[#8b95a7] hover:text-white hover:bg-[#1a1f2c]'
              }`}
            >
              <span>📁</span>
              <span>Local Files</span>
              <span
                className={`rounded-full px-1.5 py-0.2 text-[10px] font-mono ${
                  activeTab === 'local'
                    ? 'bg-indigo-700/80 text-white'
                    : 'bg-[#1a1f2c] text-[#8b95a7]'
                }`}
              >
                {totalLocal}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('recent')}
              className={`flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'recent'
                  ? 'bg-red-600 text-white shadow'
                  : 'text-[#8b95a7] hover:text-white hover:bg-[#1a1f2c]'
              }`}
            >
              <span>🕒</span>
              <span>Recent Streams</span>
              <span
                className={`rounded-full px-1.5 py-0.2 text-[10px] font-mono ${
                  activeTab === 'recent'
                    ? 'bg-red-700/80 text-white'
                    : 'bg-[#1a1f2c] text-[#8b95a7]'
                }`}
              >
                {totalRecent}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('playlists')}
              className={`flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'playlists'
                  ? 'bg-purple-600 text-white shadow'
                  : 'text-[#8b95a7] hover:text-white hover:bg-[#1a1f2c]'
              }`}
            >
              <span>📂</span>
              <span>Playlists</span>
              <span
                className={`rounded-full px-1.5 py-0.2 text-[10px] font-mono ${
                  activeTab === 'playlists'
                    ? 'bg-purple-700/80 text-white'
                    : 'bg-[#1a1f2c] text-[#8b95a7]'
                }`}
              >
                {totalPlaylists}
              </span>
            </button>
          </div>

          {activeTab === 'local' && canManageGlobalLibrary && (
            <button
              type="button"
              disabled={refreshing}
              onClick={handleRefresh}
              title="Rescan music directory on server for new files"
              className="flex items-center gap-1.5 rounded-xl border border-[#232a3b] bg-[#161a24] hover:bg-[#1e2433] disabled:opacity-40 px-3 py-1.5 text-xs text-[#c2c9d6] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
            >
              <span className={refreshing ? 'animate-spin' : ''}>🔄</span>
              <span>{refreshing ? 'Scanning…' : 'Rescan Files'}</span>
            </button>
          )}
          {activeTab === 'recent' && totalRecent > 0 && canManageGlobalLibrary && (
            <button
              type="button"
              disabled={clearingRecent}
              onClick={handleClearRecent}
              title="Clear recent streams list"
              className="flex items-center gap-1.5 rounded-xl border border-[#2d2033] bg-[#1a1320] hover:bg-[#251b2e] disabled:opacity-40 px-2.5 py-1.5 text-xs text-rose-300 hover:text-rose-200 transition-colors cursor-pointer whitespace-nowrap"
            >
              <span>🗑️</span>
              <span>{clearingRecent ? 'Clearing…' : 'Clear Recent'}</span>
            </button>
          )}
        </div>

        {/* Content based on Active Tab */}
        {activeTab === 'playlists' ? (
          <VoiceMusicPlaylistsView
            canControlMusic={canControl}
            controlDisabledReason={controlDisabledReason}
            onTotalPlaylistsChange={setTotalPlaylists}
            onPlayPlaylist={(playlistId, shuffle) => {
              if (!canControl) return;
              void executeMusicCommand(channelId, {
                action: 'playlist_play',
                playlistId,
                customPlaylistId: playlistId,
                shuffle,
              });
              setLibraryOpen(false);
            }}
            onQueuePlaylist={(playlistId) => {
              if (!canControl) return;
              void executeMusicCommand(channelId, {
                action: 'playlist_add',
                playlistId,
                customPlaylistId: playlistId,
              });
            }}
          />
        ) : (
          <div className="flex-1 min-h-0 flex flex-col space-y-2.5 overflow-hidden">
            {/* Search Bar */}
            <div className="flex items-center gap-2 flex-wrap shrink-0">
              <div className="relative flex-1 min-w-[200px]">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-[#6e778c]">
                  🔍
                </span>
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={
                    activeTab === 'local'
                      ? searchFieldPlaceholder[localSearchField]
                      : 'Search recent streams by title or artist...'
                  }
                  className="w-full rounded-xl border border-[#232a3b] bg-[#161a24] pl-8 pr-7 py-2 text-xs text-white placeholder-[#5e6778] focus:border-indigo-500 focus:outline-hidden"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    title="Clear search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[#6e778c] hover:text-white cursor-pointer"
                  >
                    ✕
                  </button>
                )}
              </div>

              {activeTab === 'local' && (
                <select
                  aria-label="Search field"
                  value={localSearchField}
                  onChange={(e) => setLocalSearchField(e.target.value as LocalMusicSearchField)}
                  className="rounded-xl border border-[#232a3b] bg-[#161a24] px-2.5 py-2 text-xs text-[#c2c9d6] focus:border-indigo-500 focus:outline-hidden cursor-pointer shrink-0"
                >
                  <option value="all">All fields</option>
                  <option value="title">Title</option>
                  <option value="artist">Artist</option>
                  <option value="album">Album</option>
                  <option value="genre">Genre</option>
                  <option value="folder">Folder</option>
                </select>
              )}

              <button
                type="button"
                disabled={!canControl || loading || currentTracks.length === 0 || queuingAll}
                onClick={() => void handleQueueAll(currentTracks)}
                title={
                  !canControl
                    ? controlDisabledReason
                    : currentTracks.length === 0
                      ? 'No tracks to queue'
                      : `Add all ${currentTracks.length} shown ${currentTracks.length === 1 ? 'song' : 'songs'} to queue`
                }
                className={`rounded-xl border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${
                  queuedAllCount !== null
                    ? 'border-emerald-500/40 bg-emerald-600/25 text-emerald-200'
                    : 'border-indigo-500/40 bg-indigo-600/25 hover:bg-indigo-600/40 text-indigo-100'
                }`}
              >
                {queuedAllCount !== null
                  ? `✓ Queued ${queuedAllCount}`
                  : queuingAll
                    ? 'Queuing…'
                    : `+ Queue All (${currentTracks.length})`}
              </button>
            </div>

            {/* Local Files Sort & Facet Filters */}
            {activeTab === 'local' && (
              <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                <div className="flex items-center rounded-lg border border-[#232a3b] bg-[#161a24] overflow-hidden">
                  <select
                    aria-label="Sort local tracks by"
                    value={localSortBy}
                    onChange={(e) => setLocalSortBy(e.target.value as LocalMusicSortBy)}
                    className="bg-transparent px-2 py-1 text-[11px] text-[#c2c9d6] focus:outline-hidden cursor-pointer"
                  >
                    <option value="title" className="bg-[#161a24]">Sort: Title</option>
                    <option value="artist" className="bg-[#161a24]">Sort: Artist</option>
                    <option value="album" className="bg-[#161a24]">Sort: Album</option>
                    <option value="genre" className="bg-[#161a24]">Sort: Genre</option>
                    <option value="folder" className="bg-[#161a24]">Sort: Folder</option>
                    <option value="duration" className="bg-[#161a24]">Sort: Duration</option>
                  </select>
                  <button
                    type="button"
                    onClick={toggleLocalSortOrder}
                    title={
                      localSortBy === 'duration'
                        ? localSortOrder === 'asc'
                          ? 'Shortest first (click for longest first)'
                          : 'Longest first (click for shortest first)'
                        : localSortOrder === 'asc'
                          ? 'Ascending A–Z (click for Z–A)'
                          : 'Descending Z–A (click for A–Z)'
                    }
                    className="border-l border-[#232a3b] px-2 py-1 text-[11px] font-medium text-[#c2c9d6] hover:text-white hover:bg-[#1e2433] transition-colors cursor-pointer"
                  >
                    {localSortBy === 'duration'
                      ? localSortOrder === 'asc'
                        ? '↑ Short'
                        : '↓ Long'
                      : localSortOrder === 'asc'
                        ? '↑ A–Z'
                        : '↓ Z–A'}
                  </button>
                </div>

                <select
                  aria-label="Filter by folder"
                  value={localFolderFilter}
                  onChange={(e) => setLocalFolderFilter(e.target.value)}
                  className={`max-w-[140px] truncate rounded-lg border px-2 py-1 text-[11px] focus:border-indigo-500 focus:outline-hidden cursor-pointer ${
                    localFolderFilter
                      ? 'border-indigo-500/50 bg-indigo-950/40 text-indigo-200'
                      : 'border-[#232a3b] bg-[#161a24] text-[#c2c9d6]'
                  }`}
                >
                  <option value="" className="bg-[#161a24]">All Folders</option>
                  {facets.hasRootFolderTracks && (
                    <option value={LOCAL_MUSIC_ROOT_FOLDER_FILTER} className="bg-[#161a24]">
                      Root (/)
                    </option>
                  )}
                  {facets.folders.map((folder) => (
                    <option key={folder} value={folder} className="bg-[#161a24]">
                      📁 {folder}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filter by album"
                  value={localAlbumFilter}
                  onChange={(e) => setLocalAlbumFilter(e.target.value)}
                  className={`max-w-[140px] truncate rounded-lg border px-2 py-1 text-[11px] focus:border-indigo-500 focus:outline-hidden cursor-pointer ${
                    localAlbumFilter
                      ? 'border-indigo-500/50 bg-indigo-950/40 text-indigo-200'
                      : 'border-[#232a3b] bg-[#161a24] text-[#c2c9d6]'
                  }`}
                >
                  <option value="" className="bg-[#161a24]">All Albums</option>
                  {facets.albums.map((album) => (
                    <option key={album} value={album} className="bg-[#161a24]">
                      💿 {album}
                    </option>
                  ))}
                  {facets.hasNoAlbumTracks && facets.albums.length > 0 && (
                    <option value={LOCAL_MUSIC_NONE_FILTER} className="bg-[#161a24]">
                      No Album
                    </option>
                  )}
                </select>

                <select
                  aria-label="Filter by genre"
                  value={localGenreFilter}
                  onChange={(e) => setLocalGenreFilter(e.target.value)}
                  className={`max-w-[130px] truncate rounded-lg border px-2 py-1 text-[11px] focus:border-indigo-500 focus:outline-hidden cursor-pointer ${
                    localGenreFilter
                      ? 'border-indigo-500/50 bg-indigo-950/40 text-indigo-200'
                      : 'border-[#232a3b] bg-[#161a24] text-[#c2c9d6]'
                  }`}
                >
                  <option value="" className="bg-[#161a24]">All Genres</option>
                  {facets.genres.map((genre) => (
                    <option key={genre} value={genre} className="bg-[#161a24]">
                      🏷️ {genre}
                    </option>
                  ))}
                  {facets.hasNoGenreTracks && facets.genres.length > 0 && (
                    <option value={LOCAL_MUSIC_NONE_FILTER} className="bg-[#161a24]">
                      No Genre
                    </option>
                  )}
                </select>

                {hasActiveLocalFilters && (
                  <button
                    type="button"
                    onClick={handleClearLocalFilters}
                    className="rounded-lg border border-[#2d3548] bg-[#1a1f2c] hover:bg-[#232a3b] px-2 py-1 text-[11px] text-[#c2c9d6] hover:text-white transition-colors cursor-pointer"
                  >
                    Clear filters
                  </button>
                )}

                {totalLocal > 0 && (
                  <span className="ml-auto text-[10px] font-mono text-[#6e778c]">
                    {hasActiveLocalFilters
                      ? `${currentTracks.length} / ${totalLocal}`
                      : `${totalLocal} tracks`}
                  </span>
                )}
              </div>
            )}

            {/* Tracks List */}
            <div className="flex-1 min-h-0 overflow-y-auto space-y-1 pr-1">
              {loading ? (
                <div className="py-12 text-center text-xs text-[#8b95a7]">
                  Loading music tracks…
                </div>
              ) : currentTracks.length === 0 ? (
                <div className="py-10 text-center space-y-2">
                  <div className="text-3xl">{activeTab === 'local' ? '📂' : '🕒'}</div>
                  <div className="text-sm font-semibold text-white">
                    {activeTab === 'local' ? 'No local tracks found' : 'No recent streams'}
                  </div>
                  <p className="text-xs text-[#8b95a7] max-w-md mx-auto">
                    {activeTab === 'local' && hasActiveLocalFilters
                      ? 'No matching local tracks for your current search or filters.'
                      : query
                        ? 'No matching tracks for your search.'
                        : activeTab === 'local'
                          ? `Add audio files (.mp3, .wav, .ogg, .flac, .m4a) to ${directory || 'your music folder'} on the server, then click Rescan Files.`
                          : 'Paste a YouTube or YouTube Music song or playlist URL in the bar above to stream and save it to your recent list.'}
                  </p>
                  {activeTab === 'local' && hasActiveLocalFilters && (
                    <button
                      type="button"
                      onClick={handleClearLocalFilters}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#2d3548] bg-[#161a24] hover:bg-[#1e2433] px-3 py-1.5 text-xs text-white transition-colors cursor-pointer"
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              ) : (
                currentTracks.map((t) => {
                  const isYouTube =
                    t.sourceType === 'youtube' ||
                    Boolean(t.id && t.id.startsWith('yt-'));

                  return (
                    <div
                      key={t.id}
                      className="group flex items-center justify-between min-h-[56px] rounded-xl border border-transparent hover:border-[#232a3b] bg-[#141822]/40 hover:bg-[#161a24] px-2.5 py-2 transition-colors"
                    >
                      <div className="min-w-0 flex-1 pr-3 flex items-center gap-2.5">
                        {t.thumbnailUrl && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={t.thumbnailUrl}
                            alt=""
                            onError={(e) => {
                              e.currentTarget.style.display = 'none';
                            }}
                            className="h-9 w-9 rounded-lg object-cover shrink-0 border border-[#232a3b]"
                          />
                        )}
                        {/* Source / Format Badge */}
                        {isYouTube ? (
                          <span className="shrink-0 whitespace-nowrap rounded bg-red-600/20 text-red-400 border border-red-500/30 px-1.5 py-0.5 text-[9px] font-semibold">
                            ▶ YT
                          </span>
                        ) : (
                          <span className="shrink-0 whitespace-nowrap rounded bg-indigo-600/20 text-indigo-300 border border-indigo-500/30 px-1.5 py-0.5 text-[9px] font-mono font-medium uppercase">
                            {t.filename ? t.filename.split('.').pop() || 'FILE' : 'LOCAL'}
                          </span>
                        )}

                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-white truncate leading-4">
                            {t.title}
                          </div>
                          <div className="text-[11px] text-[#8b95a7] flex items-center gap-1.5 flex-nowrap overflow-hidden whitespace-nowrap leading-4">
                            <span className="truncate min-w-0">{t.artist}</span>
                            {t.album && (
                              <>
                                <span className="shrink-0">·</span>
                                <button
                                  type="button"
                                  disabled={activeTab !== 'local'}
                                  onClick={() =>
                                    setLocalAlbumFilter(
                                      localAlbumFilter.toLowerCase() === t.album!.toLowerCase()
                                        ? ''
                                        : t.album!,
                                    )
                                  }
                                  title={
                                    activeTab === 'local' ? `Filter by album: ${t.album}` : undefined
                                  }
                                  className={`italic truncate min-w-0 max-w-[140px] ${
                                    activeTab === 'local'
                                      ? 'hover:text-indigo-300 cursor-pointer'
                                      : ''
                                  }`}
                                >
                                  {t.album}
                                </button>
                              </>
                            )}
                            {activeTab === 'local' && t.genre && (
                              <button
                                type="button"
                                onClick={() =>
                                  setLocalGenreFilter(
                                    localGenreFilter.toLowerCase() === t.genre!.toLowerCase()
                                      ? ''
                                      : t.genre!,
                                  )
                                }
                                title={`Filter by genre: ${t.genre}`}
                                className="min-w-0 rounded bg-[#1b2130] hover:bg-indigo-600/30 border border-[#2a3348] px-1.5 py-0 text-[9px] leading-4 text-[#a5b0c4] hover:text-indigo-200 transition-colors cursor-pointer truncate max-w-[100px]"
                              >
                                {t.genre}
                              </button>
                            )}
                            {activeTab === 'local' && t.folder && (
                              <button
                                type="button"
                                onClick={() =>
                                  setLocalFolderFilter(
                                    localFolderFilter.toLowerCase() === t.folder!.toLowerCase()
                                      ? ''
                                      : t.folder!,
                                  )
                                }
                                title={`Filter by folder: ${t.folder}`}
                                className="min-w-0 rounded bg-[#161c28] hover:bg-indigo-600/30 border border-[#232a3b] px-1.5 py-0 text-[9px] leading-4 font-mono text-[#8b95a7] hover:text-indigo-200 transition-colors cursor-pointer truncate max-w-[120px]"
                              >
                                📁 {t.folder}
                              </button>
                            )}
                            <span className="shrink-0">·</span>
                            <span className="shrink-0 font-mono text-[10px]">
                              {formatDuration(t.durationSec)}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => useVoiceMusicStore.getState().setAddToPlaylistTargetTrack(t)}
                          title="Add to a custom playlist"
                          className="rounded-lg border border-purple-500/30 bg-purple-500/10 hover:bg-purple-500/20 px-2 py-1 text-xs text-purple-300 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          + Playlist
                        </button>

                        <button
                          type="button"
                          disabled={!canControl}
                          onClick={() => handleQueue(t)}
                          title={canControl ? 'Add to queue' : controlDisabledReason}
                          className="rounded-lg border border-[#232a3b] bg-[#1a1f2c] hover:bg-[#22293a] disabled:opacity-30 disabled:cursor-not-allowed px-2.5 py-1 text-xs text-[#c2c9d6] hover:text-white transition-colors cursor-pointer whitespace-nowrap"
                        >
                          + Queue
                        </button>

                        <button
                          type="button"
                          disabled={!canControl}
                          onClick={() => handlePlayNow(t)}
                          title={canControl ? 'Play immediately' : controlDisabledReason}
                          className="rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-30 disabled:cursor-not-allowed px-2.5 py-1 text-xs font-medium text-white transition-colors cursor-pointer whitespace-nowrap"
                        >
                          ▶ Play
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>
    </ModalBackdrop>
  );
}

/**
 * Queue Drawer Modal: View and manage upcoming songs.
 */
function VoiceMusicQueueDrawer({ channelId }: { channelId: string }) {
  const isQueueOpen = useVoiceMusicStore((s) => s.isQueueOpen);
  const setQueueOpen = useVoiceMusicStore((s) => s.setQueueOpen);
  const permissions = useGuildStore((s) => s.permissions);
  const self = useGuildStore((s) => s.self);
  const channels = useGuildStore((s) => s.channels);
  const voiceMusicStates = useGuildStore((s) => s.voiceMusicStates);
  const channel = channels.find((c) => c.id === channelId);
  const channelState = voiceMusicStates[channelId];
  const queue = channelState?.queue ?? [];
  const isInChannel = useVoiceMediaStore((s) => s.connectedChannelId === channelId);

  const members = useGuildStore((s) => s.members);
  const roles = useGuildStore((s) => s.roles);
  const canControl =
    canControlChannelMusic(channel, self?.id, permissions, members, roles) && isInChannel;
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);

  if (!isQueueOpen) return null;

  const handleRemove = (trackId: string) => {
    if (!canControl) return;
    void executeMusicCommand(channelId, {
      action: 'queue_remove',
      trackId,
    });
  };

  const handleClear = () => {
    if (!canControl) return;
    void executeMusicCommand(channelId, { action: 'queue_clear' });
  };

  const handlePlayQueuedTrack = (track: VoiceMusicTrackDTO, index: number) => {
    if (!canControl) return;
    void executeMusicCommand(channelId, {
      action: 'queue_play',
      trackId: track.id,
      index,
    });
  };

  const handleMoveQueueItem = (fromIndex: number, toIndex: number) => {
    if (!canControl || toIndex < 0 || toIndex >= queue.length || fromIndex === toIndex) return;
    void executeMusicCommand(channelId, {
      action: 'queue_reorder',
      fromIndex,
      toIndex,
    });
  };

  const handleDragStart = (idx: number) => {
    if (!canControl) return;
    setDraggedIndex(idx);
  };

  const handleDragOver = (e: React.DragEvent, idx: number) => {
    e.preventDefault();
    if (draggedIndex === null || draggedIndex === idx) return;
  };

  const handleDrop = (e: React.DragEvent, targetIdx: number) => {
    e.preventDefault();
    if (draggedIndex === null || draggedIndex === targetIdx) {
      setDraggedIndex(null);
      return;
    }
    handleMoveQueueItem(draggedIndex, targetIdx);
    setDraggedIndex(null);
  };

  return (
    <ModalBackdrop
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
      onClose={() => setQueueOpen(false)}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-[#232a3b] bg-[#11141c] p-5 shadow-2xl flex flex-col max-h-[75vh] space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="space-y-0.5">
            <h3 className="text-base font-semibold text-white flex items-center gap-2">
              <span>📜</span>
              <span>Voice Channel Queue</span>
              <span className="text-xs font-normal text-[#8b95a7]">
                ({queue.length} {queue.length === 1 ? 'song' : 'songs'})
              </span>
            </h3>
          </div>
          <div className="flex items-center gap-2">
            {queue.length > 0 && (
              <button
                type="button"
                onClick={() => useVoiceMusicStore.getState().setSaveQueueModalOpen(true)}
                title="Save current queue as a custom playlist"
                className="rounded-lg border border-purple-500/40 bg-purple-600/20 hover:bg-purple-600/30 px-2.5 py-1 text-xs font-semibold text-purple-200 transition-colors cursor-pointer flex items-center gap-1"
              >
                <span>💾</span>
                <span>Save as Playlist</span>
              </button>
            )}
            {queue.length > 0 && canControl && (
              <button
                type="button"
                onClick={handleClear}
                className="rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 py-1 text-xs text-rose-300 transition-colors cursor-pointer"
              >
                Clear Queue
              </button>
            )}
            <button
              type="button"
              onClick={() => setQueueOpen(false)}
              className="rounded-lg p-1.5 text-xs text-[#8b95a7] hover:text-white hover:bg-[#1a1f2c] cursor-pointer"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-[200px] overflow-y-auto space-y-1.5 pr-1">
          {queue.length === 0 ? (
            <div className="py-10 text-center space-y-1.5">
              <div className="text-2xl">💤</div>
              <div className="text-xs font-semibold text-white">Queue is empty</div>
              <p className="text-[11px] text-[#8b95a7]">
                Add songs from YouTube Music or the local library to keep the stream going.
              </p>
            </div>
          ) : (
            queue.map((t, index) => {
              const isYt =
                t.sourceType === 'youtube' || Boolean(t.id && t.id.startsWith('yt-'));
              const isFirst = index === 0;
              const isLast = index === queue.length - 1;

              return (
                <div
                  key={`${t.id}-${index}`}
                  draggable={canControl}
                  onDragStart={() => handleDragStart(index)}
                  onDragOver={(e) => handleDragOver(e, index)}
                  onDrop={(e) => handleDrop(e, index)}
                  onDragEnd={() => setDraggedIndex(null)}
                  onDoubleClick={(e) => {
                    if ((e.target as HTMLElement).closest('button')) return;
                    handlePlayQueuedTrack(t, index);
                  }}
                  title={
                    canControl
                      ? 'Double-click to play now · Drag to reorder'
                      : undefined
                  }
                  className={`group flex items-center justify-between rounded-xl border p-2.5 gap-2 transition-all select-none ${
                    draggedIndex === index
                      ? 'border-indigo-500 bg-indigo-950/40 opacity-50'
                      : canControl
                        ? 'border-[#1f2433] bg-[#0c0e14] hover:bg-[#161a24] hover:border-[#2a3348] cursor-pointer'
                        : 'border-[#1f2433] bg-[#0c0e14]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    {canControl && (
                      <span
                        className="text-xs text-[#6e778c] group-hover:text-white cursor-grab active:cursor-grabbing font-mono shrink-0 select-none"
                        title="Drag to reorder"
                      >
                        ⠿
                      </span>
                    )}
                    <span className="font-mono text-xs text-[#5e6778] w-5 text-right shrink-0">
                      {index + 1}.
                    </span>
                    {t.thumbnailUrl && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={t.thumbnailUrl}
                        alt=""
                        className="h-8 w-8 rounded-lg object-cover shrink-0"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-white truncate flex items-center gap-1.5">
                        <span className="truncate">{t.title}</span>
                        {isYt && (
                          <span className="rounded bg-red-600/20 px-1 py-0.2 text-[9px] text-red-300 font-bold shrink-0">
                            YT
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-[#8b95a7] truncate">
                        {t.artist} · {formatDuration(t.durationSec)}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => useVoiceMusicStore.getState().setAddToPlaylistTargetTrack(t)}
                      title="Add to a custom playlist"
                      className="rounded p-1 text-xs text-[#8b95a7] hover:text-purple-300 hover:bg-purple-500/10 cursor-pointer"
                    >
                      + 📁
                    </button>
                    {canControl && (
                      <>
                        <button
                          type="button"
                          disabled={isFirst}
                          onClick={() => handleMoveQueueItem(index, index - 1)}
                          title="Move up"
                          className="h-6 w-6 rounded flex items-center justify-center text-[10px] text-[#8b95a7] hover:text-white hover:bg-[#232a3b] disabled:opacity-20 cursor-pointer"
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          disabled={isLast}
                          onClick={() => handleMoveQueueItem(index, index + 1)}
                          title="Move down"
                          className="h-6 w-6 rounded flex items-center justify-center text-[10px] text-[#8b95a7] hover:text-white hover:bg-[#232a3b] disabled:opacity-20 cursor-pointer"
                        >
                          ▼
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemove(t.id)}
                          title="Remove from queue"
                          className="rounded-lg p-1 text-xs text-[#8b95a7] hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                        >
                          ✕
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {queue.length > 0 && canControl && (
          <div className="flex items-center justify-between text-xs text-[#6e778c] pt-2 border-t border-[#232a3b]">
            <span>💡 Double-click a song to play now · Drag handles or ▲/▼ to reorder</span>
          </div>
        )}
      </div>
    </ModalBackdrop>
  );
}
