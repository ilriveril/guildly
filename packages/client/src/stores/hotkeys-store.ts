'use client';

import { create } from 'zustand';
import {
  getDesktopBridge,
  type DesktopShortcutConfig,
  type DesktopShortcutStatus,
  type VoiceInputMode,
} from '@/lib/desktop-bridge';
import { DEFAULT_HOTKEYS, HOTKEY_DEFINITIONS, type HotkeyActionId } from '@/lib/hotkeys';
import { voiceController } from '@/lib/webrtc-manager';

const STORAGE_KEY_HOTKEYS = 'guildly:hotkeys:v1';

function loadStoredBindings(): Record<HotkeyActionId, string> {
  const base = { ...DEFAULT_HOTKEYS };
  if (typeof window === 'undefined') return base;
  try {
    const raw = localStorage.getItem(STORAGE_KEY_HOTKEYS);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<Record<HotkeyActionId, unknown>>;
    for (const def of HOTKEY_DEFINITIONS) {
      const value = parsed?.[def.id];
      if (typeof value === 'string') {
        base[def.id] = value;
      }
    }
  } catch {
    // Ignore malformed local storage
  }
  return base;
}

function saveStoredBindings(bindings: Record<HotkeyActionId, string>): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY_HOTKEYS, JSON.stringify(bindings));
  } catch {
    // Ignore storage quota or private mode failures
  }
}

function extractBindingsFromDesktop(
  shortcuts: Partial<DesktopShortcutConfig> | undefined,
  fallback: Record<HotkeyActionId, string>,
): Record<HotkeyActionId, string> {
  const next = { ...fallback };
  if (!shortcuts) return next;
  for (const def of HOTKEY_DEFINITIONS) {
    const val = shortcuts[def.id];
    if (typeof val === 'string') {
      next[def.id] = val;
    }
  }
  return next;
}

interface HotkeysStoreState {
  bindings: Record<HotkeyActionId, string>;
  desktopStatus: DesktopShortcutStatus | null;
  isRecording: boolean;
  hydratedDesktop: boolean;

  hydrateFromDesktop: () => Promise<void>;
  setBinding: (
    id: HotkeyActionId,
    accelerator: string,
  ) => Promise<{ reassignedFrom?: HotkeyActionId }>;
  clearBinding: (id: HotkeyActionId) => Promise<void>;
  setInputMode: (mode: VoiceInputMode) => Promise<void>;
  setPttReleaseDelayMs: (ms: number) => void;
  commitPttReleaseDelayMs: (ms: number) => Promise<void>;
  resetDefaults: () => Promise<void>;
  setRecording: (recording: boolean) => void;
}

export const useHotkeysStore = create<HotkeysStoreState>((set, get) => ({
  bindings: loadStoredBindings(),
  desktopStatus: null,
  isRecording: false,
  hydratedDesktop: false,

  hydrateFromDesktop: async () => {
    const bridge = getDesktopBridge();
    if (!bridge) return;

    try {
      const [prefs, status] = await Promise.all([
        bridge.getPreferences(),
        bridge.getShortcutStatus(),
      ]);
      const nextBindings = extractBindingsFromDesktop(prefs.shortcuts, get().bindings);
      saveStoredBindings(nextBindings);

      if (prefs.shortcuts) {
        voiceController.setInputMode(prefs.shortcuts.inputMode);
        voiceController.setPttReleaseDelayMs(prefs.shortcuts.pttReleaseDelayMs);
      }

      set({
        bindings: nextBindings,
        desktopStatus: status,
        hydratedDesktop: true,
      });
    } catch {
      // Ignore bridge communication failures
    }
  },

  setBinding: async (id, accelerator) => {
    const normalizedTarget = accelerator.trim().toLowerCase();
    const current = get().bindings;
    const nextBindings = { ...current, [id]: accelerator };
    const patch: Partial<DesktopShortcutConfig> = { [id]: accelerator };
    let reassignedFrom: HotkeyActionId | undefined;

    if (normalizedTarget) {
      for (const def of HOTKEY_DEFINITIONS) {
        if (def.id === id) continue;
        if ((current[def.id] ?? '').trim().toLowerCase() === normalizedTarget) {
          reassignedFrom = def.id;
          nextBindings[def.id] = '';
          patch[def.id] = '';
          break;
        }
      }
    }

    saveStoredBindings(nextBindings);
    set({ bindings: nextBindings });

    const bridge = getDesktopBridge();
    if (bridge) {
      try {
        const res = await bridge.setShortcuts(patch);
        const synced = extractBindingsFromDesktop(res.preferences.shortcuts, nextBindings);
        saveStoredBindings(synced);
        set({ bindings: synced, desktopStatus: res.status });
      } catch {
        // Keep optimistic local binding if bridge fails
      }
    }

    return { reassignedFrom };
  },

  clearBinding: async (id) => {
    const nextBindings = { ...get().bindings, [id]: '' };
    saveStoredBindings(nextBindings);
    set({ bindings: nextBindings });

    const bridge = getDesktopBridge();
    if (bridge) {
      try {
        const res = await bridge.setShortcuts({ [id]: '' });
        const synced = extractBindingsFromDesktop(res.preferences.shortcuts, nextBindings);
        saveStoredBindings(synced);
        set({ bindings: synced, desktopStatus: res.status });
      } catch {
        // Ignore bridge failure
      }
    }
  },

  setInputMode: async (mode) => {
    voiceController.setInputMode(mode);
    const bridge = getDesktopBridge();
    if (bridge) {
      try {
        const res = await bridge.setShortcuts({ inputMode: mode });
        set({ desktopStatus: res.status });
      } catch {
        // Ignore bridge failure
      }
    }
  },

  setPttReleaseDelayMs: (ms) => {
    voiceController.setPttReleaseDelayMs(ms);
  },

  commitPttReleaseDelayMs: async (ms) => {
    voiceController.setPttReleaseDelayMs(ms);
    const bridge = getDesktopBridge();
    if (bridge) {
      try {
        const res = await bridge.setShortcuts({ pttReleaseDelayMs: ms });
        set({ desktopStatus: res.status });
      } catch {
        // Ignore bridge failure
      }
    }
  },

  resetDefaults: async () => {
    const defaults = { ...DEFAULT_HOTKEYS };
    saveStoredBindings(defaults);
    voiceController.setInputMode('voice-activity');
    voiceController.setPttReleaseDelayMs(200);
    set({ bindings: defaults });

    const bridge = getDesktopBridge();
    if (bridge) {
      try {
        const res = await bridge.setShortcuts({
          ...defaults,
          inputMode: 'voice-activity',
          pttReleaseDelayMs: 200,
        });
        const synced = extractBindingsFromDesktop(res.preferences.shortcuts, defaults);
        saveStoredBindings(synced);
        set({ bindings: synced, desktopStatus: res.status });
      } catch {
        // Ignore bridge failure
      }
    }
  },

  setRecording: (recording) => {
    set({ isRecording: recording });
    void getDesktopBridge()?.suspendShortcuts(recording);
  },
}));
