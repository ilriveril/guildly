'use client';

import { hasPermission, isChannelManager, Permissions } from '@guildly/shared';
import { buildSelfViewer, resolveChannelPermissions } from '@/lib/channel-access';
import { api } from '@/lib/api';
import type { DesktopHotkeyBindingField, DesktopVoiceCommand } from '@/lib/desktop-bridge';
import { useVoiceMediaStore, voiceController } from '@/lib/webrtc-manager';
import { useGuildStore } from '@/stores/guild-store';
import { useVoiceMusicStore } from '@/stores/voice-music-store';

export type HotkeyActionId = DesktopHotkeyBindingField;
export type HotkeyCategory = 'voice' | 'music';

export interface HotkeyDefinition {
  id: HotkeyActionId;
  category: HotkeyCategory;
  label: string;
  description: string;
  defaultAccelerator: string;
  allowSingleKey?: boolean;
  scopeBadge?: string;
}

export const HOTKEY_DEFINITIONS: HotkeyDefinition[] = [
  {
    id: 'pushToTalk',
    category: 'voice',
    label: 'Push-to-Talk (Hold)',
    description: 'Hold to transmit microphone audio in Push-to-Talk mode, or temporarily unmute in Voice Activity mode.',
    defaultAccelerator: 'CommandOrControl+Shift+Space',
    allowSingleKey: true,
  },
  {
    id: 'toggleMute',
    category: 'voice',
    label: 'Toggle Microphone Mute',
    description: 'Mute or unmute your microphone in the active voice room.',
    defaultAccelerator: 'CommandOrControl+Shift+M',
  },
  {
    id: 'toggleDeafen',
    category: 'voice',
    label: 'Toggle Deafen',
    description: 'Mute or restore both incoming room audio and your microphone.',
    defaultAccelerator: 'CommandOrControl+Shift+D',
  },
  {
    id: 'musicPlayPause',
    category: 'music',
    label: 'Play / Pause Music',
    description: 'Pause or resume the active music track in your voice room.',
    defaultAccelerator: 'CommandOrControl+Alt+P',
    scopeBadge: 'Voice Room',
  },
  {
    id: 'musicNext',
    category: 'music',
    label: 'Next Track (Skip)',
    description: 'Skip forward to the next queued track in your voice room.',
    defaultAccelerator: 'CommandOrControl+Alt+]',
    scopeBadge: 'Voice Room',
  },
  {
    id: 'musicPrevious',
    category: 'music',
    label: 'Previous Track',
    description: 'Jump back to the previous track or restart the current track.',
    defaultAccelerator: 'CommandOrControl+Alt+[',
    scopeBadge: 'Voice Room',
  },
  {
    id: 'musicStop',
    category: 'music',
    label: 'Stop Music',
    description: 'Stop music playback in your voice room.',
    defaultAccelerator: 'CommandOrControl+Alt+S',
    scopeBadge: 'Voice Room',
  },
  {
    id: 'musicToggleMute',
    category: 'music',
    label: 'Mute / Unmute Music (Local)',
    description: 'Silence or unmute the voice room music stream just for yourself.',
    defaultAccelerator: 'CommandOrControl+Alt+M',
    scopeBadge: 'Personal',
  },
  {
    id: 'musicVolumeUp',
    category: 'music',
    label: 'Music Volume Up (+5%)',
    description: 'Increase your personal voice room music volume by 5%.',
    defaultAccelerator: 'CommandOrControl+Alt+=',
    scopeBadge: 'Personal',
  },
  {
    id: 'musicVolumeDown',
    category: 'music',
    label: 'Music Volume Down (-5%)',
    description: 'Decrease your personal voice room music volume by 5%.',
    defaultAccelerator: 'CommandOrControl+Alt+-',
    scopeBadge: 'Personal',
  },
];

export const DEFAULT_HOTKEYS: Record<HotkeyActionId, string> = HOTKEY_DEFINITIONS.reduce(
  (acc, def) => {
    acc[def.id] = def.defaultAccelerator;
    return acc;
  },
  {} as Record<HotkeyActionId, string>,
);

const MEDIA_KEY_SET = new Set([
  'MediaPlayPause',
  'MediaNextTrack',
  'MediaPreviousTrack',
  'MediaStop',
]);

export function formatAcceleratorForDisplay(accel: string): string {
  if (!accel || !accel.trim()) return 'Unbound';
  return accel
    .replace(/CommandOrControl/g, 'Ctrl')
    .replace(/Control/g, 'Ctrl')
    .replace(/Backquote/g, '`')
    .replace(/MediaPlayPause/g, 'Media Play/Pause')
    .replace(/MediaNextTrack/g, 'Media Next')
    .replace(/MediaPreviousTrack/g, 'Media Prev')
    .replace(/MediaStop/g, 'Media Stop')
    .replace(/Return/g, 'Enter')
    .replace(/Capslock/gi, 'CapsLock')
    .replace(/Scrolllock/gi, 'ScrollLock')
    .replace(/\bnumadd\b/gi, 'Num +')
    .replace(/\bnumsub\b/gi, 'Num -')
    .replace(/\bnummult\b/gi, 'Num *')
    .replace(/\bnumdiv\b/gi, 'Num /')
    .replace(/\bnumdec\b/gi, 'Num .')
    .replace(/\bnum([0-9])\b/gi, 'Num $1');
}

export function codeToAcceleratorKey(code: string): string | null {
  if (code === 'Space') return 'Space';
  if (code === 'Backquote') return '`';
  if (code === 'Minus') return '-';
  if (code === 'Equal') return '=';
  if (code === 'BracketLeft') return '[';
  if (code === 'BracketRight') return ']';
  if (code === 'Backslash') return '\\';
  if (code === 'Semicolon') return ';';
  if (code === 'Quote') return "'";
  if (code === 'Comma') return ',';
  if (code === 'Period') return '.';
  if (code === 'Slash') return '/';
  if (code === 'ArrowUp') return 'Up';
  if (code === 'ArrowDown') return 'Down';
  if (code === 'ArrowLeft') return 'Left';
  if (code === 'ArrowRight') return 'Right';
  if (code === 'CapsLock') return 'Capslock';
  if (code === 'ScrollLock') return 'Scrolllock';
  if (code === 'Pause') return 'Pause';
  if (code === 'Insert') return 'Insert';
  if (code === 'Delete') return 'Delete';
  if (code === 'Home') return 'Home';
  if (code === 'End') return 'End';
  if (code === 'PageUp') return 'PageUp';
  if (code === 'PageDown') return 'PageDown';
  if (code === 'Tab') return 'Tab';
  if (code === 'Enter') return 'Return';
  if (code === 'Backspace') return 'Backspace';
  if (code === 'MediaPlayPause') return 'MediaPlayPause';
  if (code === 'MediaTrackNext' || code === 'MediaNextTrack') return 'MediaNextTrack';
  if (code === 'MediaTrackPrevious' || code === 'MediaPreviousTrack') return 'MediaPreviousTrack';
  if (code === 'MediaStop') return 'MediaStop';
  if (/^Key([A-Z])$/.test(code)) return code.slice(3);
  if (/^Digit([0-9])$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (/^Numpad([0-9])$/.test(code)) return `num${code.slice(6)}`;
  if (code === 'NumpadAdd') return 'numadd';
  if (code === 'NumpadSubtract') return 'numsub';
  if (code === 'NumpadMultiply') return 'nummult';
  if (code === 'NumpadDivide') return 'numdiv';
  if (code === 'NumpadDecimal') return 'numdec';
  return null;
}

function eventToAcceleratorKey(e: KeyboardEvent): string | null {
  const fromCode = codeToAcceleratorKey(e.code);
  if (fromCode) return fromCode;
  if (e.key === 'MediaPlayPause') return 'MediaPlayPause';
  if (e.key === 'MediaTrackNext') return 'MediaNextTrack';
  if (e.key === 'MediaTrackPrevious') return 'MediaPreviousTrack';
  if (e.key === 'MediaStop') return 'MediaStop';
  return null;
}

export function keyEventToAccelerator(e: KeyboardEvent, allowSingleKey: boolean): string | null {
  const ignoredKeys = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS', 'Dead', 'Process']);
  if (ignoredKeys.has(e.key)) return null;

  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('CommandOrControl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');

  const keyPart = eventToAcceleratorKey(e);
  if (!keyPart) return null;

  const isFunctionKey = /^F\d{1,2}$/.test(keyPart);
  const isMediaKey = MEDIA_KEY_SET.has(keyPart);
  if (!allowSingleKey && parts.length === 0 && !isFunctionKey && !isMediaKey) {
    return null;
  }

  parts.push(keyPart);
  return parts.join('+');
}

function normalizeMainKeyToken(token: string): string {
  const lower = token.trim().toLowerCase();
  if (lower === 'backquote') return '`';
  if (lower === 'enter') return 'return';
  return lower;
}

interface ParsedAccelerator {
  needsCtrl: boolean;
  needsAlt: boolean;
  needsShift: boolean;
  mainKey: string;
}

function parseAccelerator(accelerator: string): ParsedAccelerator | null {
  const trimmed = accelerator.trim();
  if (!trimmed) return null;

  const rawParts = trimmed
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (rawParts.length === 0) return null;

  let needsCtrl = false;
  let needsAlt = false;
  let needsShift = false;
  let mainKey: string | null = null;

  for (const part of rawParts) {
    const lower = part.toLowerCase();
    if (
      lower === 'commandorcontrol' ||
      lower === 'cmdorctrl' ||
      lower === 'control' ||
      lower === 'ctrl' ||
      lower === 'super' ||
      lower === 'meta' ||
      lower === 'command' ||
      lower === 'cmd'
    ) {
      needsCtrl = true;
    } else if (lower === 'alt' || lower === 'option') {
      needsAlt = true;
    } else if (lower === 'shift') {
      needsShift = true;
    } else {
      mainKey = normalizeMainKeyToken(part);
    }
  }

  if (!mainKey) return null;
  return { needsCtrl, needsAlt, needsShift, mainKey };
}

export function acceleratorHasModifiers(accelerator: string): boolean {
  const parsed = parseAccelerator(accelerator);
  return Boolean(parsed && (parsed.needsCtrl || parsed.needsAlt || parsed.needsShift));
}

export function isFunctionOrMediaAccelerator(accelerator: string): boolean {
  const parsed = parseAccelerator(accelerator);
  if (!parsed) return false;
  return /^f([1-9]|1[0-9]|2[0-4])$/.test(parsed.mainKey) || parsed.mainKey.startsWith('media');
}

export function matchesKeyboardEvent(e: KeyboardEvent, accelerator: string): boolean {
  const parsed = parseAccelerator(accelerator);
  if (!parsed) return false;

  if ((e.ctrlKey || e.metaKey) !== parsed.needsCtrl) return false;
  if (e.altKey !== parsed.needsAlt) return false;
  if (e.shiftKey !== parsed.needsShift) return false;

  const eventKey = eventToAcceleratorKey(e);
  if (!eventKey) return false;
  return normalizeMainKeyToken(eventKey) === parsed.mainKey;
}

export function doesKeyUpReleaseAccelerator(e: KeyboardEvent, accelerator: string): boolean {
  const parsed = parseAccelerator(accelerator);
  if (!parsed) return false;

  if (parsed.needsCtrl && (e.key === 'Control' || e.key === 'Meta')) return true;
  if (parsed.needsAlt && e.key === 'Alt') return true;
  if (parsed.needsShift && e.key === 'Shift') return true;

  const eventKey = eventToAcceleratorKey(e);
  if (!eventKey) return false;
  return normalizeMainKeyToken(eventKey) === parsed.mainKey;
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"], [contenteditable=""]'));
}

function dispatchRoomMusicAction(
  action: 'play-pause' | 'skip' | 'previous' | 'stop',
): void {
  const channelId = useVoiceMediaStore.getState().connectedChannelId;
  if (!channelId) return;

  const { permissions, self, channels, members, roles, voiceMusicStates } = useGuildStore.getState();
  const channel = channels.find((c) => c.id === channelId);
  const channelPerms = resolveChannelPermissions(
    permissions,
    channel,
    buildSelfViewer(self, members, roles),
  );
  const canControl =
    hasPermission(channelPerms, Permissions.MANAGE_VOICE_MUSIC) ||
    isChannelManager(channel ?? null, self?.id, permissions);
  if (!canControl) return;

  const chanState = voiceMusicStates[channelId];
  if (!chanState?.currentTrack) return;
  if (action === 'skip' && (chanState.queue?.length ?? 0) === 0) return;

  const resolvedAction =
    action === 'play-pause'
      ? chanState.status === 'playing'
        ? 'pause'
        : 'resume'
      : action;

  const sent = voiceController.sendMusicCommand({
    channelId,
    action: resolvedAction,
  });
  if (!sent) {
    void api
      .post(`/api/channels/${channelId}/music/command`, { action: resolvedAction })
      .catch(() => undefined);
  }
}

export function executeHotkeyAction(action: HotkeyActionId): void {
  switch (action) {
    case 'toggleMute':
      void voiceController.toggleMute();
      break;
    case 'toggleDeafen':
      void voiceController.toggleDeafen();
      break;
    case 'pushToTalk':
      voiceController.setPushToTalkPressed(true);
      break;
    case 'musicPlayPause':
      dispatchRoomMusicAction('play-pause');
      break;
    case 'musicNext':
      dispatchRoomMusicAction('skip');
      break;
    case 'musicPrevious':
      dispatchRoomMusicAction('previous');
      break;
    case 'musicStop':
      dispatchRoomMusicAction('stop');
      break;
    case 'musicToggleMute':
      useVoiceMusicStore.getState().toggleMusicMute();
      break;
    case 'musicVolumeUp': {
      const store = useVoiceMusicStore.getState();
      store.setMusicVolume(store.musicVolume + 5);
      break;
    }
    case 'musicVolumeDown': {
      const store = useVoiceMusicStore.getState();
      store.setMusicVolume(store.musicVolume - 5);
      break;
    }
  }
}

export function executeDesktopCommand(cmd: DesktopVoiceCommand): void {
  switch (cmd.type) {
    case 'toggle-mute':
      void voiceController.toggleMute();
      break;
    case 'toggle-deafen':
      void voiceController.toggleDeafen();
      break;
    case 'ptt-down':
      voiceController.setPushToTalkPressed(true);
      break;
    case 'ptt-up':
      voiceController.setPushToTalkPressed(false);
      break;
    case 'disconnect-voice':
      voiceController.leaveRoom();
      break;
    case 'music-play-pause':
      executeHotkeyAction('musicPlayPause');
      break;
    case 'music-next':
      executeHotkeyAction('musicNext');
      break;
    case 'music-previous':
      executeHotkeyAction('musicPrevious');
      break;
    case 'music-stop':
      executeHotkeyAction('musicStop');
      break;
    case 'music-toggle-mute':
      executeHotkeyAction('musicToggleMute');
      break;
    case 'music-volume-up':
      executeHotkeyAction('musicVolumeUp');
      break;
    case 'music-volume-down':
      executeHotkeyAction('musicVolumeDown');
      break;
  }
}
