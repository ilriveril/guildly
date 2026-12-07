'use client';

import { create } from 'zustand';
import { getDesktopBridge, type DesktopAudioConfig } from '@/lib/desktop-bridge';

export const DEFAULT_AUDIO_DEVICE_ID = 'default';
export const COMMUNICATIONS_AUDIO_DEVICE_ID = 'communications';
export const MAX_OUTPUT_DEVICES = 8;

const STORAGE_KEY_INPUT_DEVICE = 'guildly:audio:input-device-id';
const STORAGE_KEY_OUTPUT_DEVICES = 'guildly:audio:output-device-ids';

export interface AudioDeviceOption {
  deviceId: string;
  label: string;
  groupId: string;
}

type InputDeviceListener = (deviceId: string) => void;
type OutputDevicesListener = (outputDeviceIds: string[]) => void;

const inputListeners = new Set<InputDeviceListener>();
const outputListeners = new Set<OutputDevicesListener>();

export function subscribeToAudioInputDeviceChanges(cb: InputDeviceListener): () => void {
  inputListeners.add(cb);
  return () => {
    inputListeners.delete(cb);
  };
}

export function subscribeToAudioOutputDeviceChanges(cb: OutputDevicesListener): () => void {
  outputListeners.add(cb);
  return () => {
    outputListeners.delete(cb);
  };
}

function notifyInputListeners(deviceId: string): void {
  for (const listener of inputListeners) {
    try {
      listener(deviceId);
    } catch {
      // Ignore subscriber errors
    }
  }
}

function notifyOutputListeners(outputDeviceIds: string[]): void {
  for (const listener of outputListeners) {
    try {
      listener(outputDeviceIds);
    } catch {
      // Ignore subscriber errors
    }
  }
}

function detectSinkSelectionSupported(): boolean {
  if (typeof window === 'undefined' || typeof HTMLMediaElement === 'undefined') {
    return false;
  }
  return 'setSinkId' in HTMLMediaElement.prototype;
}

function sanitizeInputDeviceId(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_AUDIO_DEVICE_ID;
  const trimmed = raw.trim();
  return trimmed || DEFAULT_AUDIO_DEVICE_ID;
}

function sanitizeOutputDeviceIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [DEFAULT_AUDIO_DEVICE_ID];
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    deduped.push(trimmed);
  }
  const withoutDefault =
    deduped.length > 1 ? deduped.filter((id) => id !== DEFAULT_AUDIO_DEVICE_ID) : deduped;
  if (withoutDefault.length === 0) return [DEFAULT_AUDIO_DEVICE_ID];
  return withoutDefault.slice(0, MAX_OUTPUT_DEVICES);
}

function loadStoredInputDeviceId(): string {
  if (typeof window === 'undefined') return DEFAULT_AUDIO_DEVICE_ID;
  try {
    return sanitizeInputDeviceId(window.localStorage.getItem(STORAGE_KEY_INPUT_DEVICE));
  } catch {
    return DEFAULT_AUDIO_DEVICE_ID;
  }
}

function loadStoredOutputDeviceIds(): string[] {
  if (typeof window === 'undefined') return [DEFAULT_AUDIO_DEVICE_ID];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_OUTPUT_DEVICES);
    if (!raw) return [DEFAULT_AUDIO_DEVICE_ID];
    const parsed: unknown = JSON.parse(raw);
    return sanitizeOutputDeviceIds(parsed);
  } catch {
    return [DEFAULT_AUDIO_DEVICE_ID];
  }
}

function persistAudioPreferences(config: DesktopAudioConfig): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY_INPUT_DEVICE, config.inputDeviceId);
      window.localStorage.setItem(
        STORAGE_KEY_OUTPUT_DEVICES,
        JSON.stringify(config.outputDeviceIds),
      );
    } catch {
      // Ignore storage quota or private mode failures
    }
  }
}

async function persistToDesktopBridge(config: DesktopAudioConfig): Promise<void> {
  const bridge = getDesktopBridge();
  if (!bridge) return;
  try {
    await bridge.updatePreferences({ audio: config });
  } catch {
    // Ignore bridge communication failures
  }
}

function stripPrefixLabel(rawLabel: string, prefixPattern: RegExp): string | null {
  const trimmed = rawLabel.trim();
  if (!trimmed) return null;
  const stripped = trimmed.replace(prefixPattern, '').trim();
  return stripped || trimmed;
}

function formatPermissionError(err: unknown): string {
  const name = (err as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone permission was denied. Allow access to unlock device names.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone hardware was found on this system.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Microphone is currently in use by another application.';
  }
  return err instanceof Error ? err.message : 'Unable to enumerate audio devices.';
}

let desktopAutoPermissionAttempted = false;
let refreshInFlight: Promise<void> | null = null;

interface AudioDevicesState {
  inputDeviceId: string;
  outputDeviceIds: string[];
  inputDevices: AudioDeviceOption[];
  outputDevices: AudioDeviceOption[];
  defaultInputLabel: string | null;
  defaultOutputLabel: string | null;
  communicationsInputLabel: string | null;
  communicationsOutputLabel: string | null;
  hasCommunicationsInput: boolean;
  hasCommunicationsOutput: boolean;
  devicesLoaded: boolean;
  labelsUnlocked: boolean;
  sinkSelectionSupported: boolean;
  hydratedDesktop: boolean;
  refreshing: boolean;
  deviceError: string | null;

  hydrateFromDesktop: () => Promise<void>;
  refreshDevices: (opts?: { requestPermission?: boolean }) => Promise<void>;
  setInputDevice: (deviceId: string) => Promise<void>;
  selectSystemDefaultOutput: () => Promise<void>;
  selectCommunicationsOutput: () => Promise<void>;
  toggleOutputDevice: (deviceId: string) => Promise<void>;
  setSingleOutputDevice: (deviceId: string) => Promise<void>;
  removeOutputDevice: (deviceId: string) => Promise<void>;
  resetDefaults: () => Promise<void>;
}

export const useAudioDevicesStore = create<AudioDevicesState>()((set, get) => {
  const commitOutputDevices = (nextIds: string[]) => {
    const sanitized = sanitizeOutputDeviceIds(nextIds);
    const config: DesktopAudioConfig = {
      inputDeviceId: get().inputDeviceId,
      outputDeviceIds: sanitized,
    };
    persistAudioPreferences(config);
    set({ outputDeviceIds: sanitized });
    notifyOutputListeners(sanitized);
    void persistToDesktopBridge(config);
  };

  return {
    inputDeviceId: loadStoredInputDeviceId(),
    outputDeviceIds: loadStoredOutputDeviceIds(),
    inputDevices: [],
    outputDevices: [],
    defaultInputLabel: null,
    defaultOutputLabel: null,
    communicationsInputLabel: null,
    communicationsOutputLabel: null,
    hasCommunicationsInput: false,
    hasCommunicationsOutput: false,
    devicesLoaded: false,
    labelsUnlocked: false,
    sinkSelectionSupported: detectSinkSelectionSupported(),
    hydratedDesktop: false,
    refreshing: false,
    deviceError: null,

    hydrateFromDesktop: async () => {
      const bridge = getDesktopBridge();
      if (!bridge) {
        await get().refreshDevices();
        return;
      }

      try {
        const prefs = await bridge.getPreferences();
        const prevInput = get().inputDeviceId;
        if (prefs.audio) {
          const nextInput = sanitizeInputDeviceId(prefs.audio.inputDeviceId);
          const nextOutputs = sanitizeOutputDeviceIds(prefs.audio.outputDeviceIds);
          const config: DesktopAudioConfig = {
            inputDeviceId: nextInput,
            outputDeviceIds: nextOutputs,
          };
          persistAudioPreferences(config);
          set({
            inputDeviceId: nextInput,
            outputDeviceIds: nextOutputs,
            hydratedDesktop: true,
          });
          if (nextInput !== prevInput) {
            notifyInputListeners(nextInput);
          }
          notifyOutputListeners(nextOutputs);
        } else {
          set({ hydratedDesktop: true });
        }
      } catch {
        // Ignore bridge failure and fall back to localStorage values
      }

      await get().refreshDevices();
    },

    refreshDevices: async (opts) => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
        set({
          devicesLoaded: true,
          refreshing: false,
          sinkSelectionSupported: detectSinkSelectionSupported(),
        });
        return;
      }

      if (refreshInFlight && !opts?.requestPermission) {
        return refreshInFlight;
      }

      const run = async () => {
        set({
          refreshing: true,
          sinkSelectionSupported: detectSinkSelectionSupported(),
          ...(opts?.requestPermission ? { deviceError: null } : {}),
        });

        try {
          let devices = await navigator.mediaDevices.enumerateDevices();
          let anyLabels = devices.some((d) => Boolean(d.label?.trim()));

          const shouldAttemptDesktopUnlock =
            Boolean(getDesktopBridge()) && !anyLabels && !desktopAutoPermissionAttempted;

          if (
            (opts?.requestPermission || shouldAttemptDesktopUnlock) &&
            navigator.mediaDevices.getUserMedia
          ) {
            if (shouldAttemptDesktopUnlock) {
              desktopAutoPermissionAttempted = true;
            }
            try {
              const tmp = await navigator.mediaDevices.getUserMedia({ audio: true });
              for (const track of tmp.getTracks()) {
                track.stop();
              }
              devices = await navigator.mediaDevices.enumerateDevices();
              anyLabels = devices.some((d) => Boolean(d.label?.trim()));
              set({ deviceError: null });
            } catch (err) {
              if (opts?.requestPermission) {
                set({ deviceError: formatPermissionError(err) });
              }
            }
          }

          let defaultInputLabel: string | null = null;
          let defaultOutputLabel: string | null = null;
          let communicationsInputLabel: string | null = null;
          let communicationsOutputLabel: string | null = null;
          let hasCommunicationsInput = false;
          let hasCommunicationsOutput = false;

          const inputDevices: AudioDeviceOption[] = [];
          const outputDevices: AudioDeviceOption[] = [];
          const seenInputIds = new Set<string>();
          const seenOutputIds = new Set<string>();

          for (const d of devices) {
            if (d.kind === 'audioinput') {
              if (d.deviceId === DEFAULT_AUDIO_DEVICE_ID) {
                defaultInputLabel = stripPrefixLabel(d.label, /^Default\s*[-–—:]\s*/i);
              } else if (d.deviceId === COMMUNICATIONS_AUDIO_DEVICE_ID) {
                hasCommunicationsInput = true;
                communicationsInputLabel = stripPrefixLabel(
                  d.label,
                  /^Communications\s*[-–—:]\s*/i,
                );
              } else if (d.deviceId && !seenInputIds.has(d.deviceId)) {
                seenInputIds.add(d.deviceId);
                inputDevices.push({
                  deviceId: d.deviceId,
                  label: d.label.trim() || `Microphone ${inputDevices.length + 1}`,
                  groupId: d.groupId,
                });
              }
            } else if (d.kind === 'audiooutput') {
              if (d.deviceId === DEFAULT_AUDIO_DEVICE_ID) {
                defaultOutputLabel = stripPrefixLabel(d.label, /^Default\s*[-–—:]\s*/i);
              } else if (d.deviceId === COMMUNICATIONS_AUDIO_DEVICE_ID) {
                hasCommunicationsOutput = true;
                communicationsOutputLabel = stripPrefixLabel(
                  d.label,
                  /^Communications\s*[-–—:]\s*/i,
                );
              } else if (d.deviceId && !seenOutputIds.has(d.deviceId)) {
                seenOutputIds.add(d.deviceId);
                outputDevices.push({
                  deviceId: d.deviceId,
                  label: d.label.trim() || `Speaker / Output ${outputDevices.length + 1}`,
                  groupId: d.groupId,
                });
              }
            }
          }

          set({
            inputDevices,
            outputDevices,
            defaultInputLabel,
            defaultOutputLabel,
            communicationsInputLabel,
            communicationsOutputLabel,
            hasCommunicationsInput,
            hasCommunicationsOutput,
            devicesLoaded: true,
            labelsUnlocked: anyLabels,
            refreshing: false,
          });

          notifyOutputListeners(get().outputDeviceIds);
        } catch (err) {
          set({
            devicesLoaded: true,
            refreshing: false,
            ...(opts?.requestPermission ? { deviceError: formatPermissionError(err) } : {}),
          });
        }
      };

      const promise = run().finally(() => {
        if (refreshInFlight === promise) {
          refreshInFlight = null;
        }
      });
      refreshInFlight = promise;
      return promise;
    },

    setInputDevice: async (deviceId) => {
      const nextInput = sanitizeInputDeviceId(deviceId);
      const config: DesktopAudioConfig = {
        inputDeviceId: nextInput,
        outputDeviceIds: get().outputDeviceIds,
      };
      persistAudioPreferences(config);
      set({ inputDeviceId: nextInput, deviceError: null });
      notifyInputListeners(nextInput);
      await persistToDesktopBridge(config);
    },

    selectSystemDefaultOutput: async () => {
      commitOutputDevices([DEFAULT_AUDIO_DEVICE_ID]);
    },

    selectCommunicationsOutput: async () => {
      commitOutputDevices([COMMUNICATIONS_AUDIO_DEVICE_ID]);
    },

    toggleOutputDevice: async (deviceId) => {
      const trimmed = deviceId.trim();
      if (!trimmed || trimmed === DEFAULT_AUDIO_DEVICE_ID) {
        commitOutputDevices([DEFAULT_AUDIO_DEVICE_ID]);
        return;
      }
      if (trimmed === COMMUNICATIONS_AUDIO_DEVICE_ID) {
        commitOutputDevices([COMMUNICATIONS_AUDIO_DEVICE_ID]);
        return;
      }

      const currentConcrete = get().outputDeviceIds.filter(
        (id) => id !== DEFAULT_AUDIO_DEVICE_ID && id !== COMMUNICATIONS_AUDIO_DEVICE_ID,
      );

      const exists = currentConcrete.includes(trimmed);
      const next = exists
        ? currentConcrete.filter((id) => id !== trimmed)
        : [...currentConcrete, trimmed].slice(0, MAX_OUTPUT_DEVICES);

      commitOutputDevices(next.length > 0 ? next : [DEFAULT_AUDIO_DEVICE_ID]);
    },

    setSingleOutputDevice: async (deviceId) => {
      const trimmed = deviceId.trim() || DEFAULT_AUDIO_DEVICE_ID;
      commitOutputDevices([trimmed]);
    },

    removeOutputDevice: async (deviceId) => {
      const remaining = get().outputDeviceIds.filter((id) => id !== deviceId);
      commitOutputDevices(remaining.length > 0 ? remaining : [DEFAULT_AUDIO_DEVICE_ID]);
    },

    resetDefaults: async () => {
      const config: DesktopAudioConfig = {
        inputDeviceId: DEFAULT_AUDIO_DEVICE_ID,
        outputDeviceIds: [DEFAULT_AUDIO_DEVICE_ID],
      };
      persistAudioPreferences(config);
      set({
        inputDeviceId: config.inputDeviceId,
        outputDeviceIds: config.outputDeviceIds,
        deviceError: null,
      });
      notifyInputListeners(config.inputDeviceId);
      notifyOutputListeners(config.outputDeviceIds);
      await persistToDesktopBridge(config);
    },
  };
});

export function getEffectiveOutputSinkIds(): string[] {
  const { outputDeviceIds, outputDevices, devicesLoaded, hasCommunicationsOutput } =
    useAudioDevicesStore.getState();

  const availableIds = new Set(outputDevices.map((d) => d.deviceId));
  const shouldFilterAvailable = devicesLoaded && outputDevices.length > 0;

  const resolved: string[] = [];
  const seen = new Set<string>();

  for (const id of outputDeviceIds) {
    if (!id || id === DEFAULT_AUDIO_DEVICE_ID) {
      if (!seen.has('')) {
        seen.add('');
        resolved.push('');
      }
      continue;
    }

    if (id === COMMUNICATIONS_AUDIO_DEVICE_ID) {
      if (!devicesLoaded || hasCommunicationsOutput) {
        if (!seen.has(id)) {
          seen.add(id);
          resolved.push(id);
        }
      }
      continue;
    }

    if (shouldFilterAvailable && !availableIds.has(id)) {
      continue;
    }

    if (!seen.has(id)) {
      seen.add(id);
      resolved.push(id);
    }
  }

  return resolved.length > 0 ? resolved : [''];
}

if (typeof navigator !== 'undefined' && navigator.mediaDevices?.addEventListener) {
  navigator.mediaDevices.addEventListener('devicechange', () => {
    void useAudioDevicesStore.getState().refreshDevices();
  });
}
