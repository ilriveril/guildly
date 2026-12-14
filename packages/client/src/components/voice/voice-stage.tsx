'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_GUILD_LIMITS,
  Permissions,
  canMemberAccessChannel,
  canMoveVoiceMember,
  clampScreenShareFps,
  clampScreenShareResolution,
  hasPermission,
  isChannelManager,
  type ReceiveQualityMode,
  type ReceiveQualityTier,
  type VoiceParticipantState,
} from '@guildly/shared';
import { buildSelfViewer, resolveChannelPermissions } from '@/lib/channel-access';
import { useGuildStore } from '@/stores/guild-store';
import { useEntrySoundStore } from '@/stores/entry-sound-store';
import {
  useVoiceMediaStore,
  voiceController,
  type StageFeedRoleEntry,
} from '@/lib/webrtc-manager';

const DEFAULT_VOLUME = 100;
const MIN_VOLUME = 0;
const MAX_VOLUME = 200;

function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return DEFAULT_VOLUME;
  return Math.max(MIN_VOLUME, Math.min(MAX_VOLUME, Math.round(volume)));
}
import { audioAutoplayManager } from '@/lib/audio-autoplay-manager';
import { applySinkIdSafe, MultiSinkAudioBus } from '@/lib/audio-output-router';
import {
  getEffectiveOutputSinkIds,
  subscribeToAudioOutputDeviceChanges,
  useAudioDevicesStore,
} from '@/stores/audio-devices-store';
import {
  openUserSettingsTab,
} from '@/lib/desktop-bridge';
import { VoiceMusicAudioPlayer } from './voice-music-player';
import { VoiceWhiteboard } from './voice-whiteboard';
import { SoundboardDrawer } from './soundboard-drawer';
import { CameraEffectsPopover } from './camera-effects-popover';
import { ScreenShareQualityPopover } from './screen-share-quality-popover';
import { AudioDevicesPopover } from './audio-devices-panel';
import { StreamStatsBadge } from './stream-stats-overlay';
import { formatBitrate, formatResolutionShort } from '@/lib/stream-stats';
import { useSoundboardStore } from '@/stores/soundboard-store';
import { useCameraEffectsStore } from '@/stores/camera-effects-store';

type FeedKind = 'camera' | 'screen';
type PipCorner = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';

interface StageFeedItem {
  key: string;
  userId: string;
  kind: FeedKind;
  participant: VoiceParticipantState;
  displayName: string;
  avatarUrl: string | null | undefined;
  isMe: boolean;
  isStageHost: boolean;
  stream: MediaStream | null | undefined;
  hasActiveVideo: boolean;
  isLive: boolean;
  isWatched: boolean;
}

function getDynamicMediaGridClasses(count: number): string {
  if (count <= 1) return 'grid-cols-1 grid-rows-1';
  if (count === 2) return 'grid-cols-1 grid-rows-2 @[620px]:grid-cols-2 @[620px]:grid-rows-1';
  if (count === 3 || count === 4) return 'grid-cols-1 @[540px]:grid-cols-2 @[540px]:grid-rows-2';
  if (count <= 6) return 'grid-cols-2 @[760px]:grid-cols-3 @[760px]:grid-rows-2';
  return 'grid-cols-2 @[760px]:grid-cols-3 @[760px]:grid-rows-3';
}

function getDynamicMediaTileSpan(count: number, index: number): string {
  if (count === 3 && index === 2) {
    return '@[540px]:col-span-2 @[540px]:w-1/2 @[540px]:justify-self-center';
  }
  return '';
}

function MediaVideo({
  stream,
  muted = false,
  mirrored = false,
  className = '',
  onDoubleClick,
}: {
  stream: MediaStream | null | undefined;
  muted?: boolean;
  mirrored?: boolean;
  className?: string;
  onDoubleClick?: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const videoTracks = stream ? stream.getVideoTracks() : [];
    if (stream && videoTracks.length > 0) {
      el.srcObject = stream;
      const tryPlay = () => {
        void el.play().catch(() => undefined);
      };
      tryPlay();
      for (const track of videoTracks) {
        track.addEventListener('unmute', tryPlay);
      }
      return () => {
        for (const track of videoTracks) {
          track.removeEventListener('unmute', tryPlay);
        }
      };
    } else {
      el.srcObject = null;
    }
  }, [stream]);

  if (!stream || stream.getVideoTracks().length === 0) return null;

  return (
    <video
      ref={videoRef}
      autoPlay
      playsInline
      muted={muted}
      onDoubleClick={onDoubleClick}
      className={`${className}${mirrored ? ' -scale-x-100' : ''}`}
    />
  );
}

let voicePlaybackAudioCtx: AudioContext | null = null;
let voicePlaybackAudioBus: MultiSinkAudioBus | null = null;
let unregisterVoiceAudioCtx: (() => void) | null = null;

function getVoicePlaybackAudioBus(): { ctx: AudioContext; bus: MultiSinkAudioBus } | null {
  if (typeof window === 'undefined') return null;
  if (!voicePlaybackAudioCtx || voicePlaybackAudioCtx.state === 'closed') {
    unregisterVoiceAudioCtx?.();
    unregisterVoiceAudioCtx = null;
    voicePlaybackAudioBus?.dispose();
    voicePlaybackAudioBus = null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      voicePlaybackAudioCtx = new AudioCtx();
      voicePlaybackAudioBus = new MultiSinkAudioBus(voicePlaybackAudioCtx);
      unregisterVoiceAudioCtx = audioAutoplayManager.registerAudioContext(voicePlaybackAudioCtx);
    }
  }
  if (voicePlaybackAudioCtx && voicePlaybackAudioCtx.state === 'suspended') {
    void voicePlaybackAudioCtx.resume().catch(() => undefined);
  }
  if (!voicePlaybackAudioCtx || !voicePlaybackAudioBus) return null;
  return { ctx: voicePlaybackAudioCtx, bus: voicePlaybackAudioBus };
}

function RemotePeerAudio({
  stream,
  volume,
  deafened,
}: {
  stream: MediaStream;
  volume: number;
  deafened: boolean;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const volumeRef = useRef(volume);
  const deafenedRef = useRef(deafened);

  const syncAudioVolume = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    const clampedVol = clampVolume(volumeRef.current);
    const isDeafened = deafenedRef.current;
    const gainNode = gainNodeRef.current;
    const ctx = voicePlaybackAudioCtx;

    if (gainNode && ctx && ctx.state === 'running') {
      el.muted = isDeafened;
      el.volume = 0;
      gainNode.gain.value = isDeafened ? 0 : clampedVol / 100;
    } else {
      if (gainNode) {
        gainNode.gain.value = 0;
      }
      el.muted = isDeafened;
      el.volume = isDeafened ? 0 : Math.max(0, Math.min(1, clampedVol / 100));
    }
  }, []);

  useEffect(() => {
    volumeRef.current = volume;
    deafenedRef.current = deafened;
    syncAudioVolume();
    if (!deafened) {
      if (voicePlaybackAudioCtx && voicePlaybackAudioCtx.state === 'suspended') {
        void voicePlaybackAudioCtx.resume().catch(() => undefined);
      }
      const el = audioRef.current;
      if (el && el.paused && stream.getAudioTracks().some((t) => t.readyState === 'live')) {
        void el.play().catch(() => undefined);
      }
    }
  }, [volume, deafened, stream, syncAudioVolume]);

  useEffect(() => {
    const playback = getVoicePlaybackAudioBus();
    if (!playback) {
      syncAudioVolume();
      return;
    }

    const { ctx, bus } = playback;
    let sourceNode: MediaStreamAudioSourceNode | null = null;
    let gainNode: GainNode | null = null;

    try {
      sourceNode = ctx.createMediaStreamSource(stream);
      gainNode = ctx.createGain();
      sourceNode.connect(gainNode);
      gainNode.connect(bus.input);
      gainNodeRef.current = gainNode;
    } catch {
      gainNodeRef.current = null;
    }

    syncAudioVolume();

    const onStateChange = () => {
      syncAudioVolume();
    };
    ctx.addEventListener('statechange', onStateChange);

    return () => {
      ctx.removeEventListener('statechange', onStateChange);
      if (gainNodeRef.current === gainNode) {
        gainNodeRef.current = null;
      }
      try {
        sourceNode?.disconnect();
      } catch {}
      try {
        gainNode?.disconnect();
      } catch {}
    };
  }, [stream, syncAudioVolume]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;

    const unregister = audioAutoplayManager.registerElement(el);
    const syncFallbackSink = () => {
      void applySinkIdSafe(el, getEffectiveOutputSinkIds()[0] ?? '');
    };
    syncFallbackSink();
    const unsubOutputSink = subscribeToAudioOutputDeviceChanges(syncFallbackSink);

    el.srcObject = stream;
    syncAudioVolume();

    const tryPlay = async () => {
      try {
        await el.play();
        audioAutoplayManager.markUnblocked();
      } catch (err: unknown) {
        const error = err as { name?: string };
        if (error?.name === 'NotAllowedError') {
          audioAutoplayManager.markBlocked();
        }
      }
    };

    void tryPlay();

    const audioTracks = stream.getAudioTracks();
    for (const track of audioTracks) {
      track.addEventListener('unmute', tryPlay);
    }

    const onPlaying = () => {
      audioAutoplayManager.markUnblocked();
    };

    const onPause = () => {
      if (!deafenedRef.current && stream.getAudioTracks().some((t) => t.readyState === 'live')) {
        void tryPlay();
      }
    };

    el.addEventListener('playing', onPlaying);
    el.addEventListener('pause', onPause);

    return () => {
      unregister();
      unsubOutputSink();
      el.removeEventListener('playing', onPlaying);
      el.removeEventListener('pause', onPause);
      for (const track of audioTracks) {
        track.removeEventListener('unmute', tryPlay);
      }
    };
  }, [stream, syncAudioVolume]);

  return (
    <audio
      ref={audioRef}
      autoPlay
      playsInline
      className="sr-only pointer-events-none"
      style={{ position: 'fixed', left: -9999, top: -9999, width: 1, height: 1, opacity: 0 }}
    />
  );
}

/**
 * Persistent background audio renderer mounted at the workspace root so voice audio
 * and screen-share audio stay active even while browsing text channels, DMs, or #project-board.
 */
export function VoiceAudioRenderer() {
  const remoteAudioStreams = useVoiceMediaStore((s) => s.remoteAudioStreams);
  const remoteScreenAudioStreams = useVoiceMediaStore((s) => s.remoteScreenAudioStreams);
  const watchedFeeds = useVoiceMediaStore((s) => s.watchedFeeds);
  const peerVolumes = useVoiceMediaStore((s) => s.peerVolumes);
  const peerScreenVolumes = useVoiceMediaStore((s) => s.peerScreenVolumes);
  const deafened = useVoiceMediaStore((s) => s.deafened);
  const autoplayBlocked = useVoiceMediaStore((s) => s.autoplayBlocked);
  const connectedChannelId = useVoiceMediaStore((s) => s.connectedChannelId);
  const soundboardOpen = useSoundboardStore((s) => s.isOpen);
  const setSoundboardOpen = useSoundboardStore((s) => s.setOpen);

  useEffect(() => {
    if (!connectedChannelId && soundboardOpen) {
      setSoundboardOpen(false);
    }
  }, [connectedChannelId, soundboardOpen, setSoundboardOpen]);

  return (
    <>
      {autoplayBlocked && (
        <div
          role="alert"
          onClick={() => void audioAutoplayManager.unlock()}
          className="fixed top-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 rounded-2xl border border-amber-500/50 bg-[#16120d]/95 px-4 py-2.5 shadow-2xl backdrop-blur-md text-xs text-amber-200 cursor-pointer animate-in fade-in slide-in-from-top-2 duration-200 hover:bg-[#201a12] transition-colors"
        >
          <span className="text-base select-none">🔇</span>
          <div>
            <span className="font-semibold text-amber-100">Audio playback was blocked by your browser.</span>
            <span className="ml-1 text-amber-300/80">Click anywhere to enable voice audio.</span>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void audioAutoplayManager.unlock();
            }}
            className="ml-2 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 px-3 py-1 text-[11px] font-semibold text-amber-100 cursor-pointer transition-colors"
          >
            Enable Audio
          </button>
        </div>
      )}
      {Object.entries(remoteAudioStreams).map(([userId, stream]) => (
        <RemotePeerAudio
          key={`mic:${userId}`}
          stream={stream}
          volume={peerVolumes[userId] ?? DEFAULT_VOLUME}
          deafened={deafened}
        />
      ))}
      {Object.entries(remoteScreenAudioStreams)
        .filter(([userId]) => Boolean(watchedFeeds[`${userId}:screen`]))
        .map(([userId, stream]) => (
          <RemotePeerAudio
            key={`screen:${userId}`}
            stream={stream}
            volume={peerScreenVolumes[userId] ?? DEFAULT_VOLUME}
            // Screen share audio has its own per-stream volume slider; Deafen only mutes peer mic input.
            deafened={false}
          />
        ))}
      <VoiceMusicAudioPlayer />
      {connectedChannelId && (
        <SoundboardDrawer
          channelId={connectedChannelId}
          isOpen={soundboardOpen}
          onClose={() => setSoundboardOpen(false)}
        />
      )}
    </>
  );
}

function ParticipantModerationDropdown({
  channelId,
  targetUserId,
  displayName,
  serverMuted,
}: {
  channelId: string;
  targetUserId: string;
  displayName: string;
  serverMuted?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [clearingEntryClip, setClearingEntryClip] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const channels = useGuildStore((s) => s.channels);
  const roles = useGuildStore((s) => s.roles);
  const self = useGuildStore((s) => s.self);
  const permissions = useGuildStore((s) => s.permissions);
  const targetMember = useGuildStore((s) => s.members[targetUserId]);
  const clearMemberEntrySound = useEntrySoundStore((s) => s.clearMemberEntrySound);
  const sourceChannel = channels.find((c) => c.id === channelId);
  const isHost = isChannelManager(sourceChannel, self?.id, permissions);
  const movableTargets =
    sourceChannel && targetMember
      ? channels.filter(
          (c) =>
            c.type === 'VOICE_STAGE' &&
            c.id !== channelId &&
            canMoveVoiceMember(sourceChannel, c, self?.id, permissions) &&
            canMemberAccessChannel(
              {
                userId: targetUserId,
                roleIds: targetMember.roleIds,
                isBot: Boolean(targetMember.user.isBot),
              },
              c,
              roles,
            ),
        )
      : [];
  const canClearEntryClip =
    isHost &&
    Boolean(targetMember?.hasEntrySound) &&
    (hasPermission(permissions, Permissions.MODERATE_MEMBERS) ||
      hasPermission(permissions, Permissions.MANAGE_SOUNDBOARD));

  useEffect(() => {
    if (!open) return;
    function handleClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  if (!isHost && movableTargets.length === 0) return null;

  return (
    <div className="relative z-30 inline-block" ref={menuRef} onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        title="Host Moderation Controls"
        onClick={() => setOpen((v) => !v)}
        className="h-6 w-6 rounded-lg bg-black/70 hover:bg-[#232a3b] text-[#8b95a7] hover:text-white flex items-center justify-center text-xs transition-colors cursor-pointer border border-transparent hover:border-[#323c54]"
      >
        •••
      </button>

      {open && (
        <div className="absolute right-0 bottom-full mb-1.5 z-40 w-48 rounded-xl border border-[#232a3b] bg-[#11141c] p-1.5 shadow-2xl backdrop-blur-md text-xs">
          <div className="px-2 py-1 text-[10px] font-semibold text-[#8b95a7] uppercase tracking-wider truncate">
            {displayName}
          </div>
          {isHost && (
            <>
              <button
                type="button"
                onClick={() => {
                  voiceController.moderateParticipant(
                    channelId,
                    targetUserId,
                    serverMuted ? 'server_unmute' : 'server_mute',
                  );
                  setOpen(false);
                }}
                className={`w-full text-left px-2 py-1.5 rounded-lg flex items-center gap-2 cursor-pointer transition-colors ${
                  serverMuted
                    ? 'text-emerald-400 hover:bg-emerald-500/10'
                    : 'text-amber-400 hover:bg-amber-500/10'
                }`}
              >
                <span>{serverMuted ? '🔊' : '🔇'}</span>
                <span>{serverMuted ? 'Server Unmute' : 'Server Mute'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  voiceController.moderateParticipant(channelId, targetUserId, 'disconnect');
                  setOpen(false);
                }}
                className="w-full text-left px-2 py-1.5 rounded-lg flex items-center gap-2 text-rose-400 hover:bg-rose-500/10 cursor-pointer transition-colors"
              >
                <span>☎️</span>
                <span>Disconnect</span>
              </button>
            </>
          )}
          {movableTargets.length > 0 && (
            <>
              {isHost && <div className="my-1 border-t border-[#232a3b]" />}
              <div className="px-2 py-0.5 text-[10px] font-medium text-[#7e96b3]">
                Move to…
              </div>
              <div className="max-h-36 overflow-y-auto space-y-0.5">
                {movableTargets.map((dest) => (
                  <button
                    key={dest.id}
                    type="button"
                    onClick={() => {
                      voiceController.moveParticipant(channelId, targetUserId, dest.id);
                      setOpen(false);
                    }}
                    className="w-full text-left px-2 py-1.5 rounded-lg flex items-center gap-2 text-cyan-200 hover:bg-emerald-500/15 hover:text-emerald-200 cursor-pointer transition-colors"
                  >
                    <span className="text-[11px] shrink-0">🎙️</span>
                    <span className="truncate flex-1">{dest.name}</span>
                    {dest.isPrivate && (
                      <span className="text-[10px] text-cyan-300/70 shrink-0">🔒</span>
                    )}
                  </button>
                ))}
              </div>
            </>
          )}
          {canClearEntryClip && (
            <button
              type="button"
              disabled={clearingEntryClip}
              onClick={async () => {
                setClearingEntryClip(true);
                try {
                  await clearMemberEntrySound(targetUserId);
                  setOpen(false);
                } catch {
                  // ignore
                } finally {
                  setClearingEntryClip(false);
                }
              }}
              className="w-full text-left px-2 py-1.5 rounded-lg flex items-center gap-2 text-amber-300 hover:bg-amber-500/10 disabled:opacity-40 cursor-pointer transition-colors"
            >
              <span>🔕</span>
              <span>{clearingEntryClip ? 'Clearing…' : 'Clear Entry Clip'}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const NEXT_PIP_CORNER: Record<PipCorner, PipCorner> = {
  'bottom-right': 'bottom-left',
  'bottom-left': 'top-left',
  'top-left': 'top-right',
  'top-right': 'bottom-right',
};

const PIP_WIDTH_STORAGE_KEY = 'guildly:voice-pip-width';
const PIP_MIN_WIDTH = 220;
const PIP_DEFAULT_WIDTH = 340;
const PIP_MAX_WIDTH = 760;
const PIP_QUALITY_UPGRADE_THRESHOLD = 400;
const PIP_SIZE_PRESETS = [260, 340, 480, 640] as const;

function clampPipWidth(width: number, maxWidth = PIP_MAX_WIDTH): number {
  if (!Number.isFinite(width)) return PIP_DEFAULT_WIDTH;
  const effectiveMax = Math.max(PIP_MIN_WIDTH, maxWidth);
  return Math.round(Math.max(PIP_MIN_WIDTH, Math.min(effectiveMax, width)));
}

function loadStoredPipWidth(): number {
  if (typeof window === 'undefined') return PIP_DEFAULT_WIDTH;
  try {
    const raw = window.localStorage.getItem(PIP_WIDTH_STORAGE_KEY);
    if (!raw) return PIP_DEFAULT_WIDTH;
    return clampPipWidth(Number(raw));
  } catch {
    return PIP_DEFAULT_WIDTH;
  }
}

function saveStoredPipWidth(width: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PIP_WIDTH_STORAGE_KEY, String(clampPipWidth(width)));
  } catch {
    // ignore storage errors
  }
}

const PIP_RESIZE_HANDLE_CONFIG: Record<
  PipCorner,
  { posClass: string; cursorClass: string; gripRotateClass: string }
> = {
  'bottom-right': {
    posClass: 'top-0 left-0',
    cursorClass: 'cursor-nwse-resize',
    gripRotateClass: 'rotate-0',
  },
  'bottom-left': {
    posClass: 'top-0 right-0',
    cursorClass: 'cursor-nesw-resize',
    gripRotateClass: 'rotate-90',
  },
  'top-right': {
    posClass: 'bottom-0 left-0',
    cursorClass: 'cursor-nesw-resize',
    gripRotateClass: '-rotate-90',
  },
  'top-left': {
    posClass: 'bottom-0 right-0',
    cursorClass: 'cursor-nwse-resize',
    gripRotateClass: 'rotate-180',
  },
};

export function VoiceStage({ channelId }: { channelId: string }) {
  const channels = useGuildStore((s) => s.channels);
  const voiceStates = useGuildStore((s) => s.voiceStates);
  const members = useGuildStore((s) => s.members);
  const roles = useGuildStore((s) => s.roles);
  const self = useGuildStore((s) => s.self);
  const permissions = useGuildStore((s) => s.permissions);
  const voiceWhiteboards = useGuildStore((s) => s.voiceWhiteboards);

  const currentChannel = channels.find((c) => c.id === channelId);
  const channelPerms = resolveChannelPermissions(
    permissions,
    currentChannel,
    buildSelfViewer(self, members, roles),
  );
  const isHost = isChannelManager(currentChannel, self?.id, permissions);
  const canModerateParticipants =
    isHost || hasPermission(permissions, Permissions.MODERATE_MEMBERS);

  const connectedChannelId = useVoiceMediaStore((s) => s.connectedChannelId);
  const muted = useVoiceMediaStore((s) => s.muted);
  const deafened = useVoiceMediaStore((s) => s.deafened);
  const serverMuted = useVoiceMediaStore((s) => s.serverMuted);
  const videoEnabled = useVoiceMediaStore((s) => s.videoEnabled);
  const screenSharing = useVoiceMediaStore((s) => s.screenSharing);
  const micWarning = useVoiceMediaStore((s) => s.micWarning);
  const localVideoStream = useVoiceMediaStore((s) => s.localVideoStream);
  const localScreenStream = useVoiceMediaStore((s) => s.localScreenStream);
  const remoteVideoStreams = useVoiceMediaStore((s) => s.remoteVideoStreams);
  const remoteScreenStreams = useVoiceMediaStore((s) => s.remoteScreenStreams);
  const watchedFeeds = useVoiceMediaStore((s) => s.watchedFeeds);
  const receiveQualityMode = useVoiceMediaStore((s) => s.receiveQualityMode);
  const setReceiveQualityMode = useVoiceMediaStore((s) => s.setReceiveQualityMode);
  const browserSaveData = useVoiceMediaStore((s) => s.browserSaveData);
  const requestedFeedTiers = useVoiceMediaStore((s) => s.requestedFeedTiers);
  const showStreamStats = useVoiceMediaStore((s) => s.showStreamStats);
  const toggleShowStreamStats = useVoiceMediaStore((s) => s.toggleShowStreamStats);
  const streamStats = useVoiceMediaStore((s) => s.streamStats);
  const peerVolumes = useVoiceMediaStore((s) => s.peerVolumes);
  const peerScreenVolumes = useVoiceMediaStore((s) => s.peerScreenVolumes);
  const whiteboardOpen = useVoiceMediaStore((s) => s.whiteboardOpen);
  const setWhiteboardOpen = useVoiceMediaStore((s) => s.setWhiteboardOpen);
  const effectiveDataSaver =
    receiveQualityMode === 'data-saver' || (receiveQualityMode === 'auto' && browserSaveData);

  const [spotlightTarget, setSpotlightTarget] = useState<{
    channelId: string;
    userId: string;
    kind: FeedKind;
  } | null>(null);
  const [streamsMenuOpen, setStreamsMenuOpen] = useState(false);
  const streamsMenuRef = useRef<HTMLDivElement | null>(null);
  const pendingFullscreenRef = useRef(false);

  const [effectsMenuLocation, setEffectsMenuLocation] = useState<'dock' | 'fullscreen' | null>(null);
  const [screenMenuLocation, setScreenMenuLocation] = useState<'dock' | 'fullscreen' | null>(null);
  const [audioMenuLocation, setAudioMenuLocation] = useState<
    'dock-input' | 'dock-output' | 'fullscreen-input' | 'fullscreen-output' | null
  >(null);
  const outputDeviceIds = useAudioDevicesStore((s) => s.outputDeviceIds);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showFsOverlay, setShowFsOverlay] = useState(true);

  const openAudioSettings = () => {
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    }
    openUserSettingsTab('audio');
  };

  const cameraEffect = useCameraEffectsStore((s) => s.effect);
  const screenResolution = useCameraEffectsStore((s) => s.screenResolution);
  const screenFps = useCameraEffectsStore((s) => s.screenFps);
  const mirrorPreview = useCameraEffectsStore((s) => s.mirrorPreview);
  const guildLimits = useGuildStore((s) => s.guild?.limits) ?? DEFAULT_GUILD_LIMITS;
  const effectiveScreenRes = clampScreenShareResolution(
    screenResolution,
    guildLimits.maxScreenShareResolution,
  );
  const effectiveScreenFps = clampScreenShareFps(screenFps, guildLimits.maxScreenShareFps);
  const screenQualityLabel =
    effectiveScreenRes === 'source'
      ? `Source · ${effectiveScreenFps}fps`
      : `${effectiveScreenRes} · ${effectiveScreenFps}fps`;

  // Full Screen Picture-in-Picture (PiP) state
  const [pipCorner, setPipCorner] = useState<PipCorner>('bottom-right');
  const [pipHidden, setPipHidden] = useState(false);
  const [pipSwapped, setPipSwapped] = useState(false);
  const [pipWidth, setPipWidth] = useState<number>(loadStoredPipWidth);
  const pipWidthRef = useRef<number>(pipWidth);
  const [isResizingPip, setIsResizingPip] = useState(false);
  const [pipDragOffset, setPipDragOffset] = useState<{ x: number; y: number } | null>(null);
  const pipDragStartRef = useRef<{ pointerId: number; startX: number; startY: number } | null>(
    null,
  );
  const pipResizeStartRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startWidth: number;
    maxWidth: number;
  } | null>(null);
  const pipCardRef = useRef<HTMLDivElement | null>(null);

  const recentTriggers = useSoundboardStore((s) => s.recentTriggers);
  const activeAvatarPulses = useSoundboardStore((s) => s.activeAvatarPulses);

  const channelWhiteboard = voiceWhiteboards[channelId];
  const hasWhiteboardActivity = Boolean(
    channelWhiteboard?.backgroundUrl ||
      (channelWhiteboard?.strokes && channelWhiteboard.strokes.length > 0) ||
      (channelWhiteboard?.texts && channelWhiteboard.texts.length > 0),
  );

  const spotlightContainerRef = useRef<HTMLDivElement | null>(null);
  const fsOverlayTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const canSpeak = hasPermission(channelPerms, Permissions.SPEAK_VOICE);
  const canStream = hasPermission(channelPerms, Permissions.STREAM_VIDEO);

  const participants = voiceStates.filter((v) => v.channelId === channelId);
  const isConnectedHere = connectedChannelId === channelId;
  const showWhiteboard = whiteboardOpen && isConnectedHere;

  // Build separate feed items (Screen Share tiles + Participant/Camera tiles)
  const screenFeedItems: StageFeedItem[] = [];
  const participantFeedItems: StageFeedItem[] = [];

  for (const p of participants) {
    const member = members[p.userId];
    const displayName = member?.nickname ?? member?.user.displayName ?? 'Member';
    const avatarUrl = member?.user.avatarUrl;
    const isMe = p.userId === self?.id;
    const isStageHost = isChannelManager(currentChannel, p.userId);

    if (p.screenSharing) {
      const scrKey = `${p.userId}:screen`;
      const isWatched = isConnectedHere && Boolean(watchedFeeds[scrKey]);
      const scrStream = !isWatched
        ? null
        : isMe
          ? localScreenStream
          : remoteScreenStreams[p.userId];
      screenFeedItems.push({
        key: scrKey,
        userId: p.userId,
        kind: 'screen',
        participant: p,
        displayName,
        avatarUrl,
        isMe,
        isStageHost,
        stream: scrStream,
        hasActiveVideo: Boolean(isWatched && scrStream && scrStream.getVideoTracks().length > 0),
        isLive: true,
        isWatched,
      });
    }

    const camKey = `${p.userId}:camera`;
    const isCamLive = Boolean(p.videoEnabled);
    const isCamWatched = isConnectedHere && isCamLive && Boolean(watchedFeeds[camKey]);
    const camStream = !isCamWatched
      ? null
      : isMe
        ? localVideoStream
        : remoteVideoStreams[p.userId];
    participantFeedItems.push({
      key: camKey,
      userId: p.userId,
      kind: 'camera',
      participant: p,
      displayName,
      avatarUrl,
      isMe,
      isStageHost,
      stream: camStream,
      hasActiveVideo: Boolean(isCamWatched && camStream && camStream.getVideoTracks().length > 0),
      isLive: isCamLive,
      isWatched: isCamWatched,
    });
  }

  const stageFeedItems: StageFeedItem[] = [...screenFeedItems, ...participantFeedItems];
  const liveMediaItems: StageFeedItem[] = stageFeedItems.filter((item) => item.isLive);
  const remoteLiveItems: StageFeedItem[] = liveMediaItems.filter((item) => !item.isMe);
  const selfLiveItems: StageFeedItem[] = liveMediaItems.filter((item) => item.isMe);
  const watchedMediaItems: StageFeedItem[] = liveMediaItems.filter((item) => item.isWatched);
  const unwatchedLiveItems: StageFeedItem[] = liveMediaItems.filter((item) => !item.isWatched);
  const unwatchedRemoteItems: StageFeedItem[] = unwatchedLiveItems.filter((item) => !item.isMe);
  const nonGridStripItems: StageFeedItem[] = stageFeedItems.filter((item) => !item.isWatched);
  const anyMediaActive = liveMediaItems.length > 0;
  const maxConcurrentStreams =
    guildLimits.maxConcurrentStreamsPerRoom ?? DEFAULT_GUILD_LIMITS.maxConcurrentStreamsPerRoom;

  const isStreamsMenuVisible =
    streamsMenuOpen && anyMediaActive && isConnectedHere && !showWhiteboard;

  // Close the Streams selector popover on outside click or Escape.
  useEffect(() => {
    if (!isStreamsMenuVisible) return;
    function onPointerDown(e: MouseEvent) {
      if (streamsMenuRef.current && !streamsMenuRef.current.contains(e.target as Node)) {
        setStreamsMenuOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setStreamsMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [isStreamsMenuVisible]);

  useEffect(() => {
    if (!isStreamsMenuVisible) return;
    return voiceController.acquireStatsPolling();
  }, [isStreamsMenuVisible]);

  // Resolve active spotlight item:
  // Screen shares and cameras require explicit opt-in watching and stay out of Spotlight until clicked.
  // If the focused feed stops, is unwatched, or the user switches channels, return gracefully.
  const findMatchingItem = (
    target: { channelId: string; userId: string; kind: FeedKind } | null,
  ) => {
    if (!target || target.channelId !== channelId) return null;
    const match = stageFeedItems.find(
      (item) => item.userId === target.userId && item.kind === target.kind,
    );
    if (!match || !match.isLive || !match.isWatched) return null;
    return match;
  };

  const defaultWatchedMediaItem =
    watchedMediaItems.find((item) => item.kind === 'screen' && !item.isMe) ??
    watchedMediaItems.find((item) => !item.isMe) ??
    watchedMediaItems[0] ??
    null;

  const activeSpotlightItem: StageFeedItem | null = isConnectedHere
    ? findMatchingItem(spotlightTarget)
    : null;

  // Determine whether the spotlighted user has BOTH screen share + camera active & watched (for Full Screen PiP)
  const spotlightPresenterId = activeSpotlightItem?.userId ?? null;
  const spotlightPresenterState = spotlightPresenterId
    ? participants.find((p) => p.userId === spotlightPresenterId)
    : undefined;
  const presenterScreenStream = spotlightPresenterId
    ? watchedFeeds[`${spotlightPresenterId}:screen`]
      ? spotlightPresenterId === self?.id
        ? localScreenStream
        : remoteScreenStreams[spotlightPresenterId]
      : null
    : null;
  const presenterCameraStream = spotlightPresenterId
    ? watchedFeeds[`${spotlightPresenterId}:camera`]
      ? spotlightPresenterId === self?.id
        ? localVideoStream
        : remoteVideoStreams[spotlightPresenterId]
      : null
    : null;

  const hasDualFeedsForPresenter = Boolean(
    spotlightPresenterState?.screenSharing &&
      spotlightPresenterState?.videoEnabled &&
      presenterScreenStream &&
      presenterScreenStream.getVideoTracks().length > 0 &&
      presenterCameraStream &&
      presenterCameraStream.getVideoTracks().length > 0,
  );

  // In Full Screen with dual feeds, allow swapping which feed is main vs. PiP
  const effectiveMainKind: FeedKind =
    isFullscreen && hasDualFeedsForPresenter && pipSwapped
      ? activeSpotlightItem?.kind === 'screen'
        ? 'camera'
        : 'screen'
      : (activeSpotlightItem?.kind ?? 'screen');

  const effectivePipKind: FeedKind = effectiveMainKind === 'screen' ? 'camera' : 'screen';

  const effectiveMainStream = activeSpotlightItem
    ? isFullscreen && hasDualFeedsForPresenter
      ? effectiveMainKind === 'screen'
        ? presenterScreenStream
        : presenterCameraStream
      : activeSpotlightItem.stream
    : null;

  const effectivePipStream =
    isFullscreen && hasDualFeedsForPresenter
      ? effectivePipKind === 'screen'
        ? presenterScreenStream
        : presenterCameraStream
      : null;

  const canRenderSpotlightStage = Boolean(activeSpotlightItem);

  // Compute current visual visibility role for every watched remote feed so the WebRTC controller
  // can send per-viewer adaptive quality hints (Spotlight/2-up -> High, 2x2 -> Med, 3x3/PiP/Strip -> Low, Hidden -> Paused).
  const stageFeedRoles: Record<string, StageFeedRoleEntry> | null = isConnectedHere ? {} : null;
  if (stageFeedRoles) {
    const remoteWatched = watchedMediaItems.filter((item) => !item.isMe);
    const gridCount = Math.max(1, watchedMediaItems.length);
    const mainKey =
      canRenderSpotlightStage && activeSpotlightItem
        ? `${activeSpotlightItem.userId}:${isFullscreen && hasDualFeedsForPresenter ? effectiveMainKind : activeSpotlightItem.kind}`
        : null;
    const pipKey =
      canRenderSpotlightStage && activeSpotlightItem && isFullscreen && hasDualFeedsForPresenter
        ? `${activeSpotlightItem.userId}:${effectivePipKind}`
        : null;

    for (const item of remoteWatched) {
      if (showWhiteboard) {
        stageFeedRoles[item.key] = { role: 'strip', gridCount: 1 };
      } else if (canRenderSpotlightStage && activeSpotlightItem) {
        if (item.key === mainKey) {
          stageFeedRoles[item.key] = { role: 'spotlight', gridCount: 1 };
        } else if (isFullscreen) {
          if (item.key === pipKey) {
            stageFeedRoles[item.key] = pipHidden
              ? { role: 'hidden', gridCount: 1 }
              : pipWidth >= PIP_QUALITY_UPGRADE_THRESHOLD
                ? { role: 'grid', gridCount: 4 }
                : { role: 'pip', gridCount: 1 };
          } else {
            stageFeedRoles[item.key] = { role: 'hidden', gridCount: 1 };
          }
        } else {
          stageFeedRoles[item.key] = { role: 'strip', gridCount: 1 };
        }
      } else {
        stageFeedRoles[item.key] = { role: 'grid', gridCount };
      }
    }
  }

  const stageFeedRolesSignature = stageFeedRoles
    ? Object.entries(stageFeedRoles)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${v.role}:${v.gridCount}`)
        .join('|')
    : '';

  const stageFeedRolesRef = useRef<Record<string, StageFeedRoleEntry> | null>(stageFeedRoles);
  useEffect(() => {
    stageFeedRolesRef.current = stageFeedRoles;
  });

  useEffect(() => {
    if (!isConnectedHere) {
      voiceController.clearStageFeedRoles(channelId);
      return;
    }
    if (stageFeedRolesRef.current) {
      voiceController.setStageFeedRoles(channelId, stageFeedRolesRef.current);
    }
  }, [channelId, isConnectedHere, stageFeedRolesSignature]);

  useEffect(() => {
    return () => {
      voiceController.clearStageFeedRoles(channelId);
    };
  }, [channelId]);

  // Sync fullscreen state with document events
  useEffect(() => {
    function onFsChange() {
      const isFs = Boolean(
        document.fullscreenElement ||
          (document as unknown as { webkitFullscreenElement?: Element }).webkitFullscreenElement,
      );
      setIsFullscreen(isFs);
      if (!isFs) {
        setPipSwapped(false);
        setPipDragOffset(null);
        pipResizeStartRef.current = null;
        setIsResizingPip(false);
      }
    }
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
    };
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const el = spotlightContainerRef.current;
    if (!el) return;

    const isFs = Boolean(
      document.fullscreenElement ||
        (document as unknown as { webkitFullscreenElement?: Element }).webkitFullscreenElement ||
        isFullscreen,
    );

    if (!isFs) {
      try {
        if (el.requestFullscreen) {
          await el.requestFullscreen();
        } else if (
          (el as unknown as { webkitRequestFullscreen?: () => Promise<void> })
            .webkitRequestFullscreen
        ) {
          await (
            el as unknown as { webkitRequestFullscreen: () => Promise<void> }
          ).webkitRequestFullscreen();
        } else {
          setIsFullscreen(true);
        }
      } catch {
        // Fallback to CSS viewport fullscreen
        setIsFullscreen(true);
      }
    } else {
      try {
        if (document.exitFullscreen && document.fullscreenElement) {
          await document.exitFullscreen();
        } else if (
          (document as unknown as { webkitExitFullscreen?: () => Promise<void> })
            .webkitExitFullscreen
        ) {
          await (
            document as unknown as { webkitExitFullscreen: () => Promise<void> }
          ).webkitExitFullscreen();
        }
      } catch {
        // ignore
      }
      setIsFullscreen(false);
      setPipSwapped(false);
      setPipDragOffset(null);
      pipResizeStartRef.current = null;
      setIsResizingPip(false);
    }
  }, [isFullscreen]);

  // Keyboard shortcut listener: F for fullscreen, Escape for CSS fullscreen exit
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && isFullscreen) {
        void toggleFullscreen();
      } else if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
        if (tag !== 'input' && tag !== 'textarea') {
          if (canRenderSpotlightStage) {
            e.preventDefault();
            void toggleFullscreen();
          }
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen, canRenderSpotlightStage, toggleFullscreen]);

  // Autohide controls in fullscreen on inactivity
  const handleFsMouseMove = () => {
    setShowFsOverlay(true);
    if (fsOverlayTimer.current) clearTimeout(fsOverlayTimer.current);
    fsOverlayTimer.current = setTimeout(() => {
      setShowFsOverlay(false);
    }, 2500);
  };

  const getMaxPipWidth = () => {
    const rect = spotlightContainerRef.current?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) {
      const byWidth = Math.floor(rect.width * 0.6);
      const byHeight = Math.floor(Math.max(120, rect.height - 160) * (16 / 9) * 0.72);
      return Math.max(PIP_MIN_WIDTH, Math.min(PIP_MAX_WIDTH, byWidth, byHeight));
    }
    return PIP_MAX_WIDTH;
  };

  // Drag & 4-corner snapping handlers for Full Screen PiP
  const handlePipPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, [data-pip-resize="true"]')) return;
    if (pipResizeStartRef.current) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    pipDragStartRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
    };
    setPipDragOffset({ x: 0, y: 0 });
  };

  const handlePipPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = pipDragStartRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    setPipDragOffset({
      x: e.clientX - drag.startX,
      y: e.clientY - drag.startY,
    });
  };

  const handlePipPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = pipDragStartRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    pipDragStartRef.current = null;

    const container = spotlightContainerRef.current;
    const card = pipCardRef.current;
    if (container && card) {
      const containerRect = container.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const centerX = cardRect.left + cardRect.width / 2;
      const centerY = cardRect.top + cardRect.height / 2;
      const isLeft = centerX < containerRect.left + containerRect.width / 2;
      const isTop = centerY < containerRect.top + containerRect.height / 2;
      const nextCorner: PipCorner = isTop
        ? isLeft
          ? 'top-left'
          : 'top-right'
        : isLeft
          ? 'bottom-left'
          : 'bottom-right';
      setPipCorner(nextCorner);
    }
    setPipDragOffset(null);
  };

  const handlePipResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const startWidth = pipCardRef.current?.getBoundingClientRect().width ?? pipWidthRef.current;
    const maxWidth = getMaxPipWidth();
    pipResizeStartRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startWidth,
      maxWidth,
    };
    setIsResizingPip(true);
  };

  const handlePipResizePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const resize = pipResizeStartRef.current;
    if (!resize || resize.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const isRightAnchored = pipCorner === 'bottom-right' || pipCorner === 'top-right';
    const isBottomAnchored = pipCorner === 'bottom-right' || pipCorner === 'bottom-left';
    const dx = isRightAnchored ? resize.startX - e.clientX : e.clientX - resize.startX;
    const dy = isBottomAnchored ? resize.startY - e.clientY : e.clientY - resize.startY;
    const dyAsWidth = dy * (16 / 9);
    const delta = Math.abs(dx) >= Math.abs(dyAsWidth) ? dx : dyAsWidth;
    const nextWidth = clampPipWidth(resize.startWidth + delta, resize.maxWidth);
    pipWidthRef.current = nextWidth;
    setPipWidth(nextWidth);
  };

  const handlePipResizePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const resize = pipResizeStartRef.current;
    if (!resize || resize.pointerId !== e.pointerId) return;
    e.stopPropagation();
    pipResizeStartRef.current = null;
    setIsResizingPip(false);
    saveStoredPipWidth(pipWidthRef.current);
  };

  const handleCyclePipSize = () => {
    const maxWidth = getMaxPipWidth();
    const presets = Array.from(
      new Set(PIP_SIZE_PRESETS.map((preset) => clampPipWidth(preset, maxWidth))),
    ).sort((a, b) => a - b);
    const current = pipWidthRef.current;
    const next = presets.find((preset) => preset > current + 12) ?? presets[0] ?? PIP_DEFAULT_WIDTH;
    pipWidthRef.current = next;
    setPipWidth(next);
    saveStoredPipWidth(next);
  };

  const handleResetPipWidth = () => {
    const next = clampPipWidth(PIP_DEFAULT_WIDTH, getMaxPipWidth());
    pipWidthRef.current = next;
    setPipWidth(next);
    saveStoredPipWidth(next);
  };

  const handleSelectFeedToSpotlight = (item: StageFeedItem, closeWhiteboard = false) => {
    if (item.isLive) {
      if (!item.isWatched) {
        voiceController.watchFeed(item.userId, item.kind);
      }
      setSpotlightTarget({ channelId, userId: item.userId, kind: item.kind });
      setPipSwapped(false);
      if (closeWhiteboard) {
        setWhiteboardOpen(false);
      }
    }
  };

  const handleWatchInGrid = (item: StageFeedItem, closeWhiteboard = false) => {
    if (!item.isLive) return;
    if (!item.isWatched) {
      voiceController.watchFeed(item.userId, item.kind);
    }
    setSpotlightTarget(null);
    setPipSwapped(false);
    if (closeWhiteboard) {
      setWhiteboardOpen(false);
    }
  };

  const handleWatchOthersInGrid = (unwatchSelf = false) => {
    voiceController.watchAllActiveFeeds(channelId, { includeSelf: false, unwatchSelf });
    setSpotlightTarget(null);
    setPipSwapped(false);
    setWhiteboardOpen(false);
  };

  const handleWatchAllIncludingSelf = () => {
    voiceController.watchAllActiveFeeds(channelId, { includeSelf: true });
    setSpotlightTarget(null);
    setPipSwapped(false);
    setWhiteboardOpen(false);
  };

  const handleStopWatchingFeed = (item: StageFeedItem) => {
    voiceController.unwatchFeed(item.userId, item.kind);
    if (
      spotlightTarget &&
      spotlightTarget.channelId === channelId &&
      spotlightTarget.userId === item.userId &&
      spotlightTarget.kind === item.kind
    ) {
      setSpotlightTarget(null);
      setPipSwapped(false);
    }
  };

  const handleToggleFeedWatched = (item: StageFeedItem) => {
    if (!item.isLive) return;
    if (item.isWatched) {
      handleStopWatchingFeed(item);
    } else {
      voiceController.watchFeed(item.userId, item.kind);
      if (showWhiteboard) {
        setWhiteboardOpen(false);
      }
    }
  };

  const handleStopWatchingAll = () => {
    voiceController.stopWatchingAll({ includeSelf: true });
    setSpotlightTarget(null);
    setPipSwapped(false);
  };

  useEffect(() => {
    if (pendingFullscreenRef.current && canRenderSpotlightStage && spotlightContainerRef.current) {
      pendingFullscreenRef.current = false;
      void toggleFullscreen();
    }
  }, [canRenderSpotlightStage, toggleFullscreen]);

  const pipCornerClasses: Record<PipCorner, string> = {
    'top-left': 'top-16 left-4',
    'top-right': 'top-16 right-4',
    'bottom-left': showFsOverlay ? 'bottom-22 left-4' : 'bottom-5 left-4',
    'bottom-right': showFsOverlay ? 'bottom-22 right-4' : 'bottom-5 right-4',
  };

  const renderCompactStripTile = (
    item: StageFeedItem,
    opts: {
      isSpotlighted?: boolean;
      closeWhiteboardOnClick?: boolean;
      addToGridOnClick?: boolean;
    },
  ) => {
    const p = item.participant;
    const isScreenTile = item.kind === 'screen';
    const isClickable = isConnectedHere && item.isLive;
    const isUnwatchedLive = isConnectedHere && item.isLive && !item.isWatched;
    const showVideo = item.hasActiveVideo;
    const tileVolume = isScreenTile
      ? (peerScreenVolumes[p.userId] ?? DEFAULT_VOLUME)
      : (peerVolumes[p.userId] ?? DEFAULT_VOLUME);
    const isLocallyMuted = !item.isMe && tileVolume === 0;

    return (
      <div
        key={item.key}
        onClick={() => {
          if (!isClickable) return;
          if (opts.addToGridOnClick && isUnwatchedLive) {
            handleWatchInGrid(item, opts.closeWhiteboardOnClick);
          } else {
            handleSelectFeedToSpotlight(item, opts.closeWhiteboardOnClick);
          }
        }}
        className={`group/strip relative shrink-0 rounded-xl border bg-[#0a1320]/75 backdrop-blur-md p-2 flex items-center gap-2.5 transition-all ${
          isClickable ? 'cursor-pointer' : ''
        } ${
          opts.isSpotlighted
            ? 'border-indigo-500 ring-2 ring-indigo-500/30 bg-[#161a24]'
            : isScreenTile
              ? 'border-emerald-500/40 hover:border-emerald-400/70'
              : isUnwatchedLive
                ? 'border-indigo-400/45 hover:border-indigo-300/80'
                : p.speaking
                  ? 'border-emerald-400 ring-2 ring-emerald-400/20'
                  : 'border-cyan-500/25 hover:border-cyan-400/50'
        } ${showVideo || isScreenTile || isUnwatchedLive ? 'w-48 h-24 overflow-hidden' : 'w-42 h-14'}`}
      >
        {showVideo ? (
          <>
            <MediaVideo
              stream={item.stream}
              muted={true}
              mirrored={item.isMe && item.kind === 'camera' && mirrorPreview}
              className="absolute inset-0 w-full h-full object-contain bg-black"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-transparent to-black/30 pointer-events-none" />
            <div className="absolute bottom-1.5 left-2 right-2 flex items-center justify-between gap-1 text-[11px] text-white">
              <span className="truncate font-medium flex items-center gap-1 min-w-0">
                {!isScreenTile && item.isStageHost && (
                  <span title="Stage Host" className="text-amber-400 shrink-0">
                    👑
                  </span>
                )}
                <span className="truncate">
                  {isScreenTile ? `${item.displayName}'s Screen` : item.displayName}
                </span>
              </span>
              <div className="flex items-center gap-1 shrink-0">
                {isLocallyMuted && (
                  <span title="Locally muted (0%)" className="text-rose-400 text-[10px]">
                    🔇
                  </span>
                )}
                {isScreenTile ? (
                  <span className="rounded bg-emerald-500/25 border border-emerald-400/40 px-1 py-0.2 text-[9px] font-bold text-emerald-300">
                    LIVE
                  </span>
                ) : (
                  <span className="text-[10px]" title="Camera Active">
                    📹
                  </span>
                )}
                {!isScreenTile && canModerateParticipants && !item.isMe && (
                  <ParticipantModerationDropdown
                    channelId={channelId}
                    targetUserId={p.userId}
                    displayName={item.displayName}
                    serverMuted={p.serverMuted}
                  />
                )}
              </div>
            </div>
          </>
        ) : isUnwatchedLive ? (
          <div className="w-full h-full flex flex-col justify-between text-xs text-white">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10px] font-semibold text-cyan-200 flex items-center gap-1">
                <span>{isScreenTile ? '🖥️' : '📹'}</span>
                <span>
                  {item.isMe
                    ? isScreenTile
                      ? 'Sharing Screen'
                      : 'Camera Live'
                    : isScreenTile
                      ? 'Live Screen'
                      : 'Camera On'}
                </span>
              </span>
              <span className="rounded-md bg-indigo-500/30 border border-indigo-400/50 px-1.5 py-0.5 text-[9px] font-semibold text-indigo-100">
                {opts.addToGridOnClick
                  ? item.isMe
                    ? '+ Preview'
                    : '+ Grid'
                  : item.isMe
                    ? '👁️ Preview'
                    : '▶ Watch'}
              </span>
            </div>
            <div className="flex items-center gap-1.5 min-w-0">
              <div className="h-5 w-5 rounded-full overflow-hidden bg-indigo-500/25 border border-indigo-400/40 flex items-center justify-center text-[9px] font-bold shrink-0">
                {item.avatarUrl ? (
                  <img
                    src={item.avatarUrl}
                    alt={item.displayName}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  item.displayName.slice(0, 2).toUpperCase()
                )}
              </div>
              <span className="text-[11px] font-medium text-[#e6e9f0] truncate">
                {isScreenTile
                  ? `${item.displayName}${item.isMe ? ' (You)' : ''}'s Screen`
                  : `${item.displayName}${item.isMe ? ' (You)' : ''}`}
              </span>
            </div>
          </div>
        ) : isScreenTile ? (
          <div className="w-full h-full flex flex-col justify-between text-xs text-white">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10px] font-semibold text-emerald-300 flex items-center gap-1">
                <span>🖥️</span>
                <span>{!isConnectedHere ? 'Join room to view' : 'Connecting…'}</span>
              </span>
              <span className="flex items-center gap-1">
                {isLocallyMuted && (
                  <span title="Screen audio locally muted (0%)" className="text-rose-400 text-[10px]">
                    🔇
                  </span>
                )}
                <span className="rounded bg-emerald-500/20 px-1 py-0.2 text-[9px] font-bold text-emerald-300">
                  LIVE
                </span>
              </span>
            </div>
            <div className="text-[11px] font-medium text-[#c2c9d6] truncate">
              {item.displayName}&apos;s Screen
            </div>
          </div>
        ) : (
          <>
            <div
              className={`h-8 w-8 rounded-full overflow-hidden flex items-center justify-center text-xs font-bold shrink-0 transition-all ${
                activeAvatarPulses[p.userId]
                  ? 'ring-4 ring-indigo-400 ring-offset-2 ring-offset-[#0b1320] scale-110 shadow-lg shadow-indigo-500/50'
                  : p.speaking
                    ? 'bg-emerald-500/30 border-2 border-emerald-400 text-emerald-200'
                    : 'bg-indigo-500/20 border border-indigo-400/30 text-indigo-200'
              }`}
            >
              {item.avatarUrl ? (
                <img
                  src={item.avatarUrl}
                  alt={item.displayName}
                  className="h-full w-full object-cover"
                />
              ) : (
                item.displayName.slice(0, 2).toUpperCase()
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-white truncate flex items-center gap-1">
                {item.isStageHost && (
                  <span title="Stage Host" className="text-amber-400">
                    👑
                  </span>
                )}
                <span className="truncate">{item.displayName}</span>
                {item.isMe ? ' (You)' : ''}
              </div>
              <div className="text-[10px] text-[#8b95a7] flex items-center gap-1">
                {p.speaking && <span className="text-emerald-400">Speaking</span>}
                {p.serverMuted ? (
                  <span className="text-rose-400 font-medium">🔇 Server-Muted</span>
                ) : p.muted ? (
                  <span>🔇 Muted</span>
                ) : null}
                {p.deafened && <span>🎧 Deafened</span>}
                {isLocallyMuted && (
                  <span title="Locally muted (0%)" className="text-rose-400 font-medium">
                    🔇 0%
                  </span>
                )}
              </div>
            </div>
            {canModerateParticipants && !item.isMe && (
              <ParticipantModerationDropdown
                channelId={channelId}
                targetUserId={p.userId}
                displayName={item.displayName}
                serverMuted={p.serverMuted}
              />
            )}
          </>
        )}
      </div>
    );
  };

  return (
    <div className="workspace-panel h-full flex flex-col bg-transparent overflow-hidden">
      <div className="@container flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-2.5 sm:p-4 flex flex-col gap-3">
        {/* Top utility bar (only shown when warnings or media view switcher are active) */}
        {((serverMuted && isConnectedHere) ||
          (micWarning && isConnectedHere) ||
          (anyMediaActive && isConnectedHere && !showWhiteboard)) && (
          <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5">
              {serverMuted && isConnectedHere && (
                <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-rose-200 animate-pulse">
                  <span>🔇 Server Muted by Host</span>
                </span>
              )}
              {micWarning && isConnectedHere && (
                <span className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-[11px] text-amber-200">
                  ⚠️ {micWarning}
                </span>
              )}
            </div>

            {anyMediaActive && isConnectedHere && !showWhiteboard && (
              <div className="flex flex-wrap items-center gap-2 ml-auto">
                <span
                  title={`Active cameras & screen shares in this room (limit: ${maxConcurrentStreams})`}
                  className="rounded-lg border border-cyan-500/20 bg-[#0b1320]/80 px-2 py-1 text-[11px] font-mono text-[#9aa8be]"
                >
                  {liveMediaItems.length}/{maxConcurrentStreams} live
                </span>

                <button
                  type="button"
                  onClick={toggleShowStreamStats}
                  aria-pressed={showStreamStats}
                  title={
                    showStreamStats
                      ? 'Hide live stream bitrate & quality stats overlay'
                      : 'Show live stream bitrate, resolution, FPS & diagnostics on video feeds'
                  }
                  className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5 ${
                    showStreamStats
                      ? 'border-cyan-400/70 bg-cyan-500/25 text-white'
                      : 'border-cyan-500/25 bg-[#0e1826]/85 hover:bg-cyan-950/40 text-[#c2c9d6] hover:text-white'
                  }`}
                >
                  <span>📊 Stats</span>
                </button>

                {/* Streams Selector Popover */}
                <div ref={streamsMenuRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setStreamsMenuOpen((v) => !v)}
                    aria-expanded={isStreamsMenuVisible}
                    aria-haspopup="menu"
                    title="Choose which cameras and screen shares to view"
                    className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5 ${
                      isStreamsMenuVisible
                        ? 'border-cyan-400/70 bg-cyan-500/25 text-white'
                        : 'border-cyan-500/30 bg-[#0e1826]/90 hover:bg-cyan-950/50 text-cyan-100'
                    }`}
                  >
                    <span>🎛️ Streams</span>
                    <span className="rounded bg-black/35 px-1.5 py-0.2 text-[10px] font-mono text-cyan-200">
                      {watchedMediaItems.length}/{liveMediaItems.length}
                    </span>
                    {effectiveDataSaver && (
                      <span
                        title={
                          receiveQualityMode === 'data-saver'
                            ? 'Data Saver active (Spotlight capped to Med, other tiles Low)'
                            : 'Browser Save-Data preference detected — capping receive quality'
                        }
                        className="rounded bg-amber-500/20 border border-amber-400/35 px-1 py-0.2 text-[9px] font-semibold text-amber-200"
                      >
                        Saver
                      </span>
                    )}
                  </button>

                  {isStreamsMenuVisible && (
                    <div
                      role="menu"
                      className="absolute right-0 top-full mt-2 z-40 w-76 max-w-[calc(100vw-2rem)] rounded-2xl border border-cyan-500/30 bg-[#0b1320]/95 backdrop-blur-xl shadow-2xl p-3 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-white">Visible Streams</span>
                        <span className="text-[10px] font-mono text-[#8b95a7]">
                          {watchedMediaItems.length}/{liveMediaItems.length} shown
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-1.5">
                        <button
                          type="button"
                          disabled={remoteLiveItems.length === 0}
                          onClick={() => handleWatchOthersInGrid(true)}
                          className="rounded-lg border border-indigo-400/40 bg-indigo-500/20 hover:bg-indigo-500/35 disabled:opacity-40 disabled:cursor-not-allowed px-2 py-1 text-[11px] font-medium text-indigo-100 transition-colors cursor-pointer"
                        >
                          Others ({remoteLiveItems.length})
                        </button>
                        <button
                          type="button"
                          disabled={watchedMediaItems.length === liveMediaItems.length}
                          onClick={handleWatchAllIncludingSelf}
                          className="rounded-lg border border-cyan-400/35 bg-cyan-500/15 hover:bg-cyan-500/30 disabled:opacity-40 disabled:cursor-not-allowed px-2 py-1 text-[11px] font-medium text-cyan-100 transition-colors cursor-pointer"
                        >
                          All ({liveMediaItems.length})
                        </button>
                        <button
                          type="button"
                          disabled={watchedMediaItems.length === 0}
                          onClick={handleStopWatchingAll}
                          className="rounded-lg border border-rose-500/35 bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-40 disabled:cursor-not-allowed px-2 py-1 text-[11px] font-medium text-rose-200 transition-colors cursor-pointer"
                        >
                          None
                        </button>
                      </div>

                      <div className="max-h-64 overflow-y-auto space-y-1 pr-0.5">
                        {[...remoteLiveItems, ...selfLiveItems].map((item) => {
                          const isScreen = item.kind === 'screen';
                          const requestedTier: ReceiveQualityTier | undefined =
                            item.isWatched && !item.isMe
                              ? requestedFeedTiers[item.key]
                              : undefined;
                          const tierBadge = (() => {
                            if (!item.isWatched) {
                              return { label: 'OFF', cls: 'bg-white/5 text-[#8b95a7]' };
                            }
                            if (item.isMe || !requestedTier) {
                              return { label: 'ON', cls: 'bg-emerald-500/25 text-emerald-300' };
                            }
                            if (requestedTier === 'high') {
                              return { label: 'HIGH', cls: 'bg-emerald-500/25 text-emerald-300' };
                            }
                            if (requestedTier === 'medium') {
                              return { label: 'MED', cls: 'bg-cyan-500/25 text-cyan-200' };
                            }
                            if (requestedTier === 'low') {
                              return { label: 'LOW', cls: 'bg-amber-500/25 text-amber-200' };
                            }
                            return { label: 'PAUSED', cls: 'bg-slate-500/25 text-slate-300' };
                          })();
                          return (
                            <label
                              key={item.key}
                              className={`flex items-center justify-between gap-2.5 rounded-xl border px-2.5 py-2 text-xs transition-colors cursor-pointer select-none ${
                                item.isWatched
                                  ? 'border-cyan-400/45 bg-cyan-500/15 text-white'
                                  : 'border-white/10 bg-[#101929]/75 hover:border-cyan-500/30 text-[#c2c9d6]'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={item.isWatched}
                                  onChange={() => handleToggleFeedWatched(item)}
                                  className="h-3.5 w-3.5 rounded border-cyan-400/50 bg-[#0b1320] accent-cyan-400 cursor-pointer shrink-0"
                                />
                                <span className="text-sm shrink-0">
                                  {isScreen ? '🖥️' : '📹'}
                                </span>
                                <div className="min-w-0">
                                  <div className="font-medium truncate">
                                    {item.displayName}
                                    {item.isMe ? ' (You)' : ''}
                                  </div>
                                  <div className="text-[10px] text-[#8b95a7] flex items-center gap-1.5 flex-wrap">
                                    <span>
                                      {isScreen ? 'Screen Share' : 'Camera'}
                                      {item.isMe ? ' · Local Preview' : ''}
                                    </span>
                                    {(() => {
                                      const st = streamStats[item.key];
                                      if (!st) return null;
                                      const res = formatResolutionShort(st.width, st.height);
                                      if (st.direction === 'outbound' && st.peers.length === 0) {
                                        return (
                                          <span className="font-mono text-cyan-300/80">
                                            · 0 viewers
                                          </span>
                                        );
                                      }
                                      if (st.bitrateBps === null) return null;
                                      return (
                                        <span className="font-mono text-cyan-300">
                                          · {st.direction === 'outbound' ? '↑' : '↓'}
                                          {formatBitrate(st.bitrateBps)}
                                          {res ? ` ${res}` : ''}
                                          {st.fps !== null ? `${st.fps}` : ''}
                                        </span>
                                      );
                                    })()}
                                  </div>
                                </div>
                              </div>
                              <span
                                className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold ${tierBadge.cls}`}
                              >
                                {tierBadge.label}
                              </span>
                            </label>
                          );
                        })}
                      </div>

                      {/* Adaptive Receive Quality Selector */}
                      <div className="pt-2 border-t border-white/10 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-white">
                            Receive Quality
                          </span>
                          {receiveQualityMode === 'auto' && browserSaveData && (
                            <span className="text-[9px] font-medium text-amber-300">
                              OS Save-Data active
                            </span>
                          )}
                        </div>
                        <div className="grid grid-cols-3 gap-1">
                          {(
                            [
                              {
                                id: 'auto',
                                label: 'Auto',
                                title:
                                  'Adapts per tile: Full in Spotlight & 2-up, Med in 2×2, Low in 3×3/PiP, paused when hidden',
                              },
                              {
                                id: 'data-saver',
                                label: 'Data Saver',
                                title:
                                  'Caps Spotlight to Medium (readable text) and all other visible tiles to Low',
                              },
                              {
                                id: 'full',
                                label: 'Always Full',
                                title:
                                  'Requests full streamer quality for all visible tiles (still pauses when hidden)',
                              },
                            ] as { id: ReceiveQualityMode; label: string; title: string }[]
                          ).map((opt) => {
                            const active = receiveQualityMode === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                title={opt.title}
                                onClick={() => setReceiveQualityMode(opt.id)}
                                className={`rounded-lg border px-1.5 py-1 text-[10px] font-semibold transition-colors cursor-pointer ${
                                  active
                                    ? opt.id === 'data-saver'
                                      ? 'border-amber-400/60 bg-amber-500/20 text-amber-100'
                                      : 'border-cyan-400/60 bg-cyan-500/20 text-white'
                                    : 'border-white/10 bg-[#101929]/75 hover:border-cyan-500/30 text-[#9aa8be] hover:text-white'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                        <p className="text-[10px] text-[#8b95a7] leading-snug">
                          {receiveQualityMode === 'auto'
                            ? browserSaveData
                              ? 'Browser Save-Data detected: capping Spotlight to Med and grid tiles to Low.'
                              : 'Adapts automatically to tile size and pauses hidden video while keeping audio.'
                            : receiveQualityMode === 'data-saver'
                              ? 'Saves bandwidth: Spotlight capped to Med, grid/PiP tiles to Low.'
                              : 'Requests full quality for every visible tile; pauses video when hidden.'}
                        </p>
                      </div>

                      {selfLiveItems.length > 0 && (
                        <p className="text-[10px] text-[#8b95a7] leading-snug pt-0.5 border-t border-white/10">
                          Hiding your own stream only hides your local preview — everyone else still
                          sees it live.
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {unwatchedRemoteItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => handleWatchOthersInGrid(false)}
                    title="Watch everyone else's live streams in Grid View (keeps your own hidden)"
                    className="rounded-lg border border-indigo-400/50 bg-indigo-600/30 hover:bg-indigo-600/45 px-2.5 py-1 text-xs font-semibold text-indigo-100 transition-colors cursor-pointer"
                  >
                    ⊞ {watchedMediaItems.length > 0 ? 'Watch Others' : 'Watch Grid'} (
                    {remoteLiveItems.length})
                  </button>
                )}

                {activeSpotlightItem && (
                  <button
                    type="button"
                    onClick={() => {
                      setSpotlightTarget(null);
                      setPipSwapped(false);
                    }}
                    className="rounded-lg border border-cyan-500/25 bg-[#0e1826]/85 hover:bg-cyan-950/40 px-2.5 py-1 text-xs text-[#c2c9d6] hover:text-white transition-colors cursor-pointer"
                  >
                    ⊞ Grid View
                  </button>
                )}

                {!activeSpotlightItem && defaultWatchedMediaItem && (
                  <button
                    type="button"
                    onClick={() => handleSelectFeedToSpotlight(defaultWatchedMediaItem)}
                    className="rounded-lg border border-cyan-500/25 bg-[#0e1826]/85 hover:bg-cyan-950/40 px-2.5 py-1 text-xs text-[#c2c9d6] hover:text-white transition-colors cursor-pointer"
                  >
                    🖥️ Spotlight View
                  </button>
                )}

                {watchedMediaItems.length > 0 && (
                  <button
                    type="button"
                    onClick={handleStopWatchingAll}
                    title="Hide all streams and unsubscribe from remote video & screen audio"
                    className="rounded-lg border border-rose-500/35 bg-rose-500/15 hover:bg-rose-500/25 px-2.5 py-1 text-xs font-medium text-rose-200 transition-colors cursor-pointer"
                  >
                    ✕ Stop Watching
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {showWhiteboard ? (
          <>
            <VoiceWhiteboard channelId={channelId} />
            {stageFeedItems.length > 0 && (
              <div className="shrink-0 space-y-1.5 pt-1">
                <div className="text-[11px] font-semibold text-[#8b95a7] uppercase tracking-wider px-1 flex items-center justify-between">
                  <span>
                    Voice Room ({participants.length}
                    {screenFeedItems.length > 0
                      ? ` · ${screenFeedItems.length} Screen ${screenFeedItems.length === 1 ? 'Share' : 'Shares'}`
                      : ''}
                    )
                  </span>
                  {anyMediaActive && isConnectedHere && (
                    <span className="text-[10px] font-normal normal-case text-[#8b95a7]">
                      Click any live feed to spotlight
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2.5 overflow-x-auto pb-1 pt-0.5">
                  {stageFeedItems.map((item) =>
                    renderCompactStripTile(item, { closeWhiteboardOnClick: true }),
                  )}
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            {/* SPOTLIGHT SCREEN SHARE OR VIDEO STAGE */}
            {canRenderSpotlightStage && activeSpotlightItem && (
              <div
                ref={spotlightContainerRef}
                onMouseMove={isFullscreen ? handleFsMouseMove : undefined}
                className={`group relative rounded-2xl border border-indigo-500/40 bg-black overflow-hidden shadow-2xl flex flex-col items-center justify-center transition-all ${
                  isFullscreen
                    ? 'fixed inset-0 z-50 w-screen h-screen border-none rounded-none'
                    : 'flex-1 min-h-[240px] w-full'
                }`}
              >
                {/* Main Video Stream */}
                {!effectiveMainStream ? (
                  <div className="flex flex-col items-center justify-center gap-2.5 p-6 text-center max-w-md">
                    <div className="h-12 w-12 rounded-2xl border border-indigo-400/40 bg-indigo-500/15 flex items-center justify-center text-xl animate-pulse">
                      {effectiveMainKind === 'screen' ? '🖥️' : '📹'}
                    </div>
                    <div className="text-sm font-semibold text-white">
                      Connecting to {activeSpotlightItem.displayName}&apos;s{' '}
                      {effectiveMainKind === 'screen' ? 'screen share' : 'camera'}…
                    </div>
                    <p className="text-xs text-[#8b95a7]">
                      Requesting P2P stream directly from presenter
                    </p>
                  </div>
                ) : (
                  <MediaVideo
                    stream={effectiveMainStream}
                    muted={true}
                    mirrored={
                      activeSpotlightItem.isMe && effectiveMainKind === 'camera' && mirrorPreview
                    }
                    onDoubleClick={toggleFullscreen}
                    className="w-full h-full object-contain bg-black cursor-pointer"
                  />
                )}

                {/* Top Overlay Badge / Controls */}
                <div
                  className={`absolute top-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2 pointer-events-none transition-opacity duration-200 ${
                    isFullscreen && !showFsOverlay ? 'opacity-0' : 'opacity-100'
                  }`}
                >
                  {/* Streamer Badge + Live Bitrate Stats */}
                  <div className="pointer-events-auto flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-2 rounded-xl bg-black/75 backdrop-blur-md px-3 py-1.5 text-xs text-white border border-white/10 shadow-lg">
                      <span className="font-semibold">
                        {effectiveMainKind === 'screen' ? '🖥️' : '📹'}
                      </span>
                      <span className="font-medium text-white truncate max-w-[200px]">
                        {activeSpotlightItem.displayName}
                        {activeSpotlightItem.isMe ? ' (You)' : ''}
                        {effectiveMainKind === 'screen' ? ' · Screen' : ' · Camera'}
                      </span>
                      <span className="text-[#8b95a7]">·</span>
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                        LIVE
                      </span>
                    </div>

                    {showStreamStats && (
                      <StreamStatsBadge
                        feedKey={`${activeSpotlightItem.userId}:${effectiveMainKind}`}
                        displayName={activeSpotlightItem.displayName}
                        kind={effectiveMainKind}
                        isMe={activeSpotlightItem.isMe}
                        align="left"
                      />
                    )}
                  </div>

                  {/* Right Overlay Controls: Stats / Hide Preview / Stop Watching / Fullscreen */}
                  <div className="pointer-events-auto flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={toggleShowStreamStats}
                      aria-pressed={showStreamStats}
                      title={
                        showStreamStats
                          ? 'Hide live stream bitrate & quality stats'
                          : 'Show live stream bitrate & quality stats'
                      }
                      className={`rounded-xl backdrop-blur-md px-3 py-1.5 text-xs font-medium border shadow-xl transition-all cursor-pointer ${
                        showStreamStats
                          ? 'bg-cyan-600/80 hover:bg-cyan-500/90 text-white border-cyan-400/50'
                          : 'bg-black/80 hover:bg-[#1a2438] text-[#c2c9d6] hover:text-white border-white/15'
                      }`}
                    >
                      📊 Stats
                    </button>
                    <button
                      type="button"
                      onClick={() => handleStopWatchingFeed(activeSpotlightItem)}
                      title={
                        activeSpotlightItem.isMe
                          ? 'Hide local preview (keeps sharing)'
                          : 'Stop watching this stream'
                      }
                      className="rounded-xl bg-black/80 hover:bg-rose-600/80 backdrop-blur-md px-3 py-1.5 text-xs font-medium text-rose-200 hover:text-white border border-rose-500/35 shadow-xl transition-all cursor-pointer"
                    >
                      {activeSpotlightItem.isMe ? '✕ Hide Preview' : '✕ Stop Watching'}
                    </button>

                    <button
                      type="button"
                      onClick={() => void toggleFullscreen()}
                      title={isFullscreen ? 'Exit Full Screen (Esc)' : 'Full Screen (F)'}
                      className="rounded-xl bg-black/80 hover:bg-indigo-600 backdrop-blur-md px-3 py-1.5 text-xs font-semibold text-white border border-white/15 shadow-xl transition-all cursor-pointer flex items-center gap-1.5"
                    >
                      <span>{isFullscreen ? '🗖' : '⛶'}</span>
                      <span>{isFullscreen ? 'Exit Full Screen' : 'Full Screen'}</span>
                    </button>
                  </div>
                </div>

                {/* Full Screen Picture-in-Picture (PiP) Corner Overlay when presenter has both feeds */}
                {isFullscreen && hasDualFeedsForPresenter && !pipHidden && effectivePipStream && (
                  <div
                    ref={pipCardRef}
                    onPointerDown={handlePipPointerDown}
                    onPointerMove={handlePipPointerMove}
                    onPointerUp={handlePipPointerUp}
                    onPointerCancel={handlePipPointerUp}
                    style={{
                      width: `${pipWidth}px`,
                      minWidth: `${PIP_MIN_WIDTH}px`,
                      maxWidth: 'min(760px, calc(100% - 2rem), calc((100dvh - 10rem) * 1.7778))',
                      ...(pipDragOffset
                        ? {
                            transform: `translate3d(${pipDragOffset.x}px, ${pipDragOffset.y}px, 0)`,
                          }
                        : {}),
                    }}
                    title="Drag to move corner"
                    className={`group/pip absolute z-20 aspect-video rounded-2xl border border-white/25 bg-[#0b0d12]/95 overflow-hidden shadow-2xl select-none touch-none ${
                      pipDragOffset
                        ? 'cursor-grabbing ring-2 ring-indigo-400'
                        : isResizingPip
                          ? 'ring-2 ring-cyan-400'
                          : 'cursor-grab transition-all duration-200'
                    } ${pipCornerClasses[pipCorner]}`}
                  >
                    <MediaVideo
                      stream={effectivePipStream}
                      muted={true}
                      mirrored={
                        activeSpotlightItem.isMe && effectivePipKind === 'camera' && mirrorPreview
                      }
                      className="w-full h-full object-contain bg-black"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-black/40 pointer-events-none" />

                    {/* Inward-corner Resize Handle */}
                    <div
                      data-pip-resize="true"
                      role="separator"
                      aria-label="Resize Picture-in-Picture"
                      title="Drag to resize PiP (double-click to reset)"
                      onPointerDown={handlePipResizePointerDown}
                      onPointerMove={handlePipResizePointerMove}
                      onPointerUp={handlePipResizePointerUp}
                      onPointerCancel={handlePipResizePointerUp}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        handleResetPipWidth();
                      }}
                      className={`absolute ${PIP_RESIZE_HANDLE_CONFIG[pipCorner].posClass} ${PIP_RESIZE_HANDLE_CONFIG[pipCorner].cursorClass} h-8 w-8 flex items-center justify-center z-20 touch-none text-white/75 hover:text-cyan-300 ${
                        isResizingPip
                          ? 'opacity-100 text-cyan-300'
                          : 'opacity-60 group-hover/pip:opacity-100'
                      } transition-opacity`}
                    >
                      <svg
                        viewBox="0 0 16 16"
                        fill="none"
                        className={`h-3.5 w-3.5 ${PIP_RESIZE_HANDLE_CONFIG[pipCorner].gripRotateClass}`}
                        aria-hidden="true"
                      >
                        <path
                          d="M3.5 11.5V4.5C3.5 3.94772 3.94772 3.5 4.5 3.5H11.5"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                        />
                        <path
                          d="M7 11.5V7.5C7 7.22386 7.22386 7 7.5 7H11.5"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                          opacity="0.7"
                        />
                      </svg>
                    </div>

                    {/* Dimension feedback pill while drag-resizing */}
                    {isResizingPip && (
                      <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-20">
                        <span className="rounded-lg bg-black/85 border border-cyan-400/50 px-2.5 py-1 text-[11px] font-mono font-semibold text-cyan-200 shadow-lg">
                          {Math.round(pipWidth)} × {Math.round((pipWidth * 9) / 16)}
                        </span>
                      </div>
                    )}

                    {/* PiP Top Quick Actions */}
                    <div
                      className={`absolute top-1.5 ${
                        pipCorner === 'bottom-left' ? 'left-1.5' : 'right-1.5'
                      } z-20 flex items-center gap-1 opacity-100 md:opacity-0 md:group-hover/pip:opacity-100 transition-opacity`}
                    >
                      <button
                        type="button"
                        title="Cycle PiP Size (S / M / L / XL)"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleCyclePipSize();
                        }}
                        className="h-6 px-1.5 rounded-lg bg-black/80 hover:bg-cyan-600 text-white text-[11px] font-semibold border border-white/15 cursor-pointer"
                      >
                        ⤢
                      </button>
                      <button
                        type="button"
                        title="Swap Main & PiP Feeds"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPipSwapped((v) => !v);
                        }}
                        className="h-6 px-1.5 rounded-lg bg-black/80 hover:bg-indigo-600 text-white text-[11px] font-semibold border border-white/15 cursor-pointer"
                      >
                        ⇄
                      </button>
                      <button
                        type="button"
                        title="Move to Next Corner"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPipCorner((c) => NEXT_PIP_CORNER[c]);
                        }}
                        className="h-6 px-1.5 rounded-lg bg-black/80 hover:bg-[#232a3b] text-white text-[11px] border border-white/15 cursor-pointer"
                      >
                        ◰
                      </button>
                      <button
                        type="button"
                        title="Hide PiP"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPipHidden(true);
                        }}
                        className="h-6 w-6 rounded-lg bg-black/80 hover:bg-rose-600 text-white text-[11px] border border-white/15 flex items-center justify-center cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>

                    {/* PiP Bottom Label */}
                    <div
                      className={`absolute bottom-1.5 ${
                        pipCorner === 'top-right'
                          ? 'left-9 right-2'
                          : pipCorner === 'top-left'
                            ? 'left-2 right-9'
                            : 'left-2 right-2'
                      } flex items-center justify-between gap-1.5 text-[10px] text-white pointer-events-none`}
                    >
                      <span className="truncate font-medium">
                        {effectivePipKind === 'camera' ? '📹' : '🖥️'}{' '}
                        {activeSpotlightItem.displayName}
                      </span>
                      {showStreamStats && (
                        <StreamStatsBadge
                          feedKey={`${activeSpotlightItem.userId}:${effectivePipKind}`}
                          displayName={activeSpotlightItem.displayName}
                          kind={effectivePipKind}
                          isMe={activeSpotlightItem.isMe}
                          align="right"
                          compact
                        />
                      )}
                    </div>
                  </div>
                )}

                {/* Floating Bottom Controls in Fullscreen Mode */}
                {isFullscreen && (
                  <div
                    className={`absolute bottom-6 left-1/2 -translate-x-1/2 z-30 flex flex-wrap items-center justify-center gap-2 rounded-2xl bg-black/85 backdrop-blur-md px-4 py-2.5 border border-white/15 shadow-2xl transition-opacity duration-200 pointer-events-auto max-w-[95vw] ${
                      showFsOverlay ? 'opacity-100' : 'opacity-0'
                    }`}
                  >
                    {isConnectedHere && (
                      <>
                        <div className="relative inline-flex items-stretch">
                          <button
                            type="button"
                            disabled={!canSpeak || serverMuted}
                            onClick={() => void voiceController.toggleMute()}
                            className={`rounded-l-xl border px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50 ${
                              muted
                                ? 'border-rose-500/50 bg-rose-500/20 text-rose-200'
                                : 'border-white/10 bg-white/10 text-white hover:bg-white/20'
                            }`}
                          >
                            {serverMuted ? '🔇 Server Muted' : muted ? '🔇 Unmute' : '🎤 Mute'}
                          </button>
                          <button
                            type="button"
                            data-audio-popover-toggle="true"
                            title="Select Microphone Input Device"
                            aria-label="Select Microphone Input Device"
                            onClick={() => {
                              setEffectsMenuLocation(null);
                              setScreenMenuLocation(null);
                              setAudioMenuLocation((v) =>
                                v === 'fullscreen-input' ? null : 'fullscreen-input',
                              );
                            }}
                            className={`rounded-r-xl border border-l-0 px-2 py-1.5 text-xs font-medium cursor-pointer ${
                              audioMenuLocation === 'fullscreen-input'
                                ? 'border-cyan-400/50 bg-cyan-500/25 text-cyan-100'
                                : muted
                                  ? 'border-rose-500/50 bg-rose-500/20 text-rose-200'
                                  : 'border-white/10 bg-white/10 text-white hover:bg-white/20'
                            }`}
                          >
                            ▾
                          </button>
                          <AudioDevicesPopover
                            open={audioMenuLocation === 'fullscreen-input'}
                            onClose={() => setAudioMenuLocation(null)}
                            focus="input"
                            onOpenFullSettings={openAudioSettings}
                            className="max-md:fixed max-md:inset-x-3 max-md:bottom-20 max-md:mx-auto max-md:w-auto max-md:max-w-sm md:absolute md:bottom-full md:mb-3 md:left-0"
                          />
                        </div>

                        <div className="relative inline-flex items-stretch">
                          <button
                            type="button"
                            onClick={() => void voiceController.toggleDeafen()}
                            className={`rounded-l-xl border px-3 py-1.5 text-xs font-medium cursor-pointer flex items-center gap-1.5 ${
                              deafened
                                ? 'border-rose-500/50 bg-rose-500/20 text-rose-200'
                                : 'border-white/10 bg-white/10 text-white hover:bg-white/20'
                            }`}
                          >
                            <span>{deafened ? '🎧 Undeafen' : '🎧 Deafen'}</span>
                            {outputDeviceIds.length > 1 && (
                              <span className="rounded bg-emerald-500/25 border border-emerald-400/40 px-1 text-[9px] font-mono text-emerald-200">
                                {outputDeviceIds.length}×
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            data-audio-popover-toggle="true"
                            title="Select Audio Output Device(s)"
                            aria-label="Select Audio Output Device(s)"
                            onClick={() => {
                              setEffectsMenuLocation(null);
                              setScreenMenuLocation(null);
                              setAudioMenuLocation((v) =>
                                v === 'fullscreen-output' ? null : 'fullscreen-output',
                              );
                            }}
                            className={`rounded-r-xl border border-l-0 px-2 py-1.5 text-xs font-medium cursor-pointer ${
                              audioMenuLocation === 'fullscreen-output'
                                ? 'border-cyan-400/50 bg-cyan-500/25 text-cyan-100'
                                : deafened
                                  ? 'border-rose-500/50 bg-rose-500/20 text-rose-200'
                                  : 'border-white/10 bg-white/10 text-white hover:bg-white/20'
                            }`}
                          >
                            ▾
                          </button>
                          <AudioDevicesPopover
                            open={audioMenuLocation === 'fullscreen-output'}
                            onClose={() => setAudioMenuLocation(null)}
                            focus="output"
                            onOpenFullSettings={openAudioSettings}
                            className="max-md:fixed max-md:inset-x-3 max-md:bottom-20 max-md:mx-auto max-md:w-auto max-md:max-w-sm md:absolute md:bottom-full md:mb-3 md:left-0"
                          />
                        </div>

                        <div className="relative inline-flex items-stretch">
                          <button
                            type="button"
                            disabled={!canStream}
                            onClick={() => void voiceController.toggleCamera()}
                            className={`rounded-l-xl border px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-40 flex items-center gap-1 ${
                              videoEnabled
                                ? 'border-indigo-500/50 bg-indigo-500/25 text-indigo-200'
                                : 'border-white/10 bg-white/10 text-white hover:bg-white/20'
                            }`}
                          >
                            <span>{videoEnabled ? '📹 Stop Camera' : '📹 Camera'}</span>
                            {cameraEffect.kind !== 'none' && (
                              <span title="Camera effect active" className="text-[10px]">
                                ✨
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={!canStream}
                            title="Camera Blur, Quality & Virtual Backgrounds"
                            onClick={() => {
                              setAudioMenuLocation(null);
                              setScreenMenuLocation(null);
                              setEffectsMenuLocation((v) =>
                                v === 'fullscreen' ? null : 'fullscreen',
                              );
                            }}
                            className={`rounded-r-xl border border-l-0 px-2 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-40 ${
                              videoEnabled
                                ? 'border-indigo-500/50 bg-indigo-500/25 text-indigo-200'
                                : 'border-white/10 bg-white/10 text-white hover:bg-white/20'
                            }`}
                          >
                            ▾
                          </button>
                          <CameraEffectsPopover
                            open={effectsMenuLocation === 'fullscreen'}
                            onClose={() => setEffectsMenuLocation(null)}
                            className="max-md:fixed max-md:inset-x-3 max-md:bottom-20 max-md:mx-auto max-md:w-auto max-md:max-w-sm md:absolute md:bottom-full md:mb-3 md:left-0"
                          />
                        </div>

                        <div className="relative inline-flex items-center">
                          <button
                            type="button"
                            disabled={!canStream}
                            onClick={() => void voiceController.toggleScreenShare()}
                            title={`Screen Share (${screenQualityLabel})`}
                            className={`rounded-l-xl border px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-40 flex items-center gap-1.5 ${
                              screenSharing
                                ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-200'
                                : 'border-white/10 bg-white/10 text-white hover:bg-white/20'
                            }`}
                          >
                            <span>{screenSharing ? '🛑 Stop Sharing' : '🖥️ Share Screen'}</span>
                            <span className="rounded bg-black/30 px-1 py-0.5 text-[10px] font-mono text-emerald-200/90">
                              {effectiveScreenRes === 'source' ? '4K' : effectiveScreenRes}
                            </span>
                          </button>
                          <button
                            type="button"
                            disabled={!canStream}
                            title="Screen Share Resolution & FPS"
                            onClick={() => {
                              setAudioMenuLocation(null);
                              setEffectsMenuLocation(null);
                              setScreenMenuLocation((v) =>
                                v === 'fullscreen' ? null : 'fullscreen',
                              );
                            }}
                            className={`rounded-r-xl border border-l-0 px-2 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-40 ${
                              screenMenuLocation === 'fullscreen' || screenSharing
                                ? 'border-emerald-500/50 bg-emerald-500/30 text-emerald-100'
                                : 'border-white/10 bg-white/10 text-white hover:bg-white/20'
                            }`}
                          >
                            ▾
                          </button>
                          <ScreenShareQualityPopover
                            open={screenMenuLocation === 'fullscreen'}
                            onClose={() => setScreenMenuLocation(null)}
                            className="max-md:fixed max-md:inset-x-3 max-md:bottom-20 max-md:mx-auto max-md:w-auto max-md:max-w-sm md:absolute md:bottom-full md:mb-3 md:left-0"
                          />
                        </div>
                      </>
                    )}

                    {hasDualFeedsForPresenter && (
                      <>
                        <button
                          type="button"
                          onClick={() => setPipHidden((v) => !v)}
                          className={`rounded-xl border px-3 py-1.5 text-xs font-medium cursor-pointer ${
                            !pipHidden
                              ? 'border-cyan-500/50 bg-cyan-500/20 text-cyan-200'
                              : 'border-white/10 bg-white/10 text-white hover:bg-white/20'
                          }`}
                        >
                          {pipHidden ? '🖼️ Show PiP' : '🖼️ Hide PiP'}
                        </button>
                        {!pipHidden && (
                          <button
                            type="button"
                            onClick={() => setPipSwapped((v) => !v)}
                            className="rounded-xl border border-white/10 bg-white/10 hover:bg-white/20 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
                          >
                            ⇄ Swap PiP
                          </button>
                        )}
                      </>
                    )}

                    <button
                      type="button"
                      onClick={() => void toggleFullscreen()}
                      className="rounded-xl border border-white/10 bg-white/10 hover:bg-white/20 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
                    >
                      🗖 Exit Full Screen
                    </button>

                    {isConnectedHere && (
                      <button
                        type="button"
                        onClick={() => {
                          void toggleFullscreen();
                          voiceController.leaveRoom();
                        }}
                        className="rounded-xl bg-rose-600 hover:bg-rose-500 px-3.5 py-1.5 text-xs font-semibold text-white cursor-pointer"
                      >
                        ☎️ Disconnect
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* FILMSTRIP ROW (when spotlight is active) OR PARTICIPANT & STREAM GRID */}
            {participants.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-cyan-500/25 bg-[#0a1320]/75 backdrop-blur-md p-6 text-center space-y-2 shrink-0">
                <div className="text-2xl">🔊</div>
                <div className="text-sm font-semibold text-white">
                  No one is currently in this room
                </div>
              </div>
            ) : canRenderSpotlightStage && activeSpotlightItem ? (
              /* Filmstrip Row below spotlight showing both Screen Share tiles and Camera/Participant tiles */
              <div className="shrink-0 space-y-1.5">
                <div className="text-[11px] font-semibold text-[#8b95a7] uppercase tracking-wider px-1">
                  Stage Feeds &amp; Participants ({participants.length}
                  {screenFeedItems.length > 0
                    ? ` · ${screenFeedItems.length} Screen ${screenFeedItems.length === 1 ? 'Share' : 'Shares'}`
                    : ''}
                  )
                </div>
                <div className="flex items-center gap-2.5 overflow-x-auto pb-1 pt-0.5">
                  {stageFeedItems.map((item) =>
                    renderCompactStripTile(item, {
                      isSpotlighted: item.key === activeSpotlightItem.key,
                    }),
                  )}
                </div>
              </div>
            ) : isConnectedHere && watchedMediaItems.length > 0 ? (
              /* Dynamic Stage-Filling Multi-Feed Grid (splits 1..9 watched screens & cameras across the stage) */
              <>
                <div
                  className={`flex-1 min-h-[260px] w-full grid gap-2.5 sm:gap-3 ${getDynamicMediaGridClasses(watchedMediaItems.length)}`}
                >
                  {watchedMediaItems.map((item, idx) => {
                    const p = item.participant;
                    const isScreenTile = item.kind === 'screen';
                    const showVideo = item.hasActiveVideo;
                    const tileVolume = isScreenTile
                      ? (peerScreenVolumes[p.userId] ?? DEFAULT_VOLUME)
                      : (peerVolumes[p.userId] ?? DEFAULT_VOLUME);
                    const isLocallyMuted = !item.isMe && tileVolume === 0;

                    return (
                      <div
                        key={item.key}
                        onClick={() => handleSelectFeedToSpotlight(item)}
                        className={`group relative rounded-2xl border bg-black p-2.5 sm:p-3 flex flex-col justify-between min-h-[180px] h-full w-full overflow-hidden transition-all cursor-pointer ${getDynamicMediaTileSpan(
                          watchedMediaItems.length,
                          idx,
                        )} ${
                          isScreenTile
                            ? 'border-emerald-500/45 hover:border-emerald-400/80'
                            : p.speaking
                              ? 'border-emerald-400 ring-2 ring-emerald-400/30 shadow-lg shadow-emerald-500/10'
                              : 'border-cyan-500/30 hover:border-cyan-400/65'
                        }`}
                      >
                        {showVideo ? (
                          <MediaVideo
                            stream={item.stream}
                            muted={true}
                            mirrored={item.isMe && item.kind === 'camera' && mirrorPreview}
                            className="absolute inset-0 w-full h-full object-contain bg-black"
                          />
                        ) : (
                          <div className="flex-1 flex flex-col items-center justify-center gap-2 py-2 text-center">
                            <span className="text-2xl">{isScreenTile ? '🖥️' : '📹'}</span>
                            <span className="text-xs font-medium text-[#c2c9d6]">
                              Connecting {isScreenTile ? 'screen' : 'camera'} stream…
                            </span>
                          </div>
                        )}

                        <div className="relative z-10 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0 rounded-lg bg-black/70 backdrop-blur-xs px-2.5 py-1 border border-white/10">
                            {!isScreenTile && item.isStageHost && (
                              <span title="Stage Host" className="text-amber-400 text-xs">
                                👑
                              </span>
                            )}
                            <span className="text-xs">{isScreenTile ? '🖥️' : '📹'}</span>
                            <span className="text-xs font-semibold text-white truncate">
                              {isScreenTile
                                ? `${item.displayName}${item.isMe ? ' (You)' : ''} · Screen`
                                : `${item.displayName}${item.isMe ? ' (You)' : ''}`}
                            </span>
                          </div>

                          <div className="flex items-center gap-1 rounded-lg bg-black/70 backdrop-blur-xs px-2 py-1 text-xs border border-white/10">
                            {isScreenTile ? (
                              <>
                                <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-1.5 py-0.2 text-[10px] font-bold text-emerald-300">
                                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                                  LIVE
                                </span>
                                {isLocallyMuted && (
                                  <span
                                    title="Screen audio locally muted (0%)"
                                    className="rounded bg-rose-500/20 border border-rose-500/40 px-1 py-0.2 text-[10px] font-semibold text-rose-300"
                                  >
                                    🔇 0%
                                  </span>
                                )}
                              </>
                            ) : (
                              <>
                                {p.speaking && <span title="Speaking">🟢</span>}
                                {p.serverMuted ? (
                                  <span
                                    title="Server Muted by Host"
                                    className="text-rose-400 text-[11px] font-medium"
                                  >
                                    🔇
                                  </span>
                                ) : p.muted ? (
                                  <span title="Muted">🔇</span>
                                ) : null}
                                {p.deafened && <span title="Deafened">🎧</span>}
                                {isLocallyMuted && (
                                  <span
                                    title="Locally muted (0%)"
                                    className="rounded bg-rose-500/20 border border-rose-500/40 px-1 py-0.2 text-[10px] font-semibold text-rose-300"
                                  >
                                    🔇 0%
                                  </span>
                                )}
                              </>
                            )}

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleStopWatchingFeed(item);
                              }}
                              title={
                                item.isMe
                                  ? 'Hide local preview (keeps sharing)'
                                  : 'Stop watching this stream'
                              }
                              className="opacity-100 md:opacity-0 md:group-hover:opacity-100 rounded bg-rose-600/80 hover:bg-rose-500 px-1.5 py-0.5 text-[10px] text-white transition-opacity ml-1 cursor-pointer"
                            >
                              ✕
                            </button>

                            {showVideo && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  pendingFullscreenRef.current = true;
                                  handleSelectFeedToSpotlight(item);
                                }}
                                title="Full Screen"
                                className="opacity-100 md:opacity-0 md:group-hover:opacity-100 rounded bg-indigo-600/80 hover:bg-indigo-500 px-1.5 py-0.5 text-[10px] text-white transition-opacity ml-1 cursor-pointer"
                              >
                                ⛶
                              </button>
                            )}

                            {!isScreenTile && canModerateParticipants && !item.isMe && (
                              <ParticipantModerationDropdown
                                channelId={channelId}
                                targetUserId={p.userId}
                                displayName={item.displayName}
                                serverMuted={p.serverMuted}
                              />
                            )}
                          </div>
                        </div>

                        {showStreamStats && (
                          <div className="relative z-10 flex items-center justify-start pt-1 pointer-events-none">
                            <StreamStatsBadge
                              feedKey={item.key}
                              displayName={item.displayName}
                              kind={item.kind}
                              isMe={item.isMe}
                              align="left"
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {nonGridStripItems.length > 0 && (
                  <div className="shrink-0 space-y-1.5">
                    <div className="text-[11px] font-semibold text-[#8b95a7] uppercase tracking-wider px-1 flex items-center justify-between gap-2">
                      <span>
                        Participants &amp; Available Streams ({participants.length}
                        {unwatchedLiveItems.length > 0
                          ? ` · ${unwatchedLiveItems.length} Unwatched`
                          : ''}
                        )
                      </span>
                      {unwatchedLiveItems.length > 0 && (
                        <span className="text-[10px] font-normal normal-case text-[#8b95a7]">
                          Click any live stream to add it to the grid
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2.5 overflow-x-auto pb-1 pt-0.5">
                      {nonGridStripItems.map((item) =>
                        renderCompactStripTile(item, { addToGridOnClick: true }),
                      )}
                    </div>
                  </div>
                )}
              </>
            ) : (
              /* Voice Room & Opt-In Stream Lobby (streams stay paused until clicked or opened in Grid View) */
              <div className="grid grid-cols-1 @[460px]:grid-cols-2 @[740px]:grid-cols-3 gap-3">
                {stageFeedItems.map((item) => {
                  const p = item.participant;
                  const isScreenTile = item.kind === 'screen';
                  const isLiveFeed = item.isLive;
                  const isClickable = isConnectedHere && isLiveFeed;
                  const tileVolume = isScreenTile
                    ? (peerScreenVolumes[p.userId] ?? DEFAULT_VOLUME)
                    : (peerVolumes[p.userId] ?? DEFAULT_VOLUME);
                  const isLocallyMuted = !item.isMe && tileVolume === 0;

                  return (
                    <div
                      key={item.key}
                      onClick={() => {
                        if (isClickable) {
                          handleSelectFeedToSpotlight(item);
                        }
                      }}
                      className={`group relative rounded-2xl border bg-[#0b1320]/85 p-3 sm:p-4 flex flex-col justify-between min-h-40 sm:min-h-48 overflow-hidden transition-all ${
                        isScreenTile
                          ? 'border-emerald-500/45 hover:border-emerald-400/80'
                          : isLiveFeed
                            ? 'border-indigo-400/45 hover:border-indigo-300/80'
                            : p.speaking
                              ? 'border-emerald-400 ring-2 ring-emerald-400/30 shadow-lg shadow-emerald-500/10'
                              : 'border-cyan-500/25 hover:border-cyan-400/45'
                      } ${isClickable ? 'cursor-pointer' : ''}`}
                    >
                      {isLiveFeed ? (
                        <div className="flex-1 flex flex-col items-center justify-center gap-2.5 py-2 text-center">
                          <div className="relative">
                            <div
                              className={`h-14 w-14 rounded-full overflow-hidden flex items-center justify-center text-base font-bold ${
                                isScreenTile
                                  ? 'bg-emerald-500/20 border-2 border-emerald-400/60 text-emerald-200'
                                  : 'bg-indigo-500/20 border-2 border-indigo-400/60 text-indigo-200'
                              }`}
                            >
                              {item.avatarUrl ? (
                                <img
                                  src={item.avatarUrl}
                                  alt={item.displayName}
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                item.displayName.slice(0, 2).toUpperCase()
                              )}
                            </div>
                            <span className="absolute -bottom-1 -right-1 rounded-full bg-[#0b1320] border border-white/15 px-1.5 py-0.5 text-[10px]">
                              {isScreenTile ? '🖥️' : '📹'}
                            </span>
                          </div>
                          {isConnectedHere ? (
                            <div className="flex flex-wrap items-center justify-center gap-1.5">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleSelectFeedToSpotlight(item);
                                }}
                                className={`rounded-xl px-3 py-1.5 text-xs font-semibold text-white shadow-md transition-colors cursor-pointer ${
                                  isScreenTile
                                    ? 'bg-emerald-600 hover:bg-emerald-500'
                                    : 'bg-indigo-600 hover:bg-indigo-500'
                                }`}
                              >
                                {item.isMe
                                  ? isScreenTile
                                    ? '👁️ Preview Screen'
                                    : '👁️ Preview Camera'
                                  : isScreenTile
                                    ? '▶ Watch Stream'
                                    : '▶ Watch Camera'}
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleWatchInGrid(item);
                                }}
                                title="Open in Dynamic Grid View"
                                className="rounded-xl border border-cyan-500/30 bg-[#111b2c] hover:bg-cyan-950/50 px-2.5 py-1.5 text-xs font-medium text-cyan-200 hover:text-white transition-colors cursor-pointer"
                              >
                                ⊞ Grid
                              </button>
                            </div>
                          ) : (
                            <span className="text-xs font-medium text-[#8b95a7]">
                              Join room to watch {isScreenTile ? 'screen share' : 'camera'}
                            </span>
                          )}
                          {showStreamStats && isConnectedHere && item.isMe && (
                            <div className="pt-0.5">
                              <StreamStatsBadge
                                feedKey={item.key}
                                displayName={item.displayName}
                                kind={item.kind}
                                isMe={true}
                                align="left"
                              />
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="flex-1 flex items-center justify-center py-2">
                          <div
                            className={`h-14 w-14 rounded-full overflow-hidden flex items-center justify-center text-base font-bold transition-transform ${
                              activeAvatarPulses[p.userId]
                                ? 'ring-4 ring-indigo-400 ring-offset-2 ring-offset-[#0b1320] scale-110 shadow-lg shadow-indigo-500/50'
                                : p.speaking
                                  ? 'bg-emerald-500/25 border-2 border-emerald-400 text-emerald-200 scale-105'
                                  : 'bg-cyan-500/20 border border-cyan-400/40 text-cyan-200'
                            }`}
                          >
                            {item.avatarUrl ? (
                              <img
                                src={item.avatarUrl}
                                alt={item.displayName}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              item.displayName.slice(0, 2).toUpperCase()
                            )}
                          </div>
                        </div>
                      )}

                      <div className="relative z-10 flex items-center justify-between gap-2 pt-2">
                        <div className="flex items-center gap-1.5 min-w-0 rounded-lg bg-black/65 backdrop-blur-xs px-2.5 py-1">
                          {!isScreenTile && item.isStageHost && (
                            <span title="Stage Host" className="text-amber-400 text-xs">
                              👑
                            </span>
                          )}
                          {isScreenTile && <span className="text-xs">🖥️</span>}
                          <span className="text-xs font-semibold text-white truncate">
                            {isScreenTile
                              ? `${item.displayName}${item.isMe ? ' (You)' : ''} · Screen`
                              : `${item.displayName}${item.isMe ? ' (You)' : ''}`}
                          </span>
                        </div>

                        <div className="flex items-center gap-1 rounded-lg bg-black/65 backdrop-blur-xs px-2 py-1 text-xs">
                          {isScreenTile ? (
                            <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 px-1.5 py-0.2 text-[10px] font-bold text-emerald-300">
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                              LIVE
                            </span>
                          ) : (
                            <>
                              {p.speaking && <span title="Speaking">🟢</span>}
                              {p.serverMuted ? (
                                <span
                                  title="Server Muted by Host"
                                  className="text-rose-400 text-[11px] font-medium"
                                >
                                  🔇 Server-Muted
                                </span>
                              ) : p.muted ? (
                                <span title="Muted">🔇</span>
                              ) : null}
                              {p.deafened && <span title="Deafened">🎧</span>}
                              {p.videoEnabled && (
                                <span
                                  title="Camera Live"
                                  className="inline-flex items-center gap-1 rounded bg-indigo-500/25 px-1.5 py-0.2 text-[10px] font-bold text-indigo-200"
                                >
                                  📹 LIVE
                                </span>
                              )}
                              {isLocallyMuted && (
                                <span
                                  title="Locally muted (0%)"
                                  className="rounded bg-rose-500/20 border border-rose-500/40 px-1 py-0.2 text-[10px] font-semibold text-rose-300"
                                >
                                  🔇 0%
                                </span>
                              )}
                            </>
                          )}

                          {!isScreenTile && canModerateParticipants && !item.isMe && (
                            <ParticipantModerationDropdown
                              channelId={channelId}
                              targetUserId={p.userId}
                              displayName={item.displayName}
                              serverMuted={p.serverMuted}
                            />
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {/* Bottom Stage Control Dock (when connected to this room) */}
      {isConnectedHere && (
        <div className="shrink-0 px-2 sm:px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-3 pt-2 bg-transparent border-t border-cyan-500/20">
          <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2 rounded-2xl border border-cyan-500/30 bg-[#0a1320]/85 backdrop-blur-xl glow-cyan p-2 sm:p-2.5 shadow-xl">
            <div className="relative inline-flex items-stretch">
              <button
                type="button"
                disabled={!canSpeak || serverMuted}
                onClick={() => void voiceController.toggleMute()}
                title={serverMuted ? 'You have been server-muted by a Stage Host' : undefined}
                className={`rounded-l-xl border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  serverMuted
                    ? 'border-rose-500/40 bg-rose-500/20 text-rose-300 cursor-not-allowed opacity-80'
                    : muted
                      ? 'border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                      : 'border-cyan-500/25 bg-[#0e1826]/85 text-white hover:bg-cyan-950/40'
                }`}
              >
                {serverMuted ? '🔇 Server Muted' : muted ? '🔇 Unmute' : '🎤 Mute'}
              </button>
              <button
                type="button"
                data-audio-popover-toggle="true"
                title="Select Microphone Input Device"
                aria-label="Select Microphone Input Device"
                onClick={() => {
                  setEffectsMenuLocation(null);
                  setScreenMenuLocation(null);
                  setAudioMenuLocation((v) => (v === 'dock-input' ? null : 'dock-input'));
                }}
                className={`rounded-r-xl border border-l-0 px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  audioMenuLocation === 'dock-input'
                    ? 'border-cyan-400/55 bg-cyan-500/20 text-cyan-200'
                    : serverMuted
                      ? 'border-rose-500/40 bg-rose-500/20 text-rose-300'
                      : muted
                        ? 'border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                        : 'border-cyan-500/25 bg-[#0e1826]/85 text-white hover:bg-cyan-950/40'
                }`}
              >
                ▾
              </button>
              <AudioDevicesPopover
                open={audioMenuLocation === 'dock-input'}
                onClose={() => setAudioMenuLocation(null)}
                focus="input"
                onOpenFullSettings={openAudioSettings}
                className="max-md:fixed max-md:inset-x-3 max-md:bottom-20 max-md:mx-auto max-md:w-auto max-md:max-w-sm md:absolute md:bottom-full md:mb-3 md:left-0"
              />
            </div>

            <div className="relative inline-flex items-stretch">
              <button
                type="button"
                onClick={() => void voiceController.toggleDeafen()}
                className={`rounded-l-xl border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer flex items-center gap-1.5 ${
                  deafened
                    ? 'border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                    : 'border-cyan-500/25 bg-[#0e1826]/85 text-white hover:bg-cyan-950/40'
                }`}
              >
                <span>{deafened ? '🎧 Undeafen' : '🎧 Deafen'}</span>
                {outputDeviceIds.length > 1 && (
                  <span className="rounded bg-emerald-500/25 border border-emerald-400/40 px-1 text-[9px] font-mono text-emerald-200">
                    {outputDeviceIds.length}×
                  </span>
                )}
              </button>
              <button
                type="button"
                data-audio-popover-toggle="true"
                title="Select Audio Output Device(s)"
                aria-label="Select Audio Output Device(s)"
                onClick={() => {
                  setEffectsMenuLocation(null);
                  setScreenMenuLocation(null);
                  setAudioMenuLocation((v) => (v === 'dock-output' ? null : 'dock-output'));
                }}
                className={`rounded-r-xl border border-l-0 px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  audioMenuLocation === 'dock-output'
                    ? 'border-cyan-400/55 bg-cyan-500/20 text-cyan-200'
                    : deafened
                      ? 'border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                      : 'border-cyan-500/25 bg-[#0e1826]/85 text-white hover:bg-cyan-950/40'
                }`}
              >
                ▾
              </button>
              <AudioDevicesPopover
                open={audioMenuLocation === 'dock-output'}
                onClose={() => setAudioMenuLocation(null)}
                focus="output"
                onOpenFullSettings={openAudioSettings}
                className="max-md:fixed max-md:inset-x-3 max-md:bottom-20 max-md:mx-auto max-md:w-auto max-md:max-w-sm md:absolute md:bottom-full md:mb-3 md:left-0"
              />
            </div>

            <div className="relative inline-flex items-stretch">
              <button
                type="button"
                disabled={!canStream}
                onClick={() => void voiceController.toggleCamera()}
                className={`rounded-l-xl border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 flex items-center gap-1 ${
                  videoEnabled
                    ? 'border-indigo-500/50 bg-indigo-500/20 text-indigo-200'
                    : 'border-cyan-500/25 bg-[#0e1826]/85 text-white hover:bg-cyan-950/40'
                }`}
              >
                <span>{videoEnabled ? '📹 Stop Camera' : '📹 Camera'}</span>
                {cameraEffect.kind !== 'none' && (
                  <span title="Camera effect active" className="text-[10px]">
                    ✨
                  </span>
                )}
              </button>
              <button
                type="button"
                disabled={!canStream}
                title="Camera Blur & Virtual Backgrounds"
                onClick={() => {
                  setAudioMenuLocation(null);
                  setScreenMenuLocation(null);
                  setEffectsMenuLocation((v) => (v === 'dock' ? null : 'dock'));
                }}
                className={`rounded-r-xl border border-l-0 px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 ${
                  videoEnabled
                    ? 'border-indigo-500/50 bg-indigo-500/20 text-indigo-200'
                    : 'border-cyan-500/25 bg-[#0e1826]/85 text-white hover:bg-cyan-950/40'
                }`}
              >
                ▾
              </button>
              <CameraEffectsPopover
                open={effectsMenuLocation === 'dock'}
                onClose={() => setEffectsMenuLocation(null)}
                className="max-md:fixed max-md:inset-x-3 max-md:bottom-20 max-md:mx-auto max-md:w-auto max-md:max-w-sm md:absolute md:bottom-full md:mb-3 md:left-0"
              />
            </div>

            <div className="relative flex items-center">
              <button
                type="button"
                disabled={!canStream}
                title={`Screen Share (${screenQualityLabel}${
                  effectiveScreenRes !== screenResolution || effectiveScreenFps !== screenFps
                    ? ' · Guild capped'
                    : ''
                })`}
                onClick={() => void voiceController.toggleScreenShare()}
                className={`rounded-l-xl border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 ${
                  screenSharing
                    ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-200'
                    : 'border-cyan-500/25 bg-[#0e1826]/85 text-white hover:bg-cyan-950/40'
                }`}
              >
                {screenSharing ? '🖥️ Stop Sharing' : '🖥️ Share Screen'}
              </button>
              <button
                type="button"
                disabled={!canStream}
                title={`Screen Share Quality (${screenQualityLabel})`}
                onClick={() => {
                  setAudioMenuLocation(null);
                  setEffectsMenuLocation(null);
                  setScreenMenuLocation((v) => (v === 'dock' ? null : 'dock'));
                }}
                className={`rounded-r-xl border border-l-0 px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 ${
                  screenMenuLocation === 'dock' || screenSharing
                    ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-200'
                    : 'border-cyan-500/25 bg-[#0e1826]/85 text-white hover:bg-cyan-950/40'
                }`}
              >
                ▾
              </button>
              <ScreenShareQualityPopover
                open={screenMenuLocation === 'dock'}
                onClose={() => setScreenMenuLocation(null)}
                className="max-md:fixed max-md:inset-x-3 max-md:bottom-20 max-md:mx-auto max-md:w-auto max-md:max-w-sm md:absolute md:bottom-full md:mb-3 md:left-0"
              />
            </div>

            <button
              type="button"
              onClick={() => setWhiteboardOpen(!showWhiteboard)}
              className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer flex items-center gap-1.5 ${
                showWhiteboard
                  ? 'border-indigo-500 bg-indigo-600/30 text-indigo-200'
                  : hasWhiteboardActivity
                    ? 'border-indigo-500/40 bg-indigo-500/10 text-indigo-300 hover:bg-indigo-500/20'
                    : 'border-cyan-500/25 bg-[#0e1826]/85 text-white hover:bg-cyan-950/40'
              }`}
            >
              <span>🎨</span>
              <span>{showWhiteboard ? 'Close Board' : 'Whiteboard'}</span>
              {hasWhiteboardActivity && !showWhiteboard && (
                <span className="h-1.5 w-1.5 rounded-full bg-indigo-400 animate-pulse" />
              )}
            </button>

            {canRenderSpotlightStage && !showWhiteboard && (
              <button
                type="button"
                onClick={() => void toggleFullscreen()}
                className="rounded-xl border border-indigo-500/40 bg-indigo-600/20 hover:bg-indigo-600/30 px-3 py-1.5 text-xs font-medium text-indigo-200 transition-colors cursor-pointer flex items-center gap-1"
              >
                <span>⛶</span>
                <span>Full Screen</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => voiceController.leaveRoom()}
              className="rounded-xl bg-rose-600 hover:bg-rose-500 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              ☎️ Disconnect
            </button>
          </div>
        </div>
      )}

      {/* Floating Soundboard Trigger Toast Pills */}
      {recentTriggers.length > 0 && (
        <div className="pointer-events-none absolute top-16 right-4 z-30 flex flex-col gap-2 max-w-sm">
          {recentTriggers.map((t) => {
            const triggerMember = members[t.userId];
            const triggerName =
              triggerMember?.nickname ?? triggerMember?.user.displayName ?? 'Member';
            return (
              <div
                key={t.id}
                className="flex items-center gap-2 rounded-2xl border border-indigo-500/40 bg-[#0f1420]/95 px-3.5 py-2 text-xs text-white shadow-xl backdrop-blur-md animate-in fade-in slide-in-from-top-2 duration-200"
              >
                <span className="h-2 w-2 rounded-full bg-indigo-400 animate-pulse" />
                <div className="min-w-0">
                  <span className="font-bold text-indigo-300">{triggerName}</span>{' '}
                  <span className="text-gray-300">played</span>{' '}
                  <span className="font-semibold text-white">&quot;{t.soundName}&quot;</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
