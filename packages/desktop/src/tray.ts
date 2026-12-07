import { Menu, Tray, nativeImage, type NativeImage } from 'electron';
import fs from 'node:fs';
import { resolveAssetPath } from './paths';
import type { DesktopVoiceCommand, DesktopVoiceStatePayload } from './types';

interface TrayCallbacks {
  onShowWindow: () => void;
  onVoiceCommand: (cmd: DesktopVoiceCommand) => void;
  onSwitchServer: () => void;
  onOpenSettings: () => void;
  onQuit: () => void;
}

export class DesktopTrayController {
  private tray: Tray | null = null;
  private icons = new Map<string, NativeImage>();
  private currentIconKey = 'tray-default';
  private voiceState: DesktopVoiceStatePayload = {
    connected: false,
    channelId: null,
    channelName: null,
    guildName: null,
    muted: false,
    deafened: false,
    speaking: false,
    pttActive: false,
    inputMode: 'voice-activity',
  };
  private unreadCount = 0;

  constructor(private callbacks: TrayCallbacks) {}

  init(): void {
    if (this.tray) return;
    const defaultIcon = this.loadIcon('tray-default');
    this.tray = new Tray(defaultIcon);
    this.tray.setToolTip('Guildly Desktop');

    this.tray.on('click', () => this.callbacks.onShowWindow());
    this.tray.on('double-click', () => this.callbacks.onShowWindow());

    this.refresh();
  }

  destroy(): void {
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }

  updateVoiceState(next: DesktopVoiceStatePayload): void {
    this.voiceState = next;
    this.refresh();
  }

  updateUnreadCount(count: number): void {
    const normalized = Math.max(0, Math.floor(count));
    if (normalized === this.unreadCount) return;
    this.unreadCount = normalized;
    this.refresh();
  }

  private loadIcon(variantKey: string): NativeImage {
    const cached = this.icons.get(variantKey);
    if (cached) return cached;

    const candidates =
      process.platform === 'win32'
        ? [`${variantKey}.ico`, `${variantKey}.png`, 'icon.ico', 'icon.png']
        : [`${variantKey}.png`, 'icon.png'];

    for (const fileName of candidates) {
      const fullPath = resolveAssetPath(fileName);
      if (!fs.existsSync(fullPath)) continue;

      let img = nativeImage.createFromPath(fullPath);
      if (img.isEmpty()) continue;

      if (fileName === 'icon.png') {
        img = img.resize({ width: 16, height: 16 });
      }
      this.icons.set(variantKey, img);
      return img;
    }

    return nativeImage.createEmpty();
  }

  private pickIconKey(): string {
    if (this.voiceState.connected) {
      if (this.voiceState.deafened) return 'tray-deafened';
      if (this.voiceState.muted) return 'tray-muted';
      return 'tray-voice';
    }
    if (this.unreadCount > 0) return 'tray-unread';
    return 'tray-default';
  }

  private buildTooltip(): string {
    const base = this.voiceState.guildName
      ? `Guildly — ${this.voiceState.guildName}`
      : 'Guildly Desktop';

    if (this.voiceState.connected) {
      const ch = this.voiceState.channelName ? `#${this.voiceState.channelName}` : 'Voice Stage';
      const status = this.voiceState.deafened
        ? 'Deafened'
        : this.voiceState.muted
          ? 'Muted'
          : 'Connected';
      return `${base}\nVoice: ${ch} (${status})`;
    }
    if (this.unreadCount > 0) {
      return `${base} (${this.unreadCount} unread)`;
    }
    return base;
  }

  private refresh(): void {
    if (!this.tray) return;

    const nextKey = this.pickIconKey();
    if (nextKey !== this.currentIconKey) {
      this.currentIconKey = nextKey;
      this.tray.setImage(this.loadIcon(nextKey));
    }

    this.tray.setToolTip(this.buildTooltip());

    const v = this.voiceState;
    const headerLabel = v.guildName ? `Guildly — ${v.guildName}` : 'Guildly Desktop';
    const voiceLabel = v.connected
      ? `Voice: #${v.channelName ?? 'Stage'}${v.deafened ? ' · Deafened' : v.muted ? ' · Muted' : ''}`
      : 'Voice: Disconnected';

    const menu = Menu.buildFromTemplate([
      { label: headerLabel, enabled: false },
      { label: voiceLabel, enabled: false },
      { type: 'separator' },
      {
        label: 'Open Guildly',
        click: () => this.callbacks.onShowWindow(),
      },
      { type: 'separator' },
      {
        label: 'Mute Microphone',
        type: 'checkbox',
        checked: v.muted,
        enabled: v.connected,
        click: () => this.callbacks.onVoiceCommand({ type: 'toggle-mute' }),
      },
      {
        label: 'Deafen Audio',
        type: 'checkbox',
        checked: v.deafened,
        enabled: v.connected,
        click: () => this.callbacks.onVoiceCommand({ type: 'toggle-deafen' }),
      },
      {
        label: 'Disconnect from Voice',
        enabled: v.connected,
        click: () => this.callbacks.onVoiceCommand({ type: 'disconnect-voice' }),
      },
      { type: 'separator' },
      {
        label: 'Switch Guildly Server…',
        click: () => this.callbacks.onSwitchServer(),
      },
      {
        label: 'Desktop Settings, Audio & Hotkeys…',
        click: () => this.callbacks.onOpenSettings(),
      },
      { type: 'separator' },
      {
        label: 'Quit Guildly',
        click: () => this.callbacks.onQuit(),
      },
    ]);

    this.tray.setContextMenu(menu);
  }
}
