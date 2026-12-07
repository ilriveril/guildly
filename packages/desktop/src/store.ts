import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DesktopAudioConfig,
  DesktopHotkeyBindingField,
  DesktopPreferences,
  DesktopSavedServer,
  DesktopShortcutConfig,
  DesktopStoredConfig,
  DesktopWindowBounds,
} from './types';

const HOTKEY_BINDING_FIELDS: DesktopHotkeyBindingField[] = [
  'toggleMute',
  'toggleDeafen',
  'pushToTalk',
  'musicPlayPause',
  'musicNext',
  'musicPrevious',
  'musicStop',
  'musicToggleMute',
  'musicVolumeUp',
  'musicVolumeDown',
];

export const DEFAULT_SHORTCUTS: DesktopShortcutConfig = {
  toggleMute: 'CommandOrControl+Shift+M',
  toggleDeafen: 'CommandOrControl+Shift+D',
  pushToTalk: 'CommandOrControl+Shift+Space',
  musicPlayPause: 'CommandOrControl+Alt+P',
  musicNext: 'CommandOrControl+Alt+]',
  musicPrevious: 'CommandOrControl+Alt+[',
  musicStop: 'CommandOrControl+Alt+S',
  musicToggleMute: 'CommandOrControl+Alt+M',
  musicVolumeUp: 'CommandOrControl+Alt+=',
  musicVolumeDown: 'CommandOrControl+Alt+-',
  pttReleaseDelayMs: 200,
  inputMode: 'voice-activity',
};

export const DEFAULT_AUDIO: DesktopAudioConfig = {
  inputDeviceId: 'default',
  outputDeviceIds: ['default'],
};

const MAX_OUTPUT_DEVICES = 8;

function sanitizeAudioConfig(
  raw?: Partial<DesktopAudioConfig>,
  fallback: DesktopAudioConfig = DEFAULT_AUDIO,
): DesktopAudioConfig {
  const rawInput = typeof raw?.inputDeviceId === 'string' ? raw.inputDeviceId.trim() : '';
  const inputDeviceId = rawInput || fallback.inputDeviceId || DEFAULT_AUDIO.inputDeviceId;

  let outputDeviceIds: string[];
  if (Array.isArray(raw?.outputDeviceIds)) {
    const seen = new Set<string>();
    const deduped: string[] = [];
    for (const item of raw.outputDeviceIds) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      deduped.push(trimmed);
    }
    const withoutDefault =
      deduped.length > 1 ? deduped.filter((id) => id !== 'default') : deduped;
    outputDeviceIds =
      withoutDefault.length > 0 ? withoutDefault.slice(0, MAX_OUTPUT_DEVICES) : ['default'];
  } else {
    outputDeviceIds =
      fallback.outputDeviceIds.length > 0 ? [...fallback.outputDeviceIds] : ['default'];
  }

  return {
    inputDeviceId,
    outputDeviceIds,
  };
}

const DEFAULT_CONFIG: DesktopStoredConfig = {
  activeServerUrl: null,
  recentServers: [],
  launchOnStartup: false,
  closeToTray: true,
  startMinimized: false,
  alwaysOnTop: false,
  shortcuts: { ...DEFAULT_SHORTCUTS },
  audio: {
    ...DEFAULT_AUDIO,
    outputDeviceIds: [...DEFAULT_AUDIO.outputDeviceIds],
  },
  windowBounds: {
    width: 1320,
    height: 840,
    isMaximized: false,
  },
};

function isLocalOrLanHost(host: string): boolean {
  const lower = host.toLowerCase();
  if (
    lower.startsWith('localhost') ||
    lower.startsWith('127.') ||
    lower.startsWith('[::1]') ||
    lower.startsWith('10.') ||
    lower.startsWith('192.168.')
  ) {
    return true;
  }
  const match172 = /^172\.(\d+)\./.exec(lower);
  if (match172) {
    const second = Number(match172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function normalizeServerUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    const scheme = isLocalOrLanHost(candidate) ? 'http://' : 'https://';
    candidate = `${scheme}${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export class DesktopConfigStore {
  private filePath: string;
  private config: DesktopStoredConfig;

  constructor() {
    const userDataDir = app.getPath('userData');
    fs.mkdirSync(userDataDir, { recursive: true });
    this.filePath = path.join(userDataDir, 'desktop-config.json');
    const hadExistingConfig = fs.existsSync(this.filePath);
    this.config = this.load();
    this.applyInstallerPreferences(userDataDir, hadExistingConfig);
  }

  private readInstallerPreferences(
    filePath: string,
  ): { inputMode: 'voice-activity' | 'push-to-talk'; explicit: boolean; installStamp: string | null } | null {
    try {
      if (!fs.existsSync(filePath)) return null;
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as {
        inputMode?: unknown;
        explicit?: unknown;
        installStamp?: unknown;
      };
      if (parsed.inputMode !== 'voice-activity' && parsed.inputMode !== 'push-to-talk') {
        return null;
      }
      const installStamp =
        typeof parsed.installStamp === 'string' && parsed.installStamp.trim()
          ? parsed.installStamp.trim()
          : null;
      return {
        inputMode: parsed.inputMode,
        explicit: parsed.explicit === true,
        installStamp,
      };
    } catch {
      return null;
    }
  }

  private applyInstallerPreferences(userDataDir: string, hadExistingConfig: boolean): void {
    const userSeedPath = path.join(userDataDir, 'installer-preferences.json');
    const resourcesSeedPath = app.isPackaged
      ? path.join(process.resourcesPath, 'installer-preferences.json')
      : null;

    const seed =
      this.readInstallerPreferences(userSeedPath) ??
      (resourcesSeedPath ? this.readInstallerPreferences(resourcesSeedPath) : null);

    if (seed) {
      const alreadyApplied = Boolean(
        seed.installStamp && this.config.appliedInstallStamp === seed.installStamp,
      );
      if (!alreadyApplied) {
        const shouldApplyMode = !hadExistingConfig || seed.explicit;
        if (shouldApplyMode) {
          this.config.shortcuts = {
            ...this.config.shortcuts,
            inputMode: seed.inputMode,
          };
        }
        if (seed.installStamp) {
          this.config.appliedInstallStamp = seed.installStamp;
        }
        if (shouldApplyMode || seed.installStamp) {
          this.save();
        }
      }
    }

    if (fs.existsSync(userSeedPath)) {
      try {
        fs.unlinkSync(userSeedPath);
      } catch {
        // Ignore cleanup failures
      }
    }
  }

  private load(): DesktopStoredConfig {
    try {
      if (!fs.existsSync(this.filePath)) {
        return structuredClone(DEFAULT_CONFIG);
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DesktopStoredConfig>;

      const shortcuts: DesktopShortcutConfig = {
        ...DEFAULT_SHORTCUTS,
        pttReleaseDelayMs:
          typeof parsed.shortcuts?.pttReleaseDelayMs === 'number' &&
          Number.isFinite(parsed.shortcuts.pttReleaseDelayMs)
            ? Math.max(50, Math.min(1000, Math.round(parsed.shortcuts.pttReleaseDelayMs)))
            : DEFAULT_SHORTCUTS.pttReleaseDelayMs,
        inputMode:
          parsed.shortcuts?.inputMode === 'push-to-talk' ? 'push-to-talk' : 'voice-activity',
      };
      for (const field of HOTKEY_BINDING_FIELDS) {
        const val = parsed.shortcuts?.[field];
        if (typeof val === 'string') {
          shortcuts[field] = val;
        }
      }

      const recentServers: DesktopSavedServer[] = Array.isArray(parsed.recentServers)
        ? parsed.recentServers
            .filter(
              (s): s is DesktopSavedServer =>
                Boolean(s && typeof s.url === 'string' && typeof s.name === 'string'),
            )
            .slice(0, 8)
        : [];

      const activeServerUrl =
        typeof parsed.activeServerUrl === 'string'
          ? normalizeServerUrl(parsed.activeServerUrl)
          : null;

      return {
        activeServerUrl,
        recentServers,
        launchOnStartup:
          typeof parsed.launchOnStartup === 'boolean'
            ? parsed.launchOnStartup
            : DEFAULT_CONFIG.launchOnStartup,
        closeToTray:
          typeof parsed.closeToTray === 'boolean' ? parsed.closeToTray : DEFAULT_CONFIG.closeToTray,
        startMinimized:
          typeof parsed.startMinimized === 'boolean'
            ? parsed.startMinimized
            : DEFAULT_CONFIG.startMinimized,
        alwaysOnTop:
          typeof parsed.alwaysOnTop === 'boolean' ? parsed.alwaysOnTop : DEFAULT_CONFIG.alwaysOnTop,
        shortcuts,
        audio: sanitizeAudioConfig(parsed.audio),
        windowBounds: {
          width:
            typeof parsed.windowBounds?.width === 'number' && parsed.windowBounds.width >= 960
              ? parsed.windowBounds.width
              : DEFAULT_CONFIG.windowBounds.width,
          height:
            typeof parsed.windowBounds?.height === 'number' && parsed.windowBounds.height >= 600
              ? parsed.windowBounds.height
              : DEFAULT_CONFIG.windowBounds.height,
          x: typeof parsed.windowBounds?.x === 'number' ? parsed.windowBounds.x : undefined,
          y: typeof parsed.windowBounds?.y === 'number' ? parsed.windowBounds.y : undefined,
          isMaximized: Boolean(parsed.windowBounds?.isMaximized),
        },
        appliedInstallStamp:
          typeof parsed.appliedInstallStamp === 'string' && parsed.appliedInstallStamp.trim()
            ? parsed.appliedInstallStamp.trim()
            : undefined,
      };
    } catch {
      return structuredClone(DEFAULT_CONFIG);
    }
  }

  private save(): void {
    try {
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // Ignore write failures in restricted environments
    }
  }

  getPreferences(): DesktopPreferences {
    return {
      activeServerUrl: this.config.activeServerUrl,
      recentServers: [...this.config.recentServers],
      launchOnStartup: this.config.launchOnStartup,
      closeToTray: this.config.closeToTray,
      startMinimized: this.config.startMinimized,
      alwaysOnTop: this.config.alwaysOnTop,
      shortcuts: { ...this.config.shortcuts },
      audio: {
        inputDeviceId: this.config.audio.inputDeviceId,
        outputDeviceIds: [...this.config.audio.outputDeviceIds],
      },
    };
  }

  updatePreferences(patch: Partial<DesktopPreferences>): DesktopPreferences {
    if (typeof patch.launchOnStartup === 'boolean') {
      this.config.launchOnStartup = patch.launchOnStartup;
    }
    if (typeof patch.closeToTray === 'boolean') {
      this.config.closeToTray = patch.closeToTray;
    }
    if (typeof patch.startMinimized === 'boolean') {
      this.config.startMinimized = patch.startMinimized;
    }
    if (typeof patch.alwaysOnTop === 'boolean') {
      this.config.alwaysOnTop = patch.alwaysOnTop;
    }
    if (patch.activeServerUrl !== undefined) {
      this.config.activeServerUrl = patch.activeServerUrl
        ? normalizeServerUrl(patch.activeServerUrl)
        : null;
    }
    if (patch.shortcuts) {
      this.updateShortcuts(patch.shortcuts);
    }
    if (patch.audio) {
      this.config.audio = sanitizeAudioConfig(patch.audio, this.config.audio);
    }
    this.save();
    return this.getPreferences();
  }

  updateShortcuts(patch: Partial<DesktopShortcutConfig>): DesktopPreferences {
    const next: DesktopShortcutConfig = {
      ...this.config.shortcuts,
      ...(typeof patch.pttReleaseDelayMs === 'number' && Number.isFinite(patch.pttReleaseDelayMs)
        ? {
            pttReleaseDelayMs: Math.max(50, Math.min(1000, Math.round(patch.pttReleaseDelayMs))),
          }
        : {}),
      ...(patch.inputMode === 'push-to-talk' || patch.inputMode === 'voice-activity'
        ? { inputMode: patch.inputMode }
        : {}),
    };
    for (const field of HOTKEY_BINDING_FIELDS) {
      const val = patch[field];
      if (typeof val === 'string') {
        next[field] = val;
      }
    }
    this.config.shortcuts = next;
    this.save();
    return this.getPreferences();
  }

  recordServerConnection(rawUrl: string, serverName?: string): DesktopPreferences {
    const normalized = normalizeServerUrl(rawUrl);
    if (!normalized) {
      return this.getPreferences();
    }
    let fallbackName = normalized;
    try {
      fallbackName = new URL(normalized).host;
    } catch {
      // keep raw
    }

    const existing = this.config.recentServers.find((s) => s.url === normalized);
    const resolvedName = serverName?.trim() || existing?.name || fallbackName;
    const entry: DesktopSavedServer = {
      url: normalized,
      name: resolvedName,
      lastConnectedAt: new Date().toISOString(),
    };

    this.config.activeServerUrl = normalized;
    this.config.recentServers = [
      entry,
      ...this.config.recentServers.filter((s) => s.url !== normalized),
    ].slice(0, 8);
    this.save();
    return this.getPreferences();
  }

  removeRecentServer(url: string): DesktopPreferences {
    const normalized = normalizeServerUrl(url) ?? url;
    this.config.recentServers = this.config.recentServers.filter((s) => s.url !== normalized);
    if (this.config.activeServerUrl === normalized) {
      this.config.activeServerUrl = null;
    }
    this.save();
    return this.getPreferences();
  }

  getWindowBounds(): DesktopWindowBounds {
    return { ...this.config.windowBounds };
  }

  setWindowBounds(bounds: DesktopWindowBounds): void {
    this.config.windowBounds = bounds;
    this.save();
  }
}
