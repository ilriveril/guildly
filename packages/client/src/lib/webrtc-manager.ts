'use client';

import { create } from 'zustand';
import {
  DEFAULT_GUILD_LIMITS,
  Permissions,
  clampCameraFps,
  clampCameraResolution,
  clampScreenShareFps,
  clampScreenShareResolution,
  computeAdaptiveSenderEncoding,
  getQualityTransitionDelayMs,
  hasPermission,
  isReceiveQualityMode,
  parseWatchPrefsPayload,
  resolveReceiveQualityTier,
  type CameraFps,
  type CameraResolution,
  type ClientFrame,
  type FeedVisibilityRole,
  type NormalizedPeerWatchPrefs,
  type ReceiveQualityMode,
  type ReceiveQualityTier,
  type ScreenShareFps,
  type ScreenShareResolution,
  type VoiceMusicTrackDTO,
  type VoiceParticipantState,
  type WhiteboardActionInput,
} from '@guildly/shared';
import { buildSelfViewer, resolveChannelPermissions } from '@/lib/channel-access';
import { useGuildStore } from '@/stores/guild-store';
import {
  consumeRecentEntrySoundJoin,
  useEntrySoundStore,
} from '@/stores/entry-sound-store';
import { useSoundboardStore } from '@/stores/soundboard-store';
import {
  DEFAULT_CAMERA_DEVICE_ID,
  subscribeToCameraDeviceChanges,
  subscribeToCameraEffectChanges,
  subscribeToCameraQualityChanges,
  subscribeToScreenQualityChanges,
  useCameraEffectsStore,
  type CameraEffect,
} from '@/stores/camera-effects-store';
import { CameraEffectProcessor } from './camera-effects/camera-processor';
import { soundFx } from './sound-fx';
import { audioAutoplayManager } from './audio-autoplay-manager';
import { getDesktopBridge, type VoiceInputMode } from './desktop-bridge';
import {
  createDesktopScreenAudioPipeline,
  type DesktopScreenAudioPipeline,
} from './desktop-screen-audio';
import {
  subscribeToAudioInputDeviceChanges,
  useAudioDevicesStore,
} from '@/stores/audio-devices-store';
import {
  aggregateOutboundFeedStats,
  extractPeerVideoStats,
  type FeedStreamStats,
  type PeerStreamVideoStat,
  type PeerTrackMapping,
  type StatsDeltaSample,
} from './stream-stats';

export type { FeedStreamStats, PeerStreamVideoStat };

const CAMERA_DIMENSIONS: Record<CameraResolution, { width: number; height: number }> = {
  '480p': { width: 854, height: 480 },
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
};

const SCREEN_DIMENSIONS: Record<ScreenShareResolution, { width: number; height: number } | null> = {
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
  '1440p': { width: 2560, height: 1440 },
  source: null,
};

function getScreenBitrate(res: ScreenShareResolution, fps: ScreenShareFps): number {
  const table: Record<ScreenShareResolution, Record<ScreenShareFps, number>> = {
    '720p': { 15: 1_800_000, 30: 2_500_000, 60: 4_000_000 },
    '1080p': { 15: 3_000_000, 30: 4_500_000, 60: 6_500_000 },
    '1440p': { 15: 5_000_000, 30: 8_000_000, 60: 10_000_000 },
    source: { 15: 6_000_000, 30: 9_500_000, 60: 12_000_000 },
  };
  return table[res][fps];
}

function getCameraBitrate(res: CameraResolution, fps: CameraFps): number {
  const table: Record<CameraResolution, Record<CameraFps, number>> = {
    '480p': { 24: 900_000, 30: 1_100_000, 60: 1_600_000 },
    '720p': { 24: 1_800_000, 30: 2_200_000, 60: 3_000_000 },
    '1080p': { 24: 3_200_000, 30: 4_000_000, 60: 5_000_000 },
  };
  return table[res][fps];
}

export type MediaSlotRole = 'mic' | 'screenAudio' | 'camera' | 'screenVideo';
export type StreamSourceRole = 'mic' | 'camera' | 'screen';

interface PeerSenderSlots {
  mic?: RTCRtpSender;
  screenAudio?: RTCRtpSender;
  camera?: RTCRtpSender;
  screenVideo?: RTCRtpSender;
}

interface PeerRemoteRoleMetadata {
  midRoles?: Partial<Record<string, MediaSlotRole>>;
  streamRoles?: Partial<Record<string, StreamSourceRole>>;
}

interface PeerNegotiationState {
  makingOffer: boolean;
  ignoreOffer: boolean;
  pendingNegotiation: boolean;
}

export const DEFAULT_PEER_VOLUME = 100;
export const MIN_PEER_VOLUME = 0;
export const MAX_PEER_VOLUME = 200;

const STORAGE_KEY_PEER_VOLUMES = 'guildly:voice:peer-volumes';
const STORAGE_KEY_PEER_SCREEN_VOLUMES = 'guildly:voice:peer-screen-volumes';
const STORAGE_KEY_PREV_PEER_VOLUMES = 'guildly:voice:prev-peer-volumes';
const STORAGE_KEY_PREV_PEER_SCREEN_VOLUMES = 'guildly:voice:prev-peer-screen-volumes';
const STORAGE_KEY_INPUT_MODE = 'guildly:voice:input-mode';
const STORAGE_KEY_PTT_RELEASE_DELAY = 'guildly:voice:ptt-release-delay-ms';
const STORAGE_KEY_RECEIVE_QUALITY_MODE = 'guildly:voice:receive-quality-mode';
const STORAGE_KEY_SHOW_STREAM_STATS = 'guildly:voice:show-stream-stats';

interface NetworkInformationLike {
  saveData?: boolean;
  addEventListener?: (type: 'change', listener: () => void) => void;
  removeEventListener?: (type: 'change', listener: () => void) => void;
}

function getBrowserSaveData(): boolean {
  if (typeof navigator === 'undefined') return false;
  const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
  return Boolean(conn?.saveData);
}

function loadStoredReceiveQualityMode(): ReceiveQualityMode {
  if (typeof window === 'undefined') return 'auto';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_RECEIVE_QUALITY_MODE);
    return isReceiveQualityMode(raw) ? raw : 'auto';
  } catch {
    return 'auto';
  }
}

function loadStoredShowStreamStats(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY_SHOW_STREAM_STATS) === '1';
  } catch {
    return false;
  }
}

export interface StageFeedRoleEntry {
  role: FeedVisibilityRole;
  gridCount: number;
}

export const DEFAULT_PTT_RELEASE_DELAY_MS = 200;
export const MIN_PTT_RELEASE_DELAY_MS = 50;
export const MAX_PTT_RELEASE_DELAY_MS = 1000;

export function clampPttReleaseDelay(ms: number): number {
  if (!Number.isFinite(ms)) return DEFAULT_PTT_RELEASE_DELAY_MS;
  return Math.max(MIN_PTT_RELEASE_DELAY_MS, Math.min(MAX_PTT_RELEASE_DELAY_MS, Math.round(ms)));
}

function loadStoredInputMode(): VoiceInputMode {
  if (typeof window === 'undefined') return 'voice-activity';
  try {
    return window.localStorage.getItem(STORAGE_KEY_INPUT_MODE) === 'push-to-talk'
      ? 'push-to-talk'
      : 'voice-activity';
  } catch {
    return 'voice-activity';
  }
}

function loadStoredPttDelay(): number {
  if (typeof window === 'undefined') return DEFAULT_PTT_RELEASE_DELAY_MS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_PTT_RELEASE_DELAY);
    if (!raw) return DEFAULT_PTT_RELEASE_DELAY_MS;
    return clampPttReleaseDelay(Number(raw));
  } catch {
    return DEFAULT_PTT_RELEASE_DELAY_MS;
  }
}

export function isMicTransmissionEnabled(st: {
  muted: boolean;
  deafened: boolean;
  serverMuted: boolean;
  inputMode: VoiceInputMode;
  pttActive: boolean;
}): boolean {
  if (st.serverMuted || st.deafened) return false;
  if (st.inputMode === 'push-to-talk') {
    return !st.muted && st.pttActive;
  }
  return !st.muted || st.pttActive;
}

export function clampPeerVolume(volume: number): number {
  if (!Number.isFinite(volume)) return DEFAULT_PEER_VOLUME;
  return Math.max(MIN_PEER_VOLUME, Math.min(MAX_PEER_VOLUME, Math.round(volume)));
}

function loadStoredVolumes(key: string): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof k === 'string' && typeof v === 'number' && Number.isFinite(v)) {
        out[k] = clampPeerVolume(v);
      }
    }
    return out;
  } catch {
    return {};
  }
}

function persistStoredVolumes(key: string, map: Record<string, number>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

interface VoiceMediaState {
  connectedChannelId: string | null;
  muted: boolean;
  deafened: boolean;
  speaking: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  serverMuted: boolean;
  inputMode: VoiceInputMode;
  pttActive: boolean;
  pttReleaseDelayMs: number;
  micWarning: string | null;
  autoplayBlocked: boolean;
  localVideoStream: MediaStream | null;
  localScreenStream: MediaStream | null;
  remoteStreams: Record<string, MediaStream>;
  remoteAudioStreams: Record<string, MediaStream>;
  remoteScreenAudioStreams: Record<string, MediaStream>;
  remoteVideoStreams: Record<string, MediaStream>;
  remoteScreenStreams: Record<string, MediaStream>;
  /** Opt-in watched feed keys (`${userId}:camera` or `${userId}:screen`). */
  watchedFeeds: Record<string, boolean>;
  /** Viewer's adaptive receive quality preference (`auto` | `data-saver` | `full`). */
  receiveQualityMode: ReceiveQualityMode;
  /** Whether the browser/OS currently reports `navigator.connection.saveData`. */
  browserSaveData: boolean;
  /** Computed requested quality tier per watched remote feed (`${userId}:${kind}`). */
  requestedFeedTiers: Record<string, ReceiveQualityTier>;
  /** Whether the compact live stream stats overlay is toggled on. */
  showStreamStats: boolean;
  /** Latest sampled WebRTC video stats keyed by `${userId}:camera` or `${userId}:screen`. */
  streamStats: Record<string, FeedStreamStats>;
  peerVolumes: Record<string, number>;
  peerScreenVolumes: Record<string, number>;
  prevPeerVolumes: Record<string, number>;
  prevPeerScreenVolumes: Record<string, number>;
  pendingVoiceSwitch: { targetChannelId: string } | null;
  whiteboardOpen: boolean;
  setReceiveQualityMode: (mode: ReceiveQualityMode) => void;
  setShowStreamStats: (show: boolean) => void;
  toggleShowStreamStats: () => void;
  setPeerVolume: (userId: string, volume: number) => void;
  setPeerScreenVolume: (userId: string, volume: number) => void;
  togglePeerMute: (userId: string) => void;
  togglePeerScreenMute: (userId: string) => void;
  resetPeerVolume: (userId: string) => void;
  resetPeerScreenVolume: (userId: string) => void;
  setAutoplayBlocked: (blocked: boolean) => void;
  setWhiteboardOpen: (open: boolean) => void;
  requestJoinVoice: (channelId: string) => void;
  confirmVoiceSwitch: () => void;
  cancelVoiceSwitch: () => void;
}

const VOLUME_SLOT_CONFIG = {
  voice: {
    stateKey: 'peerVolumes' as const,
    prevStateKey: 'prevPeerVolumes' as const,
    storageKey: STORAGE_KEY_PEER_VOLUMES,
    prevStorageKey: STORAGE_KEY_PREV_PEER_VOLUMES,
  },
  screen: {
    stateKey: 'peerScreenVolumes' as const,
    prevStateKey: 'prevPeerScreenVolumes' as const,
    storageKey: STORAGE_KEY_PEER_SCREEN_VOLUMES,
    prevStorageKey: STORAGE_KEY_PREV_PEER_SCREEN_VOLUMES,
  },
};

type VolumeSlotKind = keyof typeof VOLUME_SLOT_CONFIG;

export const useVoiceMediaStore = create<VoiceMediaState>()((set, get) => {
  const applyVolumeUpdate = (kind: VolumeSlotKind, userId: string, volume: number) => {
    const { stateKey, prevStateKey, storageKey, prevStorageKey } = VOLUME_SLOT_CONFIG[kind];
    const clamped = clampPeerVolume(volume);
    set((st) => {
      const nextVolumes = { ...st[stateKey], [userId]: clamped };
      persistStoredVolumes(storageKey, nextVolumes);

      if (clamped > 0) {
        const nextPrev = { ...st[prevStateKey], [userId]: clamped };
        persistStoredVolumes(prevStorageKey, nextPrev);
        return { [stateKey]: nextVolumes, [prevStateKey]: nextPrev } as Partial<VoiceMediaState>;
      }
      return { [stateKey]: nextVolumes } as Partial<VoiceMediaState>;
    });
  };

  const applyMuteToggle = (kind: VolumeSlotKind, userId: string) => {
    const { stateKey, prevStateKey, prevStorageKey } = VOLUME_SLOT_CONFIG[kind];
    const st = get();
    const current = st[stateKey][userId] ?? DEFAULT_PEER_VOLUME;
    if (current > 0) {
      const nextPrev = { ...st[prevStateKey], [userId]: current };
      persistStoredVolumes(prevStorageKey, nextPrev);
      set({ [prevStateKey]: nextPrev } as Partial<VoiceMediaState>);
      applyVolumeUpdate(kind, userId, 0);
    } else {
      const prev = st[prevStateKey][userId] ?? DEFAULT_PEER_VOLUME;
      applyVolumeUpdate(kind, userId, prev > 0 ? prev : DEFAULT_PEER_VOLUME);
    }
  };

  return {
    connectedChannelId: null,
    muted: false,
    deafened: false,
    speaking: false,
    videoEnabled: false,
    screenSharing: false,
    serverMuted: false,
    inputMode: loadStoredInputMode(),
    pttActive: false,
    pttReleaseDelayMs: loadStoredPttDelay(),
    micWarning: null,
    autoplayBlocked: false,
    localVideoStream: null,
    localScreenStream: null,
    remoteStreams: {},
    remoteAudioStreams: {},
    remoteScreenAudioStreams: {},
    remoteVideoStreams: {},
    remoteScreenStreams: {},
    watchedFeeds: {},
    receiveQualityMode: loadStoredReceiveQualityMode(),
    browserSaveData: getBrowserSaveData(),
    requestedFeedTiers: {},
    showStreamStats: loadStoredShowStreamStats(),
    streamStats: {},
    peerVolumes: loadStoredVolumes(STORAGE_KEY_PEER_VOLUMES),
    peerScreenVolumes: loadStoredVolumes(STORAGE_KEY_PEER_SCREEN_VOLUMES),
    prevPeerVolumes: loadStoredVolumes(STORAGE_KEY_PREV_PEER_VOLUMES),
    prevPeerScreenVolumes: loadStoredVolumes(STORAGE_KEY_PREV_PEER_SCREEN_VOLUMES),
    pendingVoiceSwitch: null,
    whiteboardOpen: false,
    setReceiveQualityMode: (mode) => {
      if (!isReceiveQualityMode(mode)) return;
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(STORAGE_KEY_RECEIVE_QUALITY_MODE, mode);
        }
      } catch {
        // ignore storage errors
      }
      set({ receiveQualityMode: mode });
      voiceController.reconcileAllWatchQualityHints();
    },
    setShowStreamStats: (show) => {
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(STORAGE_KEY_SHOW_STREAM_STATS, show ? '1' : '0');
        }
      } catch {
        // ignore storage errors
      }
      set({ showStreamStats: show });
      voiceController.syncStatsPolling();
    },
    toggleShowStreamStats: () => {
      const next = !get().showStreamStats;
      get().setShowStreamStats(next);
    },
    setPeerVolume: (userId, volume) => applyVolumeUpdate('voice', userId, volume),
    setPeerScreenVolume: (userId, volume) => applyVolumeUpdate('screen', userId, volume),
    togglePeerMute: (userId) => applyMuteToggle('voice', userId),
    togglePeerScreenMute: (userId) => applyMuteToggle('screen', userId),
    resetPeerVolume: (userId) => applyVolumeUpdate('voice', userId, DEFAULT_PEER_VOLUME),
    resetPeerScreenVolume: (userId) => applyVolumeUpdate('screen', userId, DEFAULT_PEER_VOLUME),
    setAutoplayBlocked: (blocked) => set({ autoplayBlocked: blocked }),
    setWhiteboardOpen: (open) =>
      set((st) => ({ whiteboardOpen: open && Boolean(st.connectedChannelId) })),
    requestJoinVoice: (channelId: string) => {
      if (!canConnectToVoiceChannel(channelId)) {
        useGuildStore.getState().setActiveChannel(channelId);
        set({ pendingVoiceSwitch: null });
        return;
      }
      const { connectedChannelId } = get();
      if (!connectedChannelId || connectedChannelId === channelId) {
        if (connectedChannelId !== channelId) {
          void voiceController.joinRoom(channelId);
        }
        useGuildStore.getState().setActiveChannel(channelId);
        set({ pendingVoiceSwitch: null });
      } else {
        set({ pendingVoiceSwitch: { targetChannelId: channelId } });
      }
    },
    confirmVoiceSwitch: () => {
      const { pendingVoiceSwitch } = get();
      if (pendingVoiceSwitch) {
        if (canConnectToVoiceChannel(pendingVoiceSwitch.targetChannelId)) {
          void voiceController.joinRoom(pendingVoiceSwitch.targetChannelId);
        }
        useGuildStore.getState().setActiveChannel(pendingVoiceSwitch.targetChannelId);
        set({ pendingVoiceSwitch: null });
      }
    },
    cancelVoiceSwitch: () => {
      set({ pendingVoiceSwitch: null });
    },
  };
});

if (typeof window !== 'undefined') {
  audioAutoplayManager.subscribe((blocked) => {
    useVoiceMediaStore.setState({ autoplayBlocked: blocked });
  });
}

function canConnectToVoiceChannel(channelId: string): boolean {
  const gs = useGuildStore.getState();
  const channel = gs.channels.find((c) => c.id === channelId);
  if (!channel || channel.type !== 'VOICE_STAGE') return false;
  const channelPerms = resolveChannelPermissions(
    gs.permissions,
    channel,
    buildSelfViewer(gs.self, gs.members, gs.roles),
  );
  return hasPermission(channelPerms, Permissions.CONNECT_VOICE);
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
};

class WebRTCVoiceController {
  private sendFrame: ((frame: ClientFrame) => boolean) | null = null;
  private selfUserId: string | null = null;
  private peers = new Map<string, RTCPeerConnection>();
  private peerSenders = new Map<string, PeerSenderSlots>();
  private peerRemoteRoles = new Map<string, PeerRemoteRoleMetadata>();
  private peerNegotiation = new Map<string, PeerNegotiationState>();
  /** Tracks which of OUR outbound media slots each remote peer watches and at what tier. */
  private peerWatchPrefs = new Map<string, NormalizedPeerWatchPrefs>();
  /** Latest quality tier signaled to each remote peer per `${peerId}:${kind}` feed. */
  private sentFeedTiers = new Map<string, ReceiveQualityTier>();
  /** Pending debounced downgrade/pause timers per `${peerId}:${kind}` feed. */
  private pendingTierTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Current visual layout roles reported by the mounted VoiceStage (null when unmounted). */
  private stageFeedRoles: {
    channelId: string;
    roles: Record<string, StageFeedRoleEntry>;
  } | null = null;
  private peerAudioStreams = new Map<string, MediaStream>();
  private peerScreenAudioStreams = new Map<string, MediaStream>();
  private peerCameraStreams = new Map<string, MediaStream>();
  private peerScreenStreams = new Map<string, MediaStream>();
  private pendingCandidates = new Map<string, RTCIceCandidateInit[]>();
  private micStream: MediaStream | null = null;
  private mutedBeforeDeafen: boolean | null = null;
  private rawCameraStream: MediaStream | null = null;
  private cameraStream: MediaStream | null = null;
  private cameraProcessor: CameraEffectProcessor | null = null;
  private screenStream: MediaStream | null = null;
  private desktopScreenAudio: DesktopScreenAudioPipeline | null = null;
  private audioCtx: AudioContext | null = null;
  private unregisterAudioCtx: (() => void) | null = null;
  private vadTimer: ReturnType<typeof setInterval> | null = null;
  private pttReleaseTimer: ReturnType<typeof setTimeout> | null = null;
  private statsDeltaCache = new Map<string, StatsDeltaSample>();
  private statsPollTimer: ReturnType<typeof setInterval> | null = null;
  private statsPollInFlight = false;
  private statsSubscriberCount = 0;
  private previousRoomPeerIds: Set<string> | null = null;
  private pendingSelfJoinChimeChannelId: string | null = null;

  constructor() {
    if (typeof window !== 'undefined') {
      subscribeToCameraEffectChanges((effect) => {
        void this.applyCameraEffect(effect);
      });
      subscribeToCameraQualityChanges(() => {
        void this.applyAdaptiveCameraConstraints();
      });
      subscribeToCameraDeviceChanges((deviceId) => {
        void this.switchCameraDevice(deviceId);
      });
      subscribeToScreenQualityChanges(() => {
        void this.updateScreenShareQuality();
      });
      subscribeToAudioInputDeviceChanges((deviceId) => {
        void this.switchAudioInputDevice(deviceId);
      });
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
          this.reconcileAllWatchQualityHints();
        });
      }
      const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
      conn?.addEventListener?.('change', () => {
        const nextSaveData = getBrowserSaveData();
        if (useVoiceMediaStore.getState().browserSaveData !== nextSaveData) {
          useVoiceMediaStore.setState({ browserSaveData: nextSaveData });
          this.reconcileAllWatchQualityHints();
        }
      });
    }
  }

  private getEffectiveCameraConfig(isSharingScreen: boolean): {
    resolution: CameraResolution;
    fps: CameraFps;
    width: number;
    height: number;
    maxBitrate: number;
  } {
    const camPrefs = useCameraEffectsStore.getState();
    const limits = useGuildStore.getState().guild?.limits ?? DEFAULT_GUILD_LIMITS;
    const baseRes = clampCameraResolution(camPrefs.cameraResolution, limits.maxCameraResolution);
    const baseFps = clampCameraFps(camPrefs.cameraFps, limits.maxCameraFps);

    const stepDown = isSharingScreen && camPrefs.adaptiveCameraStepDown;
    const resolution: CameraResolution = stepDown ? '480p' : baseRes;
    const fps: CameraFps = stepDown ? 24 : baseFps;
    const dims = CAMERA_DIMENSIONS[resolution];
    return {
      resolution,
      fps,
      width: dims.width,
      height: dims.height,
      maxBitrate: getCameraBitrate(resolution, fps),
    };
  }

  private getEffectiveScreenConfig(): {
    resolution: ScreenShareResolution;
    fps: ScreenShareFps;
    dims: { width: number; height: number } | null;
    maxBitrate: number;
    contentHint: 'detail' | 'motion';
  } {
    const prefs = useCameraEffectsStore.getState();
    const limits = useGuildStore.getState().guild?.limits ?? DEFAULT_GUILD_LIMITS;
    const resolution = clampScreenShareResolution(
      prefs.screenResolution,
      limits.maxScreenShareResolution,
    );
    const fps = clampScreenShareFps(prefs.screenFps, limits.maxScreenShareFps);
    return {
      resolution,
      fps,
      dims: SCREEN_DIMENSIONS[resolution],
      maxBitrate: getScreenBitrate(resolution, fps),
      contentHint: fps === 15 ? 'detail' : 'motion',
    };
  }

  private applySenderEncoding(
    sender: RTCRtpSender,
    role: 'camera' | 'screenVideo',
    peerId?: string,
  ) {
    if (typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
      return;
    }
    const isSharingScreen = Boolean(
      this.screenStream?.getVideoTracks().some((t) => t.readyState === 'live'),
    );
    const camCfg = role === 'camera' ? this.getEffectiveCameraConfig(isSharingScreen) : null;
    const screenCfg = role === 'screenVideo' ? this.getEffectiveScreenConfig() : null;

    const peerPrefs = peerId ? this.peerWatchPrefs.get(peerId) : undefined;
    const tier: ReceiveQualityTier =
      role === 'camera'
        ? (peerPrefs?.cameraQuality ?? 'high')
        : (peerPrefs?.screenQuality ?? 'high');

    const trackHeight =
      typeof sender.track?.getSettings === 'function'
        ? (sender.track.getSettings().height ?? null)
        : null;
    const baseHeight =
      role === 'camera'
        ? (trackHeight ?? camCfg!.height)
        : (trackHeight ?? screenCfg!.dims?.height ?? null);

    const adaptive = computeAdaptiveSenderEncoding({
      role,
      tier,
      baseBitrate: role === 'camera' ? camCfg!.maxBitrate : screenCfg!.maxBitrate,
      baseFps: role === 'camera' ? camCfg!.fps : screenCfg!.fps,
      baseHeight,
      contentHint: screenCfg?.contentHint,
    });

    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      const prevEncoding = params.encodings[0] ?? {};
      params.encodings[0] = {
        ...prevEncoding,
        active: adaptive.active,
        maxBitrate: adaptive.maxBitrate,
        maxFramerate: adaptive.maxFramerate,
        scaleResolutionDownBy: adaptive.scaleResolutionDownBy,
      };
      params.degradationPreference = adaptive.degradationPreference;

      void sender.setParameters(params).catch(() => {
        // Fallback for browsers that reject degradationPreference or scaleResolutionDownBy
        try {
          const fallbackParams = sender.getParameters();
          if (!fallbackParams.encodings || fallbackParams.encodings.length === 0) {
            fallbackParams.encodings = [{}];
          }
          fallbackParams.encodings[0] = {
            ...fallbackParams.encodings[0],
            active: adaptive.active,
            maxBitrate: adaptive.maxBitrate,
            maxFramerate: adaptive.maxFramerate,
          };
          void sender.setParameters(fallbackParams).catch(() => undefined);
        } catch {
          // Ignore browsers that reject dynamic RTCRtpSender parameter updates
        }
      });
    } catch {
      // Ignore browsers that reject dynamic RTCRtpSender parameter updates
    }
  }

  private applyPeerVideoSenderEncoding(peerId: string, role: 'camera' | 'screenVideo') {
    const sender = this.peerSenders.get(peerId)?.[role];
    if (sender) {
      this.applySenderEncoding(sender, role, peerId);
    }
  }

  private applyVideoSenderParameters(role: 'camera' | 'screenVideo') {
    for (const [peerId, slots] of this.peerSenders.entries()) {
      const sender = slots[role];
      if (sender) {
        this.applySenderEncoding(sender, role, peerId);
      }
    }
  }

  getActiveMicTrackAndStream(): { track: MediaStreamTrack | undefined; stream: MediaStream | null } {
    const rawTrack = this.micStream?.getAudioTracks().find((t) => t.readyState === 'live');
    return { track: rawTrack, stream: this.micStream };
  }

  private clearPttReleaseTimer() {
    if (this.pttReleaseTimer) {
      clearTimeout(this.pttReleaseTimer);
      this.pttReleaseTimer = null;
    }
  }

  setInputMode(mode: VoiceInputMode) {
    this.stopStatsPolling(true);
    this.clearPttReleaseTimer();
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(STORAGE_KEY_INPUT_MODE, mode);
      }
    } catch {
      // ignore storage errors
    }

    const st = useVoiceMediaStore.getState();
    const nextPttActive = false;
    const txEnabled = isMicTransmissionEnabled({
      muted: st.muted,
      deafened: st.deafened,
      serverMuted: st.serverMuted,
      inputMode: mode,
      pttActive: nextPttActive,
    });

    if (this.micStream) {
      for (const t of this.micStream.getAudioTracks()) {
        t.enabled = txEnabled;
      }
    }

    const nextSpeaking = txEnabled ? st.speaking : false;
    useVoiceMediaStore.setState({
      inputMode: mode,
      pttActive: nextPttActive,
      speaking: nextSpeaking,
    });

    if (st.connectedChannelId && !txEnabled && st.speaking) {
      this.sendFrame?.({ op: 'VOICE_STATE_SET', d: { speaking: false } });
    }
    void this.syncMicTrackToPeers();
  }

  setPttReleaseDelayMs(ms: number) {
    const clamped = clampPttReleaseDelay(ms);
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(STORAGE_KEY_PTT_RELEASE_DELAY, String(clamped));
      }
    } catch {
      // ignore storage errors
    }
    useVoiceMediaStore.setState({ pttReleaseDelayMs: clamped });
  }

  setPushToTalkPressed(pressed: boolean) {
    const st = useVoiceMediaStore.getState();
    if (!st.connectedChannelId) return;

    if (pressed) {
      this.stopStatsPolling(true);
    this.clearPttReleaseTimer();
      if (st.deafened || st.serverMuted) return;

      if (!st.pttActive) {
        useVoiceMediaStore.setState({ pttActive: true });
      }
      if (!this.getActiveMicTrackAndStream().track && !st.muted) {
        void this.ensureLiveMicStream(true).then(() => {
          void this.syncMicTrackToPeers();
        });
      } else {
        this.resumeAudioContext();
        void this.syncMicTrackToPeers();
      }
      return;
    }

    // Key released: apply release delay so trailing syllables aren't clipped
    this.stopStatsPolling(true);
    this.clearPttReleaseTimer();
    const delayMs = clampPttReleaseDelay(st.pttReleaseDelayMs);
    this.pttReleaseTimer = setTimeout(() => {
      this.pttReleaseTimer = null;
      const latest = useVoiceMediaStore.getState();
      if (!latest.pttActive) return;

      const txEnabled = isMicTransmissionEnabled({
        muted: latest.muted,
        deafened: latest.deafened,
        serverMuted: latest.serverMuted,
        inputMode: latest.inputMode,
        pttActive: false,
      });

      if (this.micStream) {
        for (const t of this.micStream.getAudioTracks()) {
          t.enabled = txEnabled;
        }
      }

      const nextSpeaking = txEnabled ? latest.speaking : false;
      useVoiceMediaStore.setState({
        pttActive: false,
        speaking: nextSpeaking,
      });

      if (latest.connectedChannelId && !txEnabled && latest.speaking) {
        this.sendFrame?.({ op: 'VOICE_STATE_SET', d: { speaking: false } });
      }
      void this.syncMicTrackToPeers();
    }, delayMs);
  }

  async syncMicTrackToPeers(): Promise<void> {
    const { track } = this.getActiveMicTrackAndStream();
    const st = useVoiceMediaStore.getState();
    const txEnabled = isMicTransmissionEnabled(st);

    if (this.micStream) {
      for (const t of this.micStream.getAudioTracks()) {
        t.enabled = txEnabled;
      }
    }
    if (track) {
      track.enabled = txEnabled;
    }

    for (const [peerId] of this.peers.entries()) {
      const sender = this.peerSenders.get(peerId)?.mic;
      if (sender && track && sender.track !== track) {
        try {
          await sender.replaceTrack(track);
        } catch (err) {
          console.warn('[WebRTCVoiceController] Error replacing mic track for peer:', peerId, err);
        }
      }
    }
  }

  private async ensureLiveMicStream(
    enabled: boolean,
  ): Promise<{ ok: boolean; warning: string | null }> {
    const { track: activeMicTrack } = this.getActiveMicTrackAndStream();
    if (activeMicTrack) {
      return { ok: true, warning: null };
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return {
        ok: false,
        warning: 'Microphone permission denied or no input device found.',
      };
    }

    if (this.micStream) {
      for (const t of this.micStream.getTracks()) {
        t.stop();
      }
      this.micStream = null;
    }

    try {
      this.micStream = await this.acquireMicStream();
      for (const t of this.micStream.getAudioTracks()) {
        t.enabled = enabled;
      }
      this.startVoiceActivityDetection(this.micStream);
      await this.syncTracksToAllPeers();
      return { ok: true, warning: null };
    } catch {
      return {
        ok: false,
        warning: 'Microphone permission denied or no input device found.',
      };
    }
  }

  private getAudioCaptureConstraints(deviceIdOverride?: string): MediaTrackConstraints {
    const targetId = deviceIdOverride ?? useAudioDevicesStore.getState().inputDeviceId;
    return {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      ...(targetId && targetId !== 'default' ? { deviceId: { exact: targetId } } : {}),
    };
  }

  private async acquireMicStream(
    deviceIdOverride?: string,
    allowFallbackToDefault = true,
  ): Promise<MediaStream> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('MediaDevices unavailable');
    }
    const targetId = deviceIdOverride ?? useAudioDevicesStore.getState().inputDeviceId;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: this.getAudioCaptureConstraints(targetId),
        video: false,
      });
      void useAudioDevicesStore.getState().refreshDevices();
      return stream;
    } catch (err) {
      const name = (err as { name?: string })?.name;
      const canFallback =
        allowFallbackToDefault &&
        Boolean(targetId && targetId !== 'default') &&
        (name === 'OverconstrainedError' || name === 'NotFoundError');
      if (!canFallback) {
        throw err;
      }
      const fallbackStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      void useAudioDevicesStore.getState().refreshDevices();
      return fallbackStream;
    }
  }

  async switchAudioInputDevice(
    deviceId: string,
  ): Promise<{ ok: boolean; warning: string | null }> {
    if (!useVoiceMediaStore.getState().connectedChannelId) {
      return { ok: true, warning: null };
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return { ok: false, warning: 'MediaDevices unavailable.' };
    }

    let nextStream: MediaStream;
    try {
      nextStream = await this.acquireMicStream(deviceId, deviceId === 'default');
    } catch {
      const warning =
        'Selected microphone could not be opened; keeping your previous microphone active.';
      useVoiceMediaStore.setState({ micWarning: warning });
      return { ok: false, warning };
    }

    const latest = useVoiceMediaStore.getState();
    if (!latest.connectedChannelId) {
      for (const t of nextStream.getTracks()) {
        t.stop();
      }
      return { ok: false, warning: null };
    }

    const oldStream = this.micStream;
    this.micStream = nextStream;
    if (oldStream) {
      for (const t of oldStream.getTracks()) {
        t.stop();
      }
    }

    const txEnabled = isMicTransmissionEnabled(latest);
    for (const t of nextStream.getAudioTracks()) {
      t.enabled = txEnabled;
    }

    this.startVoiceActivityDetection(nextStream);
    useVoiceMediaStore.setState({ micWarning: null });

    let allPeersHaveMicSender = true;
    for (const peerId of this.peers.keys()) {
      if (!this.peerSenders.get(peerId)?.mic) {
        allPeersHaveMicSender = false;
        break;
      }
    }

    if (allPeersHaveMicSender) {
      await this.syncMicTrackToPeers();
    } else {
      await this.syncTracksToAllPeers();
    }

    return { ok: true, warning: null };
  }

  bindGateway(send: (frame: ClientFrame) => boolean, selfUserId: string | null) {
    this.sendFrame = send;
    this.selfUserId = selfUserId;
  }

  sendMusicCommand(command: {
    channelId: string;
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
  }): boolean {
    if (this.sendFrame) {
      return this.sendFrame({
        op: 'VOICE_MUSIC_COMMAND',
        d: command,
      });
    }
    return false;
  }

  sendWhiteboardAction(channelId: string, action: WhiteboardActionInput): boolean {
    if (useVoiceMediaStore.getState().connectedChannelId !== channelId) {
      return false;
    }
    if (this.sendFrame) {
      return this.sendFrame({
        op: 'VOICE_WHITEBOARD_ACTION',
        d: { channelId, action },
      });
    }
    return false;
  }

  sendSoundboardPlay(channelId: string, soundId: string): boolean {
    if (this.sendFrame) {
      return this.sendFrame({
        op: 'VOICE_SOUNDBOARD_PLAY',
        d: { channelId, soundId },
      });
    }
    return false;
  }

  async joinRoom(channelId: string) {
    if (!canConnectToVoiceChannel(channelId)) return;
    const store = useVoiceMediaStore.getState();
    if (store.connectedChannelId === channelId) return;

    // Clean up any previous room connections first
    this.cleanupMediaAndPeers(false);
    this.mutedBeforeDeafen = null;
    this.stopStatsPolling(true);
    this.clearPttReleaseTimer();

    let muted = false;
    let micWarning: string | null = null;
    const initialInputMode = useVoiceMediaStore.getState().inputMode;
    const initialTxEnabled = isMicTransmissionEnabled({
      muted: false,
      deafened: false,
      serverMuted: false,
      inputMode: initialInputMode,
      pttActive: false,
    });

    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.getUserMedia === 'function'
    ) {
      try {
        this.micStream = await this.acquireMicStream();
        for (const t of this.micStream.getAudioTracks()) {
          t.enabled = initialTxEnabled;
        }
        this.startVoiceActivityDetection(this.micStream);
      } catch {
        muted = true;
        micWarning = 'Joined in Listen-Only Mode (No microphone detected or permission denied)';
      }
    } else {
      muted = true;
      micWarning = 'Joined in Listen-Only Mode (MediaDevices unavailable)';
    }

    useVoiceMediaStore.setState({
      connectedChannelId: channelId,
      muted,
      deafened: false,
      speaking: false,
      pttActive: false,
      videoEnabled: false,
      screenSharing: false,
      localVideoStream: null,
      localScreenStream: null,
      remoteStreams: {},
      remoteAudioStreams: {},
      remoteScreenAudioStreams: {},
      remoteVideoStreams: {},
      remoteScreenStreams: {},
      watchedFeeds: {},
      streamStats: {},
      micWarning,
      whiteboardOpen: false,
    });
    this.syncStatsPolling();

    this.previousRoomPeerIds = null;
    const myEntrySound = useEntrySoundStore.getState().entrySound;
    const sbState = useSoundboardStore.getState();
    const expectOwnEntryClip =
      Boolean(myEntrySound?.enabled) && !sbState.muted && sbState.personalVolume > 0;
    if (expectOwnEntryClip) {
      // Defer local join chime until VOICE_STATE_UPDATE confirms join:
      // if VOICE_ENTRY_SOUND_PLAY fires, it replaces the chime; otherwise we fall back.
      this.pendingSelfJoinChimeChannelId = channelId;
    } else {
      this.pendingSelfJoinChimeChannelId = null;
      soundFx.play('join');
    }

    this.sendFrame?.({
      op: 'VOICE_JOIN',
      d: { channelId, muted, deafened: false },
    });
  }

  leaveRoom() {
    const { connectedChannelId } = useVoiceMediaStore.getState();
    this.cleanupMediaAndPeers(true);
    if (connectedChannelId) {
      soundFx.play('leave');
      this.sendFrame?.({ op: 'VOICE_LEAVE', d: {} });
    }
  }

  /** Roll back optimistic local voice connection state if the server rejects VOICE_JOIN. */
  handleJoinRejected(channelId?: string) {
    const { connectedChannelId } = useVoiceMediaStore.getState();
    if (!connectedChannelId) return;
    if (channelId && connectedChannelId !== channelId) return;
    this.pendingSelfJoinChimeChannelId = null;
    this.cleanupMediaAndPeers(true);
  }

  async toggleMute() {
    const st = useVoiceMediaStore.getState();
    if (!st.connectedChannelId) return;

    const nextMuted = !st.muted;

    // Prevent unmuting if server-muted by host (unmuting while deafened also undeafens)
    if (!nextMuted && st.serverMuted) {
      return;
    }

    // If unmuting and we don't have a live microphone track yet, request it now
    if (!nextMuted && !this.getActiveMicTrackAndStream().track) {
      const initialEnabled = isMicTransmissionEnabled({
        muted: false,
        deafened: false,
        serverMuted: st.serverMuted,
        inputMode: st.inputMode,
        pttActive: st.pttActive,
      });
      const micResult = await this.ensureLiveMicStream(initialEnabled);
      if (!micResult.ok) {
        useVoiceMediaStore.setState({
          micWarning: micResult.warning,
        });
        return;
      }
      const latest = useVoiceMediaStore.getState();
      if (!latest.connectedChannelId || latest.serverMuted) {
        if (this.micStream) {
          for (const track of this.micStream.getAudioTracks()) {
            track.enabled = false;
          }
        }
        return;
      }
    }

    const current = useVoiceMediaStore.getState();
    const nextDeafened = nextMuted ? current.deafened : false;
    if (!nextDeafened) {
      this.mutedBeforeDeafen = null;
    }

    const txEnabled = isMicTransmissionEnabled({
      muted: nextMuted,
      deafened: nextDeafened,
      serverMuted: current.serverMuted,
      inputMode: current.inputMode,
      pttActive: current.pttActive,
    });

    if (this.micStream) {
      for (const track of this.micStream.getAudioTracks()) {
        track.enabled = txEnabled;
      }
    }

    const nextSpeaking = txEnabled ? current.speaking : false;
    useVoiceMediaStore.setState({
      muted: nextMuted,
      deafened: nextDeafened,
      speaking: nextSpeaking,
      micWarning: nextMuted ? current.micWarning : null,
    });

    if (!nextMuted) {
      this.resumeAudioContext();
      void this.syncMicTrackToPeers();
    }

    soundFx.play(nextMuted ? 'mute' : 'unmute');

    this.sendFrame?.({
      op: 'VOICE_STATE_SET',
      d: {
        muted: nextMuted,
        deafened: nextDeafened,
        speaking: nextSpeaking,
      },
    });
  }

  async toggleDeafen() {
    const st = useVoiceMediaStore.getState();
    if (!st.connectedChannelId) return;

    const nextDeafened = !st.deafened;
    let nextMuted: boolean;
    let nextMicWarning = st.micWarning;

    if (nextDeafened) {
      this.stopStatsPolling(true);
    this.clearPttReleaseTimer();
      this.mutedBeforeDeafen = st.muted;
      nextMuted = true;
    } else {
      const restoreMuted = this.mutedBeforeDeafen ?? false;
      this.mutedBeforeDeafen = null;
      nextMuted = st.serverMuted ? true : restoreMuted;

      if (!nextMuted && !this.getActiveMicTrackAndStream().track) {
        const initialEnabled = isMicTransmissionEnabled({
          muted: false,
          deafened: false,
          serverMuted: st.serverMuted,
          inputMode: st.inputMode,
          pttActive: false,
        });
        const micResult = await this.ensureLiveMicStream(initialEnabled);
        const latest = useVoiceMediaStore.getState();
        if (!latest.connectedChannelId) return;
        if (!micResult.ok) {
          nextMuted = true;
          nextMicWarning = micResult.warning;
        } else if (latest.serverMuted) {
          nextMuted = true;
        } else {
          nextMicWarning = null;
        }
      } else if (!nextMuted) {
        nextMicWarning = null;
      }
    }

    const latestState = useVoiceMediaStore.getState();
    const nextPttActive = nextDeafened ? false : latestState.pttActive;
    const txEnabled = isMicTransmissionEnabled({
      muted: nextMuted,
      deafened: nextDeafened,
      serverMuted: latestState.serverMuted,
      inputMode: latestState.inputMode,
      pttActive: nextPttActive,
    });

    if (this.micStream) {
      for (const track of this.micStream.getAudioTracks()) {
        track.enabled = txEnabled;
      }
    }

    useVoiceMediaStore.setState({
      deafened: nextDeafened,
      muted: nextMuted,
      pttActive: nextPttActive,
      speaking: false,
      micWarning: nextMicWarning,
    });

    if (!nextMuted) {
      this.resumeAudioContext();
      void this.syncMicTrackToPeers();
    }

    soundFx.play(nextDeafened ? 'deafen' : 'undeafen');

    this.sendFrame?.({
      op: 'VOICE_STATE_SET',
      d: {
        deafened: nextDeafened,
        muted: nextMuted,
        speaking: false,
      },
    });
  }

  private stopCameraResources() {
    if (this.cameraProcessor) {
      this.cameraProcessor.stop();
      this.cameraProcessor = null;
    }
    for (const s of [this.cameraStream, this.rawCameraStream]) {
      if (s) {
        for (const t of s.getTracks()) t.stop();
      }
    }
    this.cameraStream = null;
    this.rawCameraStream = null;
    useCameraEffectsStore.getState().setProcessingStatus('idle', null);
  }

  private async buildOutgoingCameraStream(
    effect: CameraEffect,
    fps: number,
  ): Promise<{ stream: MediaStream | null; fallbackWarning: string | null }> {
    const raw = this.rawCameraStream;
    const rawTrack = raw?.getVideoTracks().find((t) => t.readyState === 'live');
    if (!raw || !rawTrack) {
      return { stream: null, fallbackWarning: null };
    }

    if (effect.kind === 'none') {
      if (this.cameraProcessor) {
        this.cameraProcessor.stop();
        this.cameraProcessor = null;
      }
      useCameraEffectsStore.getState().setProcessingStatus('idle', null);
      return { stream: raw, fallbackWarning: null };
    }

    // Reuse active processor when switching between blur / blurRadius / backgrounds
    if (this.cameraProcessor) {
      try {
        await this.cameraProcessor.updateEffect(effect);
        this.cameraProcessor.setFps(fps);
        const existingTrack = this.cameraProcessor.getOutputTrack();
        if (existingTrack && existingTrack.readyState === 'live') {
          useCameraEffectsStore.getState().setProcessingStatus('active', null);
          return {
            stream:
              this.cameraStream && this.cameraStream.getVideoTracks()[0] === existingTrack
                ? this.cameraStream
                : new MediaStream([existingTrack]),
            fallbackWarning: null,
          };
        }
      } catch {
        this.cameraProcessor.stop();
        this.cameraProcessor = null;
      }
    }

    useCameraEffectsStore.getState().setProcessingStatus('loading', null);
    const processor = new CameraEffectProcessor(rawTrack);
    this.cameraProcessor = processor;

    try {
      const processedTrack = await processor.start(effect, fps);
      // Guard against camera toggled off while async model was loading
      if (!this.rawCameraStream || rawTrack.readyState !== 'live') {
        processor.stop();
        if (this.cameraProcessor === processor) this.cameraProcessor = null;
        return { stream: null, fallbackWarning: null };
      }
      useCameraEffectsStore.getState().setProcessingStatus('active', null);
      return { stream: new MediaStream([processedTrack]), fallbackWarning: null };
    } catch (err) {
      processor.stop();
      if (this.cameraProcessor === processor) this.cameraProcessor = null;
      const detail =
        err instanceof Error ? err.message : 'Camera effects failed to initialize.';
      useCameraEffectsStore.getState().setProcessingStatus('error', detail);
      return {
        stream: raw,
        fallbackWarning: 'Camera background effects unavailable on this device; using raw camera.',
      };
    }
  }

  async applyCameraEffect(effectOverride?: CameraEffect) {
    const st = useVoiceMediaStore.getState();
    if (!st.connectedChannelId || !st.videoEnabled || !this.rawCameraStream) {
      return;
    }

    const effect = effectOverride ?? useCameraEffectsStore.getState().effect;
    const isSharingScreen = Boolean(
      this.screenStream?.getVideoTracks().some((t) => t.readyState === 'live'),
    );
    const camCfg = this.getEffectiveCameraConfig(isSharingScreen);
    const prevTrackId = this.cameraStream?.getVideoTracks()[0]?.id;

    const { stream, fallbackWarning } = await this.buildOutgoingCameraStream(effect, camCfg.fps);
    if (!stream || !useVoiceMediaStore.getState().videoEnabled) {
      return;
    }

    this.cameraStream = stream;
    const nextTrackId = stream.getVideoTracks()[0]?.id;

    if (fallbackWarning) {
      useVoiceMediaStore.setState({ micWarning: fallbackWarning });
    }

    if (prevTrackId !== nextTrackId) {
      useVoiceMediaStore.setState({ localVideoStream: stream });
      await this.replaceCameraTrackOnPeers();
    }
  }

  private async replaceCameraTrackOnPeers() {
    for (const [peerId, pc] of this.peers.entries()) {
      const hadSender = Boolean(this.peerSenders.get(peerId)?.camera);
      this.attachLocalTracks(peerId, pc);
      if (!hadSender) {
        await this.negotiateOffer(peerId, pc);
      }
    }
  }

  private async acquireCameraStream(
    camCfg: { width: number; height: number; fps: number },
    deviceIdOverride?: string,
    allowFallbackToDefault = true,
  ): Promise<MediaStream> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('MediaDevices unavailable');
    }
    const targetId = deviceIdOverride ?? useCameraEffectsStore.getState().cameraDeviceId;
    const baseConstraints: MediaTrackConstraints = {
      width: { ideal: camCfg.width },
      height: { ideal: camCfg.height },
      frameRate: { ideal: camCfg.fps },
    };
    const useSpecificDevice =
      Boolean(targetId) && targetId !== DEFAULT_CAMERA_DEVICE_ID;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: useSpecificDevice
          ? { ...baseConstraints, deviceId: { exact: targetId } }
          : baseConstraints,
        audio: false,
      });
      void useCameraEffectsStore.getState().refreshCameraDevices();
      return stream;
    } catch (err) {
      const name = (err as { name?: string })?.name;
      const canFallback =
        allowFallbackToDefault &&
        useSpecificDevice &&
        (name === 'OverconstrainedError' || name === 'NotFoundError');
      if (!canFallback) {
        throw err;
      }
      const fallbackStream = await navigator.mediaDevices.getUserMedia({
        video: baseConstraints,
        audio: false,
      });
      void useCameraEffectsStore.getState().refreshCameraDevices();
      return fallbackStream;
    }
  }

  async switchCameraDevice(
    deviceId: string,
  ): Promise<{ ok: boolean; warning: string | null }> {
    const st = useVoiceMediaStore.getState();
    if (!st.connectedChannelId || !st.videoEnabled) {
      return { ok: true, warning: null };
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return { ok: false, warning: 'MediaDevices unavailable.' };
    }

    const currentTrack = this.rawCameraStream?.getVideoTracks().find((t) => t.readyState === 'live');
    const currentDeviceId = currentTrack?.getSettings?.().deviceId;
    if (
      deviceId !== DEFAULT_CAMERA_DEVICE_ID &&
      currentDeviceId &&
      currentDeviceId === deviceId
    ) {
      return { ok: true, warning: null };
    }

    const isSharingScreen = Boolean(
      this.screenStream?.getVideoTracks().some((t) => t.readyState === 'live'),
    );
    const camCfg = this.getEffectiveCameraConfig(isSharingScreen);

    let nextRawCam: MediaStream;
    try {
      nextRawCam = await this.acquireCameraStream(
        camCfg,
        deviceId,
        deviceId === DEFAULT_CAMERA_DEVICE_ID,
      );
    } catch {
      const warning =
        'Selected camera could not be opened; keeping your previous camera active.';
      useVoiceMediaStore.setState({ micWarning: warning });
      return { ok: false, warning };
    }

    const latest = useVoiceMediaStore.getState();
    if (!latest.connectedChannelId || !latest.videoEnabled) {
      for (const t of nextRawCam.getTracks()) {
        t.stop();
      }
      return { ok: false, warning: null };
    }

    // Stop previous camera processor and streams before switching to the new raw stream
    this.stopCameraResources();
    this.rawCameraStream = nextRawCam;
    const rawTrack = nextRawCam.getVideoTracks()[0];
    if (rawTrack) {
      if ('contentHint' in rawTrack) {
        rawTrack.contentHint = 'motion';
      }
      rawTrack.onended = () => {
        if (this.rawCameraStream !== nextRawCam) return;
        this.stopCameraResources();
        useVoiceMediaStore.setState({ videoEnabled: false, localVideoStream: null });
        this.sendFrame?.({ op: 'VOICE_STATE_SET', d: { videoEnabled: false } });
        void this.syncTracksToAllPeers();
      };
    }

    const effect = useCameraEffectsStore.getState().effect;
    const { stream, fallbackWarning } = await this.buildOutgoingCameraStream(
      effect,
      camCfg.fps,
    );
    this.cameraStream = stream ?? nextRawCam;
    const outCamTrack = this.cameraStream.getVideoTracks()[0];
    if (outCamTrack && 'contentHint' in outCamTrack) {
      outCamTrack.contentHint = 'motion';
    }

    useVoiceMediaStore.setState({
      localVideoStream: this.cameraStream,
      micWarning: fallbackWarning,
    });
    await this.replaceCameraTrackOnPeers();
    return { ok: true, warning: fallbackWarning };
  }

  private getConcurrentStreamRoomStatus(channelId: string): {
    active: number;
    max: number;
  } {
    const guildState = useGuildStore.getState();
    const max =
      guildState.guild?.limits?.maxConcurrentStreamsPerRoom ??
      DEFAULT_GUILD_LIMITS.maxConcurrentStreamsPerRoom;
    let active = 0;
    for (const v of guildState.voiceStates) {
      if (v.channelId !== channelId) continue;
      if (v.videoEnabled) active += 1;
      if (v.screenSharing) active += 1;
    }
    return { active, max };
  }

  private isWatchingRemoteFeed(peerId: string, kind: 'camera' | 'screen'): boolean {
    const key = `${peerId}:${kind}`;
    return Boolean(useVoiceMediaStore.getState().watchedFeeds[key]);
  }

  private setSelfWatchedFeed(kind: 'camera' | 'screen', active: boolean) {
    const myId = this.selfUserId;
    if (!myId) return;
    const key = `${myId}:${kind}`;
    useVoiceMediaStore.setState((st) => {
      if (active) {
        if (st.watchedFeeds[key]) return st;
        return { watchedFeeds: { ...st.watchedFeeds, [key]: true } };
      }
      if (!st.watchedFeeds[key]) return st;
      const next = { ...st.watchedFeeds };
      delete next[key];
      return { watchedFeeds: next };
    });
  }

  private resetOutboundWatchersForSlot(slot: 'camera' | 'screen') {
    const qualityKey = slot === 'camera' ? 'cameraQuality' : 'screenQuality';
    for (const prefs of this.peerWatchPrefs.values()) {
      prefs[slot] = false;
      prefs[qualityKey] = 'high';
    }
  }

  private clearPendingTierTimer(feedKey: string) {
    const existing = this.pendingTierTimers.get(feedKey);
    if (existing) {
      clearTimeout(existing);
      this.pendingTierTimers.delete(feedKey);
    }
  }

  private clearAllPendingTierTimers() {
    for (const timer of this.pendingTierTimers.values()) {
      clearTimeout(timer);
    }
    this.pendingTierTimers.clear();
  }

  private clearQualityStateForFeed(feedKey: string) {
    this.clearPendingTierTimer(feedKey);
    this.sentFeedTiers.delete(feedKey);
    const current = useVoiceMediaStore.getState().requestedFeedTiers;
    if (feedKey in current) {
      useVoiceMediaStore.setState((st) => {
        if (!(feedKey in st.requestedFeedTiers)) return st;
        const next = { ...st.requestedFeedTiers };
        delete next[feedKey];
        return { requestedFeedTiers: next };
      });
    }
  }

  private isDocumentHidden(): boolean {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden';
  }

  private computeTargetTierForFeed(
    feedKey: string,
    fallbackRole: FeedVisibilityRole = 'spotlight',
  ): ReceiveQualityTier {
    const st = useVoiceMediaStore.getState();
    const isConnected = Boolean(st.connectedChannelId);
    if (!isConnected) return 'paused';

    if (this.isDocumentHidden()) {
      return resolveReceiveQualityTier({
        role: 'hidden',
        mode: st.receiveQualityMode,
        saveData: st.browserSaveData,
      });
    }

    const stage = this.stageFeedRoles;
    if (!stage || stage.channelId !== st.connectedChannelId) {
      // VoiceStage is not mounted for the connected room (e.g. viewing text channel / chat-only)
      return resolveReceiveQualityTier({
        role: 'hidden',
        mode: st.receiveQualityMode,
        saveData: st.browserSaveData,
      });
    }

    const entry = stage.roles[feedKey];
    const role: FeedVisibilityRole = entry ? entry.role : fallbackRole;
    const gridCount = entry ? entry.gridCount : 1;

    return resolveReceiveQualityTier({
      role,
      gridCount,
      mode: st.receiveQualityMode,
      saveData: st.browserSaveData,
    });
  }

  /** Called by VoiceStage whenever layout, spotlight, fullscreen, whiteboard, or PiP changes. */
  setStageFeedRoles(channelId: string, roles: Record<string, StageFeedRoleEntry>) {
    this.stageFeedRoles = { channelId, roles };
    this.reconcileAllWatchQualityHints();
  }

  /** Called by VoiceStage on unmount (e.g. switching to a text channel or chat-only view). */
  clearStageFeedRoles(channelId: string) {
    if (this.stageFeedRoles?.channelId === channelId) {
      this.stageFeedRoles = null;
      this.reconcileAllWatchQualityHints();
    }
  }

  /** Re-evaluates target tiers for all currently watched remote feeds with asymmetric debouncing. */
  reconcileAllWatchQualityHints() {
    const st = useVoiceMediaStore.getState();
    if (!st.connectedChannelId) return;

    const myId = this.selfUserId;
    const watched = st.watchedFeeds;
    const peersToSignalImmediately = new Set<string>();
    const nextRequested: Record<string, ReceiveQualityTier> = {};
    let requestedChanged = false;

    for (const [key, active] of Object.entries(watched)) {
      if (!active) continue;
      const sepIdx = key.indexOf(':');
      if (sepIdx <= 0) continue;
      const peerId = key.slice(0, sepIdx);
      const kind = key.slice(sepIdx + 1);
      if (peerId === myId || (kind !== 'camera' && kind !== 'screen')) continue;

      const targetTier = this.computeTargetTierForFeed(key, 'hidden');
      nextRequested[key] = targetTier;
      if (st.requestedFeedTiers[key] !== targetTier) {
        requestedChanged = true;
      }

      const currentSent = this.sentFeedTiers.get(key);
      if (currentSent === targetTier) {
        this.clearPendingTierTimer(key);
        continue;
      }

      const delayMs = getQualityTransitionDelayMs(currentSent, targetTier);
      this.clearPendingTierTimer(key);

      if (delayMs === 0) {
        this.sentFeedTiers.set(key, targetTier);
        peersToSignalImmediately.add(peerId);
      } else {
        const timer = setTimeout(() => {
          this.pendingTierTimers.delete(key);
          const latest = useVoiceMediaStore.getState();
          if (!latest.connectedChannelId || !latest.watchedFeeds[key]) return;
          const latestTarget = this.computeTargetTierForFeed(key, 'hidden');
          if (this.sentFeedTiers.get(key) === latestTarget) return;
          this.sentFeedTiers.set(key, latestTarget);
          this.sendWatchPrefsToPeer(peerId);
        }, delayMs);
        this.pendingTierTimers.set(key, timer);
      }
    }

    // Prune stale tiers/timers for feeds no longer watched
    for (const existingKey of Object.keys(st.requestedFeedTiers)) {
      if (!(existingKey in nextRequested)) {
        requestedChanged = true;
        this.clearPendingTierTimer(existingKey);
        this.sentFeedTiers.delete(existingKey);
      }
    }

    if (requestedChanged) {
      useVoiceMediaStore.setState({ requestedFeedTiers: nextRequested });
    }

    for (const peerId of peersToSignalImmediately) {
      this.sendWatchPrefsToPeer(peerId);
    }
  }

  private sendWatchPrefsToPeer(peerId: string) {
    const st = useVoiceMediaStore.getState();
    const watched = st.watchedFeeds;
    const camKey = `${peerId}:camera`;
    const scrKey = `${peerId}:screen`;
    const camera = Boolean(watched[camKey]);
    const screen = Boolean(watched[scrKey]);

    const payload: Record<string, unknown> = { camera, screen };
    if (camera) {
      const tier = this.sentFeedTiers.get(camKey) ?? this.computeTargetTierForFeed(camKey, 'spotlight');
      this.sentFeedTiers.set(camKey, tier);
      payload.cameraQuality = tier;
    }
    if (screen) {
      const tier = this.sentFeedTiers.get(scrKey) ?? this.computeTargetTierForFeed(scrKey, 'spotlight');
      this.sentFeedTiers.set(scrKey, tier);
      payload.screenQuality = tier;
    }

    this.sendFrame?.({
      op: 'VOICE_SIGNAL',
      d: {
        targetUserId: peerId,
        signalType: 'watch-prefs',
        payload,
      },
    });
  }

  private pruneLocalRemoteFeed(peerId: string, kind: 'camera' | 'screen') {
    if (kind === 'camera') {
      this.peerCameraStreams.delete(peerId);
      useVoiceMediaStore.setState((st) => {
        if (!st.remoteVideoStreams[peerId]) return st;
        const nextVideo = { ...st.remoteVideoStreams };
        delete nextVideo[peerId];
        return { remoteVideoStreams: nextVideo };
      });
    } else {
      this.peerScreenStreams.delete(peerId);
      this.peerScreenAudioStreams.delete(peerId);
      useVoiceMediaStore.setState((st) => {
        if (!st.remoteScreenStreams[peerId] && !st.remoteScreenAudioStreams[peerId]) return st;
        const nextScreen = { ...st.remoteScreenStreams };
        delete nextScreen[peerId];
        const nextScreenAudio = { ...st.remoteScreenAudioStreams };
        delete nextScreenAudio[peerId];
        return {
          remoteScreenStreams: nextScreen,
          remoteScreenAudioStreams: nextScreenAudio,
        };
      });
    }
  }

  /** Opts in to receiving a peer's camera or screen share stream (true WebRTC subscription). */
  watchFeed(userId: string, kind: 'camera' | 'screen') {
    const key = `${userId}:${kind}`;
    const already = Boolean(useVoiceMediaStore.getState().watchedFeeds[key]);
    if (!already) {
      useVoiceMediaStore.setState((st) => ({
        watchedFeeds: { ...st.watchedFeeds, [key]: true },
      }));
    }
    if (userId !== this.selfUserId) {
      this.clearPendingTierTimer(key);
      const initialTier = this.computeTargetTierForFeed(key, 'spotlight');
      this.sentFeedTiers.set(key, initialTier);
      useVoiceMediaStore.setState((st) =>
        st.requestedFeedTiers[key] === initialTier
          ? st
          : { requestedFeedTiers: { ...st.requestedFeedTiers, [key]: initialTier } },
      );
      this.sendWatchPrefsToPeer(userId);
    }
  }

  /** Unsubscribes from a peer's camera or screen share stream, freeing bandwidth & audio immediately. */
  unwatchFeed(userId: string, kind: 'camera' | 'screen') {
    const key = `${userId}:${kind}`;
    if (useVoiceMediaStore.getState().watchedFeeds[key]) {
      useVoiceMediaStore.setState((st) => {
        if (!st.watchedFeeds[key]) return st;
        const next = { ...st.watchedFeeds };
        delete next[key];
        return { watchedFeeds: next };
      });
    }
    if (userId !== this.selfUserId) {
      this.clearQualityStateForFeed(key);
      this.pruneLocalRemoteFeed(userId, kind);
      this.sendWatchPrefsToPeer(userId);
    }
  }

  /** Subscribes to currently active camera and screen share streams in the voice room. */
  watchAllActiveFeeds(
    channelId: string,
    opts?: { includeSelf?: boolean; unwatchSelf?: boolean },
  ) {
    const includeSelf = opts?.includeSelf ?? false;
    const unwatchSelf = opts?.unwatchSelf ?? false;
    const myId = this.selfUserId;
    const states = useGuildStore
      .getState()
      .voiceStates.filter((v) => v.channelId === channelId);
    const affectedRemotePeers = new Set<string>();
    const nextWatched = { ...useVoiceMediaStore.getState().watchedFeeds };

    if (unwatchSelf && myId) {
      delete nextWatched[`${myId}:camera`];
      delete nextWatched[`${myId}:screen`];
    }

    for (const p of states) {
      const isMe = p.userId === myId;
      if (isMe && !includeSelf) continue;

      if (p.screenSharing) {
        const key = `${p.userId}:screen`;
        if (!nextWatched[key]) {
          nextWatched[key] = true;
          if (!isMe) affectedRemotePeers.add(p.userId);
        }
      }
      if (p.videoEnabled) {
        const key = `${p.userId}:camera`;
        if (!nextWatched[key]) {
          nextWatched[key] = true;
          if (!isMe) affectedRemotePeers.add(p.userId);
        }
      }
    }

    const totalWatchedCount = Object.values(nextWatched).filter(Boolean).length;
    const st = useVoiceMediaStore.getState();
    const initialGridTier = resolveReceiveQualityTier({
      role: 'grid',
      gridCount: Math.max(1, totalWatchedCount),
      mode: st.receiveQualityMode,
      saveData: st.browserSaveData,
    });
    const nextRequested = { ...st.requestedFeedTiers };

    for (const peerId of affectedRemotePeers) {
      for (const kind of ['camera', 'screen'] as const) {
        const key = `${peerId}:${kind}`;
        if (nextWatched[key] && !this.sentFeedTiers.has(key)) {
          this.clearPendingTierTimer(key);
          this.sentFeedTiers.set(key, initialGridTier);
          nextRequested[key] = initialGridTier;
        }
      }
    }

    useVoiceMediaStore.setState({
      watchedFeeds: nextWatched,
      requestedFeedTiers: nextRequested,
    });
    for (const peerId of affectedRemotePeers) {
      this.sendWatchPrefsToPeer(peerId);
    }
  }

  /** Stops watching all camera and screen share streams (optionally preserving self previews). */
  stopWatchingAll(opts?: { includeSelf?: boolean }) {
    const includeSelf = opts?.includeSelf ?? true;
    const myId = this.selfUserId;
    const prev = useVoiceMediaStore.getState().watchedFeeds;
    const affectedRemotePeers = new Set<string>();
    const nextWatched: Record<string, boolean> = {};

    for (const [key, active] of Object.entries(prev)) {
      if (!active) continue;
      const [uid] = key.split(':');
      if (!includeSelf && uid && uid === myId) {
        nextWatched[key] = true;
      } else if (uid && uid !== myId) {
        affectedRemotePeers.add(uid);
      }
    }

    useVoiceMediaStore.setState({ watchedFeeds: nextWatched });
    for (const peerId of affectedRemotePeers) {
      this.clearQualityStateForFeed(`${peerId}:camera`);
      this.clearQualityStateForFeed(`${peerId}:screen`);
      this.pruneLocalRemoteFeed(peerId, 'camera');
      this.pruneLocalRemoteFeed(peerId, 'screen');
      this.sendWatchPrefsToPeer(peerId);
    }
  }

  /** Stops watching all remote camera and screen share streams while preserving voice audio. */
  stopWatchingAllRemote() {
    this.stopWatchingAll({ includeSelf: false });
  }

  async toggleCamera() {
    const st = useVoiceMediaStore.getState();
    if (!st.connectedChannelId) return;

    if (st.videoEnabled && (this.cameraStream || this.rawCameraStream)) {
      this.stopCameraResources();
      this.resetOutboundWatchersForSlot('camera');
      this.setSelfWatchedFeed('camera', false);
      useVoiceMediaStore.setState({ videoEnabled: false, localVideoStream: null });
      this.sendFrame?.({ op: 'VOICE_STATE_SET', d: { videoEnabled: false } });
      await this.syncTracksToAllPeers();
      return;
    }

    const roomStreams = this.getConcurrentStreamRoomStatus(st.connectedChannelId);
    if (roomStreams.active >= roomStreams.max) {
      useVoiceMediaStore.setState({
        micWarning: `Room stream limit reached (${roomStreams.active}/${roomStreams.max} active cameras & screen shares).`,
      });
      return;
    }

    const isSharingScreen = Boolean(
      this.screenStream?.getVideoTracks().some((t) => t.readyState === 'live'),
    );
    const camCfg = this.getEffectiveCameraConfig(isSharingScreen);

    try {
      const rawCam = await this.acquireCameraStream(camCfg);
      this.rawCameraStream = rawCam;
      const rawTrack = rawCam.getVideoTracks()[0];
      if (rawTrack) {
        if ('contentHint' in rawTrack) {
          rawTrack.contentHint = 'motion';
        }
        rawTrack.onended = () => {
          if (this.rawCameraStream !== rawCam) return;
          this.stopCameraResources();
          this.resetOutboundWatchersForSlot('camera');
          this.setSelfWatchedFeed('camera', false);
          useVoiceMediaStore.setState({ videoEnabled: false, localVideoStream: null });
          this.sendFrame?.({ op: 'VOICE_STATE_SET', d: { videoEnabled: false } });
          void this.syncTracksToAllPeers();
        };
      }

      const effect = useCameraEffectsStore.getState().effect;
      const { stream, fallbackWarning } = await this.buildOutgoingCameraStream(
        effect,
        camCfg.fps,
      );
      this.cameraStream = stream ?? rawCam;
      const outCamTrack = this.cameraStream.getVideoTracks()[0];
      if (outCamTrack && 'contentHint' in outCamTrack) {
        outCamTrack.contentHint = 'motion';
      }

      // Self camera preview starts hidden by default; user can opt in via Streams selector or tile.
      this.setSelfWatchedFeed('camera', false);
      useVoiceMediaStore.setState({
        videoEnabled: true,
        localVideoStream: this.cameraStream,
        micWarning: fallbackWarning,
      });
      this.sendFrame?.({ op: 'VOICE_STATE_SET', d: { videoEnabled: true } });
      await this.syncTracksToAllPeers();
    } catch {
      this.stopCameraResources();
      useVoiceMediaStore.setState({
        micWarning: 'Could not access camera device or permission was denied.',
      });
    }
  }

  private stopDesktopScreenAudio(stopUnownedMainSession = true) {
    if (this.desktopScreenAudio) {
      this.desktopScreenAudio.stop();
      this.desktopScreenAudio = null;
    } else if (stopUnownedMainSession) {
      const bridge = getDesktopBridge();
      if (bridge?.stopDesktopScreenAudio) {
        void bridge.stopDesktopScreenAudio().catch(() => undefined);
      }
    }
  }

  private async requestDisplayMediaStream(
    videoConstraints: MediaTrackConstraints,
    isDesktop: boolean,
  ): Promise<MediaStream> {
    if (isDesktop) {
      // Desktop audio is captured separately via guildly-audio-helper.exe (WASAPI process loopback)
      // and attached in toggleScreenShare(); Electron's display media handler only supplies video.
      return navigator.mediaDevices.getDisplayMedia({
        video: videoConstraints,
        audio: false,
      });
    }

    // Browser screen sharing: request window-scoped audio & exclude Guildly's own tab audio
    // (remote voice peers + built-in music player) so other users never hear themselves echo.
    const supported = navigator.mediaDevices.getSupportedConstraints?.() as
      | (MediaTrackSupportedConstraints & { restrictOwnAudio?: boolean })
      | undefined;
    const audioConstraints: MediaTrackConstraints & { restrictOwnAudio?: boolean } = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };
    if (!supported || supported.restrictOwnAudio !== false) {
      audioConstraints.restrictOwnAudio = true;
    }

    const modernOptions = {
      video: videoConstraints,
      audio: audioConstraints,
      selfBrowserSurface: 'exclude',
      windowAudio: 'window',
    } as DisplayMediaStreamOptions;

    try {
      return await navigator.mediaDevices.getDisplayMedia(modernOptions);
    } catch (err) {
      // Only fall back on unsupported-constraint errors, never when the user cancelled the picker.
      const errName = err instanceof Error ? err.name : '';
      if (errName === 'TypeError' || errName === 'OverconstrainedError') {
        return navigator.mediaDevices.getDisplayMedia({
          video: videoConstraints,
          audio: true,
        });
      }
      throw err;
    }
  }

  async toggleScreenShare() {
    const st = useVoiceMediaStore.getState();
    if (!st.connectedChannelId) return;

    if (st.screenSharing && this.screenStream) {
      this.stopDesktopScreenAudio();
      this.resetOutboundWatchersForSlot('screen');
      this.setSelfWatchedFeed('screen', false);
      for (const t of this.screenStream.getTracks()) t.stop();
      this.screenStream = null;
      useVoiceMediaStore.setState({ screenSharing: false, localScreenStream: null });
      this.sendFrame?.({ op: 'VOICE_STATE_SET', d: { screenSharing: false } });
      await this.applyAdaptiveCameraConstraints();
      await this.syncTracksToAllPeers();
      return;
    }

    const roomStreams = this.getConcurrentStreamRoomStatus(st.connectedChannelId);
    if (roomStreams.active >= roomStreams.max) {
      useVoiceMediaStore.setState({
        micWarning: `Room stream limit reached (${roomStreams.active}/${roomStreams.max} active cameras & screen shares).`,
      });
      return;
    }

    const screenCfg = this.getEffectiveScreenConfig();
    const bridge = getDesktopBridge();

    try {
      const videoConstraints: MediaTrackConstraints = screenCfg.dims
        ? {
            width: { ideal: screenCfg.dims.width },
            height: { ideal: screenCfg.dims.height },
            frameRate: { ideal: screenCfg.fps },
          }
        : {
            frameRate: { ideal: screenCfg.fps },
          };

      const screen = await this.requestDisplayMediaStream(videoConstraints, Boolean(bridge));

      // On Guildly Desktop (Windows), attach the isolated WASAPI Process Loopback audio track
      // (app-only for window shares, or Guildly-excluded for display shares) instead of system loopback.
      this.stopDesktopScreenAudio(false);
      if (bridge?.getActiveDesktopScreenAudio) {
        const audioInfo = await bridge.getActiveDesktopScreenAudio().catch(() => null);
        if (audioInfo) {
          // Ensure no duplicate system audio tracks remain on the stream
          for (const existingAudio of screen.getAudioTracks()) {
            screen.removeTrack(existingAudio);
            existingAudio.stop();
          }
          const pipeline = await createDesktopScreenAudioPipeline(bridge, audioInfo, () => {
            if (this.desktopScreenAudio?.sessionId === audioInfo.sessionId) {
              this.desktopScreenAudio = null;
            }
            void this.syncTracksToAllPeers();
          }).catch((audioErr) => {
            console.warn('[WebRTCVoiceController] Desktop screen audio pipeline failed:', audioErr);
            return null;
          });
          if (pipeline) {
            this.desktopScreenAudio = pipeline;
            screen.addTrack(pipeline.track);
          } else {
            void bridge.stopDesktopScreenAudio?.(audioInfo.sessionId).catch(() => undefined);
          }
        }
      }

      this.screenStream = screen;
      const videoTrack = screen.getVideoTracks()[0];
      if (videoTrack) {
        if ('contentHint' in videoTrack) {
          videoTrack.contentHint = screenCfg.contentHint;
        }
        videoTrack.onended = () => {
          this.stopDesktopScreenAudio();
          this.resetOutboundWatchersForSlot('screen');
          this.setSelfWatchedFeed('screen', false);
          this.screenStream = null;
          useVoiceMediaStore.setState({ screenSharing: false, localScreenStream: null });
          this.sendFrame?.({ op: 'VOICE_STATE_SET', d: { screenSharing: false } });
          void this.applyAdaptiveCameraConstraints();
          void this.syncTracksToAllPeers();
        };
      }
      const audioTrack = screen.getAudioTracks()[0];
      if (audioTrack) {
        audioTrack.onended = () => {
          void this.syncTracksToAllPeers();
        };
      }
      // Self screen preview starts hidden by default; user can opt in via Streams selector or tile.
      this.setSelfWatchedFeed('screen', false);
      useVoiceMediaStore.setState({
        screenSharing: true,
        localScreenStream: screen,
        micWarning: null,
      });
      this.sendFrame?.({ op: 'VOICE_STATE_SET', d: { screenSharing: true } });
      await this.applyAdaptiveCameraConstraints();
      await this.syncTracksToAllPeers();
    } catch (err) {
      this.stopDesktopScreenAudio();
      const errName = err instanceof Error ? err.name : '';
      if (errName !== 'AbortError' && errName !== 'NotAllowedError') {
        console.warn('[WebRTCVoiceController] Failed to start screen share:', err);
        useVoiceMediaStore.setState({
          micWarning:
            err instanceof Error && err.message
              ? `Could not start screen share: ${err.message}`
              : 'Could not start screen share.',
        });
      }
    }
  }

  /**
   * Dynamically applies the user's selected camera quality (or steps down to
   * 480p/24fps while screen sharing when adaptive step-down is enabled), and
   * updates outgoing WebRTC sender parameters.
   */
  private async applyAdaptiveCameraConstraints() {
    const isSharingScreen = Boolean(
      this.screenStream?.getVideoTracks().some((t) => t.readyState === 'live'),
    );
    const camCfg = this.getEffectiveCameraConfig(isSharingScreen);

    this.cameraProcessor?.setFps(camCfg.fps);

    const camTrack = this.rawCameraStream?.getVideoTracks().find((t) => t.readyState === 'live');
    if (camTrack && typeof camTrack.applyConstraints === 'function') {
      try {
        await camTrack.applyConstraints({
          width: { ideal: camCfg.width },
          height: { ideal: camCfg.height },
          frameRate: { ideal: camCfg.fps },
        });
      } catch {
        // Ignore if webcam driver does not support dynamic constraint updates
      }
    }

    this.applyVideoSenderParameters('camera');
  }

  /**
   * Live-updates an active screen share's resolution, frame rate, contentHint,
   * and WebRTC bitrate ceiling without forcing the user to stop/restart the share.
   */
  async updateScreenShareQuality() {
    const screenTrack = this.screenStream?.getVideoTracks().find((t) => t.readyState === 'live');
    if (!screenTrack) return;

    const screenCfg = this.getEffectiveScreenConfig();
    if ('contentHint' in screenTrack) {
      screenTrack.contentHint = screenCfg.contentHint;
    }

    if (typeof screenTrack.applyConstraints === 'function') {
      try {
        const nextConstraints: MediaTrackConstraints = screenCfg.dims
          ? {
              width: { ideal: screenCfg.dims.width },
              height: { ideal: screenCfg.dims.height },
              frameRate: { ideal: screenCfg.fps },
            }
          : {
              frameRate: { ideal: screenCfg.fps },
            };
        await screenTrack.applyConstraints(nextConstraints);
      } catch {
        // Ignore browsers/capture sources that reject constraint updates mid-stream
      }
    }

    this.applyVideoSenderParameters('screenVideo');
  }

  /** Reconciles peer connections whenever guild voiceStates change. */
  syncRoomParticipants(states: VoiceParticipantState[]) {
    const myId = this.selfUserId;
    if (!myId) return;

    const myServerState = states.find((s) => s.userId === myId);
    const localState = useVoiceMediaStore.getState();
    const activeChannelId = myServerState?.channelId ?? localState.connectedChannelId;
    if (!activeChannelId) return;

    if (myServerState) {
      const isServerMuted = Boolean(myServerState.serverMuted);
      const currentlyServerMuted = localState.serverMuted;
      if (isServerMuted !== currentlyServerMuted) {
        useVoiceMediaStore.setState({ serverMuted: isServerMuted });
        if (isServerMuted) {
          this.stopStatsPolling(true);
    this.clearPttReleaseTimer();
          if (this.micStream) {
            for (const track of this.micStream.getAudioTracks()) {
              track.enabled = false;
            }
          }
          useVoiceMediaStore.setState({ muted: true, pttActive: false, speaking: false });
        }
      }
    } else if (localState.serverMuted) {
      useVoiceMediaStore.setState({ serverMuted: false });
    }

    const roomPeers = states.filter((s) => s.channelId === activeChannelId && s.userId !== myId);
    const roomPeerIds = new Set(roomPeers.map((s) => s.userId));

    // Resolve deferred self join chime once the server confirms our join in VOICE_STATE_UPDATE
    if (
      this.pendingSelfJoinChimeChannelId &&
      myServerState?.channelId === this.pendingSelfJoinChimeChannelId
    ) {
      this.pendingSelfJoinChimeChannelId = null;
      if (!consumeRecentEntrySoundJoin(myId)) {
        soundFx.play('join');
      }
    }

    // Check if peer roster changed (to play join/leave sounds for other participants)
    if (this.previousRoomPeerIds !== null) {
      const newlyJoinedPeerIds = Array.from(roomPeerIds).filter(
        (id) => !this.previousRoomPeerIds!.has(id),
      );
      const someoneLeft = Array.from(this.previousRoomPeerIds).some((id) => !roomPeerIds.has(id));
      if (newlyJoinedPeerIds.length > 0) {
        const shouldPlayFallbackJoinChime = newlyJoinedPeerIds.some(
          (id) => !consumeRecentEntrySoundJoin(id),
        );
        if (shouldPlayFallbackJoinChime) {
          soundFx.play('join');
        }
      } else if (someoneLeft) {
        soundFx.play('leave');
      }
    }
    this.previousRoomPeerIds = new Set(roomPeerIds);

    // Close connections for peers who left the room
    for (const [peerId, pc] of this.peers.entries()) {
      if (!roomPeerIds.has(peerId)) {
        pc.close();
        this.peers.delete(peerId);
        this.peerSenders.delete(peerId);
        this.peerRemoteRoles.delete(peerId);
        this.peerNegotiation.delete(peerId);
        this.peerWatchPrefs.delete(peerId);
        this.clearPendingTierTimer(`${peerId}:camera`);
        this.clearPendingTierTimer(`${peerId}:screen`);
        this.sentFeedTiers.delete(`${peerId}:camera`);
        this.sentFeedTiers.delete(`${peerId}:screen`);
        this.peerAudioStreams.delete(peerId);
        this.peerScreenAudioStreams.delete(peerId);
        this.peerCameraStreams.delete(peerId);
        this.peerScreenStreams.delete(peerId);
        this.pendingCandidates.delete(peerId);
        useVoiceMediaStore.setState((st) => {
          const nextStreams = { ...st.remoteStreams };
          delete nextStreams[peerId];
          const nextAudio = { ...st.remoteAudioStreams };
          delete nextAudio[peerId];
          const nextScreenAudio = { ...st.remoteScreenAudioStreams };
          delete nextScreenAudio[peerId];
          const nextVideo = { ...st.remoteVideoStreams };
          delete nextVideo[peerId];
          const nextScreen = { ...st.remoteScreenStreams };
          delete nextScreen[peerId];
          const nextWatched = { ...st.watchedFeeds };
          delete nextWatched[`${peerId}:camera`];
          delete nextWatched[`${peerId}:screen`];
          const nextRequested = { ...st.requestedFeedTiers };
          delete nextRequested[`${peerId}:camera`];
          delete nextRequested[`${peerId}:screen`];
          return {
            remoteStreams: nextStreams,
            remoteAudioStreams: nextAudio,
            remoteScreenAudioStreams: nextScreenAudio,
            remoteVideoStreams: nextVideo,
            remoteScreenStreams: nextScreen,
            watchedFeeds: nextWatched,
            requestedFeedTiers: nextRequested,
          };
        });
      }
    }

    // Immediately prune stopped remote camera/screen streams & clear stale watch opt-ins
    for (const peerState of roomPeers) {
      const pid = peerState.userId;
      if (!peerState.videoEnabled) {
        const hadStream = this.peerCameraStreams.has(pid);
        const camKey = `${pid}:camera`;
        const wasWatched = Boolean(useVoiceMediaStore.getState().watchedFeeds[camKey]);
        if (hadStream || wasWatched) {
          this.peerCameraStreams.delete(pid);
          this.clearPendingTierTimer(camKey);
          this.sentFeedTiers.delete(camKey);
          useVoiceMediaStore.setState((st) => {
            if (!st.remoteVideoStreams[pid] && !st.watchedFeeds[camKey] && !st.requestedFeedTiers[camKey]) {
              return st;
            }
            const nextVideo = { ...st.remoteVideoStreams };
            delete nextVideo[pid];
            const nextWatched = { ...st.watchedFeeds };
            delete nextWatched[camKey];
            const nextRequested = { ...st.requestedFeedTiers };
            delete nextRequested[camKey];
            return {
              remoteVideoStreams: nextVideo,
              watchedFeeds: nextWatched,
              requestedFeedTiers: nextRequested,
            };
          });
        }
      }
      if (!peerState.screenSharing) {
        const hadStream =
          this.peerScreenStreams.has(pid) || this.peerScreenAudioStreams.has(pid);
        const scrKey = `${pid}:screen`;
        const wasWatched = Boolean(useVoiceMediaStore.getState().watchedFeeds[scrKey]);
        if (hadStream || wasWatched) {
          this.peerScreenStreams.delete(pid);
          this.peerScreenAudioStreams.delete(pid);
          this.clearPendingTierTimer(scrKey);
          this.sentFeedTiers.delete(scrKey);
          useVoiceMediaStore.setState((st) => {
            if (
              !st.remoteScreenStreams[pid] &&
              !st.remoteScreenAudioStreams[pid] &&
              !st.watchedFeeds[scrKey] &&
              !st.requestedFeedTiers[scrKey]
            ) {
              return st;
            }
            const nextScreen = { ...st.remoteScreenStreams };
            delete nextScreen[pid];
            const nextScreenAudio = { ...st.remoteScreenAudioStreams };
            delete nextScreenAudio[pid];
            const nextWatched = { ...st.watchedFeeds };
            delete nextWatched[scrKey];
            const nextRequested = { ...st.requestedFeedTiers };
            delete nextRequested[scrKey];
            return {
              remoteScreenStreams: nextScreen,
              remoteScreenAudioStreams: nextScreenAudio,
              watchedFeeds: nextWatched,
              requestedFeedTiers: nextRequested,
            };
          });
        }
      }
    }

    // Create connections for new peers in the room
    for (const peerId of roomPeerIds) {
      if (!this.peers.has(peerId)) {
        const pc = this.getOrCreatePeer(peerId);
        // Deterministic initial offer initiator to avoid glare
        if (myId < peerId) {
          void this.negotiateOffer(peerId, pc);
        }
      }
    }
  }

  async handleSignalRelay(d: {
    fromUserId: string;
    channelId: string;
    signalType: 'offer' | 'answer' | 'ice-candidate' | 'watch-prefs';
    payload: Record<string, unknown>;
  }) {
    const st = useVoiceMediaStore.getState();
    if (!st.connectedChannelId || st.connectedChannelId !== d.channelId) return;

    const peerId = d.fromUserId;
    const pc = this.getOrCreatePeer(peerId);

    if (d.signalType === 'watch-prefs') {
      const nextPrefs = parseWatchPrefsPayload(d.payload);
      this.peerWatchPrefs.set(peerId, nextPrefs);
      const changed = this.attachLocalTracks(peerId, pc);
      // Apply per-peer adaptive quality encoding live (no SDP renegotiation needed)
      this.applyPeerVideoSenderEncoding(peerId, 'camera');
      this.applyPeerVideoSenderEncoding(peerId, 'screenVideo');
      if (changed || this.hasUnsentLocalTracks(peerId, pc)) {
        void this.negotiateOffer(peerId, pc);
      }
      return;
    }

    const neg = this.getNegotiationState(peerId);
    const isPolite = (this.selfUserId ?? '') > peerId;

    try {
      if (d.signalType === 'offer' && d.payload.sdp) {
        const offerCollision = neg.makingOffer || pc.signalingState !== 'stable';
        neg.ignoreOffer = !isPolite && offerCollision;
        if (neg.ignoreOffer) {
          return;
        }

        if (offerCollision) {
          await pc.setLocalDescription({ type: 'rollback' });
          neg.pendingNegotiation = true;
        }

        this.recordRemoteRolePayload(peerId, d.payload);

        await pc.setRemoteDescription(
          new RTCSessionDescription(d.payload.sdp as RTCSessionDescriptionInit),
        );
        await this.drainPendingCandidates(peerId, pc);

        this.attachLocalTracks(peerId, pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        this.reconcileRemoteTracks(peerId, pc);

        const roleMeta = this.buildLocalRoleMetadata(peerId, pc);
        if (this.hasUnsentLocalTracks(peerId, pc)) {
          neg.pendingNegotiation = true;
        }

        this.sendFrame?.({
          op: 'VOICE_SIGNAL',
          d: {
            targetUserId: peerId,
            signalType: 'answer',
            payload: {
              sdp: pc.localDescription,
              ...roleMeta,
            },
          },
        });

        if (neg.pendingNegotiation && pc.signalingState === 'stable') {
          neg.pendingNegotiation = false;
          void this.negotiateOffer(peerId, pc);
        }
      } else if (d.signalType === 'answer' && d.payload.sdp) {
        this.recordRemoteRolePayload(peerId, d.payload);

        await pc.setRemoteDescription(
          new RTCSessionDescription(d.payload.sdp as RTCSessionDescriptionInit),
        );
        await this.drainPendingCandidates(peerId, pc);

        this.reconcileRemoteTracks(peerId, pc);

        if (neg.pendingNegotiation && pc.signalingState === 'stable') {
          neg.pendingNegotiation = false;
          void this.negotiateOffer(peerId, pc);
        }
      } else if (d.signalType === 'ice-candidate' && d.payload.candidate) {
        const cand = d.payload.candidate as RTCIceCandidateInit;
        if (!pc.remoteDescription) {
          const list = this.pendingCandidates.get(peerId) ?? [];
          list.push(cand);
          this.pendingCandidates.set(peerId, list);
        } else {
          await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => undefined);
        }
      }
    } catch {
      // Ignore transient signaling race conditions
    }
  }

  private async drainPendingCandidates(peerId: string, pc: RTCPeerConnection) {
    const pending = this.pendingCandidates.get(peerId);
    if (pending && pending.length > 0) {
      this.pendingCandidates.delete(peerId);
      for (const cand of pending) {
        await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => undefined);
      }
    }
  }

  private getNegotiationState(peerId: string): PeerNegotiationState {
    let st = this.peerNegotiation.get(peerId);
    if (!st) {
      st = { makingOffer: false, ignoreOffer: false, pendingNegotiation: false };
      this.peerNegotiation.set(peerId, st);
    }
    return st;
  }

  private recordRemoteRolePayload(peerId: string, payload: Record<string, unknown>) {
    const midRoles =
      payload.midRoles && typeof payload.midRoles === 'object'
        ? (payload.midRoles as Partial<Record<string, MediaSlotRole>>)
        : undefined;
    const streamRoles =
      payload.streamRoles && typeof payload.streamRoles === 'object'
        ? (payload.streamRoles as Partial<Record<string, StreamSourceRole>>)
        : undefined;

    if (midRoles || streamRoles) {
      const prev = this.peerRemoteRoles.get(peerId);
      this.peerRemoteRoles.set(peerId, {
        midRoles: midRoles ?? prev?.midRoles,
        streamRoles: streamRoles ?? prev?.streamRoles,
      });
    }
  }

  private buildLocalRoleMetadata(
    peerId: string,
    pc: RTCPeerConnection,
  ): {
    midRoles: Partial<Record<string, MediaSlotRole>>;
    streamRoles: Partial<Record<string, StreamSourceRole>>;
  } {
    const midRoles: Partial<Record<string, MediaSlotRole>> = {};
    const streamRoles: Partial<Record<string, StreamSourceRole>> = {};

    const { stream: activeMicStream } = this.getActiveMicTrackAndStream();
    if (activeMicStream) streamRoles[activeMicStream.id] = 'mic';
    if (this.micStream) streamRoles[this.micStream.id] = 'mic';
    if (this.cameraStream) streamRoles[this.cameraStream.id] = 'camera';
    if (this.screenStream) streamRoles[this.screenStream.id] = 'screen';

    const slots = this.peerSenders.get(peerId);
    if (slots) {
      const transceivers = pc.getTransceivers();
      for (const role of ['mic', 'screenAudio', 'camera', 'screenVideo'] as const) {
        const sender = slots[role];
        if (sender?.track && sender.track.readyState === 'live') {
          const tr = transceivers.find((t) => t.sender === sender);
          if (tr?.mid) {
            midRoles[tr.mid] = role;
          }
        }
      }
    }

    return { midRoles, streamRoles };
  }

  private hasUnsentLocalTracks(peerId: string, pc: RTCPeerConnection): boolean {
    const slots = this.peerSenders.get(peerId);
    if (!slots) return false;
    const transceivers = pc.getTransceivers();
    for (const role of ['mic', 'screenAudio', 'camera', 'screenVideo'] as const) {
      const sender = slots[role];
      if (sender?.track && sender.track.readyState === 'live') {
        const tr = transceivers.find((t) => t.sender === sender);
        if (
          !tr ||
          !tr.mid ||
          (tr.currentDirection !== 'sendrecv' && tr.currentDirection !== 'sendonly')
        ) {
          return true;
        }
      }
    }
    return false;
  }

  private getOrCreatePeer(peerId: string): RTCPeerConnection {
    const existing = this.peers.get(peerId);
    if (existing) return existing;

    const pc = new RTCPeerConnection(RTC_CONFIG);
    this.peers.set(peerId, pc);

    this.attachLocalTracks(peerId, pc);
    if (this.isWatchingRemoteFeed(peerId, 'camera') || this.isWatchingRemoteFeed(peerId, 'screen')) {
      this.sendWatchPrefsToPeer(peerId);
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this.sendFrame?.({
          op: 'VOICE_SIGNAL',
          d: {
            targetUserId: peerId,
            signalType: 'ice-candidate',
            payload: { candidate: ev.candidate.toJSON() },
          },
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      const state = pc.iceConnectionState;
      if (state === 'failed') {
        console.warn(`[WebRTCVoiceController] ICE connection failed for peer ${peerId}, restarting ICE`);
        if (typeof pc.restartIce === 'function') {
          pc.restartIce();
        }
        const myId = this.selfUserId;
        if (myId && myId < peerId) {
          void this.negotiateOffer(peerId, pc);
        }
      }
    };

    pc.ontrack = (ev) => {
      const track = ev.track;
      const role = this.resolveIncomingTrackRole(peerId, ev);
      this.assignRemoteTrack(peerId, role, track);

      track.onended = () => {
        this.reconcileRemoteTracks(peerId, pc);
      };
    };

    return pc;
  }

  private resolveIncomingTrackRole(peerId: string, ev: RTCTrackEvent): MediaSlotRole {
    const roles = this.peerRemoteRoles.get(peerId);
    const mid = ev.transceiver?.mid;
    if (mid && roles?.midRoles?.[mid]) {
      return roles.midRoles[mid]!;
    }

    const streamId = ev.streams[0]?.id;
    if (streamId && roles?.streamRoles?.[streamId]) {
      const srcRole = roles.streamRoles[streamId]!;
      if (srcRole === 'mic') return 'mic';
      if (srcRole === 'camera') return 'camera';
      return ev.track.kind === 'video' ? 'screenVideo' : 'screenAudio';
    }

    // Fallback when talking to a client that hasn't sent role metadata
    if (ev.track.kind === 'audio') {
      return this.peerAudioStreams.has(peerId) ? 'screenAudio' : 'mic';
    }
    const peerVoiceState = useGuildStore
      .getState()
      .voiceStates.find((v) => v.userId === peerId);
    if (peerVoiceState?.screenSharing && !peerVoiceState.videoEnabled) {
      return 'screenVideo';
    }
    if (this.peerCameraStreams.has(peerId)) {
      return 'screenVideo';
    }
    return 'camera';
  }

  private assignRemoteTrack(peerId: string, role: MediaSlotRole, track: MediaStreamTrack) {
    if (track.readyState === 'ended') return;

    if (role === 'mic') {
      const prev = this.peerAudioStreams.get(peerId);
      if (prev && prev.getAudioTracks()[0]?.id === track.id) return;
      const stream = new MediaStream([track]);
      this.peerAudioStreams.set(peerId, stream);
      useVoiceMediaStore.setState((st) => ({
        remoteAudioStreams: { ...st.remoteAudioStreams, [peerId]: stream },
        remoteStreams: { ...st.remoteStreams, [peerId]: stream },
      }));
    } else if (role === 'screenAudio') {
      if (!this.isWatchingRemoteFeed(peerId, 'screen')) return;
      const prev = this.peerScreenAudioStreams.get(peerId);
      if (prev && prev.getAudioTracks()[0]?.id === track.id) return;
      const stream = new MediaStream([track]);
      this.peerScreenAudioStreams.set(peerId, stream);
      useVoiceMediaStore.setState((st) => ({
        remoteScreenAudioStreams: { ...st.remoteScreenAudioStreams, [peerId]: stream },
      }));
    } else if (role === 'camera') {
      if (!this.isWatchingRemoteFeed(peerId, 'camera')) return;
      const prev = this.peerCameraStreams.get(peerId);
      if (prev && prev.getVideoTracks()[0]?.id === track.id) return;
      const stream = new MediaStream([track]);
      this.peerCameraStreams.set(peerId, stream);
      useVoiceMediaStore.setState((st) => ({
        remoteVideoStreams: { ...st.remoteVideoStreams, [peerId]: stream },
      }));
    } else if (role === 'screenVideo') {
      if (!this.isWatchingRemoteFeed(peerId, 'screen')) return;
      const prev = this.peerScreenStreams.get(peerId);
      if (prev && prev.getVideoTracks()[0]?.id === track.id) return;
      const stream = new MediaStream([track]);
      this.peerScreenStreams.set(peerId, stream);
      useVoiceMediaStore.setState((st) => ({
        remoteScreenStreams: { ...st.remoteScreenStreams, [peerId]: stream },
      }));
    }
  }

  /**
   * Reconciles all remote transceivers for a peer against the latest midRoles metadata,
   * preserving unchanged MediaStream references (no video blink) while immediately removing
   * stopped tracks and handling Unified Plan transceiver reuse cleanly.
   */
  private reconcileRemoteTracks(peerId: string, pc: RTCPeerConnection) {
    const roles = this.peerRemoteRoles.get(peerId);
    const midRoles = roles?.midRoles;
    if (!midRoles || Object.keys(midRoles).length === 0) {
      // Without midRoles, only prune tracks whose readyState is 'ended'
      this.pruneEndedStreamMap(peerId, this.peerAudioStreams, 'remoteAudioStreams');
      this.pruneEndedStreamMap(peerId, this.peerScreenAudioStreams, 'remoteScreenAudioStreams');
      this.pruneEndedStreamMap(peerId, this.peerCameraStreams, 'remoteVideoStreams');
      this.pruneEndedStreamMap(peerId, this.peerScreenStreams, 'remoteScreenStreams');
      return;
    }

    const transceivers = pc.getTransceivers();
    const resolved: Partial<Record<MediaSlotRole, MediaStreamTrack>> = {};

    for (const tr of transceivers) {
      if (!tr.mid) continue;
      const role = midRoles[tr.mid];
      const track = tr.receiver?.track;
      if (track && track.readyState === 'live') {
        if (role) {
          resolved[role] = track;
        } else if (track.kind === 'audio' && !resolved.mic) {
          resolved.mic = track;
        } else if (track.kind === 'audio' && !resolved.screenAudio) {
          resolved.screenAudio = track;
        }
      }
    }

    this.syncResolvedSlot(peerId, 'mic', resolved.mic, this.peerAudioStreams);
    this.syncResolvedSlot(
      peerId,
      'screenAudio',
      resolved.screenAudio,
      this.peerScreenAudioStreams,
    );
    this.syncResolvedSlot(peerId, 'camera', resolved.camera, this.peerCameraStreams);
    this.syncResolvedSlot(peerId, 'screenVideo', resolved.screenVideo, this.peerScreenStreams);
  }

  private syncResolvedSlot(
    peerId: string,
    role: MediaSlotRole,
    track: MediaStreamTrack | undefined,
    cache: Map<string, MediaStream>,
  ) {
    if (track) {
      this.assignRemoteTrack(peerId, role, track);
      return;
    }

    if (!cache.has(peerId)) return;
    cache.delete(peerId);

    useVoiceMediaStore.setState((st) => {
      if (role === 'mic') {
        const nextAudio = { ...st.remoteAudioStreams };
        delete nextAudio[peerId];
        const nextStreams = { ...st.remoteStreams };
        delete nextStreams[peerId];
        return { remoteAudioStreams: nextAudio, remoteStreams: nextStreams };
      }
      if (role === 'screenAudio') {
        const nextScreenAudio = { ...st.remoteScreenAudioStreams };
        delete nextScreenAudio[peerId];
        return { remoteScreenAudioStreams: nextScreenAudio };
      }
      if (role === 'camera') {
        const nextVideo = { ...st.remoteVideoStreams };
        delete nextVideo[peerId];
        return { remoteVideoStreams: nextVideo };
      }
      const nextScreen = { ...st.remoteScreenStreams };
      delete nextScreen[peerId];
      return { remoteScreenStreams: nextScreen };
    });
  }

  private pruneEndedStreamMap(
    peerId: string,
    cache: Map<string, MediaStream>,
    storeKey:
      | 'remoteAudioStreams'
      | 'remoteScreenAudioStreams'
      | 'remoteVideoStreams'
      | 'remoteScreenStreams',
  ) {
    const existing = cache.get(peerId);
    if (!existing) return;
    const live = existing.getTracks().filter((t) => t.readyState === 'live');
    if (live.length === 0) {
      cache.delete(peerId);
      useVoiceMediaStore.setState((st) => {
        const next = { ...st[storeKey] };
        delete next[peerId];
        if (storeKey === 'remoteAudioStreams') {
          const nextStreams = { ...st.remoteStreams };
          delete nextStreams[peerId];
          return { remoteAudioStreams: next, remoteStreams: nextStreams };
        }
        return { [storeKey]: next } as Partial<VoiceMediaState>;
      });
    }
  }

  private attachLocalTracks(peerId: string, pc: RTCPeerConnection): boolean {
    let slots = this.peerSenders.get(peerId);
    if (!slots) {
      slots = {};
      this.peerSenders.set(peerId, slots);
    }

    let changed = false;

    const syncSlot = (
      role: keyof PeerSenderSlots,
      track: MediaStreamTrack | undefined,
      stream: MediaStream | null,
    ) => {
      const existingSender = slots![role];
      if (track && stream) {
        if (existingSender) {
          if (existingSender.track?.id !== track.id) {
            changed = true;
            existingSender
              .replaceTrack(track)
              .then(() => {
                if (role === 'camera' || role === 'screenVideo') {
                  this.applySenderEncoding(existingSender, role, peerId);
                }
              })
              .catch((err) => {
                console.warn('[WebRTCVoiceController] Failed to replaceTrack for role:', role, err);
              });
          }
        } else {
          const added = pc.addTrack(track, stream);
          slots![role] = added;
          changed = true;
          if (role === 'camera' || role === 'screenVideo') {
            this.applySenderEncoding(added, role, peerId);
          }
        }
      } else if (existingSender) {
        try {
          pc.removeTrack(existingSender);
        } catch {
          // Ignore if connection is closing
        }
        delete slots![role];
        changed = true;
      }
    };

    // Voice mic audio is always sent; camera & screen share tracks are strictly opt-in per peer
    // so streamers never waste upload bandwidth or CPU encoding for peers who aren't watching.
    const watch = this.peerWatchPrefs.get(peerId) ?? { camera: false, screen: false };

    const { track: micTrack, stream: micStream } = this.getActiveMicTrackAndStream();
    const screenAudioTrack = watch.screen
      ? this.screenStream?.getAudioTracks().find((t) => t.readyState === 'live')
      : undefined;
    const cameraVideoTrack = watch.camera
      ? this.cameraStream?.getVideoTracks().find((t) => t.readyState === 'live')
      : undefined;
    const screenVideoTrack = watch.screen
      ? this.screenStream?.getVideoTracks().find((t) => t.readyState === 'live')
      : undefined;

    syncSlot('mic', micTrack, micStream);
    syncSlot('screenAudio', screenAudioTrack, watch.screen ? this.screenStream : null);
    syncSlot('camera', cameraVideoTrack, watch.camera ? this.cameraStream : null);
    syncSlot('screenVideo', screenVideoTrack, watch.screen ? this.screenStream : null);

    return changed;
  }

  private async syncTracksToAllPeers() {
    for (const [peerId, pc] of this.peers.entries()) {
      const changed = this.attachLocalTracks(peerId, pc);
      if (changed || this.hasUnsentLocalTracks(peerId, pc)) {
        await this.negotiateOffer(peerId, pc);
      }
    }
  }

  private async negotiateOffer(peerId: string, pc: RTCPeerConnection) {
    const neg = this.getNegotiationState(peerId);
    if (neg.makingOffer || pc.signalingState !== 'stable') {
      neg.pendingNegotiation = true;
      return;
    }

    neg.makingOffer = true;
    try {
      this.attachLocalTracks(peerId, pc);
      const offer = await pc.createOffer();
      if (pc.signalingState !== 'stable') {
        neg.pendingNegotiation = true;
        return;
      }
      await pc.setLocalDescription(offer);
      const roleMeta = this.buildLocalRoleMetadata(peerId, pc);
      this.sendFrame?.({
        op: 'VOICE_SIGNAL',
        d: {
          targetUserId: peerId,
          signalType: 'offer',
          payload: {
            sdp: pc.localDescription,
            ...roleMeta,
          },
        },
      });
    } catch {
      // Ignore negotiation errors
    } finally {
      neg.makingOffer = false;
    }
  }

  private stopVoiceActivityDetection() {
    if (this.vadTimer) {
      clearInterval(this.vadTimer);
      this.vadTimer = null;
    }
    this.unregisterAudioCtx?.();
    this.unregisterAudioCtx = null;
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => undefined);
      this.audioCtx = null;
    }
  }

  private startVoiceActivityDetection(stream: MediaStream) {
    if (typeof window === 'undefined') return;
    this.stopVoiceActivityDetection();
    try {
      const AudioContextCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextCtor) return;

      const ctx = new AudioContextCtor();
      this.audioCtx = ctx;
      this.unregisterAudioCtx = audioAutoplayManager.registerAudioContext(ctx);
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => undefined);
      }
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      this.vadTimer = setInterval(() => {
        const st = useVoiceMediaStore.getState();
        if (!isMicTransmissionEnabled(st)) {
          if (st.speaking) {
            useVoiceMediaStore.setState({ speaking: false });
            this.sendFrame?.({ op: 'VOICE_STATE_SET', d: { speaking: false } });
          }
          return;
        }
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i]!;
        const avg = sum / data.length;
        const isSpeaking = avg > 14;
        if (isSpeaking !== st.speaking) {
          useVoiceMediaStore.setState({ speaking: isSpeaking });
          this.sendFrame?.({ op: 'VOICE_STATE_SET', d: { speaking: isSpeaking } });
        }
      }, 180);
    } catch {
      // Ignore Web Audio API errors
    }
  }

  private cleanupMediaAndPeers(resetStore: boolean) {
    this.stopStatsPolling(resetStore);
    this.stopVoiceActivityDetection();
    this.stopStatsPolling(true);
    this.clearPttReleaseTimer();
    this.mutedBeforeDeafen = null;
    this.stopCameraResources();
    this.stopDesktopScreenAudio();
    for (const s of [this.micStream, this.screenStream]) {
      if (s) {
        for (const t of s.getTracks()) t.stop();
      }
    }
    this.micStream = null;
    this.screenStream = null;
    this.previousRoomPeerIds = null;
    this.pendingSelfJoinChimeChannelId = null;

    for (const pc of this.peers.values()) {
      pc.close();
    }
    this.peers.clear();
    this.peerSenders.clear();
    this.peerRemoteRoles.clear();
    this.peerNegotiation.clear();
    this.peerWatchPrefs.clear();
    this.clearAllPendingTierTimers();
    this.sentFeedTiers.clear();
    this.stageFeedRoles = null;
    this.peerAudioStreams.clear();
    this.peerScreenAudioStreams.clear();
    this.peerCameraStreams.clear();
    this.peerScreenStreams.clear();
    this.pendingCandidates.clear();

    if (resetStore) {
      useVoiceMediaStore.setState({
        connectedChannelId: null,
        muted: false,
        deafened: false,
        speaking: false,
        pttActive: false,
        videoEnabled: false,
        screenSharing: false,
        micWarning: null,
        localVideoStream: null,
        localScreenStream: null,
        remoteStreams: {},
        remoteAudioStreams: {},
        remoteScreenAudioStreams: {},
        remoteVideoStreams: {},
        remoteScreenStreams: {},
        watchedFeeds: {},
        requestedFeedTiers: {},
        streamStats: {},
        serverMuted: false,
        pendingVoiceSwitch: null,
        whiteboardOpen: false,
      });
    }
  }

  resumeAudioContext() {
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().catch(() => undefined);
    }
  }

  moderateParticipant(
    channelId: string,
    targetUserId: string,
    action: 'server_mute' | 'server_unmute' | 'disconnect' | 'move',
    targetChannelId?: string,
  ) {
    this.sendFrame?.({
      op: 'VOICE_MODERATION',
      d: {
        channelId,
        targetUserId,
        action,
        ...(targetChannelId ? { targetChannelId } : {}),
      },
    });
  }

  moveParticipant(channelId: string, targetUserId: string, targetChannelId: string) {
    this.moderateParticipant(channelId, targetUserId, 'move', targetChannelId);
  }

  /**
   * Transitions this tab's active voice session when a moderator moves us to another voice channel.
   * Tears down old peers, camera, and screen share while preserving the live mic stream and
   * user mute/deafen preferences (enforcing mute if SPEAK_VOICE is absent in the destination).
   */
  handleForcedMove(fromChannelId: string, toChannelId: string) {
    const st = useVoiceMediaStore.getState();
    if (st.connectedChannelId !== fromChannelId || fromChannelId === toChannelId) {
      return;
    }

    this.stopStatsPolling(true);
    this.clearPttReleaseTimer();
    this.stopCameraResources();
    this.stopDesktopScreenAudio();
    if (this.screenStream) {
      for (const t of this.screenStream.getTracks()) t.stop();
      this.screenStream = null;
    }
    this.previousRoomPeerIds = null;
    this.pendingSelfJoinChimeChannelId = null;

    for (const pc of this.peers.values()) {
      pc.close();
    }
    this.peers.clear();
    this.peerSenders.clear();
    this.peerRemoteRoles.clear();
    this.peerNegotiation.clear();
    this.peerWatchPrefs.clear();
    this.clearAllPendingTierTimers();
    this.sentFeedTiers.clear();
    this.stageFeedRoles = null;
    this.peerAudioStreams.clear();
    this.peerScreenAudioStreams.clear();
    this.peerCameraStreams.clear();
    this.peerScreenStreams.clear();
    this.pendingCandidates.clear();

    const gs = useGuildStore.getState();
    const destChannel = gs.channels.find((c) => c.id === toChannelId);
    const destPerms = resolveChannelPermissions(
      gs.permissions,
      destChannel,
      buildSelfViewer(gs.self, gs.members, gs.roles),
    );
    const canSpeak = hasPermission(destPerms, Permissions.SPEAK_VOICE);
    const nextDeafened = st.deafened;
    const nextMuted = !canSpeak ? true : nextDeafened || st.muted;

    const txEnabled = isMicTransmissionEnabled({
      muted: nextMuted,
      deafened: nextDeafened,
      serverMuted: false,
      inputMode: st.inputMode,
      pttActive: false,
    });
    if (this.micStream) {
      for (const t of this.micStream.getAudioTracks()) {
        t.enabled = txEnabled;
      }
    }

    useVoiceMediaStore.setState({
      connectedChannelId: toChannelId,
      muted: nextMuted,
      deafened: nextDeafened,
      speaking: false,
      pttActive: false,
      videoEnabled: false,
      screenSharing: false,
      serverMuted: false,
      localVideoStream: null,
      localScreenStream: null,
      remoteStreams: {},
      remoteAudioStreams: {},
      remoteScreenAudioStreams: {},
      remoteVideoStreams: {},
      remoteScreenStreams: {},
      watchedFeeds: {},
      requestedFeedTiers: {},
      streamStats: {},
      pendingVoiceSwitch: null,
      whiteboardOpen: false,
    });
    this.syncStatsPolling();

    soundFx.play('join');

    if (gs.activeChannelId === fromChannelId) {
      gs.setActiveChannel(toChannelId);
    }
  }

  /**
   * Acquires an active interest in WebRTC stream stats (e.g. while a diagnostics popover
   * or Streams menu is open). Returns an idempotent release callback.
   */
  acquireStatsPolling(): () => void {
    this.statsSubscriberCount += 1;
    this.syncStatsPolling();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.statsSubscriberCount = Math.max(0, this.statsSubscriberCount - 1);
      this.syncStatsPolling();
    };
  }

  syncStatsPolling() {
    const st = useVoiceMediaStore.getState();
    const shouldPoll =
      Boolean(st.connectedChannelId) && (st.showStreamStats || this.statsSubscriberCount > 0);
    if (shouldPoll) {
      if (!this.statsPollTimer) {
        void this.pollStreamStats();
        this.statsPollTimer = setInterval(() => {
          void this.pollStreamStats();
        }, 1000);
      }
    } else {
      this.stopStatsPolling(true);
    }
  }

  private stopStatsPolling(clearStore: boolean) {
    if (this.statsPollTimer) {
      clearInterval(this.statsPollTimer);
      this.statsPollTimer = null;
    }
    this.statsPollInFlight = false;
    this.statsDeltaCache.clear();
    if (clearStore) {
      const current = useVoiceMediaStore.getState().streamStats;
      if (Object.keys(current).length > 0) {
        useVoiceMediaStore.setState({ streamStats: {} });
      }
    }
  }

  private async pollStreamStats() {
    if (this.statsPollInFlight) return;
    const st = useVoiceMediaStore.getState();
    if (!st.connectedChannelId) {
      this.stopStatsPolling(true);
      return;
    }
    this.statsPollInFlight = true;
    try {
      const sampledAt = Date.now();
      const myId = this.selfUserId ?? useGuildStore.getState().self?.id ?? null;
      const nextStats: Record<string, FeedStreamStats> = {};
      const outboundCameraPeers: PeerStreamVideoStat[] = [];
      const outboundScreenPeers: PeerStreamVideoStat[] = [];

      const peerEntries = Array.from(this.peers.entries());
      await Promise.all(
        peerEntries.map(async ([peerId, pc]) => {
          if (pc.connectionState === 'closed') return;
          let report: RTCStatsReport;
          try {
            report = await pc.getStats();
          } catch {
            return;
          }

          const transceivers = typeof pc.getTransceivers === 'function' ? pc.getTransceivers() : [];
          const slots = this.peerSenders.get(peerId);
          const remoteRoles = this.peerRemoteRoles.get(peerId);
          const peerPrefs = this.peerWatchPrefs.get(peerId);

          const inboundCameraTrackId = this.peerCameraStreams.get(peerId)?.getVideoTracks()[0]?.id ?? null;
          const inboundScreenTrackId = this.peerScreenStreams.get(peerId)?.getVideoTracks()[0]?.id ?? null;

          let inboundCameraMid: string | null = null;
          let inboundScreenMid: string | null = null;
          let outboundCameraMid: string | null = null;
          let outboundScreenMid: string | null = null;

          for (const tr of transceivers) {
            if (!tr.mid) continue;
            if (slots?.camera && tr.sender === slots.camera) {
              outboundCameraMid = tr.mid;
            }
            if (slots?.screenVideo && tr.sender === slots.screenVideo) {
              outboundScreenMid = tr.mid;
            }
            const recvTrackId = tr.receiver?.track?.id;
            if (inboundCameraTrackId && recvTrackId === inboundCameraTrackId) {
              inboundCameraMid = tr.mid;
            }
            if (inboundScreenTrackId && recvTrackId === inboundScreenTrackId) {
              inboundScreenMid = tr.mid;
            }
          }

          if (remoteRoles?.midRoles) {
            for (const [mid, role] of Object.entries(remoteRoles.midRoles)) {
              if (!inboundCameraMid && role === 'camera') inboundCameraMid = mid;
              if (!inboundScreenMid && role === 'screenVideo') inboundScreenMid = mid;
            }
          }

          const readSenderMaxBitrate = (sender: RTCRtpSender | undefined): number | null => {
            if (!sender || typeof sender.getParameters !== 'function') return null;
            try {
              const mb = sender.getParameters().encodings?.[0]?.maxBitrate;
              return typeof mb === 'number' && Number.isFinite(mb) ? mb : null;
            } catch {
              return null;
            }
          };

          const mapping: PeerTrackMapping = {
            inboundCameraMid,
            inboundScreenMid,
            inboundCameraTrackId,
            inboundScreenTrackId,
            outboundCameraMid,
            outboundScreenMid,
            outboundCameraTrackId: slots?.camera?.track?.id ?? null,
            outboundScreenTrackId: slots?.screenVideo?.track?.id ?? null,
            outboundCameraMaxBitrateBps: readSenderMaxBitrate(slots?.camera),
            outboundScreenMaxBitrateBps: readSenderMaxBitrate(slots?.screenVideo),
            outboundCameraTier: peerPrefs?.camera ? peerPrefs.cameraQuality : null,
            outboundScreenTier: peerPrefs?.screen ? peerPrefs.screenQuality : null,
            inboundCameraTier: st.requestedFeedTiers[`${peerId}:camera`] ?? null,
            inboundScreenTier: st.requestedFeedTiers[`${peerId}:screen`] ?? null,
          };

          const extracted = extractPeerVideoStats(
            peerId,
            report,
            mapping,
            this.statsDeltaCache,
            sampledAt,
          );

          for (const item of extracted) {
            if (item.direction === 'inbound') {
              const feedKey = `${peerId}:${item.kind}`;
              nextStats[feedKey] = {
                feedKey,
                userId: peerId,
                kind: item.kind,
                direction: 'inbound',
                bitrateBps: item.bitrateBps,
                totalBitrateBps: item.bitrateBps,
                targetMaxBitrateBps: null,
                tier: item.tier,
                width: item.width,
                height: item.height,
                fps: item.fps,
                codec: item.codec,
                implementation: item.implementation,
                qualityLimitationReason: null,
                packetLossPct: item.packetLossPct,
                jitterMs: item.jitterMs,
                rttMs: item.rttMs,
                availableOutgoingBitrateBps: item.availableOutgoingBitrateBps,
                active: item.active,
                peers: [item],
                sampledAt,
              };
            } else if (item.kind === 'camera') {
              outboundCameraPeers.push(item);
            } else {
              outboundScreenPeers.push(item);
            }
          }
        }),
      );

      // Aggregate local outbound camera & screen share stats (even with 0 active viewers so
      // the streamer can still inspect their configured target cap & viewer count).
      if (myId) {
        const isSharingScreen = Boolean(
          this.screenStream?.getVideoTracks().some((t) => t.readyState === 'live'),
        );
        const isSharingCamera = Boolean(
          this.cameraStream?.getVideoTracks().some((t) => t.readyState === 'live'),
        );
        if (isSharingCamera || outboundCameraPeers.length > 0) {
          const camCfg = this.getEffectiveCameraConfig(isSharingScreen);
          nextStats[`${myId}:camera`] = aggregateOutboundFeedStats(
            myId,
            'camera',
            outboundCameraPeers,
            camCfg.maxBitrate,
            sampledAt,
          );
        }
        if (isSharingScreen || outboundScreenPeers.length > 0) {
          const screenCfg = this.getEffectiveScreenConfig();
          nextStats[`${myId}:screen`] = aggregateOutboundFeedStats(
            myId,
            'screen',
            outboundScreenPeers,
            screenCfg.maxBitrate,
            sampledAt,
          );
        }
      }

      // Guard against race if polling was stopped while awaiting pc.getStats()
      if (this.statsPollTimer) {
        useVoiceMediaStore.setState({ streamStats: nextStats });
      }
    } finally {
      this.statsPollInFlight = false;
    }
  }
}

export const voiceController = new WebRTCVoiceController();
