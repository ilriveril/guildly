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

export interface DesktopWindowBounds {
  width: number;
  height: number;
  x?: number;
  y?: number;
  isMaximized?: boolean;
}

export interface DesktopPreferences {
  activeServerUrl: string | null;
  recentServers: DesktopSavedServer[];
  launchOnStartup: boolean;
  closeToTray: boolean;
  startMinimized: boolean;
  alwaysOnTop: boolean;
  shortcuts: DesktopShortcutConfig;
  audio: DesktopAudioConfig;
}

export interface DesktopStoredConfig extends DesktopPreferences {
  windowBounds: DesktopWindowBounds;
  appliedInstallStamp?: string;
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
