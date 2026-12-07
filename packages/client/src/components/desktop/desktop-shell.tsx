'use client';

import { useEffect, useRef, useState } from 'react';
import {
  openUserSettingsTab,
  useDesktopBridge,
  type DesktopScreenPickerRequest,
} from '@/lib/desktop-bridge';
import { requestComposerFocus } from '@/lib/composer-focus';
import { executeDesktopCommand } from '@/lib/hotkeys';
import { useGuildStore } from '@/stores/guild-store';
import { useHotkeysStore } from '@/stores/hotkeys-store';
import { useVoiceMediaStore, voiceController } from '@/lib/webrtc-manager';
import { useAudioDevicesStore } from '@/stores/audio-devices-store';
import { AudioDevicesPopover } from '@/components/voice/audio-devices-panel';
import { DesktopScreenPickerModal } from './desktop-screen-picker-modal';

function extractHostname(urlStr: string | null): string {
  if (!urlStr) {
    if (typeof window !== 'undefined') return window.location.host;
    return 'Guildly';
  }
  try {
    return new URL(urlStr).host;
  } catch {
    return urlStr;
  }
}

export function DesktopShell() {
  const bridge = useDesktopBridge();
  const [maximized, setMaximized] = useState(false);
  const [activeServerUrl, setActiveServerUrl] = useState<string | null>(null);
  const [audioPopoverOpen, setAudioPopoverOpen] = useState(false);
  const [screenPickerReq, setScreenPickerReq] = useState<DesktopScreenPickerRequest | null>(null);
  const outputDeviceIds = useAudioDevicesStore((s) => s.outputDeviceIds);

  const guild = useGuildStore((s) => s.guild);
  const channels = useGuildStore((s) => s.channels);
  const notifications = useGuildStore((s) => s.notifications);
  const toastNotification = useGuildStore((s) => s.toastNotification);

  const connectedChannelId = useVoiceMediaStore((s) => s.connectedChannelId);
  const muted = useVoiceMediaStore((s) => s.muted);
  const deafened = useVoiceMediaStore((s) => s.deafened);
  const speaking = useVoiceMediaStore((s) => s.speaking);
  const pttActive = useVoiceMediaStore((s) => s.pttActive);
  const inputMode = useVoiceMediaStore((s) => s.inputMode);

  const lastNativeNotifIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!bridge) return;

    document.documentElement.setAttribute('data-desktop', 'true');
    bridge.notifyClientShellMounted();

    void bridge.isMaximized().then(setMaximized).catch(() => undefined);
    void bridge
      .getPreferences()
      .then((prefs) => {
        setActiveServerUrl(prefs.activeServerUrl);
      })
      .catch(() => undefined);
    void useHotkeysStore.getState().hydrateFromDesktop();
    void useAudioDevicesStore.getState().hydrateFromDesktop();

    const unsubMax = bridge.onMaximizedChange(setMaximized);
    const unsubOpenSettings = bridge.onOpenDesktopSettings(() => openUserSettingsTab('desktop'));
    const unsubPicker = bridge.onScreenPickerRequest((req) => setScreenPickerReq(req));

    const unsubVoiceCmd = bridge.onVoiceCommand((cmd) => {
      executeDesktopCommand(cmd);
    });

    const unsubNotifNav = bridge.onNotificationNavigate((nav) => {
      if (!nav.channelId) return;
      const store = useGuildStore.getState();
      const messageId = nav.messageId ?? null;
      if (store.ready) {
        if (store.channels.some((c) => c.id === nav.channelId)) {
          store.setActiveChannel(nav.channelId, { revealChat: true });
          if (messageId) {
            store.setHighlightedMessage(messageId);
          }
          requestComposerFocus({ revealChat: true });
        }
      } else {
        store.setPendingNavigation(nav.channelId, messageId);
      }
    });

    return () => {
      document.documentElement.removeAttribute('data-desktop');
      unsubMax();
      unsubOpenSettings();
      unsubPicker();
      unsubVoiceCmd();
      unsubNotifNav();
    };
  }, [bridge]);

  // Push voice & room state to Electron main process for System Tray & Titlebar accuracy
  useEffect(() => {
    if (!bridge) return;
    const voiceChannel = connectedChannelId
      ? channels.find((c) => c.id === connectedChannelId) ?? null
      : null;

    bridge.updateVoiceState({
      connected: Boolean(connectedChannelId),
      channelId: connectedChannelId,
      channelName: voiceChannel?.name ?? null,
      guildName: guild?.name ?? null,
      muted,
      deafened,
      speaking,
      pttActive,
      inputMode,
    });
  }, [bridge, channels, connectedChannelId, deafened, guild?.name, inputMode, muted, pttActive, speaking]);

  // Sync unread badge with Windows Taskbar overlay icon
  useEffect(() => {
    if (!bridge) return;
    const unreadCount = notifications.filter((n) => !n.read).length;
    bridge.setUnreadBadge(unreadCount);
  }, [bridge, notifications]);

  // Show native Windows notification when unfocused or minimized to tray
  useEffect(() => {
    if (!bridge || !toastNotification) return;
    if (lastNativeNotifIdRef.current === toastNotification.id) return;
    lastNativeNotifIdRef.current = toastNotification.id;

    if (typeof document !== 'undefined' && (!document.hasFocus() || document.hidden)) {
      const isDm = toastNotification.type === 'dm';
      const title = isDm
        ? `${toastNotification.author.displayName} (Direct Message)`
        : `${toastNotification.author.displayName} in #${toastNotification.channelName}`;
      bridge.showNativeNotification({
        title,
        body: toastNotification.content || 'Sent an attachment',
        channelId: toastNotification.channelId,
        messageId: toastNotification.messageId,
        silent: true,
      });
    }
  }, [bridge, toastNotification]);

  if (!bridge) return null;

  const activeVoiceChannel = connectedChannelId
    ? channels.find((c) => c.id === connectedChannelId) ?? null
    : null;
  const serverHost = extractHostname(activeServerUrl);

  return (
    <>
      <header className="desktop-drag-region theme-divider h-8 w-full shrink-0 border-b border-cyan-500/20 bg-[#070b12]/95 pl-2.5 pr-0 flex items-center justify-between gap-2 z-40 select-none">
        {/* Left: Emblem + Guild Name + Server Host */}
        <div className="flex items-center gap-2 min-w-0">
          <img
            src="/icons/icon.svg"
            alt="Guildly"
            className="h-[18px] w-[18px] shrink-0"
            draggable={false}
          />
          <span className="text-[11px] font-semibold text-white truncate">
            {guild?.name ?? 'Guildly Desktop'}
          </span>
          <span className="hidden sm:inline-flex items-center rounded-md border border-cyan-500/25 bg-cyan-500/10 px-1.5 py-0.2 text-[10px] font-mono text-cyan-200/90 truncate max-w-[240px]">
            {serverHost}
          </span>
        </div>

        {/* Center/Right: Voice Pill + Server Switcher + Windows Caption Buttons */}
        <div className="desktop-no-drag flex items-center gap-1.5 shrink-0 h-full">
          {connectedChannelId && (
            <button
              type="button"
              onClick={() => void voiceController.toggleMute()}
              title={
                deafened
                  ? 'Deafened (Click to undeafen & unmute)'
                  : muted
                    ? 'Microphone Muted (Click to unmute)'
                    : inputMode === 'push-to-talk'
                      ? pttActive
                        ? 'Push-to-Talk Transmitting'
                        : 'Push-to-Talk Ready (Hold hotkey to speak)'
                      : 'Voice Connected (Click to mute)'
              }
              className={`hidden md:inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[10px] font-medium transition-colors cursor-pointer ${
                deafened
                  ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                  : muted
                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                    : pttActive || speaking
                      ? 'border-emerald-400/55 bg-emerald-500/20 text-emerald-200 shadow-[0_0_8px_rgba(16,185,129,0.25)]'
                      : 'border-cyan-500/30 bg-cyan-500/10 text-cyan-200'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  deafened
                    ? 'bg-rose-400'
                    : muted
                      ? 'bg-amber-400'
                      : pttActive || speaking
                        ? 'bg-emerald-400 animate-pulse'
                        : 'bg-cyan-400'
                }`}
              />
              <span className="truncate max-w-[120px]">
                {activeVoiceChannel?.name ?? 'Voice'}
              </span>
              {inputMode === 'push-to-talk' && !deafened && !muted && (
                <span className="rounded bg-black/35 px-1 text-[9px] font-mono uppercase">
                  {pttActive ? 'TX' : 'PTT'}
                </span>
              )}
            </button>
          )}

          <button
            type="button"
            data-audio-popover-toggle="true"
            onClick={() => setAudioPopoverOpen((v) => !v)}
            title="Select Audio Input & Output Devices"
            className={`h-6 rounded-md border px-2 text-[10px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
              audioPopoverOpen || outputDeviceIds.length > 1
                ? 'border-cyan-500/45 bg-cyan-500/15 text-cyan-200 hover:text-white'
                : 'border-[#232a3b] bg-[#111724]/80 hover:bg-[#1a2235] hover:border-cyan-500/40 text-[#b5bfd1] hover:text-white'
            }`}
          >
            <span>🔊</span>
            <span className="hidden sm:inline">Audio</span>
            {outputDeviceIds.length > 1 && (
              <span className="rounded bg-emerald-500/25 border border-emerald-400/40 px-1 text-[9px] font-mono text-emerald-200">
                {outputDeviceIds.length}×
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setAudioPopoverOpen(false);
              openUserSettingsTab('desktop');
            }}
            title="Settings, Audio Devices, Hotkeys & Desktop"
            aria-label="Settings, Audio Devices, Hotkeys & Desktop"
            className="h-6 w-6 rounded-md border border-[#232a3b] bg-[#111724]/80 hover:bg-[#1a2235] hover:border-cyan-500/40 text-[11px] text-[#b5bfd1] hover:text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            ⚙
          </button>

          <button
            type="button"
            onClick={() => void bridge.openServerSwitcher()}
            title="Switch Guildly Server URL"
            className="h-6 rounded-md border border-[#232a3b] bg-[#111724]/80 hover:bg-[#1a2235] hover:border-cyan-500/40 px-2 text-[10px] font-medium text-[#b5bfd1] hover:text-white flex items-center gap-1 transition-colors cursor-pointer"
          >
            <span>⇄</span>
            <span className="hidden sm:inline">Switch Server</span>
          </button>

          {/* Windows 11 Caption Controls */}
          <div className="flex items-stretch h-full ml-1 border-l border-white/10">
            <button
              type="button"
              onClick={() => void bridge.minimize()}
              aria-label="Minimize window"
              className="h-full w-11 hover:bg-white/10 text-[#9aa3b5] hover:text-white flex items-center justify-center text-[11px] transition-colors cursor-pointer"
            >
              ─
            </button>
            <button
              type="button"
              onClick={() => void bridge.maximizeOrRestore()}
              aria-label={maximized ? 'Restore window' : 'Maximize window'}
              className="h-full w-11 hover:bg-white/10 text-[#9aa3b5] hover:text-white flex items-center justify-center text-[11px] transition-colors cursor-pointer"
            >
              {maximized ? '❐' : '□'}
            </button>
            <button
              type="button"
              onClick={() => void bridge.close()}
              aria-label="Close window"
              className="h-full w-11 hover:bg-rose-600 text-[#9aa3b5] hover:text-white flex items-center justify-center text-[11px] transition-colors cursor-pointer"
            >
              ✕
            </button>
          </div>
        </div>
      </header>

      <AudioDevicesPopover
        open={audioPopoverOpen}
        onClose={() => setAudioPopoverOpen(false)}
        onOpenFullSettings={() => {
          setAudioPopoverOpen(false);
          openUserSettingsTab('audio');
        }}
        className="fixed top-9 right-3"
      />
      <DesktopScreenPickerModal
        request={screenPickerReq}
        onSelect={(requestId, sourceId, shareAudio, audioSourceId) => {
          setScreenPickerReq(null);
          void bridge.selectDesktopSource(requestId, sourceId, shareAudio, audioSourceId);
        }}
        onCancel={(requestId) => {
          setScreenPickerReq(null);
          void bridge.cancelDesktopSource(requestId);
        }}
      />
    </>
  );
}
