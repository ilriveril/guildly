import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_SOUND_PRESETS,
  DEFAULT_GUILD_LIMITS,
  DEFAULT_MEMBER_PERMISSIONS,
  SOUND_EFFECT_TYPES,
  isBuiltinPresetSelection,
  isValidSoundSelection,
  parseCustomSoundId,
  updateNotificationSoundPreferencesSchema,
  uploadNotificationSoundSchema,
  type GuildLimitsDTO,
} from '@guildly/shared';
import type { AppContext } from '../src/context';
import { HttpError } from '../src/http/auth';
import { notificationRoutes } from '../src/http/routes/notifications';
import { MemoryBus, type BusEvent } from '../src/realtime/bus';
import {
  getNotificationSoundsDir,
  validateAudioMagicBytes,
} from '../src/services/notification-sounds';

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeWavBuffer(durationSec = 1): Buffer {
  const sampleRate = 8000;
  const byteRate = sampleRate; // mono 8-bit PCM
  const dataSize = Math.max(16, Math.round(durationSec * byteRate));
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(1, 32); // block align
  buf.writeUInt16LE(8, 34); // bits per sample
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

describe('Shared notification sound schemas & helpers', () => {
  it('exposes all 10 sound effect events and 10 built-in presets', () => {
    expect(SOUND_EFFECT_TYPES).toEqual([
      'mention',
      'dm',
      'incomingMessage',
      'message',
      'join',
      'leave',
      'mute',
      'unmute',
      'deafen',
      'undeafen',
    ]);
    expect(BUILTIN_SOUND_PRESETS).toHaveLength(10);
  });

  it('validates and parses sound selection strings cleanly', () => {
    const sampleId = '11111111-1111-4111-8111-111111111111';
    expect(isValidSoundSelection('default')).toBe(true);
    expect(isValidSoundSelection('none')).toBe(true);
    expect(isValidSoundSelection('preset:digital-ping')).toBe(true);
    expect(isValidSoundSelection('preset:non-existent')).toBe(false);
    expect(isValidSoundSelection(`custom:${sampleId}`)).toBe(true);
    expect(isValidSoundSelection('custom:not-a-uuid')).toBe(false);

    expect(isBuiltinPresetSelection('preset:crystal-bell')).toBe(true);
    expect(isBuiltinPresetSelection('preset:bad')).toBe(false);

    expect(parseCustomSoundId(`custom:${sampleId.toUpperCase()}`)).toBe(sampleId);
    expect(parseCustomSoundId('default')).toBeNull();
  });

  it('validates upload and preference schemas', () => {
    expect(
      uploadNotificationSoundSchema.safeParse({
        name: 'Cozy Bell',
        durationSec: 1.5,
        mimeType: 'audio/wav',
        dataBase64: Buffer.from('test').toString('base64'),
      }).success,
    ).toBe(true);

    expect(
      uploadNotificationSoundSchema.safeParse({
        name: '   ',
        durationSec: 1.5,
        mimeType: 'audio/wav',
        dataBase64: 'abc',
      }).success,
    ).toBe(false);

    expect(
      uploadNotificationSoundSchema.safeParse({
        name: 'Bad Mime',
        durationSec: 1.5,
        mimeType: 'text/html',
        dataBase64: 'abc',
      }).success,
    ).toBe(false);

    expect(updateNotificationSoundPreferencesSchema.safeParse({ resetAll: true }).success).toBe(
      true,
    );
    expect(
      updateNotificationSoundPreferencesSchema.safeParse({
        preferences: { dm: 'preset:crystal-bell', message: 'none' },
      }).success,
    ).toBe(true);
    expect(updateNotificationSoundPreferencesSchema.safeParse({}).success).toBe(false);
  });
});

describe('validateAudioMagicBytes', () => {
  it('accepts valid headers for all supported notification audio formats', () => {
    expect(validateAudioMagicBytes(makeWavBuffer(0.5), 'audio/wav')).toBe(true);
    expect(validateAudioMagicBytes(Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00'), 'audio/mpeg')).toBe(
      true,
    );
    expect(validateAudioMagicBytes(Buffer.from([0xff, 0xfb, 0x90, 0x64]), 'audio/mp3')).toBe(true);
    expect(validateAudioMagicBytes(Buffer.from('OggS\x00\x02\x00\x00'), 'audio/ogg')).toBe(true);
    expect(validateAudioMagicBytes(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f]), 'audio/webm')).toBe(
      true,
    );
    expect(
      validateAudioMagicBytes(Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70]), 'audio/x-m4a'),
    ).toBe(true);
    expect(validateAudioMagicBytes(Buffer.from([0xff, 0xf1, 0x50, 0x80]), 'audio/aac')).toBe(true);
  });

  it('rejects disguised non-audio files and empty buffers', () => {
    expect(validateAudioMagicBytes(Buffer.alloc(0), 'audio/mpeg')).toBe(false);
    expect(validateAudioMagicBytes(Buffer.from('<script>alert(1)</script>'), 'audio/mpeg')).toBe(
      false,
    );
    expect(validateAudioMagicBytes(Buffer.from('<html>hello</html>'), 'audio/wav')).toBe(false);
    expect(validateAudioMagicBytes(Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'audio/ogg')).toBe(false);
  });
});

describe('Notification Sounds REST API & Privacy Isolation', () => {
  const userAId = '11111111-1111-4111-8111-111111111111';
  const userBId = '22222222-2222-4222-8222-222222222222';
  const guildId = '44444444-4444-4444-8444-444444444444';

  function makeTestServer(initialLimits: Partial<GuildLimitsDTO> = {}) {
    const uploadDir = mkdtempSync(path.join(tmpdir(), 'guildly-notif-sounds-'));
    tempDirs.push(uploadDir);

    const activeLimits: GuildLimitsDTO = {
      ...DEFAULT_GUILD_LIMITS,
      ...initialLimits,
    };

    interface SoundRow {
      id: string;
      userId: string;
      name: string;
      storageKey: string;
      mimeType: string;
      sizeBytes: number;
      durationSec: number;
      createdAt: Date;
    }
    interface PrefRow {
      id: string;
      userId: string;
      event: string;
      selection: string;
      updatedAt: Date;
    }

    const soundStore = new Map<string, SoundRow>();
    const prefStore = new Map<string, PrefRow>();
    const bus = new MemoryBus();
    const publishedEvents: BusEvent[] = [];
    bus.subscribe((ev) => publishedEvents.push(ev));

    const mockPrismaModels = {
      userNotificationSound: {
        count: vi.fn(async ({ where }: { where: { userId: string } }) => {
          return Array.from(soundStore.values()).filter((s) => s.userId === where.userId).length;
        }),
        create: vi.fn(async ({ data }: { data: Omit<SoundRow, 'id' | 'createdAt'> }) => {
          const row: SoundRow = {
            id: randomUUID(),
            createdAt: new Date(),
            ...data,
          };
          soundStore.set(row.id, row);
          return row;
        }),
        findMany: vi.fn(
          async ({
            where,
          }: {
            where: { userId: string; id?: { in?: string[] } };
          }) => {
            return Array.from(soundStore.values())
              .filter((s) => {
                if (s.userId !== where.userId) return false;
                if (where.id?.in && !where.id.in.includes(s.id)) return false;
                return true;
              })
              .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
          },
        ),
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
          return soundStore.get(where.id) ?? null;
        }),
        update: vi.fn(async ({ where, data }: { where: { id: string }; data: { name: string } }) => {
          const existing = soundStore.get(where.id);
          if (!existing) throw new Error('Not found');
          const next = { ...existing, name: data.name };
          soundStore.set(where.id, next);
          return next;
        }),
        delete: vi.fn(async ({ where }: { where: { id: string } }) => {
          const existing = soundStore.get(where.id);
          soundStore.delete(where.id);
          return existing;
        }),
      },
      userNotificationSoundPreference: {
        findMany: vi.fn(async ({ where }: { where: { userId: string } }) => {
          return Array.from(prefStore.values()).filter((p) => p.userId === where.userId);
        }),
        deleteMany: vi.fn(
          async ({
            where,
          }: {
            where: { userId: string; event?: string; selection?: string };
          }) => {
            let count = 0;
            for (const [k, row] of Array.from(prefStore.entries())) {
              if (row.userId !== where.userId) continue;
              if (where.event !== undefined && row.event !== where.event) continue;
              if (where.selection !== undefined && row.selection !== where.selection) continue;
              prefStore.delete(k);
              count++;
            }
            return { count };
          },
        ),
        upsert: vi.fn(
          async ({
            where,
            create,
            update,
          }: {
            where: { userId_event: { userId: string; event: string } };
            create: { userId: string; event: string; selection: string };
            update: { selection: string };
          }) => {
            const key = `${where.userId_event.userId}:${where.userId_event.event}`;
            const existing = prefStore.get(key);
            const next: PrefRow = existing
              ? { ...existing, selection: update.selection, updatedAt: new Date() }
              : {
                  id: randomUUID(),
                  userId: create.userId,
                  event: create.event,
                  selection: create.selection,
                  updatedAt: new Date(),
                };
            prefStore.set(key, next);
            return next;
          },
        ),
      },
    };

    const mockPrisma = {
      ...mockPrismaModels,
      $transaction: async <T>(cb: (tx: typeof mockPrismaModels) => Promise<T>): Promise<T> =>
        cb(mockPrismaModels),
    };

    const mockCtx = {
      config: { uploadDir },
      prisma: mockPrisma,
      bus,
      sessions: {
        resolve: vi.fn(async (token?: string) => {
          if (token === 'token-a') {
            return {
              sessionId: 'sess-a',
              user: { id: userAId, username: 'alice', displayName: 'Alice' },
            };
          }
          if (token === 'token-b') {
            return {
              sessionId: 'sess-b',
              user: { id: userBId, username: 'bob', displayName: 'Bob' },
            };
          }
          return null;
        }),
      },
      guild: {
        ensureGuild: vi.fn(async () => guildId),
        getLimits: vi.fn(async () => ({ ...activeLimits })),
        getMemberContext: vi.fn(async (uid: string) => ({
          userId: uid,
          memberId: `member-${uid}`,
          roleIds: ['role-member'],
          permissions: DEFAULT_MEMBER_PERMISSIONS,
        })),
      },
    } as unknown as AppContext;

    const app = Fastify({ logger: false });
    app.register(cookie);
    app.setErrorHandler(
      (err: Error & { statusCode?: number; extra?: Record<string, unknown> }, _req, reply) => {
        if (err instanceof HttpError) {
          return reply.code(err.statusCode).send({ error: err.message, ...err.extra });
        }
        return reply.code(err.statusCode ?? 500).send({ error: err.message });
      },
    );
    app.register(async (instance) => {
      await notificationRoutes(instance, mockCtx);
    });

    return { app, uploadDir, activeLimits, soundStore, prefStore, publishedEvents };
  }

  it('uploads, streams, renames, assigns, syncs via user-scoped event, and atomically cleans up on delete', async () => {
    const { app, uploadDir, soundStore, publishedEvents } = makeTestServer();
    await app.ready();

    const wav = makeWavBuffer(1.2);
    const uploadRes = await app.inject({
      method: 'POST',
      url: '/api/notifications/sounds',
      headers: { authorization: 'Bearer token-a', 'content-type': 'application/json' },
      payload: {
        name: 'Cozy Chime',
        durationSec: 1.2,
        mimeType: 'audio/wav',
        dataBase64: wav.toString('base64'),
      },
    });
    expect(uploadRes.statusCode).toBe(201);
    const uploadedBody = uploadRes.json() as {
      sound: { id: string; name: string; url: string; sizeBytes: number; durationSec: number };
      sounds: Array<{ id: string }>;
      preferences: Record<string, string>;
    };
    expect(uploadedBody.sound.name).toBe('Cozy Chime');
    expect(uploadedBody.sound.url).toBe(`/api/notifications/sounds/${uploadedBody.sound.id}/audio`);
    expect(uploadedBody.sound.sizeBytes).toBe(wav.byteLength);
    expect(uploadedBody.sounds).toHaveLength(1);

    const savedRow = soundStore.get(uploadedBody.sound.id)!;
    const diskPath = path.join(getNotificationSoundsDir(uploadDir), savedRow.storageKey);
    expect(existsSync(diskPath)).toBe(true);

    await new Promise((r) => setTimeout(r, 10));
    expect(publishedEvents.at(-1)).toMatchObject({
      op: 'NOTIFICATION_SOUNDS_UPDATE',
      audience: { type: 'user', userId: userAId },
    });

    // Owner can stream the audio with nosniff + private cache headers
    const audioRes = await app.inject({
      method: 'GET',
      url: uploadedBody.sound.url,
      headers: { authorization: 'Bearer token-a' },
    });
    expect(audioRes.statusCode).toBe(200);
    expect(audioRes.headers['content-type']).toBe('audio/wav');
    expect(audioRes.headers['x-content-type-options']).toBe('nosniff');
    expect(audioRes.headers['cache-control']).toBe('private, max-age=86400, immutable');
    expect(audioRes.rawPayload.equals(wav)).toBe(true);

    // Privacy isolation: User B gets 404 on audio stream, rename, and delete
    const otherAudioRes = await app.inject({
      method: 'GET',
      url: uploadedBody.sound.url,
      headers: { authorization: 'Bearer token-b' },
    });
    expect(otherAudioRes.statusCode).toBe(404);

    const otherRenameRes = await app.inject({
      method: 'PATCH',
      url: `/api/notifications/sounds/${uploadedBody.sound.id}`,
      headers: { authorization: 'Bearer token-b', 'content-type': 'application/json' },
      payload: { name: 'Stolen' },
    });
    expect(otherRenameRes.statusCode).toBe(404);

    const otherDeleteRes = await app.inject({
      method: 'DELETE',
      url: `/api/notifications/sounds/${uploadedBody.sound.id}`,
      headers: { authorization: 'Bearer token-b' },
    });
    expect(otherDeleteRes.statusCode).toBe(404);

    // User B cannot assign User A's custom sound in their preferences
    const otherPrefRes = await app.inject({
      method: 'PUT',
      url: '/api/notifications/sounds/preferences',
      headers: { authorization: 'Bearer token-b', 'content-type': 'application/json' },
      payload: { preferences: { mention: `custom:${uploadedBody.sound.id}` } },
    });
    expect(otherPrefRes.statusCode).toBe(400);

    // Owner renames sound
    const renameRes = await app.inject({
      method: 'PATCH',
      url: `/api/notifications/sounds/${uploadedBody.sound.id}`,
      headers: { authorization: 'Bearer token-a', 'content-type': 'application/json' },
      payload: { name: 'Crystal Ping' },
    });
    expect(renameRes.statusCode).toBe(200);
    expect(renameRes.json().sound.name).toBe('Crystal Ping');

    // Owner sets presets, silent, and uppercase custom UUID (normalized to lowercase)
    const prefRes = await app.inject({
      method: 'PUT',
      url: '/api/notifications/sounds/preferences',
      headers: { authorization: 'Bearer token-a', 'content-type': 'application/json' },
      payload: {
        preferences: {
          mention: `custom:${uploadedBody.sound.id.toUpperCase()}`,
          dm: 'preset:crystal-bell',
          message: 'none',
        },
      },
    });
    expect(prefRes.statusCode).toBe(200);
    expect(prefRes.json()).toEqual({
      preferences: {
        mention: `custom:${uploadedBody.sound.id}`,
        dm: 'preset:crystal-bell',
        message: 'none',
      },
    });

    // GET /api/notifications/sounds returns library, preferences, and active limits
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/notifications/sounds',
      headers: { authorization: 'Bearer token-a' },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json()).toMatchObject({
      preferences: {
        mention: `custom:${uploadedBody.sound.id}`,
        dm: 'preset:crystal-bell',
        message: 'none',
      },
      limits: {
        maxKb: DEFAULT_GUILD_LIMITS.maxNotificationSoundKb,
        maxDurationSec: DEFAULT_GUILD_LIMITS.maxNotificationSoundDurationSec,
        maxCount: DEFAULT_GUILD_LIMITS.maxNotificationSoundsPerUser,
      },
    });

    // Deleting the custom sound removes disk file AND reverts `mention` preference back to default while keeping `dm` and `message`
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/notifications/sounds/${uploadedBody.sound.id}`,
      headers: { authorization: 'Bearer token-a' },
    });
    expect(delRes.statusCode).toBe(200);
    expect(existsSync(diskPath)).toBe(false);
    expect(delRes.json().sounds).toEqual([]);
    expect(delRes.json().preferences).toEqual({
      dm: 'preset:crystal-bell',
      message: 'none',
    });

    // Setting a single event to 'default' removes only that event; resetAll clears the rest
    const revertOne = await app.inject({
      method: 'PUT',
      url: '/api/notifications/sounds/preferences',
      headers: { authorization: 'Bearer token-a', 'content-type': 'application/json' },
      payload: { preferences: { dm: 'default' } },
    });
    expect(revertOne.statusCode).toBe(200);
    expect(revertOne.json()).toEqual({ preferences: { message: 'none' } });

    const resetAllRes = await app.inject({
      method: 'PUT',
      url: '/api/notifications/sounds/preferences',
      headers: { authorization: 'Bearer token-a', 'content-type': 'application/json' },
      payload: { resetAll: true },
    });
    expect(resetAllRes.statusCode).toBe(200);
    expect(resetAllRes.json()).toEqual({ preferences: {} });

    await app.close();
  });

  it('enforces dynamic Guild Limits (size, duration, library cap) and magic-byte validation', async () => {
    const { app } = makeTestServer({
      maxNotificationSoundKb: 64,
      maxNotificationSoundDurationSec: 2,
      maxNotificationSoundsPerUser: 1,
    });
    await app.ready();

    // 1. Rejects spoofed HTML pretending to be audio/mpeg
    const spoofRes = await app.inject({
      method: 'POST',
      url: '/api/notifications/sounds',
      headers: { authorization: 'Bearer token-a', 'content-type': 'application/json' },
      payload: {
        name: 'Fake',
        durationSec: 1,
        mimeType: 'audio/mpeg',
        dataBase64: Buffer.from('<html>not audio</html>').toString('base64'),
      },
    });
    expect(spoofRes.statusCode).toBe(400);

    // 2. Rejects oversized file (> 64 KB -> 413)
    const bigWav = makeWavBuffer(8.5); // ~68 KB
    const bigRes = await app.inject({
      method: 'POST',
      url: '/api/notifications/sounds',
      headers: { authorization: 'Bearer token-a', 'content-type': 'application/json' },
      payload: {
        name: 'Too Big',
        durationSec: 1.5,
        mimeType: 'audio/wav',
        dataBase64: bigWav.toString('base64'),
      },
    });
    expect(bigRes.statusCode).toBe(413);

    // 3. Rejects declared duration > 2s -> 400
    const longRes = await app.inject({
      method: 'POST',
      url: '/api/notifications/sounds',
      headers: { authorization: 'Bearer token-a', 'content-type': 'application/json' },
      payload: {
        name: 'Too Long',
        durationSec: 2.5,
        mimeType: 'audio/wav',
        dataBase64: makeWavBuffer(2.5).toString('base64'),
      },
    });
    expect(longRes.statusCode).toBe(400);

    // 4. Rejects spoofed client durationSec when WAV header reveals 5s (> 2s + 1s)
    const spoofDurRes = await app.inject({
      method: 'POST',
      url: '/api/notifications/sounds',
      headers: { authorization: 'Bearer token-a', 'content-type': 'application/json' },
      payload: {
        name: 'Spoofed Duration',
        durationSec: 1,
        mimeType: 'audio/wav',
        dataBase64: makeWavBuffer(5).toString('base64'),
      },
    });
    expect(spoofDurRes.statusCode).toBe(400);

    // 5. Upload 1 valid clip succeeds, 2nd clip hits maxNotificationSoundsPerUser (1)
    const okRes = await app.inject({
      method: 'POST',
      url: '/api/notifications/sounds',
      headers: { authorization: 'Bearer token-a', 'content-type': 'application/json' },
      payload: {
        name: 'Clip One',
        durationSec: 1,
        mimeType: 'audio/wav',
        dataBase64: makeWavBuffer(1).toString('base64'),
      },
    });
    expect(okRes.statusCode).toBe(201);

    const capRes = await app.inject({
      method: 'POST',
      url: '/api/notifications/sounds',
      headers: { authorization: 'Bearer token-a', 'content-type': 'application/json' },
      payload: {
        name: 'Clip Two',
        durationSec: 1,
        mimeType: 'audio/wav',
        dataBase64: makeWavBuffer(1).toString('base64'),
      },
    });
    expect(capRes.statusCode).toBe(400);
    expect(capRes.json().error).toContain('maximum 1 sounds per user');

    await app.close();
  });
});
