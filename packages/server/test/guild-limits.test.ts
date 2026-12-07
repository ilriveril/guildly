import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  ALLOWED_UPLOAD_MIME_TYPES,
  DEFAULT_GUILD_LIMITS,
  GUILD_LIMITS_BOUNDS,
  clampCameraFps,
  clampCameraResolution,
  clampScreenShareFps,
  clampScreenShareResolution,
  createMessageContentSchema,
  resolveGuildLimits,
  updateGuildLimitsSchema,
} from '@guildly/shared';
import { loadConfig, type AppConfig } from '../src/config';
import { GuildService } from '../src/services/guild';

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Guild limits, clamping & upload validation', () => {
  it('resolves defaults and clamps stream quality presets cleanly', () => {
    expect(resolveGuildLimits()).toEqual(DEFAULT_GUILD_LIMITS);
    expect(
      resolveGuildLimits({
        maxAttachmentMb: undefined,
        maxAttachmentsPerMessage: undefined,
      }),
    ).toEqual(DEFAULT_GUILD_LIMITS);
    expect(resolveGuildLimits({ maxAttachmentMb: 50 }).maxAttachmentMb).toBe(50);
    // Out-of-bounds partial falls back rather than accepting arbitrary values
    expect(resolveGuildLimits({ maxAttachmentMb: 999 })).toEqual(DEFAULT_GUILD_LIMITS);

    expect(clampScreenShareResolution('source', '1080p')).toBe('1080p');
    expect(clampScreenShareResolution('720p', '1440p')).toBe('720p');
    expect(clampScreenShareFps(60, 30)).toBe(30);
    expect(clampScreenShareFps(15, 60)).toBe(15);

    expect(clampCameraResolution('1080p', '720p')).toBe('720p');
    expect(clampCameraResolution('480p', '1080p')).toBe('480p');
    expect(clampCameraFps(60, 24)).toBe(24);
    expect(clampCameraFps(30, 60)).toBe(30);
  });

  it('validates updateGuildLimitsSchema boundaries', () => {
    expect(
      updateGuildLimitsSchema.safeParse({
        maxAttachmentMb: GUILD_LIMITS_BOUNDS.maxAttachmentMb.max,
        maxAttachmentsPerMessage: GUILD_LIMITS_BOUNDS.maxAttachmentsPerMessage.max,
        maxAvatarMb: GUILD_LIMITS_BOUNDS.maxAvatarMb.max,
        maxBannerMb: GUILD_LIMITS_BOUNDS.maxBannerMb.max,
        maxSoundboardKb: GUILD_LIMITS_BOUNDS.maxSoundboardKb.max,
        maxSoundboardDurationSec: GUILD_LIMITS_BOUNDS.maxSoundboardDurationSec.max,
        maxNotificationSoundKb: GUILD_LIMITS_BOUNDS.maxNotificationSoundKb.max,
        maxNotificationSoundDurationSec: GUILD_LIMITS_BOUNDS.maxNotificationSoundDurationSec.max,
        maxNotificationSoundsPerUser: GUILD_LIMITS_BOUNDS.maxNotificationSoundsPerUser.max,
        maxMessageLength: GUILD_LIMITS_BOUNDS.maxMessageLength.max,
        maxBackupUploadMb: GUILD_LIMITS_BOUNDS.maxBackupUploadMb.max,
        maxScreenShareResolution: 'source',
        maxScreenShareFps: 60,
        maxCameraResolution: '1080p',
        maxCameraFps: 60,
        maxConcurrentStreamsPerRoom: GUILD_LIMITS_BOUNDS.maxConcurrentStreamsPerRoom.max,
      }).success,
    ).toBe(true);

    expect(updateGuildLimitsSchema.safeParse({ maxConcurrentStreamsPerRoom: 0 }).success).toBe(false);
    expect(updateGuildLimitsSchema.safeParse({ maxConcurrentStreamsPerRoom: 10 }).success).toBe(false);

    expect(updateGuildLimitsSchema.safeParse({ maxAttachmentMb: 0 }).success).toBe(false);
    expect(updateGuildLimitsSchema.safeParse({ maxAttachmentMb: 101 }).success).toBe(false);
    expect(updateGuildLimitsSchema.safeParse({ maxAttachmentsPerMessage: 11 }).success).toBe(false);
    expect(updateGuildLimitsSchema.safeParse({ maxNotificationSoundKb: 63 }).success).toBe(false);
    expect(updateGuildLimitsSchema.safeParse({ maxNotificationSoundKb: 5121 }).success).toBe(false);
    expect(updateGuildLimitsSchema.safeParse({ maxNotificationSoundDurationSec: 0.4 }).success).toBe(false);
    expect(updateGuildLimitsSchema.safeParse({ maxNotificationSoundDurationSec: 15.1 }).success).toBe(false);
    expect(updateGuildLimitsSchema.safeParse({ maxNotificationSoundsPerUser: 0 }).success).toBe(false);
    expect(updateGuildLimitsSchema.safeParse({ maxNotificationSoundsPerUser: 51 }).success).toBe(false);
    expect(updateGuildLimitsSchema.safeParse({ maxMessageLength: 499 }).success).toBe(false);
    expect(updateGuildLimitsSchema.safeParse({ maxMessageLength: 20001 }).success).toBe(false);
    expect(updateGuildLimitsSchema.safeParse({ maxBackupUploadMb: 49 }).success).toBe(false);
    expect(updateGuildLimitsSchema.safeParse({ maxBackupUploadMb: 501 }).success).toBe(false);
  });

  it('enforces dynamic message lengths via createMessageContentSchema', () => {
    const shortSchema = createMessageContentSchema(500);
    expect(shortSchema.safeParse('a'.repeat(500)).success).toBe(true);
    expect(shortSchema.safeParse('a'.repeat(501)).success).toBe(false);
    expect(shortSchema.safeParse('   ').success).toBe(false);

    const longSchema = createMessageContentSchema(20000);
    expect(longSchema.safeParse('a'.repeat(12000)).success).toBe(true);
  });

  it('allows video and audio MIME types in ALLOWED_UPLOAD_MIME_TYPES', () => {
    for (const mime of [
      'video/mp4',
      'video/webm',
      'video/quicktime',
      'audio/mpeg',
      'audio/wav',
      'audio/ogg',
      'audio/flac',
      'audio/mp4',
      'audio/aac',
    ]) {
      expect(ALLOWED_UPLOAD_MIME_TYPES).toContain(mime);
    }
  });

  it('persists and reloads guild limits in GuildService', async () => {
    const uploadDir = mkdtempSync(path.join(tmpdir(), 'guildly-limits-'));
    tempDirs.push(uploadDir);

    const mockConfig = {
      uploadDir,
      defaultLimits: {
        ...DEFAULT_GUILD_LIMITS,
        maxAttachmentMb: 40,
      },
    } as AppConfig;

    const service = new GuildService({} as never, mockConfig, {} as never);
    const initial = await service.getLimits();
    expect(initial.maxAttachmentMb).toBe(40);
    expect(initial.maxMessageLength).toBe(DEFAULT_GUILD_LIMITS.maxMessageLength);

    const updated = await service.updateLimits({
      maxAttachmentMb: 75,
      maxMessageLength: 10000,
      maxScreenShareResolution: '1440p',
      maxScreenShareFps: 30,
      maxCameraResolution: '720p',
      maxCameraFps: 30,
    });
    expect(updated.maxAttachmentMb).toBe(75);
    expect(updated.maxMessageLength).toBe(10000);
    expect(updated.maxScreenShareResolution).toBe('1440p');
    expect(existsSync(path.join(uploadDir, 'guild-limits.json'))).toBe(true);

    // Clearing cache reloads persisted guild-limits.json from disk
    service.clearCache();
    const reloaded = await service.getLimits();
    expect(reloaded).toEqual(updated);
  });

  it('populates defaultLimits from DEFAULT_GUILD_LIMITS when MAX_* env vars are unset', () => {
    const cfg = loadConfig({
      DATABASE_URL: 'postgresql://guildly:guildly-dev@localhost:5433/guildly_dev?schema=public',
    });
    expect(cfg.defaultLimits).toEqual(DEFAULT_GUILD_LIMITS);

    const customCfg = loadConfig({
      DATABASE_URL: 'postgresql://guildly:guildly-dev@localhost:5433/guildly_dev?schema=public',
      MAX_ATTACHMENT_MB: '50',
    });
    expect(customCfg.defaultLimits).toEqual({
      ...DEFAULT_GUILD_LIMITS,
      maxAttachmentMb: 50,
    });
  });
});
