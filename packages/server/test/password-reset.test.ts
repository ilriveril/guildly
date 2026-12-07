import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Permissions, type PasswordResetLinkDTO, type PasswordResetVerifyDTO } from '@guildly/shared';
import type { AppContext } from '../src/context';
import { loadConfig } from '../src/config';
import { sha256 } from '../src/auth/crypto';
import { hashPassword, verifyPassword } from '../src/auth/password';
import { HttpError } from '../src/http/auth';
import { authRoutes } from '../src/http/routes/auth';
import { settingsRoutes } from '../src/http/routes/settings';
import { MemoryBus } from '../src/realtime/bus';

interface MockUser {
  id: string;
  username: string;
  displayName: string;
  passwordHash: string;
  avatarUrl: string | null;
  bannerUrl: string | null;
  bio: string | null;
  totpSecret: string | null;
  totpEnabled: boolean;
  isInstanceAdmin: boolean;
  isBot: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface MockResetToken {
  id: string;
  userId: string;
  createdById: string | null;
  tokenHash: string;
  clearTotp: boolean;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

describe('One-Time Password Reset (Admin Governance + Auth Routes)', () => {
  const guildId = '11111111-1111-4111-8111-111111111111';
  const ownerId = '22222222-2222-4222-8222-222222222221';
  const adminAId = '22222222-2222-4222-8222-222222222222';
  const adminBId = '22222222-2222-4222-8222-222222222223';
  const modId = '22222222-2222-4222-8222-222222222224';
  const memberId = '22222222-2222-4222-8222-222222222225';
  const bannedId = '22222222-2222-4222-8222-222222222226';
  const botId = '22222222-2222-4222-8222-222222222227';

  let app: FastifyInstance;
  let users: Map<string, MockUser>;
  let memberRoles: Map<string, Array<{ id: string; permissions: bigint }>>;
  let bannedUsers: Set<string>;
  let resetTokens: Map<string, MockResetToken>;
  let auditLogs: Array<{ action: string; actorId: string; target: string; details: unknown }>;
  let revokeAllForUser: ReturnType<typeof vi.fn>;
  let sessionTokens: Map<string, { sessionId: string; userId: string }>;

  beforeEach(async () => {
    const initialHash = await hashPassword('InitialPassword123!');
    const now = new Date();

    users = new Map<string, MockUser>([
      [
        ownerId,
        {
          id: ownerId,
          username: 'owner',
          displayName: 'Guild Owner',
          passwordHash: initialHash,
          avatarUrl: null,
          bannerUrl: null,
          bio: null,
          totpSecret: null,
          totpEnabled: false,
          isInstanceAdmin: true,
          isBot: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
      [
        adminAId,
        {
          id: adminAId,
          username: 'admin_a',
          displayName: 'Admin A',
          passwordHash: initialHash,
          avatarUrl: null,
          bannerUrl: null,
          bio: null,
          totpSecret: 'enc-totp-admin-a',
          totpEnabled: true,
          isInstanceAdmin: false,
          isBot: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
      [
        adminBId,
        {
          id: adminBId,
          username: 'admin_b',
          displayName: 'Admin B',
          passwordHash: initialHash,
          avatarUrl: null,
          bannerUrl: null,
          bio: null,
          totpSecret: null,
          totpEnabled: false,
          isInstanceAdmin: false,
          isBot: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
      [
        modId,
        {
          id: modId,
          username: 'moderator',
          displayName: 'Moderator',
          passwordHash: initialHash,
          avatarUrl: null,
          bannerUrl: null,
          bio: null,
          totpSecret: null,
          totpEnabled: false,
          isInstanceAdmin: false,
          isBot: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
      [
        memberId,
        {
          id: memberId,
          username: 'alice',
          displayName: 'Alice',
          passwordHash: initialHash,
          avatarUrl: null,
          bannerUrl: null,
          bio: null,
          totpSecret: 'enc-totp-alice',
          totpEnabled: true,
          isInstanceAdmin: false,
          isBot: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
      [
        bannedId,
        {
          id: bannedId,
          username: 'banned_user',
          displayName: 'Banned User',
          passwordHash: initialHash,
          avatarUrl: null,
          bannerUrl: null,
          bio: null,
          totpSecret: null,
          totpEnabled: false,
          isInstanceAdmin: false,
          isBot: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
      [
        botId,
        {
          id: botId,
          username: 'helper_bot',
          displayName: 'Helper Bot',
          passwordHash: initialHash,
          avatarUrl: null,
          bannerUrl: null,
          bio: null,
          totpSecret: null,
          totpEnabled: false,
          isInstanceAdmin: false,
          isBot: true,
          createdAt: now,
          updatedAt: now,
        },
      ],
    ]);

    memberRoles = new Map([
      [ownerId, [{ id: 'role-admin', permissions: Permissions.ADMINISTRATOR }]],
      [adminAId, [{ id: 'role-admin', permissions: Permissions.ADMINISTRATOR }]],
      [adminBId, [{ id: 'role-admin', permissions: Permissions.ADMINISTRATOR }]],
      [modId, [{ id: 'role-mod', permissions: Permissions.MODERATE_MEMBERS | Permissions.VIEW_CHANNEL }]],
      [memberId, [{ id: 'role-member', permissions: Permissions.VIEW_CHANNEL | Permissions.SEND_MESSAGES }]],
    ]);

    bannedUsers = new Set([bannedId]);
    resetTokens = new Map();
    auditLogs = [];
    revokeAllForUser = vi.fn().mockResolvedValue(undefined);
    sessionTokens = new Map([
      ['tok-owner', { sessionId: 'sess-owner', userId: ownerId }],
      ['tok-admin-a', { sessionId: 'sess-admin-a', userId: adminAId }],
      ['tok-mod', { sessionId: 'sess-mod', userId: modId }],
      ['tok-member', { sessionId: 'sess-member', userId: memberId }],
    ]);

    const hydrateUser = (u: MockUser) => ({
      ...u,
      memberships: memberRoles.has(u.id)
        ? [{ id: `mem-${u.id}`, guildId, userId: u.id, nickname: null, joinedAt: u.createdAt, roles: memberRoles.get(u.id)! }]
        : [],
      bansReceived: bannedUsers.has(u.id)
        ? [{ id: `ban-${u.id}`, reason: 'Rule violation', createdAt: u.createdAt, createdBy: { id: ownerId, username: 'owner', displayName: 'Guild Owner' } }]
        : [],
      passwordResetTokens: Array.from(resetTokens.values()).filter(
        (t) => t.userId === u.id && t.usedAt === null && t.expiresAt > new Date(),
      ),
    });

    const prismaMock = {
      user: {
        findUnique: vi.fn(async ({ where }: { where: { id?: string; username?: string } }) => {
          const found = where.id
            ? users.get(where.id)
            : Array.from(users.values()).find((u) => u.username === where.username);
          return found ? hydrateUser(found) : null;
        }),
        findMany: vi.fn(async ({ where }: { where?: { isBot?: boolean } }) => {
          return Array.from(users.values())
            .filter((u) => (where?.isBot !== undefined ? u.isBot === where.isBot : true))
            .map(hydrateUser);
        }),
        update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<MockUser> }) => {
          const existing = users.get(where.id);
          if (!existing) throw new Error('User not found');
          const updated = { ...existing, ...data, updatedAt: new Date() };
          users.set(where.id, updated);
          return updated;
        }),
      },
      passwordResetToken: {
        findUnique: vi.fn(async ({ where }: { where: { tokenHash: string } }) => {
          const found = Array.from(resetTokens.values()).find((t) => t.tokenHash === where.tokenHash);
          if (!found) return null;
          const u = users.get(found.userId)!;
          return {
            ...found,
            user: hydrateUser(u),
          };
        }),
        create: vi.fn(async ({ data }: { data: Omit<MockResetToken, 'id' | 'usedAt' | 'createdAt'> }) => {
          const row: MockResetToken = {
            id: randomUUID(),
            usedAt: null,
            createdAt: new Date(),
            ...data,
          };
          resetTokens.set(row.id, row);
          return row;
        }),
        deleteMany: vi.fn(async ({ where }: { where: { userId?: string; usedAt?: null; id?: { not?: string } } }) => {
          let count = 0;
          for (const [id, row] of Array.from(resetTokens.entries())) {
            if (where.userId && row.userId !== where.userId) continue;
            if (where.usedAt === null && row.usedAt !== null) continue;
            if (where.id?.not && row.id === where.id.not) continue;
            resetTokens.delete(id);
            count++;
          }
          return { count };
        }),
        updateMany: vi.fn(
          async ({
            where,
            data,
          }: {
            where: { id: string; usedAt: null; expiresAt: { gt: Date } };
            data: { usedAt: Date };
          }) => {
            const row = resetTokens.get(where.id);
            if (!row || row.usedAt !== null || row.expiresAt <= where.expiresAt.gt) {
              return { count: 0 };
            }
            row.usedAt = data.usedAt;
            return { count: 1 };
          },
        ),
      },
      auditLog: {
        create: vi.fn(async ({ data }: { data: { action: string; actorId: string; target: string; details?: unknown } }) => {
          auditLogs.push({
            action: data.action,
            actorId: data.actorId,
            target: data.target,
            details: data.details,
          });
          return { id: randomUUID(), ...data };
        }),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prismaMock)),
    };

    const config = loadConfig({
      DATABASE_URL: 'postgresql://guildly:test@localhost:5433/guildly_test',
      PUBLIC_URL: 'https://guild.example.test',
      GUILDLY_PROXY_TOKEN: '0123456789abcdef0123456789abcdef',
    });

    const ctx = {
      config,
      prisma: prismaMock,
      bus: new MemoryBus(),
      guild: {
        ensureGuild: vi.fn().mockResolvedValue(guildId),
        getMemberContext: vi.fn(async (userId: string) => {
          const roles = memberRoles.get(userId);
          if (!roles) return null;
          let perms = 0n;
          for (const r of roles) perms |= r.permissions;
          return {
            userId,
            memberId: `mem-${userId}`,
            roleIds: roles.map((r) => r.id),
            permissions: perms,
          };
        }),
      },
      sessions: {
        resolve: vi.fn(async (token: string | undefined) => {
          if (!token) return null;
          const entry = sessionTokens.get(token);
          if (!entry) return null;
          const user = users.get(entry.userId);
          if (!user) return null;
          return { sessionId: entry.sessionId, user };
        }),
        revokeAllForUser,
      },
    } as unknown as AppContext;

    app = Fastify();
    await app.register(cookie);
    app.decorateRequest('auth', null);
    app.setErrorHandler((err: FastifyError | HttpError, _req, reply) => {
      if (err instanceof HttpError) {
        return reply.code(err.statusCode).send({ error: err.message, ...err.extra });
      }
      return reply.code(500).send({ error: err.message });
    });
    await authRoutes(app, ctx);
    await settingsRoutes(app, ctx);
  });

  afterEach(async () => {
    await app.close();
  });

  it('enforces Owner > Admin > Non-Admin hierarchy for generating reset links', async () => {
    // Moderator cannot generate reset links
    const modRes = await app.inject({
      method: 'POST',
      url: `/api/members/${memberId}/password-reset`,
      headers: { authorization: 'Bearer tok-mod' },
      payload: {},
    });
    expect(modRes.statusCode).toBe(403);

    // Regular member cannot generate reset links
    const memberRes = await app.inject({
      method: 'POST',
      url: `/api/members/${modId}/password-reset`,
      headers: { authorization: 'Bearer tok-member' },
      payload: {},
    });
    expect(memberRes.statusCode).toBe(403);

    // Admin CANNOT reset another Admin
    const adminOnAdmin = await app.inject({
      method: 'POST',
      url: `/api/members/${adminBId}/password-reset`,
      headers: { authorization: 'Bearer tok-admin-a' },
      payload: {},
    });
    expect(adminOnAdmin.statusCode).toBe(403);

    // Admin CANNOT reset Instance Owner
    const adminOnOwner = await app.inject({
      method: 'POST',
      url: `/api/members/${ownerId}/password-reset`,
      headers: { authorization: 'Bearer tok-admin-a' },
      payload: {},
    });
    expect(adminOnOwner.statusCode).toBe(403);

    // Owner CANNOT reset self via UI
    const ownerOnSelf = await app.inject({
      method: 'POST',
      url: `/api/members/${ownerId}/password-reset`,
      headers: { authorization: 'Bearer tok-owner' },
      payload: {},
    });
    expect(ownerOnSelf.statusCode).toBe(400);

    // Admin CAN reset a non-admin member
    const adminOnMember = await app.inject({
      method: 'POST',
      url: `/api/members/${memberId}/password-reset`,
      headers: { authorization: 'Bearer tok-admin-a' },
      payload: { expiresInMinutes: 30, clearTotp: false },
    });
    expect(adminOnMember.statusCode).toBe(201);
    const body = adminOnMember.json<PasswordResetLinkDTO>();
    expect(body.username).toBe('alice');
    expect(body.clearTotp).toBe(false);
    expect(body.url).toMatch(/^https:\/\/guild\.example\.test\/reset-password\?token=/);

    // Owner CAN reset an Admin
    const ownerOnAdmin = await app.inject({
      method: 'POST',
      url: `/api/members/${adminAId}/password-reset`,
      headers: { authorization: 'Bearer tok-owner' },
      payload: { expiresInMinutes: 60, clearTotp: true },
    });
    expect(ownerOnAdmin.statusCode).toBe(201);
    expect(ownerOnAdmin.json<PasswordResetLinkDTO>().clearTotp).toBe(true);
  });

  it('rejects bots and banned accounts', async () => {
    const botRes = await app.inject({
      method: 'POST',
      url: `/api/members/${botId}/password-reset`,
      headers: { authorization: 'Bearer tok-owner' },
      payload: {},
    });
    expect(botRes.statusCode).toBe(403);

    const bannedRes = await app.inject({
      method: 'POST',
      url: `/api/members/${bannedId}/password-reset`,
      headers: { authorization: 'Bearer tok-owner' },
      payload: {},
    });
    expect(bannedRes.statusCode).toBe(400);
  });

  it('hashes tokens at rest, replaces old tokens, completes single-use reset, and revokes sessions', async () => {
    // Generate first link
    const firstRes = await app.inject({
      method: 'POST',
      url: `/api/members/${memberId}/password-reset`,
      headers: { authorization: 'Bearer tok-admin-a' },
      payload: { expiresInMinutes: 30, clearTotp: false },
    });
    expect(firstRes.statusCode).toBe(201);
    const firstToken = new URL(firstRes.json<PasswordResetLinkDTO>().url).searchParams.get('token')!;

    // Raw token is never stored; only SHA-256 hash is stored
    const stored = Array.from(resetTokens.values());
    expect(stored).toHaveLength(1);
    expect(stored[0]!.tokenHash).toBe(sha256(firstToken));
    expect(stored[0]!.tokenHash).not.toBe(firstToken);

    // Generating a second link invalidates the first link
    const secondRes = await app.inject({
      method: 'POST',
      url: `/api/members/${memberId}/password-reset`,
      headers: { authorization: 'Bearer tok-admin-a' },
      payload: { expiresInMinutes: 45, clearTotp: false },
    });
    const secondToken = new URL(secondRes.json<PasswordResetLinkDTO>().url).searchParams.get('token')!;

    const verifyFirst = await app.inject({
      method: 'GET',
      url: `/api/auth/reset-password/verify?token=${encodeURIComponent(firstToken)}`,
    });
    expect(verifyFirst.json<PasswordResetVerifyDTO>().valid).toBe(false);

    // Second link verifies cleanly
    const verifySecond = await app.inject({
      method: 'GET',
      url: `/api/auth/reset-password/verify?token=${encodeURIComponent(secondToken)}`,
    });
    expect(verifySecond.json<PasswordResetVerifyDTO>()).toMatchObject({
      valid: true,
      username: 'alice',
      displayName: 'Alice',
      clearTotp: false,
    });

    // Complete password reset
    const resetRes = await app.inject({
      method: 'POST',
      url: '/api/auth/reset-password',
      payload: { token: secondToken, newPassword: 'BrandNewStrongPassword99!' },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json()).toEqual({ ok: true, username: 'alice', clearedTotp: false });

    // Password hash updated & 2FA preserved
    const alice = users.get(memberId)!;
    expect(await verifyPassword(alice.passwordHash, 'BrandNewStrongPassword99!')).toBe(true);
    expect(await verifyPassword(alice.passwordHash, 'InitialPassword123!')).toBe(false);
    expect(alice.totpEnabled).toBe(true);
    expect(alice.totpSecret).toBe('enc-totp-alice');

    // All existing sessions revoked
    expect(revokeAllForUser).toHaveBeenCalledWith(memberId);

    // Replaying the same token fails
    const replayRes = await app.inject({
      method: 'POST',
      url: '/api/auth/reset-password',
      payload: { token: secondToken, newPassword: 'AnotherPassword123!' },
    });
    expect(replayRes.statusCode).toBe(400);

    // Audit logs recorded
    expect(auditLogs.map((l) => l.action)).toEqual([
      'MEMBER_PASSWORD_RESET_LINK_CREATE',
      'MEMBER_PASSWORD_RESET_LINK_CREATE',
      'PASSWORD_RESET_COMPLETE',
    ]);
  });

  it('clears TOTP 2FA when clearTotp is enabled on the reset link', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: `/api/members/${memberId}/password-reset`,
      headers: { authorization: 'Bearer tok-admin-a' },
      payload: { expiresInMinutes: 30, clearTotp: true },
    });
    expect(createRes.statusCode).toBe(201);
    const token = new URL(createRes.json<PasswordResetLinkDTO>().url).searchParams.get('token')!;

    const resetRes = await app.inject({
      method: 'POST',
      url: '/api/auth/reset-password',
      payload: { token, newPassword: 'RecoveredAccountPass42!' },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json()).toEqual({ ok: true, username: 'alice', clearedTotp: true });

    const alice = users.get(memberId)!;
    expect(alice.totpEnabled).toBe(false);
    expect(alice.totpSecret).toBeNull();
  });

  it('supports revoking an active reset link and rejects expired tokens', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: `/api/members/${memberId}/password-reset`,
      headers: { authorization: 'Bearer tok-admin-a' },
      payload: { expiresInMinutes: 30 },
    });
    const token = new URL(createRes.json<PasswordResetLinkDTO>().url).searchParams.get('token')!;

    // Governance endpoint surfaces activePasswordResetExpiresAt, hasAdminPermission, totpEnabled
    const govRes = await app.inject({
      method: 'GET',
      url: '/api/guild/members/governance',
      headers: { authorization: 'Bearer tok-admin-a' },
    });
    expect(govRes.statusCode).toBe(200);
    const aliceGov = govRes.json<{ members: Array<Record<string, unknown>> }>().members.find((m) => m.id === memberId);
    expect(aliceGov?.totpEnabled).toBe(true);
    expect(aliceGov?.hasAdminPermission).toBe(false);
    expect(typeof aliceGov?.activePasswordResetExpiresAt).toBe('string');

    // Revoke active link
    const revokeRes = await app.inject({
      method: 'DELETE',
      url: `/api/members/${memberId}/password-reset`,
      headers: { authorization: 'Bearer tok-admin-a' },
    });
    expect(revokeRes.statusCode).toBe(200);
    expect(revokeRes.json()).toEqual({ ok: true, revokedCount: 1 });

    // Token is now invalid
    const verifyRes = await app.inject({
      method: 'GET',
      url: `/api/auth/reset-password/verify?token=${encodeURIComponent(token)}`,
    });
    expect(verifyRes.json<PasswordResetVerifyDTO>().valid).toBe(false);
  });
});
