import { globalShortcut } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { resolveAssetPath } from './paths';
import type {
  DesktopHotkeyBindingField,
  DesktopShortcutConfig,
  DesktopShortcutStatus,
  DesktopVoiceCommand,
} from './types';

const GLOBAL_SHORTCUT_ACTIONS: Array<{
  field: Exclude<DesktopHotkeyBindingField, 'pushToTalk'>;
  command: DesktopVoiceCommand;
}> = [
  { field: 'toggleMute', command: { type: 'toggle-mute' } },
  { field: 'toggleDeafen', command: { type: 'toggle-deafen' } },
  { field: 'musicPlayPause', command: { type: 'music-play-pause' } },
  { field: 'musicNext', command: { type: 'music-next' } },
  { field: 'musicPrevious', command: { type: 'music-previous' } },
  { field: 'musicStop', command: { type: 'music-stop' } },
  { field: 'musicToggleMute', command: { type: 'music-toggle-mute' } },
  { field: 'musicVolumeUp', command: { type: 'music-volume-up' } },
  { field: 'musicVolumeDown', command: { type: 'music-volume-down' } },
];

function createEmptyRegisteredMap(): Record<DesktopHotkeyBindingField, boolean> {
  return {
    toggleMute: false,
    toggleDeafen: false,
    pushToTalk: false,
    musicPlayPause: false,
    musicNext: false,
    musicPrevious: false,
    musicStop: false,
    musicToggleMute: false,
    musicVolumeUp: false,
    musicVolumeDown: false,
  };
}

function tokenToVk(rawToken: string): number | null {
  const token = rawToken.trim();
  const lower = token.toLowerCase();

  if (lower === 'commandorcontrol' || lower === 'cmdorctrl' || lower === 'control' || lower === 'ctrl') {
    return 0x11; // VK_CONTROL
  }
  if (lower === 'alt' || lower === 'option') return 0x12; // VK_MENU
  if (lower === 'shift') return 0x10; // VK_SHIFT
  if (lower === 'super' || lower === 'meta' || lower === 'command' || lower === 'cmd') return 0x5b; // VK_LWIN

  if (lower === 'space') return 0x20;
  if (lower === 'tab') return 0x09;
  if (lower === 'return' || lower === 'enter') return 0x0d;
  if (lower === 'backspace') return 0x08;
  if (lower === 'capslock') return 0x14;
  if (lower === 'scrolllock') return 0x91;
  if (lower === 'pause') return 0x13;
  if (lower === 'insert') return 0x2d;
  if (lower === 'delete') return 0x2e;
  if (lower === 'home') return 0x24;
  if (lower === 'end') return 0x23;
  if (lower === 'pageup') return 0x21;
  if (lower === 'pagedown') return 0x22;
  if (lower === 'left') return 0x25;
  if (lower === 'up') return 0x26;
  if (lower === 'right') return 0x27;
  if (lower === 'down') return 0x28;

  if (lower === '`' || lower === 'backquote') return 0xc0;
  if (lower === '-') return 0xbd;
  if (lower === '=') return 0xbb;
  if (lower === '[') return 0xdb;
  if (lower === ']') return 0xdd;
  if (lower === '\\') return 0xdc;
  if (lower === ';') return 0xba;
  if (lower === "'") return 0xde;
  if (lower === ',') return 0xbc;
  if (lower === '.') return 0xbe;
  if (lower === '/') return 0xbf;

  if (/^[a-z]$/i.test(token)) {
    return token.toUpperCase().charCodeAt(0);
  }
  if (/^[0-9]$/.test(token)) {
    return token.charCodeAt(0);
  }

  const fMatch = /^f([1-9]|1[0-9]|2[0-4])$/i.exec(token);
  if (fMatch) {
    return 0x70 + (Number(fMatch[1]) - 1);
  }

  const numMatch = /^num([0-9])$/i.exec(token);
  if (numMatch) {
    return 0x60 + Number(numMatch[1]);
  }
  if (lower === 'nummult') return 0x6a;
  if (lower === 'numadd') return 0x6b;
  if (lower === 'numsub') return 0x6d;
  if (lower === 'numdec') return 0x6e;
  if (lower === 'numdiv') return 0x6f;
  if (lower === 'mediaplaypause') return 0xb3;
  if (lower === 'medianexttrack') return 0xb0;
  if (lower === 'mediaprevioustrack') return 0xb1;
  if (lower === 'mediastop') return 0xb2;

  return null;
}

function acceleratorToWin32Vks(accelerator: string): number[] | null {
  if (!accelerator.trim()) return null;
  const parts = accelerator.split('+').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;

  const vks: number[] = [];
  for (const part of parts) {
    const vk = tokenToVk(part);
    if (vk === null) return null;
    if (!vks.includes(vk)) vks.push(vk);
  }
  return vks;
}

export class DesktopShortcutManager {
  private currentConfig: DesktopShortcutConfig | null = null;
  private suspended = false;
  private helperProc: ChildProcess | null = null;
  private helperBuffer = '';
  private fallbackPttActive = false;
  private fallbackReleaseTimer: ReturnType<typeof setTimeout> | null = null;
  private status: DesktopShortcutStatus = {
    toggleMuteRegistered: false,
    toggleDeafenRegistered: false,
    pushToTalkMode: 'disabled',
    registered: createEmptyRegisteredMap(),
  };

  constructor(private onVoiceCommand: (cmd: DesktopVoiceCommand) => void) {}

  applyConfig(config: DesktopShortcutConfig): DesktopShortcutStatus {
    this.currentConfig = { ...config };
    return this.rebind();
  }

  setSuspended(suspended: boolean): void {
    this.suspended = suspended;
    if (suspended) {
      this.teardown();
    } else if (this.currentConfig) {
      this.rebind();
    }
  }

  getStatus(): DesktopShortcutStatus {
    return {
      ...this.status,
      registered: { ...this.status.registered },
    };
  }

  dispose(): void {
    this.teardown();
  }

  private teardown(): void {
    try {
      globalShortcut.unregisterAll();
    } catch {
      // Ignore if app is shutting down
    }
    this.stopHelper();
    if (this.fallbackReleaseTimer) {
      clearTimeout(this.fallbackReleaseTimer);
      this.fallbackReleaseTimer = null;
    }
    if (this.fallbackPttActive) {
      this.fallbackPttActive = false;
      this.onVoiceCommand({ type: 'ptt-up' });
    }
  }

  private stopHelper(): void {
    if (this.helperProc) {
      try {
        this.helperProc.stdin?.end();
        this.helperProc.kill();
      } catch {
        // Ignore already exited
      }
      this.helperProc = null;
      this.helperBuffer = '';
    }
  }

  private safeRegisterShortcut(accel: string, handler: () => void): boolean {
    const trimmed = accel.trim();
    if (!trimmed) return false;
    try {
      return globalShortcut.register(trimmed, handler);
    } catch {
      return false;
    }
  }

  private startWin32PttHelper(accelerator: string): boolean {
    if (process.platform !== 'win32') return false;
    const helperExe = resolveAssetPath('guildly-input-helper.exe');
    if (!fs.existsSync(helperExe)) return false;

    const vks = acceleratorToWin32Vks(accelerator);
    if (!vks || vks.length === 0) return false;

    try {
      const proc = spawn(helperExe, vks.map(String), {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      this.helperProc = proc;
      this.helperBuffer = '';

      proc.stdout.on('data', (chunk: Buffer) => {
        this.helperBuffer += chunk.toString('utf8');
        let idx = this.helperBuffer.indexOf('\n');
        while (idx !== -1) {
          const line = this.helperBuffer.slice(0, idx).trim();
          this.helperBuffer = this.helperBuffer.slice(idx + 1);
          if (line === 'PTT_DOWN') {
            this.onVoiceCommand({ type: 'ptt-down' });
          } else if (line === 'PTT_UP') {
            this.onVoiceCommand({ type: 'ptt-up' });
          }
          idx = this.helperBuffer.indexOf('\n');
        }
      });

      proc.on('exit', () => {
        if (this.helperProc === proc) {
          this.helperProc = null;
        }
      });
      return true;
    } catch {
      return false;
    }
  }

  private rebind(): DesktopShortcutStatus {
    this.teardown();
    const registered = createEmptyRegisteredMap();
    const cfg = this.currentConfig;
    if (!cfg || this.suspended) {
      this.status = {
        toggleMuteRegistered: false,
        toggleDeafenRegistered: false,
        pushToTalkMode: 'disabled',
        registered,
      };
      return this.getStatus();
    }

    for (const action of GLOBAL_SHORTCUT_ACTIONS) {
      const accel = cfg[action.field]?.trim() ?? '';
      if (!accel) continue;
      registered[action.field] = this.safeRegisterShortcut(accel, () => {
        this.onVoiceCommand(action.command);
      });
    }

    let pttMode: DesktopShortcutStatus['pushToTalkMode'] = 'disabled';
    if (cfg.pushToTalk.trim()) {
      if (this.startWin32PttHelper(cfg.pushToTalk)) {
        pttMode = 'win32-helper';
      } else {
        const fallbackOk = this.safeRegisterShortcut(cfg.pushToTalk, () => {
          if (!this.fallbackPttActive) {
            this.fallbackPttActive = true;
            this.onVoiceCommand({ type: 'ptt-down' });
          }
          if (this.fallbackReleaseTimer) {
            clearTimeout(this.fallbackReleaseTimer);
          }
          this.fallbackReleaseTimer = setTimeout(() => {
            this.fallbackReleaseTimer = null;
            if (this.fallbackPttActive) {
              this.fallbackPttActive = false;
              this.onVoiceCommand({ type: 'ptt-up' });
            }
          }, 350);
        });
        pttMode = fallbackOk ? 'global-shortcut-fallback' : 'disabled';
      }
    }
    registered.pushToTalk = pttMode !== 'disabled';

    this.status = {
      toggleMuteRegistered: registered.toggleMute,
      toggleDeafenRegistered: registered.toggleDeafen,
      pushToTalkMode: pttMode,
      registered,
    };
    return this.getStatus();
  }
}
