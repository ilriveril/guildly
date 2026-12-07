import { describe, expect, it } from 'vitest';
import {
  QUALITY_DOWNGRADE_DEBOUNCE_MS,
  QUALITY_HIDE_PAUSE_DEBOUNCE_MS,
  computeAdaptiveSenderEncoding,
  getQualityTransitionDelayMs,
  parseWatchPrefsPayload,
  resolveReceiveQualityTier,
} from '@guildly/shared';

describe('Per-viewer adaptive quality hints', () => {
  describe('parseWatchPrefsPayload', () => {
    it('stays backward-compatible with legacy payloads omitting quality tiers', () => {
      expect(parseWatchPrefsPayload({ camera: true, screen: false })).toEqual({
        camera: true,
        screen: false,
        cameraQuality: 'high',
        screenQuality: 'high',
      });
    });

    it('parses valid quality tiers and safely falls back on unknown values', () => {
      expect(
        parseWatchPrefsPayload({
          camera: true,
          screen: true,
          cameraQuality: 'low',
          screenQuality: 'paused',
        }),
      ).toEqual({
        camera: true,
        screen: true,
        cameraQuality: 'low',
        screenQuality: 'paused',
      });

      expect(
        parseWatchPrefsPayload({
          camera: true,
          screen: true,
          cameraQuality: 'ultra-8k',
          screenQuality: 42,
        }),
      ).toEqual({
        camera: true,
        screen: true,
        cameraQuality: 'high',
        screenQuality: 'high',
      });
    });
  });

  describe('resolveReceiveQualityTier', () => {
    it('maps Auto mode accurately across Spotlight, Grid counts, PiP, Strip, and Hidden', () => {
      expect(resolveReceiveQualityTier({ role: 'spotlight', mode: 'auto' })).toBe('high');
      expect(resolveReceiveQualityTier({ role: 'grid', gridCount: 1, mode: 'auto' })).toBe('high');
      expect(resolveReceiveQualityTier({ role: 'grid', gridCount: 2, mode: 'auto' })).toBe('high');
      expect(resolveReceiveQualityTier({ role: 'grid', gridCount: 3, mode: 'auto' })).toBe('medium');
      expect(resolveReceiveQualityTier({ role: 'grid', gridCount: 4, mode: 'auto' })).toBe('medium');
      expect(resolveReceiveQualityTier({ role: 'grid', gridCount: 5, mode: 'auto' })).toBe('low');
      expect(resolveReceiveQualityTier({ role: 'grid', gridCount: 9, mode: 'auto' })).toBe('low');
      expect(resolveReceiveQualityTier({ role: 'pip', mode: 'auto' })).toBe('low');
      expect(resolveReceiveQualityTier({ role: 'strip', mode: 'auto' })).toBe('low');
      expect(resolveReceiveQualityTier({ role: 'hidden', mode: 'auto' })).toBe('paused');
    });

    it('respects OS/browser Save-Data in Auto mode identically to Data Saver', () => {
      expect(
        resolveReceiveQualityTier({ role: 'spotlight', mode: 'auto', saveData: true }),
      ).toBe('medium');
      expect(
        resolveReceiveQualityTier({ role: 'grid', gridCount: 1, mode: 'auto', saveData: true }),
      ).toBe('medium');
      expect(
        resolveReceiveQualityTier({ role: 'grid', gridCount: 2, mode: 'auto', saveData: true }),
      ).toBe('low');
      expect(
        resolveReceiveQualityTier({ role: 'pip', mode: 'auto', saveData: true }),
      ).toBe('low');
      expect(
        resolveReceiveQualityTier({ role: 'hidden', mode: 'auto', saveData: true }),
      ).toBe('paused');
    });

    it('caps Spotlight to medium and all other visible tiles to low in Data Saver mode', () => {
      expect(resolveReceiveQualityTier({ role: 'spotlight', mode: 'data-saver' })).toBe('medium');
      expect(resolveReceiveQualityTier({ role: 'grid', gridCount: 1, mode: 'data-saver' })).toBe(
        'medium',
      );
      expect(resolveReceiveQualityTier({ role: 'grid', gridCount: 2, mode: 'data-saver' })).toBe(
        'low',
      );
      expect(resolveReceiveQualityTier({ role: 'grid', gridCount: 4, mode: 'data-saver' })).toBe(
        'low',
      );
      expect(resolveReceiveQualityTier({ role: 'strip', mode: 'data-saver' })).toBe('low');
      expect(resolveReceiveQualityTier({ role: 'hidden', mode: 'data-saver' })).toBe('paused');
    });

    it('requests high for all visible tiles in Always Full mode while still pausing hidden feeds', () => {
      expect(
        resolveReceiveQualityTier({ role: 'spotlight', mode: 'full', saveData: true }),
      ).toBe('high');
      expect(
        resolveReceiveQualityTier({ role: 'grid', gridCount: 9, mode: 'full', saveData: true }),
      ).toBe('high');
      expect(resolveReceiveQualityTier({ role: 'pip', mode: 'full', saveData: true })).toBe('high');
      expect(resolveReceiveQualityTier({ role: 'strip', mode: 'full' })).toBe('high');
      expect(resolveReceiveQualityTier({ role: 'hidden', mode: 'full' })).toBe('paused');
    });
  });

  describe('getQualityTransitionDelayMs', () => {
    it('applies immediate upgrades and asymmetric debounces for downgrades & hidden pauses', () => {
      expect(getQualityTransitionDelayMs(undefined, 'high')).toBe(0);
      expect(getQualityTransitionDelayMs('paused', 'high')).toBe(0);
      expect(getQualityTransitionDelayMs('low', 'high')).toBe(0);
      expect(getQualityTransitionDelayMs('low', 'medium')).toBe(0);
      expect(getQualityTransitionDelayMs('high', 'high')).toBe(0);

      expect(getQualityTransitionDelayMs('high', 'medium')).toBe(QUALITY_DOWNGRADE_DEBOUNCE_MS);
      expect(getQualityTransitionDelayMs('high', 'low')).toBe(QUALITY_DOWNGRADE_DEBOUNCE_MS);
      expect(getQualityTransitionDelayMs('medium', 'low')).toBe(QUALITY_DOWNGRADE_DEBOUNCE_MS);

      expect(getQualityTransitionDelayMs('high', 'paused')).toBe(QUALITY_HIDE_PAUSE_DEBOUNCE_MS);
      expect(getQualityTransitionDelayMs('low', 'paused')).toBe(QUALITY_HIDE_PAUSE_DEBOUNCE_MS);
    });
  });

  describe('computeAdaptiveSenderEncoding', () => {
    it('scales 1080p camera aggressively (1x / 2x / 4x) and maintains framerate', () => {
      const high = computeAdaptiveSenderEncoding({
        role: 'camera',
        tier: 'high',
        baseBitrate: 4_000_000,
        baseFps: 30,
        baseHeight: 1080,
      });
      expect(high).toEqual({
        active: true,
        scaleResolutionDownBy: 1,
        maxBitrate: 4_000_000,
        maxFramerate: 30,
        degradationPreference: 'maintain-framerate',
      });

      const med = computeAdaptiveSenderEncoding({
        role: 'camera',
        tier: 'medium',
        baseBitrate: 4_000_000,
        baseFps: 60,
        baseHeight: 1080,
      });
      expect(med.active).toBe(true);
      expect(med.scaleResolutionDownBy).toBe(2);
      expect(med.maxBitrate).toBe(1_600_000);
      expect(med.maxFramerate).toBe(30);

      const low = computeAdaptiveSenderEncoding({
        role: 'camera',
        tier: 'low',
        baseBitrate: 4_000_000,
        baseFps: 60,
        baseHeight: 1080,
      });
      expect(low.active).toBe(true);
      expect(low.scaleResolutionDownBy).toBe(4);
      expect(low.maxBitrate).toBe(720_000);
      expect(low.maxFramerate).toBe(15);
    });

    it('clamps low-res camera downscaling so output never drops below 180p', () => {
      const low480 = computeAdaptiveSenderEncoding({
        role: 'camera',
        tier: 'low',
        baseBitrate: 900_000,
        baseFps: 24,
        baseHeight: 480,
      });
      expect(low480.scaleResolutionDownBy).toBeCloseTo(2.67, 2);
      expect(low480.maxFramerate).toBe(15);
      expect(low480.maxBitrate).toBeLessThanOrEqual(900_000);
    });

    it('caps screen share downscaling at 2x (and >= 360p) to keep text legible', () => {
      const med1080 = computeAdaptiveSenderEncoding({
        role: 'screenVideo',
        tier: 'medium',
        baseBitrate: 6_500_000,
        baseFps: 60,
        baseHeight: 1080,
        contentHint: 'motion',
      });
      expect(med1080.scaleResolutionDownBy).toBe(1.5);
      expect(med1080.maxFramerate).toBe(30);
      expect(med1080.degradationPreference).toBe('balanced');

      const low1080 = computeAdaptiveSenderEncoding({
        role: 'screenVideo',
        tier: 'low',
        baseBitrate: 6_500_000,
        baseFps: 60,
        baseHeight: 1080,
        contentHint: 'detail',
      });
      expect(low1080.scaleResolutionDownBy).toBe(2);
      expect(low1080.maxFramerate).toBe(15);
      expect(low1080.degradationPreference).toBe('maintain-resolution');

      // 720p screen share at low stays at 2x (= 360p)
      const low720 = computeAdaptiveSenderEncoding({
        role: 'screenVideo',
        tier: 'low',
        baseBitrate: 1_800_000,
        baseFps: 15,
        baseHeight: 720,
        contentHint: 'detail',
      });
      expect(low720.scaleResolutionDownBy).toBe(2);
      expect(low720.maxFramerate).toBe(15);
      expect(low720.maxBitrate).toBe(450_000);
    });

    it('sets active: false for paused tier without altering base ceilings', () => {
      const paused = computeAdaptiveSenderEncoding({
        role: 'screenVideo',
        tier: 'paused',
        baseBitrate: 4_500_000,
        baseFps: 30,
        baseHeight: 1080,
        contentHint: 'motion',
      });
      expect(paused.active).toBe(false);
      expect(paused.maxBitrate).toBe(4_500_000);
      expect(paused.maxFramerate).toBe(30);
    });
  });
});
