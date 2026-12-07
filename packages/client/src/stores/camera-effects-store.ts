'use client';

import { create } from 'zustand';
import {
  CAMERA_FPS_OPTIONS,
  CAMERA_RESOLUTIONS,
  SCREEN_SHARE_FPS_OPTIONS,
  SCREEN_SHARE_RESOLUTIONS,
  type CameraFps,
  type CameraResolution,
  type ScreenShareFps,
  type ScreenShareResolution,
} from '@guildly/shared';
import {
  getProceduralBackgroundCanvas,
  isPresetBackgroundId,
  PRESET_BACKGROUNDS,
} from '@/lib/camera-effects/procedural-backgrounds';

export const BLUR_LIGHT_RADIUS = 8;
export const BLUR_STRONG_RADIUS = 18;
export const BLUR_MIN_RADIUS = 4;
export const BLUR_MAX_RADIUS = 30;
export const MAX_CUSTOM_BACKGROUNDS = 12;
export const MAX_CUSTOM_BACKGROUND_MB = 25;
export const DEFAULT_CAMERA_DEVICE_ID = 'default';

export interface CameraDeviceOption {
  deviceId: string;
  label: string;
  groupId: string;
}

export type CameraEffect =
  | { kind: 'none' }
  | { kind: 'blur'; blurRadius: number }
  | { kind: 'image'; id: string };

export interface CustomBackgroundItem {
  id: string;
  name: string;
  dataUrl: string;
  createdAt: number;
}

export type CameraProcessingStatus = 'idle' | 'loading' | 'active' | 'error';

const STORAGE_KEY_EFFECT = 'guildly:camera:effect';
const STORAGE_KEY_BLUR_RADIUS = 'guildly:camera:blur-radius';
const STORAGE_KEY_MIRROR = 'guildly:camera:mirror-preview';
const STORAGE_KEY_CAM_DEVICE = 'guildly:camera:device-id';
const STORAGE_KEY_CAM_RES = 'guildly:camera:resolution';
const STORAGE_KEY_CAM_FPS = 'guildly:camera:fps';
const STORAGE_KEY_CAM_STEPDOWN = 'guildly:camera:adaptive-stepdown';
const STORAGE_KEY_SCREEN_RES = 'guildly:screen:resolution';
const STORAGE_KEY_SCREEN_FPS = 'guildly:screen:fps';

const IDB_NAME = 'guildly-camera';
const IDB_VERSION = 1;
const IDB_STORE = 'custom_backgrounds';

export function clampBlurRadius(radius: number): number {
  if (!Number.isFinite(radius)) return BLUR_LIGHT_RADIUS;
  return Math.max(BLUR_MIN_RADIUS, Math.min(BLUR_MAX_RADIUS, Math.round(radius)));
}

function openCameraIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open camera DB'));
  });
}

async function loadCustomBackgroundsFromIdb(): Promise<CustomBackgroundItem[]> {
  try {
    const db = await openCameraIdb();
    return await new Promise<CustomBackgroundItem[]>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = (req.result as CustomBackgroundItem[] | undefined) ?? [];
        items.sort((a, b) => b.createdAt - a.createdAt);
        resolve(items);
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return [];
  }
}

async function saveCustomBackgroundToIdb(item: CustomBackgroundItem): Promise<void> {
  const db = await openCameraIdb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(item);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

async function deleteCustomBackgroundFromIdb(id: string): Promise<void> {
  const db = await openCameraIdb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(id);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/**
 * Downscales and center-crops an uploaded image to 1920x1080 JPEG (0.88 quality)
 * so custom backgrounds render crisply at 1080p while remaining lightweight in IndexedDB.
 */
async function downscaleImageFileToDataUrl(
  file: File,
  targetW = 1920,
  targetH = 1080,
): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose a valid image file (PNG, JPG, WebP).');
  }
  if (file.size > MAX_CUSTOM_BACKGROUND_MB * 1024 * 1024) {
    throw new Error(`Image file must be under ${MAX_CUSTOM_BACKGROUND_MB} MB.`);
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image file.'));
      el.src = objectUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable.');

    const srcRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
    const dstRatio = targetW / targetH;
    let sx = 0;
    let sy = 0;
    let sw = img.naturalWidth;
    let sh = img.naturalHeight;

    if (srcRatio > dstRatio) {
      sw = Math.round(img.naturalHeight * dstRatio);
      sx = Math.round((img.naturalWidth - sw) / 2);
    } else if (srcRatio < dstRatio) {
      sh = Math.round(img.naturalWidth / dstRatio);
      sy = Math.round((img.naturalHeight - sh) / 2);
    }

    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, targetW, targetH);
    return canvas.toDataURL('image/jpeg', 0.88);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

const loadedCustomImageCache = new Map<string, HTMLImageElement>();

export async function resolveBackgroundSource(
  id: string,
  customBackgrounds: CustomBackgroundItem[],
): Promise<HTMLCanvasElement | HTMLImageElement | null> {
  if (typeof window === 'undefined') return null;

  if (isPresetBackgroundId(id)) {
    return getProceduralBackgroundCanvas(id, 1920, 1080);
  }

  const custom = customBackgrounds.find((item) => item.id === id);
  if (!custom) return null;

  const cached = loadedCustomImageCache.get(custom.dataUrl);
  if (cached && cached.complete && cached.naturalWidth > 0) {
    return cached;
  }

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Failed to load custom background'));
    el.src = custom.dataUrl;
  });
  loadedCustomImageCache.set(custom.dataUrl, img);
  return img;
}

export function getEffectLabel(
  effect: CameraEffect,
  customBackgrounds: CustomBackgroundItem[],
): string {
  if (effect.kind === 'none') return 'Off';
  if (effect.kind === 'blur') return `Blur (${effect.blurRadius}px)`;
  const preset = PRESET_BACKGROUNDS.find((p) => p.id === effect.id);
  if (preset) return preset.name;
  const custom = customBackgrounds.find((c) => c.id === effect.id);
  return custom?.name ?? 'Virtual Background';
}

type EffectChangeListener = (effect: CameraEffect) => void;
const effectListeners = new Set<EffectChangeListener>();

export function subscribeToCameraEffectChanges(listener: EffectChangeListener): () => void {
  effectListeners.add(listener);
  return () => {
    effectListeners.delete(listener);
  };
}

function notifyEffectListeners(effect: CameraEffect) {
  for (const listener of effectListeners) {
    try {
      listener(effect);
    } catch {
      // ignore listener errors
    }
  }
}

type QualityChangeListener = () => void;
type CameraDeviceChangeListener = (deviceId: string) => void;
const cameraQualityListeners = new Set<QualityChangeListener>();
const screenQualityListeners = new Set<QualityChangeListener>();
const cameraDeviceListeners = new Set<CameraDeviceChangeListener>();

export function subscribeToCameraQualityChanges(listener: QualityChangeListener): () => void {
  cameraQualityListeners.add(listener);
  return () => {
    cameraQualityListeners.delete(listener);
  };
}

export function subscribeToScreenQualityChanges(listener: QualityChangeListener): () => void {
  screenQualityListeners.add(listener);
  return () => {
    screenQualityListeners.delete(listener);
  };
}

export function subscribeToCameraDeviceChanges(listener: CameraDeviceChangeListener): () => void {
  cameraDeviceListeners.add(listener);
  return () => {
    cameraDeviceListeners.delete(listener);
  };
}

function notifyCameraQualityListeners() {
  for (const listener of cameraQualityListeners) {
    try {
      listener();
    } catch {
      // ignore
    }
  }
}

function notifyScreenQualityListeners() {
  for (const listener of screenQualityListeners) {
    try {
      listener();
    } catch {
      // ignore
    }
  }
}

function notifyCameraDeviceListeners(deviceId: string) {
  for (const listener of cameraDeviceListeners) {
    try {
      listener(deviceId);
    } catch {
      // ignore
    }
  }
}

function sanitizeCameraDeviceId(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_CAMERA_DEVICE_ID;
  const trimmed = raw.trim();
  return trimmed || DEFAULT_CAMERA_DEVICE_ID;
}

function loadStoredCameraDeviceId(): string {
  if (typeof window === 'undefined') return DEFAULT_CAMERA_DEVICE_ID;
  try {
    return sanitizeCameraDeviceId(localStorage.getItem(STORAGE_KEY_CAM_DEVICE));
  } catch {
    return DEFAULT_CAMERA_DEVICE_ID;
  }
}

function formatCameraPermissionError(err: unknown): string {
  const name = (err as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Camera permission was denied. Allow access to unlock camera names.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera hardware was found on this system.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Camera is currently in use by another application.';
  }
  return err instanceof Error ? err.message : 'Unable to enumerate camera devices.';
}

let cameraRefreshInFlight: Promise<void> | null = null;

function persistStorage(key: string, value: string) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

function persistEffect(effect: CameraEffect) {
  persistStorage(STORAGE_KEY_EFFECT, JSON.stringify(effect));
}

interface CameraEffectsState {
  effect: CameraEffect;
  blurRadius: number;
  mirrorPreview: boolean;
  cameraDeviceId: string;
  cameraDevices: CameraDeviceOption[];
  cameraDevicesLoaded: boolean;
  cameraLabelsUnlocked: boolean;
  refreshingCameraDevices: boolean;
  cameraDeviceError: string | null;
  cameraResolution: CameraResolution;
  cameraFps: CameraFps;
  adaptiveCameraStepDown: boolean;
  screenResolution: ScreenShareResolution;
  screenFps: ScreenShareFps;
  customBackgrounds: CustomBackgroundItem[];
  hydrated: boolean;
  studioOpen: boolean;
  processingState: CameraProcessingStatus;
  processingError: string | null;

  hydrate: () => Promise<void>;
  refreshCameraDevices: (opts?: { requestPermission?: boolean }) => Promise<void>;
  setCameraDeviceId: (deviceId: string) => void;
  setEffect: (effect: CameraEffect) => void;
  setBlurPreset: (preset: 'light' | 'strong') => void;
  setBlurRadius: (radius: number) => void;
  setMirrorPreview: (mirror: boolean) => void;
  setCameraResolution: (resolution: CameraResolution) => void;
  setCameraFps: (fps: CameraFps) => void;
  setAdaptiveCameraStepDown: (enabled: boolean) => void;
  setScreenResolution: (resolution: ScreenShareResolution) => void;
  setScreenFps: (fps: ScreenShareFps) => void;
  setStudioOpen: (open: boolean) => void;
  addCustomBackground: (file: File) => Promise<void>;
  removeCustomBackground: (id: string) => Promise<void>;
  setProcessingStatus: (status: CameraProcessingStatus, error?: string | null) => void;
}

export const useCameraEffectsStore = create<CameraEffectsState>()((set, get) => ({
  effect: { kind: 'none' },
  blurRadius: BLUR_LIGHT_RADIUS,
  mirrorPreview: true,
  cameraDeviceId: loadStoredCameraDeviceId(),
  cameraDevices: [],
  cameraDevicesLoaded: false,
  cameraLabelsUnlocked: false,
  refreshingCameraDevices: false,
  cameraDeviceError: null,
  cameraResolution: '720p',
  cameraFps: 30,
  adaptiveCameraStepDown: true,
  screenResolution: '1080p',
  screenFps: 30,
  customBackgrounds: [],
  hydrated: false,
  studioOpen: false,
  processingState: 'idle',
  processingError: null,

  hydrate: async () => {
    if (get().hydrated || typeof window === 'undefined') return;

    let nextBlurRadius = BLUR_LIGHT_RADIUS;
    let nextMirror = true;
    let nextCamDeviceId = loadStoredCameraDeviceId();
    let nextEffect: CameraEffect = { kind: 'none' };
    let nextCamRes: CameraResolution = '720p';
    let nextCamFps: CameraFps = 30;
    let nextAdaptiveStepDown = true;
    let nextScreenRes: ScreenShareResolution = '1080p';
    let nextScreenFps: ScreenShareFps = 30;

    try {
      const savedRadius = localStorage.getItem(STORAGE_KEY_BLUR_RADIUS);
      if (savedRadius !== null) {
        nextBlurRadius = clampBlurRadius(Number(savedRadius));
      }

      const savedMirror = localStorage.getItem(STORAGE_KEY_MIRROR);
      if (savedMirror !== null) {
        nextMirror = savedMirror !== 'false';
      }

      const savedCamDevice = localStorage.getItem(STORAGE_KEY_CAM_DEVICE);
      if (savedCamDevice !== null) {
        nextCamDeviceId = sanitizeCameraDeviceId(savedCamDevice);
      }

      const savedCamRes = localStorage.getItem(STORAGE_KEY_CAM_RES) as CameraResolution | null;
      if (savedCamRes && CAMERA_RESOLUTIONS.includes(savedCamRes)) {
        nextCamRes = savedCamRes;
      }

      const savedCamFpsRaw = localStorage.getItem(STORAGE_KEY_CAM_FPS);
      if (savedCamFpsRaw !== null) {
        const parsedFps = Number(savedCamFpsRaw) as CameraFps;
        if ((CAMERA_FPS_OPTIONS as readonly number[]).includes(parsedFps)) {
          nextCamFps = parsedFps;
        }
      }

      const savedStepDown = localStorage.getItem(STORAGE_KEY_CAM_STEPDOWN);
      if (savedStepDown !== null) {
        nextAdaptiveStepDown = savedStepDown !== 'false';
      }

      const savedScreenRes = localStorage.getItem(STORAGE_KEY_SCREEN_RES) as ScreenShareResolution | null;
      if (savedScreenRes && SCREEN_SHARE_RESOLUTIONS.includes(savedScreenRes)) {
        nextScreenRes = savedScreenRes;
      }

      const savedScreenFpsRaw = localStorage.getItem(STORAGE_KEY_SCREEN_FPS);
      if (savedScreenFpsRaw !== null) {
        const parsedFps = Number(savedScreenFpsRaw) as ScreenShareFps;
        if ((SCREEN_SHARE_FPS_OPTIONS as readonly number[]).includes(parsedFps)) {
          nextScreenFps = parsedFps;
        }
      }

      const savedEffectRaw = localStorage.getItem(STORAGE_KEY_EFFECT);
      if (savedEffectRaw) {
        const parsed = JSON.parse(savedEffectRaw) as Partial<CameraEffect> | null;
        if (parsed?.kind === 'blur') {
          const r = clampBlurRadius(parsed.blurRadius ?? nextBlurRadius);
          nextBlurRadius = r;
          nextEffect = { kind: 'blur', blurRadius: r };
        } else if (parsed?.kind === 'image' && typeof parsed.id === 'string') {
          nextEffect = { kind: 'image', id: parsed.id };
        }
      }
    } catch {
      // ignore malformed localStorage values
    }

    const customBackgrounds = await loadCustomBackgroundsFromIdb();

    if (nextEffect.kind === 'image') {
      const targetId = nextEffect.id;
      if (!isPresetBackgroundId(targetId) && !customBackgrounds.some((c) => c.id === targetId)) {
        nextEffect = { kind: 'none' };
        persistEffect(nextEffect);
      }
    }

    set({
      effect: nextEffect,
      blurRadius: nextBlurRadius,
      mirrorPreview: nextMirror,
      cameraDeviceId: nextCamDeviceId,
      cameraResolution: nextCamRes,
      cameraFps: nextCamFps,
      adaptiveCameraStepDown: nextAdaptiveStepDown,
      screenResolution: nextScreenRes,
      screenFps: nextScreenFps,
      customBackgrounds,
      hydrated: true,
    });

    void get().refreshCameraDevices();
  },

  refreshCameraDevices: async (opts) => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      set({
        cameraDevicesLoaded: true,
        refreshingCameraDevices: false,
      });
      return;
    }

    if (cameraRefreshInFlight && !opts?.requestPermission) {
      return cameraRefreshInFlight;
    }

    const run = async () => {
      set({
        refreshingCameraDevices: true,
        ...(opts?.requestPermission ? { cameraDeviceError: null } : {}),
      });

      try {
        let devices = await navigator.mediaDevices.enumerateDevices();
        let videoInputs = devices.filter((d) => d.kind === 'videoinput');
        let anyLabels = videoInputs.some((d) => Boolean(d.label?.trim()));

        if (opts?.requestPermission && !anyLabels && navigator.mediaDevices.getUserMedia) {
          try {
            const tmp = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
            for (const track of tmp.getTracks()) {
              track.stop();
            }
            devices = await navigator.mediaDevices.enumerateDevices();
            videoInputs = devices.filter((d) => d.kind === 'videoinput');
            anyLabels = videoInputs.some((d) => Boolean(d.label?.trim()));
            set({ cameraDeviceError: null });
          } catch (err) {
            set({ cameraDeviceError: formatCameraPermissionError(err) });
          }
        }

        const cameraDevices: CameraDeviceOption[] = [];
        const seenIds = new Set<string>();

        for (const d of videoInputs) {
          if (!d.deviceId || seenIds.has(d.deviceId)) continue;
          seenIds.add(d.deviceId);
          cameraDevices.push({
            deviceId: d.deviceId,
            label: d.label.trim() || `Camera ${cameraDevices.length + 1}`,
            groupId: d.groupId,
          });
        }

        set({
          cameraDevices,
          cameraDevicesLoaded: true,
          cameraLabelsUnlocked: anyLabels,
          refreshingCameraDevices: false,
        });
      } catch (err) {
        set({
          cameraDevicesLoaded: true,
          refreshingCameraDevices: false,
          ...(opts?.requestPermission
            ? { cameraDeviceError: formatCameraPermissionError(err) }
            : {}),
        });
      }
    };

    const promise = run().finally(() => {
      if (cameraRefreshInFlight === promise) {
        cameraRefreshInFlight = null;
      }
    });
    cameraRefreshInFlight = promise;
    return promise;
  },

  setCameraDeviceId: (deviceId) => {
    const nextId = sanitizeCameraDeviceId(deviceId);
    persistStorage(STORAGE_KEY_CAM_DEVICE, nextId);
    set({ cameraDeviceId: nextId, cameraDeviceError: null });
    notifyCameraDeviceListeners(nextId);
  },

  setEffect: (effect) => {
    const normalized: CameraEffect =
      effect.kind === 'blur'
        ? { kind: 'blur', blurRadius: clampBlurRadius(effect.blurRadius) }
        : effect;

    if (normalized.kind === 'blur') {
      try {
        localStorage.setItem(STORAGE_KEY_BLUR_RADIUS, String(normalized.blurRadius));
      } catch {
        // ignore
      }
    }

    persistEffect(normalized);
    set({
      effect: normalized,
      blurRadius: normalized.kind === 'blur' ? normalized.blurRadius : get().blurRadius,
      processingError: null,
    });
    notifyEffectListeners(normalized);
  },

  setBlurPreset: (preset) => {
    const radius = preset === 'strong' ? BLUR_STRONG_RADIUS : BLUR_LIGHT_RADIUS;
    get().setEffect({ kind: 'blur', blurRadius: radius });
  },

  setBlurRadius: (radius) => {
    const clamped = clampBlurRadius(radius);
    get().setEffect({ kind: 'blur', blurRadius: clamped });
  },

  setMirrorPreview: (mirror) => {
    persistStorage(STORAGE_KEY_MIRROR, String(mirror));
    set({ mirrorPreview: mirror });
  },

  setCameraResolution: (cameraResolution) => {
    persistStorage(STORAGE_KEY_CAM_RES, cameraResolution);
    set({ cameraResolution });
    notifyCameraQualityListeners();
  },

  setCameraFps: (cameraFps) => {
    persistStorage(STORAGE_KEY_CAM_FPS, String(cameraFps));
    set({ cameraFps });
    notifyCameraQualityListeners();
  },

  setAdaptiveCameraStepDown: (adaptiveCameraStepDown) => {
    persistStorage(STORAGE_KEY_CAM_STEPDOWN, String(adaptiveCameraStepDown));
    set({ adaptiveCameraStepDown });
    notifyCameraQualityListeners();
  },

  setScreenResolution: (screenResolution) => {
    persistStorage(STORAGE_KEY_SCREEN_RES, screenResolution);
    set({ screenResolution });
    notifyScreenQualityListeners();
  },

  setScreenFps: (screenFps) => {
    persistStorage(STORAGE_KEY_SCREEN_FPS, String(screenFps));
    set({ screenFps });
    notifyScreenQualityListeners();
  },

  setStudioOpen: (open) => {
    set({ studioOpen: open });
  },

  addCustomBackground: async (file) => {
    const dataUrl = await downscaleImageFileToDataUrl(file);
    const id = `custom:${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const cleanName = file.name.replace(/\.[^.]+$/, '').slice(0, 28) || 'Custom Background';
    const item: CustomBackgroundItem = {
      id,
      name: cleanName,
      dataUrl,
      createdAt: Date.now(),
    };

    const current = get().customBackgrounds;
    const pruned = current.slice(0, MAX_CUSTOM_BACKGROUNDS - 1);
    const dropped = current.slice(MAX_CUSTOM_BACKGROUNDS - 1);

    await saveCustomBackgroundToIdb(item);
    for (const old of dropped) {
      await deleteCustomBackgroundFromIdb(old.id).catch(() => undefined);
    }

    set({ customBackgrounds: [item, ...pruned] });
    get().setEffect({ kind: 'image', id: item.id });
  },

  removeCustomBackground: async (id) => {
    await deleteCustomBackgroundFromIdb(id).catch(() => undefined);
    const nextList = get().customBackgrounds.filter((c) => c.id !== id);
    const currentEffect = get().effect;
    set({ customBackgrounds: nextList });
    if (currentEffect.kind === 'image' && currentEffect.id === id) {
      get().setEffect({ kind: 'none' });
    }
  },

  setProcessingStatus: (processingState, processingError = null) => {
    set({ processingState, processingError });
  },
}));

if (typeof navigator !== 'undefined' && navigator.mediaDevices?.addEventListener) {
  navigator.mediaDevices.addEventListener('devicechange', () => {
    void useCameraEffectsStore.getState().refreshCameraDevices();
  });
}
