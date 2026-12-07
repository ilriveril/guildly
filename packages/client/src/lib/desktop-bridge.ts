'use client';

import { useSyncExternalStore } from 'react';

export type VoiceInputMode = 'voice-activity' | 'push-to-talk';

export type DesktopHotkeyBindingField =
  | 'toggleMute'
  | 'toggleDeafen'
  | 'pushToTalk'
  | 'musicPlayPause'
  | 'musicNext'
  | 'musicPrevious'
  | 'musicStop'
  | 'musicToggleMute'
  | 'musicVolumeUp'
  | 'musicVolumeDown';

export interface DesktopSavedServer {
  url: string;
  name: string;
  lastConnectedAt: string;
}

export interface DesktopShortcutConfig {
  toggleMute: string;
  toggleDeafen: string;
  pushToTalk: string;
  musicPlayPause: string;
  musicNext: string;
  musicPrevious: string;
  musicStop: string;
  musicToggleMute: string;
  musicVolumeUp: string;
  musicVolumeDown: string;
  pttReleaseDelayMs: number;
  inputMode: VoiceInputMode;
}

export interface DesktopShortcutStatus {
  toggleMuteRegistered: boolean;
  toggleDeafenRegistered: boolean;
  pushToTalkMode: 'win32-helper' | 'global-shortcut-fallback' | 'disabled';
  registered: Record<DesktopHotkeyBindingField, boolean>;
}

export interface DesktopAudioConfig {
  inputDeviceId: string;
  outputDeviceIds: string[];
}

export interface DesktopPreferences {
  activeServerUrl: string | null;
  recentServers: DesktopSavedServer[];
  launchOnStartup?: boolean;
  closeToTray: boolean;
  startMinimized: boolean;
  alwaysOnTop: boolean;
  shortcuts: DesktopShortcutConfig;
  audio?: DesktopAudioConfig;
}

export interface DesktopCaptureSource {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  thumbnailDataUrl: string;
  appIconDataUrl: string | null;
}

export interface DesktopScreenPickerRequest {
  requestId: string;
  sources: DesktopCaptureSource[];
}

export interface DesktopScreenAudioInfo {
  sessionId: string;
  sampleRate: number;
  channels: number;
  mode: 'app' | 'screen-exclude-self';
  targetPid: number;
}

export interface DesktopScreenAudioChunk {
  sessionId: string;
  pcm: Uint8Array;
}

export interface DesktopScreenAudioStopped {
  sessionId: string;
  reason?: string;
}

export interface DesktopVoiceStatePayload {
  connected: boolean;
  channelId: string | null;
  channelName: string | null;
  guildName: string | null;
  muted: boolean;
  deafened: boolean;
  speaking: boolean;
  pttActive: boolean;
  inputMode: VoiceInputMode;
}

export interface DesktopServerProbeResult {
  ok: boolean;
  url: string;
  guildName?: string;
  needsSetup?: boolean;
  error?: string;
}

export type DesktopVoiceCommand =
  | { type: 'toggle-mute' }
  | { type: 'toggle-deafen' }
  | { type: 'ptt-down' }
  | { type: 'ptt-up' }
  | { type: 'disconnect-voice' }
  | { type: 'music-play-pause' }
  | { type: 'music-next' }
  | { type: 'music-previous' }
  | { type: 'music-stop' }
  | { type: 'music-toggle-mute' }
  | { type: 'music-volume-up' }
  | { type: 'music-volume-down' };

export interface DesktopNotificationPayload {
  title: string;
  body: string;
  channelId: string;
  messageId: string;
  silent?: boolean;
}

export interface DesktopNotificationNavigation {
  channelId: string;
  messageId?: string | null;
}

export interface GuildlyDesktopBridge {
  isDesktop: true;
  platform: 'win32' | string;
  appVersion: string;
  notifyClientShellMounted: () => void;

  // Window controls
  minimize: () => Promise<void>;
  maximizeOrRestore: () => Promise<boolean>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  onMaximizedChange: (cb: (maximized: boolean) => void) => () => void;

  // Server & preferences management
  getPreferences: () => Promise<DesktopPreferences>;
  updatePreferences: (patch: Partial<DesktopPreferences>) => Promise<DesktopPreferences>;
  probeServer: (rawUrl: string) => Promise<DesktopServerProbeResult>;
  connectToServer: (rawUrl: string, serverName?: string) => Promise<{ ok: boolean; error?: string }>;
  openServerSwitcher: () => Promise<void>;
  removeRecentServer: (url: string) => Promise<DesktopPreferences>;

  // Global shortcuts & Push-to-Talk
  getShortcutStatus: () => Promise<DesktopShortcutStatus>;
  setShortcuts: (patch: Partial<DesktopShortcutConfig>) => Promise<{
    preferences: DesktopPreferences;
    status: DesktopShortcutStatus;
  }>;
  suspendShortcuts: (suspended: boolean) => Promise<void>;

  // System idle & power state monitoring
  getSystemIdleSeconds?: () => Promise<number>;
  onPowerStateChange?: (cb: (state: 'active' | 'idle') => void) => () => void;

  // Voice & Tray state synchronization
  updateVoiceState: (state: DesktopVoiceStatePayload) => void;
  onVoiceCommand: (cb: (command: DesktopVoiceCommand) => void) => () => void;

  // Unread badge & Windows native notifications
  setUnreadBadge: (count: number) => void;
  showNativeNotification: (payload: DesktopNotificationPayload) => void;
  onNotificationNavigate: (cb: (nav: DesktopNotificationNavigation) => void) => () => void;

  // Open Desktop Settings modal from tray / titlebar
  onOpenDesktopSettings: (cb: () => void) => () => void;

  // Screen & window capture picker
  onScreenPickerRequest: (cb: (req: DesktopScreenPickerRequest) => void) => () => void;
  selectDesktopSource: (
    requestId: string,
    sourceId: string,
    shareAudio: boolean,
    audioSourceId?: string | null,
  ) => Promise<void>;
  cancelDesktopSource: (requestId: string) => Promise<void>;

  // Isolated WASAPI per-app / Guildly-excluded screen share audio
  getActiveDesktopScreenAudio?: () => Promise<DesktopScreenAudioInfo | null>;
  stopDesktopScreenAudio?: (sessionId?: string) => Promise<void>;
  onScreenAudioPcm?: (cb: (chunk: DesktopScreenAudioChunk) => void) => () => void;
  onScreenAudioStopped?: (cb: (info: DesktopScreenAudioStopped) => void) => () => void;
}

declare global {
  interface Window {
    guildlyDesktop?: GuildlyDesktopBridge;
  }
}

export function getDesktopBridge(): GuildlyDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.guildlyDesktop;
  return bridge && bridge.isDesktop ? bridge : null;
}

const subscribeNoop = () => () => {};
const getNullBridge = (): GuildlyDesktopBridge | null => null;

export function useDesktopBridge(): GuildlyDesktopBridge | null {
  return useSyncExternalStore(subscribeNoop, getDesktopBridge, getNullBridge);
}

const openSettingsListeners = new Set<() => void>();

export function subscribeOpenDesktopSettings(cb: () => void): () => void {
  openSettingsListeners.add(cb);
  return () => openSettingsListeners.delete(cb);
}

export type SettingsModalTab =
  | 'profile'
  | 'appearance'
  | 'audio'
  | 'hotkeys'
  | 'desktop'
  | 'guild'
  | 'emojis'
  | 'roles'
  | 'bots'
  | 'webhooks'
  | 'limits'
  | 'audit'
  | 'bans'
  | 'members'
  | 'backups';

const openUserSettingsListeners = new Set<(tab: SettingsModalTab) => void>();

export function subscribeOpenUserSettings(cb: (tab: SettingsModalTab) => void): () => void {
  openUserSettingsListeners.add(cb);
  return () => openUserSettingsListeners.delete(cb);
}

export function openUserSettingsTab(tab: SettingsModalTab): boolean {
  if (openUserSettingsListeners.size === 0) return false;
  for (const listener of openUserSettingsListeners) {
    listener(tab);
  }
  return true;
}

export function openDesktopSettingsModal(tab: SettingsModalTab = 'desktop'): void {
  if (!openUserSettingsTab(tab)) {
    for (const listener of openSettingsListeners) {
      listener();
    }
  }
}
