import { z } from 'zod';

export const RECEIVE_QUALITY_TIERS = ['paused', 'low', 'medium', 'high'] as const;
export type ReceiveQualityTier = (typeof RECEIVE_QUALITY_TIERS)[number];

export const RECEIVE_QUALITY_MODES = ['auto', 'data-saver', 'full'] as const;
export type ReceiveQualityMode = (typeof RECEIVE_QUALITY_MODES)[number];

export type FeedVisibilityRole = 'spotlight' | 'grid' | 'pip' | 'strip' | 'hidden';

export const receiveQualityTierSchema = z.enum(RECEIVE_QUALITY_TIERS);
export const receiveQualityModeSchema = z.enum(RECEIVE_QUALITY_MODES);

export const watchPrefsPayloadSchema = z.object({
  camera: z.boolean(),
  screen: z.boolean(),
  cameraQuality: receiveQualityTierSchema.optional(),
  screenQuality: receiveQualityTierSchema.optional(),
});

export type WatchPrefsPayload = z.infer<typeof watchPrefsPayloadSchema>;

export interface NormalizedPeerWatchPrefs {
  camera: boolean;
  screen: boolean;
  cameraQuality: ReceiveQualityTier;
  screenQuality: ReceiveQualityTier;
}

const TIER_RANK: Record<ReceiveQualityTier, number> = {
  paused: 0,
  low: 1,
  medium: 2,
  high: 3,
};

export const QUALITY_DOWNGRADE_DEBOUNCE_MS = 300;
export const QUALITY_HIDE_PAUSE_DEBOUNCE_MS = 1500;

export function tierRank(tier: ReceiveQualityTier): number {
  return TIER_RANK[tier];
}

export function isReceiveQualityTier(value: unknown): value is ReceiveQualityTier {
  return typeof value === 'string' && value in TIER_RANK;
}

export function isReceiveQualityMode(value: unknown): value is ReceiveQualityMode {
  return value === 'auto' || value === 'data-saver' || value === 'full';
}

/**
 * Parses an incoming `watch-prefs` signaling payload with full backward compatibility
 * for older clients that only send `{ camera, screen }`.
 */
export function parseWatchPrefsPayload(
  payload: Record<string, unknown> | null | undefined,
): NormalizedPeerWatchPrefs {
  const camera = Boolean(payload?.camera);
  const screen = Boolean(payload?.screen);
  const rawCameraQuality = payload?.cameraQuality;
  const rawScreenQuality = payload?.screenQuality;

  return {
    camera,
    screen,
    cameraQuality: isReceiveQualityTier(rawCameraQuality) ? rawCameraQuality : 'high',
    screenQuality: isReceiveQualityTier(rawScreenQuality) ? rawScreenQuality : 'high',
  };
}

/**
 * Resolves the requested receive quality tier for a single watched video feed
 * based on its current visual role in the stage, viewer mode, and browser Save-Data hint.
 */
export function resolveReceiveQualityTier(input: {
  role: FeedVisibilityRole;
  gridCount?: number;
  mode: ReceiveQualityMode;
  saveData?: boolean;
}): ReceiveQualityTier {
  const { role, mode, saveData = false } = input;
  const gridCount = Math.max(1, Math.round(input.gridCount ?? 1));

  // Hidden / off-screen feeds always pause video encoding (keeping screen audio alive)
  if (role === 'hidden') {
    return 'paused';
  }

  if (mode === 'full') {
    return 'high';
  }

  const effectiveDataSaver = mode === 'data-saver' || (mode === 'auto' && Boolean(saveData));
  if (effectiveDataSaver) {
    if (role === 'spotlight' || (role === 'grid' && gridCount <= 1)) {
      return 'medium';
    }
    return 'low';
  }

  // Auto mode (normal bandwidth)
  if (role === 'spotlight') {
    return 'high';
  }
  if (role === 'grid') {
    if (gridCount <= 2) return 'high';
    if (gridCount <= 4) return 'medium';
    return 'low';
  }
  // 'pip' or 'strip' (compact thumbnail strip under Spotlight or Whiteboard)
  return 'low';
}

/**
 * Asymmetric transition debounce:
 * - Upgrades happen immediately (0ms) so spotlight/return snaps sharp right away.
 * - Pausing hidden video waits 1.5s so brief tab/channel glances don't stall playback.
 * - Layout downgrades wait 300ms to smooth rapid clicks/resizes.
 */
export function getQualityTransitionDelayMs(
  prev: ReceiveQualityTier | undefined,
  next: ReceiveQualityTier,
): number {
  if (!prev || prev === next) return 0;
  if (tierRank(next) > tierRank(prev)) return 0;
  if (next === 'paused') return QUALITY_HIDE_PAUSE_DEBOUNCE_MS;
  return QUALITY_DOWNGRADE_DEBOUNCE_MS;
}

export interface AdaptiveEncodingResult {
  active: boolean;
  scaleResolutionDownBy: number;
  maxBitrate: number;
  maxFramerate: number;
  degradationPreference: 'maintain-framerate' | 'maintain-resolution' | 'balanced';
}

const CAMERA_MIN_HEIGHT_PX = 180;
const SCREEN_MIN_HEIGHT_PX = 360;

/**
 * Computes per-peer `RTCRtpEncodingParameters` values from the streamer's effective
 * base quality (already clamped to streamer preferences and guild ceilings) and the
 * viewer's requested tier. Never exceeds base bitrate, resolution, or FPS.
 */
export function computeAdaptiveSenderEncoding(input: {
  role: 'camera' | 'screenVideo';
  tier: ReceiveQualityTier;
  baseBitrate: number;
  baseFps: number;
  baseHeight: number | null;
  contentHint?: 'detail' | 'motion';
}): AdaptiveEncodingResult {
  const { role, tier, baseBitrate, baseFps, baseHeight, contentHint } = input;

  const degradationPreference: AdaptiveEncodingResult['degradationPreference'] =
    role === 'camera'
      ? 'maintain-framerate'
      : contentHint === 'detail'
        ? 'maintain-resolution'
        : 'balanced';

  if (tier === 'paused') {
    return {
      active: false,
      scaleResolutionDownBy: 1,
      maxBitrate: baseBitrate,
      maxFramerate: baseFps,
      degradationPreference,
    };
  }

  if (tier === 'high') {
    return {
      active: true,
      scaleResolutionDownBy: 1,
      maxBitrate: baseBitrate,
      maxFramerate: baseFps,
      degradationPreference,
    };
  }

  const effectiveHeight = baseHeight && baseHeight > 0 ? baseHeight : 1080;

  if (role === 'camera') {
    const maxSafeScale = Math.max(1, effectiveHeight / CAMERA_MIN_HEIGHT_PX);
    if (tier === 'medium') {
      const scale = Math.min(2, maxSafeScale);
      return {
        active: true,
        scaleResolutionDownBy: Math.round(scale * 100) / 100,
        maxBitrate: Math.min(baseBitrate, Math.max(250_000, Math.round(baseBitrate * 0.4))),
        maxFramerate: Math.min(baseFps, 30),
        degradationPreference,
      };
    }
    // tier === 'low'
    const scale = Math.min(4, maxSafeScale);
    return {
      active: true,
      scaleResolutionDownBy: Math.round(scale * 100) / 100,
      maxBitrate: Math.min(baseBitrate, Math.max(120_000, Math.round(baseBitrate * 0.18))),
      maxFramerate: Math.min(baseFps, 15),
      degradationPreference,
    };
  }

  // role === 'screenVideo': cap downscaling at 2x so UI text/code stays legible
  const maxSafeScreenScale = Math.max(1, effectiveHeight / SCREEN_MIN_HEIGHT_PX);
  if (tier === 'medium') {
    const scale = Math.min(1.5, maxSafeScreenScale);
    return {
      active: true,
      scaleResolutionDownBy: Math.round(scale * 100) / 100,
      maxBitrate: Math.min(baseBitrate, Math.max(600_000, Math.round(baseBitrate * 0.45))),
      maxFramerate: Math.min(baseFps, 30),
      degradationPreference,
    };
  }

  // tier === 'low' for screenVideo
  const scale = Math.min(2, maxSafeScreenScale);
  return {
    active: true,
    scaleResolutionDownBy: Math.round(scale * 100) / 100,
    maxBitrate: Math.min(baseBitrate, Math.max(350_000, Math.round(baseBitrate * 0.25))),
    maxFramerate: Math.min(baseFps, 15),
    degradationPreference,
  };
}
