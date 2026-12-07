import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_GUILD_LIMITS,
  Permissions,
  resolveGuildLimits,
  updateEntrySoundSchema,
  uploadEntrySoundSchema,
  type GuildLimitsDTO,
} from '@guildly/shared';
import type { AppContext } from '../src/context';
import { HttpError } from '../src/http/auth';
import { entrySoundRoutes } from '../src/http/routes/entry-sounds';
import { MemoryBus, type BusEvent } from '../src/realtime/bus';
import { VoiceSoundboardManager } from '../src/realtime/soundboard';
import { getEntrySoundsDir } from '../src/services/entry-sounds';

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeWavBuffer(durationSec = 1): Buffer {
  const sampleRate = 8000;
  const byteRate = sampleRate;
  const dataSize = Math.max(16, Math.round(durationSec * byteRate));
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

describe('VoiceSoundboardManager entry-sound controls', () => {
  let manager: VoiceSoundboardManager;
  const channelId = '11111111-1111-1111-1111-111111111111';

  beforeEach(() => {
    manager = new VoiceSoundboardManager();
  });

  it('enforces 10s per-user per-channel cooldown without blocking joins to other rooms', () => {
    const otherChannelId = '22222222-2222-2222-2222-222222222222';
    expect(manager.canPlayEntrySound('user-1', channelId).allowed).toBe(true);
    manager.recordEntrySoundPlay('user-1', channelId, 'clip-1', 2.0);

    // Rapidly rejoining the SAME channel is throttled
    const retrySameRoom = manager.canPlayEntrySound('user-1', channelId);
    expect(retrySameRoom.allowed).toBe(false);
    expect(retrySameRoom.retryAfterMs).toBeGreaterThan(5000);
    expect(retrySameRoom.retryAfterMs).toBeLessThanOrEqual(10_000);

    // Joining a DIFFERENT room immediately is allowed
    expect(manager.canPlayEntrySound('user-1', otherChannelId).allowed).toBe(true);

    // Another user joining the same room can still play their entry clip
    expect(manager.canPlayEntrySound('user-2', channelId).allowed).toBe(true);
  });

  it('shares the 2-overlapping-sounds room cap with regular soundboard clips', () => {
    manager.recordSoundPlay('user-1', channelId, 'sb-1', 3.0);
    manager.recordEntrySoundPlay('user-2', channelId, 'entry-2', 3.0);

    const third = manager.canPlayEntrySound('user-3', channelId);
    expect(third.allowed).toBe(false);
    expect(third.reason).toContain('Too many sounds');
  });

  it('respects host disabling soundboard in the voice channel', () => {
    manager.setChannelSoundboardEnabled(channelId, false);
    expect(manager.canPlayEntrySound('user-1', channelId).allowed).toBe(false);

    manager.setChannelSoundboardEnabled(channelId, true);
    expect(manager.canPlayEntrySound('user-1', channelId).allowed).toBe(true);
  });
});

describe('Shared entry-sound schemas & guild limits', () => {
  it('defaults to 1024 KB and 5 seconds max duration', () => {
    expect(DEFAULT_GUILD_LIMITS.maxEntrySoundKb).toBe(1024);
    expect(DEFAULT_GUILD_LIMITS.maxEntrySoundDurationSec).toBe(5);
    const resolved = resolveGuildLimits({ maxEntrySoundKb: 512, maxEntrySoundDurationSec: 3 });
    expect(resolved.maxEntrySoundKb).toBe(512);
    expect(resolved.maxEntrySoundDurationSec).toBe(3);
  });

  it('validates uploadEntrySoundSchema and updateEntrySoundSchema', () => {
    expect(
      uploadEntrySoundSchema.safeParse({
        name: 'Fanfare',
        durationSec: 2.5,
        mimeType: 'audio/wav',
        dataBase64: makeWavBuffer(1).toString('base64'),
      }).success,
    ).toBe(true);

    expect(updateEntrySoundSchema.safeParse({}).success).toBe(false);
    expect(updateEntrySoundSchema.safeParse({ enabled: false }).success).toBe(true);
  });
});

interface MockEntrySoundRow {
  id: string;
  userId: string;
  name: string;
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

async function createTestHarness(limitsOverride: Partial<GuildLimitsDTO> = {}) {
  const uploadDir = mkdtempSync(path.join(tmpdir(), 'guildly-entry-sounds-'));
  tempDirs.push(uploadDir);

  const guildId = randomUUID();
  const rows = new Map<string, MockEntrySoundRow>();
  const auditLogs: Array<{ action: string; target: string; details: unknown }> = [];
  const busEvents: BusEvent[] = [];
  const bus = new MemoryBus();
  bus.subscribe((evt) => {
    busEvents.push(evt);
  });

  const users = new Map<
    string,
    {
      id: string;
      username: string;
      displayName: string;
      permissions: bigint;
      token: string;
    }
  >();

  const registerUser = (username: string, permissions: bigint) => {
    const id = randomUUID();
    const token = `tok-${username}`;
    users.set(token, { id, username, displayName: username, permissions, token });
    return { id, token };
  };

  const limits: GuildLimitsDTO = { ...DEFAULT_GUILD_LIMITS, ...limitsOverride };

  const userEntrySoundDelegate = {
    findUnique: vi.fn(async ({ where, include }: { where: { userId: string }; include?: { user?: unknown } }) => {
      const row = rows.get(where.userId) ?? null;
      if (!row) return null;
      if (include?.user) {
        const u = Array.from(users.values()).find((x) => x.id === where.userId);
        return {
          ...row,
          user: { username: u?.username ?? 'member', displayName: u?.displayName ?? 'Member' },
        };
      }
      return row;
    }),
    create: vi.fn(async ({ data }: { data: Omit<MockEntrySoundRow, 'id' | 'createdAt' | 'updatedAt'> }) => {
      const now = new Date();
      const row: MockEntrySoundRow = {
        id: randomUUID(),
        ...data,
        createdAt: now,
        updatedAt: now,
      };
      rows.set(row.userId, row);
      return row;
    }),
    update: vi.fn(async ({ where, data }: { where: { userId: string }; data: Partial<MockEntrySoundRow> }) => {
      const existing = rows.get(where.userId);
      if (!existing) throw new Error('Not found');
      const next = { ...existing, ...data, updatedAt: new Date() };
      rows.set(where.userId, next);
      return next;
    }),
    delete: vi.fn(async ({ where }: { where: { userId: string } }) => {
      const existing = rows.get(where.userId);
      if (!existing) throw new Error('Not found');
      rows.delete(where.userId);
      return existing;
    }),
  };

  const prisma = {
    userEntrySound: userEntrySoundDelegate,
    auditLog: {
      create: vi.fn(async ({ data }: { data: { action: string; target: string; details: unknown } }) => {
        auditLogs.push(data);
        return { id: randomUUID(), ...data, createdAt: new Date() };
      }),
    },
    $transaction: vi.fn(async (fn: (tx: { userEntrySound: typeof userEntrySoundDelegate }) => Promise<unknown>) =>
      fn({ userEntrySound: userEntrySoundDelegate }),
    ),
  };

  const ctx = {
    config: { uploadDir },
    prisma,
    bus,
    sessions: {
      resolve: vi.fn(async (token: string | undefined) => {
        if (!token) return null;
        const u = users.get(token);
        if (!u) return null;
        return {
          sessionId: `sess-${u.id}`,
          user: { id: u.id, username: u.username, displayName: u.displayName },
        };
      }),
    },
    guild: {
      ensureGuild: vi.fn(async () => guildId),
      getLimits: vi.fn(async () => limits),
      getMemberContext: vi.fn(async (userId: string) => {
        const u = Array.from(users.values()).find((x) => x.id === userId);
        if (!u) return null;
        return {
          userId: u.id,
          memberId: `mem-${u.id}`,
          roleIds: [],
          permissions: u.permissions,
        };
      }),
    },
  } as unknown as AppContext;

  const app = Fastify({ logger: false });
  await app.register(cookie);
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send({ error: err.message });
    }
    return reply.code(500).send({ error: err instanceof Error ? err.message : 'Internal server error' });
  });
  await entrySoundRoutes(app, ctx);
  await app.ready();

  return { app, uploadDir, rows, auditLogs, busEvents, registerUser };
}

describe('Entry sound HTTP routes', () => {
  it('supports upload, replace, toggle, stream, and self-delete with disk cleanup', async () => {
    const h = await createTestHarness();
    const member = h.registerUser('alice', Permissions.USE_SOUNDBOARD);
    const headers = { authorization: `Bearer ${member.token}` };

    // Initially empty
    const initRes = await h.app.inject({ method: 'GET', url: '/api/voice/entry-sound/me', headers });
    expect(initRes.statusCode).toBe(200);
    expect(initRes.json().entrySound).toBeNull();
    expect(initRes.json().limits.maxKb).toBe(1024);

    // Upload valid WAV
    const wav1 = makeWavBuffer(1.5);
    const put1 = await h.app.inject({
      method: 'PUT',
      url: '/api/voice/entry-sound/me',
      headers,
      payload: {
        name: 'My Fanfare',
        mimeType: 'audio/wav',
        durationSec: 1.5,
        dataBase64: wav1.toString('base64'),
      },
    });
    expect(put1.statusCode).toBe(201);
    const firstClip = put1.json().entrySound;
    expect(firstClip.name).toBe('My Fanfare');
    expect(firstClip.enabled).toBe(true);
    const firstStorageKey = h.rows.get(member.id)!.storageKey;
    expect(existsSync(path.join(getEntrySoundsDir(h.uploadDir), firstStorageKey))).toBe(true);

    // Stream audio
    const audioRes = await h.app.inject({
      method: 'GET',
      url: `/api/voice/entry-sound/${member.id}/audio`,
      headers,
    });
    expect(audioRes.statusCode).toBe(200);
    expect(audioRes.headers['content-type']).toBe('audio/wav');
    expect(audioRes.rawPayload.equals(wav1)).toBe(true);

    // Replace clip: generates new id and deletes old disk file
    const wav2 = makeWavBuffer(2.0);
    const put2 = await h.app.inject({
      method: 'PUT',
      url: '/api/voice/entry-sound/me',
      headers,
      payload: {
        name: 'New Entrance',
        mimeType: 'audio/wav',
        durationSec: 2.0,
        dataBase64: wav2.toString('base64'),
      },
    });
    expect(put2.statusCode).toBe(200);
    expect(put2.json().entrySound.id).not.toBe(firstClip.id);
    expect(existsSync(path.join(getEntrySoundsDir(h.uploadDir), firstStorageKey))).toBe(false);

    // Toggle disabled
    const patchRes = await h.app.inject({
      method: 'PATCH',
      url: '/api/voice/entry-sound/me',
      headers,
      payload: { enabled: false },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().entrySound.enabled).toBe(false);

    // Self-delete
    const secondStorageKey = h.rows.get(member.id)!.storageKey;
    const delRes = await h.app.inject({
      method: 'DELETE',
      url: '/api/voice/entry-sound/me',
      headers,
    });
    expect(delRes.statusCode).toBe(200);
    expect(h.rows.has(member.id)).toBe(false);
    expect(existsSync(path.join(getEntrySoundsDir(h.uploadDir), secondStorageKey))).toBe(false);
  });

  it('enforces USE_SOUNDBOARD permission, magic bytes, and size/duration limits', async () => {
    const h = await createTestHarness({ maxEntrySoundKb: 64, maxEntrySoundDurationSec: 3 });
    const noPerms = h.registerUser('guest', Permissions.CONNECT_VOICE);
    const member = h.registerUser('bob', Permissions.USE_SOUNDBOARD);

    const forbidden = await h.app.inject({
      method: 'PUT',
      url: '/api/voice/entry-sound/me',
      headers: { authorization: `Bearer ${noPerms.token}` },
      payload: {
        name: 'Nope',
        mimeType: 'audio/wav',
        durationSec: 1,
        dataBase64: makeWavBuffer(1).toString('base64'),
      },
    });
    expect(forbidden.statusCode).toBe(403);

    const badMagic = await h.app.inject({
      method: 'PUT',
      url: '/api/voice/entry-sound/me',
      headers: { authorization: `Bearer ${member.token}` },
      payload: {
        name: 'Fake',
        mimeType: 'audio/wav',
        durationSec: 1,
        dataBase64: Buffer.from('<script>alert(1)</script>').toString('base64'),
      },
    });
    expect(badMagic.statusCode).toBe(400);

    const tooLong = await h.app.inject({
      method: 'PUT',
      url: '/api/voice/entry-sound/me',
      headers: { authorization: `Bearer ${member.token}` },
      payload: {
        name: 'Long',
        mimeType: 'audio/wav',
        durationSec: 4.5,
        dataBase64: makeWavBuffer(1).toString('base64'),
      },
    });
    expect(tooLong.statusCode).toBe(400);
  });

  it('allows moderators to clear another member entry clip and records an audit log', async () => {
    const h = await createTestHarness();
    const member = h.registerUser('charlie', Permissions.USE_SOUNDBOARD);
    const regularPeer = h.registerUser('dave', Permissions.USE_SOUNDBOARD);
    const moderator = h.registerUser('mod', Permissions.MODERATE_MEMBERS);

    await h.app.inject({
      method: 'PUT',
      url: '/api/voice/entry-sound/me',
      headers: { authorization: `Bearer ${member.token}` },
      payload: {
        name: 'Loud Clip',
        mimeType: 'audio/wav',
        durationSec: 1.0,
        dataBase64: makeWavBuffer(1).toString('base64'),
      },
    });
    const storageKey = h.rows.get(member.id)!.storageKey;

    // Regular peer cannot clear
    const denied = await h.app.inject({
      method: 'DELETE',
      url: `/api/voice/entry-sound/${member.id}`,
      headers: { authorization: `Bearer ${regularPeer.token}` },
    });
    expect(denied.statusCode).toBe(403);

    // Moderator can clear
    const cleared = await h.app.inject({
      method: 'DELETE',
      url: `/api/voice/entry-sound/${member.id}`,
      headers: { authorization: `Bearer ${moderator.token}` },
    });
    expect(cleared.statusCode).toBe(200);
    expect(h.rows.has(member.id)).toBe(false);
    expect(existsSync(path.join(getEntrySoundsDir(h.uploadDir), storageKey))).toBe(false);
    expect(h.auditLogs).toHaveLength(1);
    expect(h.auditLogs[0]!.action).toBe('ENTRY_SOUND_CLEAR');

    const lastEvent = h.busEvents[h.busEvents.length - 1];
    expect(lastEvent?.op).toBe('USER_ENTRY_SOUND_UPDATE');
  });
});
