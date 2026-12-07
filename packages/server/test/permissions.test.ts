import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { describe, expect, it, vi } from 'vitest';
import {
  ALL_PERMISSIONS,
  DEFAULT_AI_AGENT_PERMISSIONS,
  DEFAULT_INITIATE_PERMISSIONS,
  DEFAULT_MEMBER_PERMISSIONS,
  DEFAULT_MODERATOR_PERMISSIONS,
  PERMISSION_DESCRIPTORS,
  Permissions,
  compareRolesByPriority,
  hasPermission,
  isCustomRole,
  serializePermissions,
} from '@guildly/shared';
import { HttpError } from '../src/http/auth';
import { roleRoutes } from '../src/http/routes/roles';
import { GuildService } from '../src/services/guild';

describe('Permissions bitfield & role lifecycle guarantees', () => {
  it('assigns unique power-of-two bits for every descriptor and removes retired flags', () => {
    const record = Permissions as Record<string, bigint>;
    expect(record.EMBED_LINKS).toBeUndefined();
    expect(record.PLAY_VOICE_MUSIC).toBeUndefined();
    expect(record.KICK_MEMBERS).toBeUndefined();
    expect(record.BAN_MEMBERS).toBeUndefined();

    expect(Permissions.MANAGE_VOICE_MUSIC).toBe(1n << 18n);
    expect(Permissions.MODERATE_MEMBERS).toBe(1n << 19n);
    expect(Permissions.MANAGE_CANVAS).toBe(1n << 23n);

    const bits = Object.values(Permissions);
    const uniqueBits = new Set(bits);
    expect(uniqueBits.size).toBe(bits.length);
    for (const bit of bits) {
      expect(bit & (bit - 1n)).toBe(0n);
    }

    const descriptorKeys = new Set(PERMISSION_DESCRIPTORS.map((d) => d.key));
    expect(descriptorKeys.size).toBe(Object.keys(Permissions).length);
    for (const desc of PERMISSION_DESCRIPTORS) {
      expect(Permissions[desc.key]).toBe(desc.bit);
      expect((ALL_PERMISSIONS & desc.bit) === desc.bit).toBe(true);
    }
  });

  it('scopes Initiate, Member, Moderator, and AI Agent default permission bitfields accurately', () => {
    expect(DEFAULT_INITIATE_PERMISSIONS).toBe(
      Permissions.VIEW_CHANNEL |
        Permissions.SEND_MESSAGES |
        Permissions.INTERACT_WIDGETS |
        Permissions.CONNECT_VOICE |
        Permissions.SPEAK_VOICE,
    );
    expect(hasPermission(DEFAULT_INITIATE_PERMISSIONS, Permissions.ATTACH_FILES)).toBe(false);
    expect(hasPermission(DEFAULT_INITIATE_PERMISSIONS, Permissions.TRIGGER_AI_BOTS)).toBe(false);
    expect(hasPermission(DEFAULT_INITIATE_PERMISSIONS, Permissions.CREATE_INVITES)).toBe(false);
    expect(hasPermission(DEFAULT_INITIATE_PERMISSIONS, Permissions.STREAM_VIDEO)).toBe(false);
    expect(hasPermission(DEFAULT_INITIATE_PERMISSIONS, Permissions.USE_SOUNDBOARD)).toBe(false);
    expect(hasPermission(DEFAULT_INITIATE_PERMISSIONS, Permissions.MANAGE_VOICE_MUSIC)).toBe(false);
    expect(hasPermission(DEFAULT_INITIATE_PERMISSIONS, Permissions.MANAGE_CALENDAR)).toBe(false);

    expect(DEFAULT_MEMBER_PERMISSIONS).toBe(
      DEFAULT_INITIATE_PERMISSIONS |
        Permissions.USE_SOUNDBOARD |
        Permissions.MANAGE_VOICE_MUSIC |
        Permissions.STREAM_VIDEO |
        Permissions.CREATE_INVITES |
        Permissions.TRIGGER_AI_BOTS |
        Permissions.ATTACH_FILES |
        Permissions.MANAGE_CALENDAR,
    );
    expect(hasPermission(DEFAULT_MEMBER_PERMISSIONS, Permissions.MANAGE_CHANNELS)).toBe(false);
    expect(hasPermission(DEFAULT_MEMBER_PERMISSIONS, Permissions.MANAGE_ROLES)).toBe(false);
    expect(hasPermission(DEFAULT_MEMBER_PERMISSIONS, Permissions.MANAGE_MESSAGES)).toBe(false);
    expect(hasPermission(DEFAULT_MEMBER_PERMISSIONS, Permissions.MANAGE_CANVAS)).toBe(false);
    expect(hasPermission(DEFAULT_MEMBER_PERMISSIONS, Permissions.MANAGE_WEBHOOKS)).toBe(false);
    expect(hasPermission(DEFAULT_MEMBER_PERMISSIONS, Permissions.MODERATE_MEMBERS)).toBe(false);
    expect(hasPermission(DEFAULT_MEMBER_PERMISSIONS, Permissions.MANAGE_SOUNDBOARD)).toBe(false);
    expect(hasPermission(DEFAULT_MEMBER_PERMISSIONS, Permissions.MANAGE_EMOJIS)).toBe(false);

    expect(DEFAULT_MODERATOR_PERMISSIONS).toBe(
      DEFAULT_MEMBER_PERMISSIONS |
        Permissions.MANAGE_CHANNELS |
        Permissions.MANAGE_ROLES |
        Permissions.MANAGE_MESSAGES |
        Permissions.MANAGE_CANVAS |
        Permissions.MANAGE_WEBHOOKS |
        Permissions.MODERATE_MEMBERS |
        Permissions.MANAGE_SOUNDBOARD |
        Permissions.MANAGE_EMOJIS,
    );
    expect(hasPermission(DEFAULT_MODERATOR_PERMISSIONS, Permissions.MANAGE_GUILD)).toBe(false);
    expect(hasPermission(DEFAULT_MODERATOR_PERMISSIONS, Permissions.ADMINISTRATOR)).toBe(false);
    expect(hasPermission(DEFAULT_MODERATOR_PERMISSIONS, Permissions.MANAGE_BOTS)).toBe(false);

    expect(DEFAULT_AI_AGENT_PERMISSIONS).toBe(
      Permissions.VIEW_CHANNEL | Permissions.SEND_MESSAGES,
    );

    const starterRoles = [
      { name: 'Initiate', position: 0, isDefault: true },
      { name: 'Member', position: 10, isDefault: false },
      { name: 'VIP', position: 15, isDefault: false },
      { name: 'Moderator', position: 20, isDefault: false },
      { name: 'AI Agent', position: 50, isDefault: false },
      { name: 'Admin', position: 100, isDefault: false },
    ];
    expect([...starterRoles].sort(compareRolesByPriority).map((r) => r.name)).toEqual([
      'Admin',
      'Moderator',
      'VIP',
      'Member',
      'AI Agent',
      'Initiate',
    ]);
    expect(starterRoles.filter(isCustomRole).map((r) => r.name)).toEqual(['VIP']);
  });

  it('does not overwrite existing Member role permissions on server boot in ensureDefaultVoiceChannel', async () => {
    const roleUpdate = vi.fn();
    const roleFindFirst = vi.fn();
    const mockPrisma = {
      role: {
        findFirst: roleFindFirst,
        update: roleUpdate,
      },
      channel: {
        findFirst: vi.fn().mockResolvedValue({ id: 'ch-voice-1', type: 'VOICE_STAGE' }),
      },
    } as any;

    const service = new GuildService(mockPrisma, {} as any, {} as any);
    await service.ensureDefaultVoiceChannel('guild-1');

    expect(roleFindFirst).not.toHaveBeenCalled();
    expect(roleUpdate).not.toHaveBeenCalled();
  });

  it('assigns distinct positions on POST /api/roles and reorders custom roles via PATCH /api/roles/reorder', async () => {
    const guildId = '11111111-1111-4111-8111-111111111111';
    const roleAdminId = '22222222-2222-4222-8222-222222222221';
    const roleAiId = '22222222-2222-4222-8222-222222222222';
    const roleMemberId = '22222222-2222-4222-8222-222222222223';
    const roleInitiateId = '22222222-2222-4222-8222-222222222224';
    const roleModeratorId = '22222222-2222-4222-8222-222222222225';
    const roleAId = '33333333-3333-4333-8333-333333333331';
    const roleBId = '33333333-3333-4333-8333-333333333332';
    const roleCId = '33333333-3333-4333-8333-333333333333';

    const storeRoles = [
      {
        id: roleAdminId,
        guildId,
        name: 'Admin',
        color: '#f43f5e',
        position: 100,
        permissions: ALL_PERMISSIONS,
        isDefault: false,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      },
      {
        id: roleAiId,
        guildId,
        name: 'AI Agent',
        color: '#a855f7',
        position: 50,
        permissions: DEFAULT_AI_AGENT_PERMISSIONS,
        isDefault: false,
        createdAt: new Date('2026-01-01T00:00:01Z'),
      },
      {
        id: roleModeratorId,
        guildId,
        name: 'Moderator',
        color: '#f59e0b',
        position: 20,
        permissions: DEFAULT_MODERATOR_PERMISSIONS,
        isDefault: false,
        createdAt: new Date('2026-01-01T00:00:02Z'),
      },
      {
        id: roleMemberId,
        guildId,
        name: 'Member',
        color: '#10b981',
        position: 10,
        permissions: DEFAULT_MEMBER_PERMISSIONS,
        isDefault: false,
        createdAt: new Date('2026-01-01T00:00:03Z'),
      },
      {
        id: roleInitiateId,
        guildId,
        name: 'Initiate',
        color: '#94a3b8',
        position: 0,
        permissions: DEFAULT_INITIATE_PERMISSIONS,
        isDefault: true,
        createdAt: new Date('2026-01-01T00:00:04Z'),
      },
    ];

    let createdCounter = 0;
    const busPublish = vi.fn().mockResolvedValue(undefined);
    const mockPrisma = {
      role: {
        findUnique: vi.fn().mockImplementation(({ where }: any) => {
          if (where.guildId_name) {
            return Promise.resolve(
              storeRoles.find((r) => r.guildId === where.guildId_name.guildId && r.name === where.guildId_name.name) ??
                null,
            );
          }
          return Promise.resolve(storeRoles.find((r) => r.id === where.id) ?? null);
        }),
        findMany: vi.fn().mockImplementation(({ where }: any) => {
          let result = [...storeRoles];
          if (where?.isDefault === false) {
            result = result.filter((r) => !r.isDefault);
          }
          if (where?.name?.notIn) {
            result = result.filter((r) => !where.name.notIn.includes(r.name));
          }
          result.sort((a, b) => b.position - a.position || a.createdAt.getTime() - b.createdAt.getTime());
          return Promise.resolve(result);
        }),
        create: vi.fn().mockImplementation(({ data }: any) => {
          const id = createdCounter === 0 ? roleAId : createdCounter === 1 ? roleBId : roleCId;
          createdCounter++;
          const created = {
            id,
            guildId: data.guildId,
            name: data.name,
            color: data.color,
            position: data.position,
            permissions: data.permissions,
            isDefault: false,
            createdAt: new Date(Date.now() + createdCounter * 1000),
          };
          storeRoles.push(created);
          return Promise.resolve(created);
        }),
        update: vi.fn().mockImplementation(({ where, data }: any) => {
          const target = storeRoles.find((r) => r.id === where.id);
          if (!target) throw new Error('Role not found');
          if (data.position !== undefined) target.position = data.position;
          return Promise.resolve(target);
        }),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
      },
      $transaction: vi.fn().mockImplementation((ops: Promise<unknown>[]) => Promise.all(ops)),
    };

    const mockCtx = {
      prisma: mockPrisma,
      bus: { publish: busPublish },
      sessions: {
        resolve: vi.fn().mockResolvedValue({
          user: { id: 'admin-user-1', username: 'admin' },
          sessionId: 'sess-1',
        }),
      },
      guild: {
        ensureGuild: vi.fn().mockResolvedValue(guildId),
        getMemberContext: vi.fn().mockResolvedValue({
          userId: 'admin-user-1',
          memberId: 'mem-1',
          roleIds: [roleAdminId],
          permissions: ALL_PERMISSIONS,
        }),
      },
    } as any;

    const app = Fastify();
    await app.register(cookie);
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof HttpError) {
        return reply.code(err.statusCode).send({ error: err.message, ...err.extra });
      }
      return reply.code(500).send({ error: err instanceof Error ? err.message : 'Internal server error' });
    });
    await roleRoutes(app, mockCtx);

    const createA = await app.inject({
      method: 'POST',
      url: '/api/roles',
      headers: { authorization: 'Bearer tok' },
      payload: { name: 'Agent Creator', color: '#6366f1', permissions: serializePermissions(DEFAULT_MEMBER_PERMISSIONS) },
    });
    expect(createA.statusCode).toBe(201);
    const bodyA = createA.json();

    const createB = await app.inject({
      method: 'POST',
      url: '/api/roles',
      headers: { authorization: 'Bearer tok' },
      payload: { name: 'Guilder', color: '#10b981', permissions: serializePermissions(DEFAULT_MEMBER_PERMISSIONS) },
    });
    expect(createB.statusCode).toBe(201);
    const bodyB = createB.json();

    expect(bodyA.role.position).not.toBe(bodyB.role.position);
    expect(bodyA.role.position).toBeGreaterThanOrEqual(1);
    expect(bodyB.role.position).toBeLessThan(50);

    // Reject incomplete role list or duplicates
    const badIncomplete = await app.inject({
      method: 'PATCH',
      url: '/api/roles/reorder',
      headers: { authorization: 'Bearer tok' },
      payload: { roleIds: [roleAId] },
    });
    expect(badIncomplete.statusCode).toBe(400);

    const badDuplicate = await app.inject({
      method: 'PATCH',
      url: '/api/roles/reorder',
      headers: { authorization: 'Bearer tok' },
      payload: { roleIds: [roleAId, roleAId] },
    });
    expect(badDuplicate.statusCode).toBe(400);

    const badBuiltin = await app.inject({
      method: 'PATCH',
      url: '/api/roles/reorder',
      headers: { authorization: 'Bearer tok' },
      payload: { roleIds: [roleModeratorId, roleMemberId, roleBId, roleAId] },
    });
    expect(badBuiltin.statusCode).toBe(400);

    // Reorder so Guilder (roleBId) is higher priority than Agent Creator (roleAId)
    const reorderRes = await app.inject({
      method: 'PATCH',
      url: '/api/roles/reorder',
      headers: { authorization: 'Bearer tok' },
      payload: { roleIds: [roleBId, roleAId] },
    });
    expect(reorderRes.statusCode).toBe(200);
    const reordered = reorderRes.json().roles as Array<{ id: string; name: string; position: number }>;
    const guilder = reordered.find((r) => r.id === roleBId)!;
    const creator = reordered.find((r) => r.id === roleAId)!;
    expect(guilder.position).toBeGreaterThan(creator.position);
    expect(guilder.position).toBeLessThan(50);
    expect(creator.position).toBeGreaterThanOrEqual(1);

    expect(busPublish).toHaveBeenCalledWith(
      expect.objectContaining({
        op: 'ROLES_REORDER',
        d: { roles: expect.any(Array) },
        audience: { type: 'all' },
      }),
    );

    // Creating a 3rd role afterwards still gets a unique position in 1..49
    const createC = await app.inject({
      method: 'POST',
      url: '/api/roles',
      headers: { authorization: 'Bearer tok' },
      payload: { name: 'Veteran', color: '#f59e0b', permissions: serializePermissions(DEFAULT_MEMBER_PERMISSIONS) },
    });
    expect(createC.statusCode).toBe(201);
    const bodyC = createC.json();
    expect(new Set([guilder.position, creator.position, bodyC.role.position]).size).toBe(3);

    await app.close();
  });

  it('rejects manual role updates for AI agents and excludes AI Agent role from human members', async () => {
    const guildId = '11111111-1111-4111-8111-111111111111';
    const adminUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    const humanUserId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
    const botUserId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';
    const roleAdminId = '22222222-2222-4222-8222-222222222221';
    const roleAiId = '22222222-2222-4222-8222-222222222222';
    const roleMemberId = '22222222-2222-4222-8222-222222222223';
    const roleInitiateId = '22222222-2222-4222-8222-222222222224';

    const storeRoles = [
      { id: roleAdminId, guildId, name: 'Admin', isDefault: false },
      { id: roleAiId, guildId, name: 'AI Agent', isDefault: false },
      { id: roleMemberId, guildId, name: 'Member', isDefault: false },
      { id: roleInitiateId, guildId, name: 'Initiate', isDefault: true },
    ];

    const humanMember = {
      id: 'gm-human',
      guildId,
      userId: humanUserId,
      user: { id: humanUserId, username: 'bob', isInstanceAdmin: false, isBot: false },
      roleIds: [roleInitiateId],
    };
    const botMember = {
      id: 'gm-bot',
      guildId,
      userId: botUserId,
      user: { id: botUserId, username: 'guildly-ai', isInstanceAdmin: false, isBot: true },
      roleIds: [roleAiId],
    };

    const memberUpdate = vi.fn().mockImplementation(({ where, data }: any) => {
      if (where.id === humanMember.id) {
        humanMember.roleIds = data.roles.set.map((r: { id: string }) => r.id);
      }
      return Promise.resolve({});
    });

    const mockCtx = {
      prisma: {
        guildMember: {
          findUnique: vi.fn().mockImplementation(({ where }: any) => {
            const uid = where.guildId_userId?.userId;
            if (uid === humanUserId) return Promise.resolve(humanMember);
            if (uid === botUserId) return Promise.resolve(botMember);
            return Promise.resolve(null);
          }),
          update: memberUpdate,
        },
        role: {
          findMany: vi.fn().mockImplementation(({ where }: any) => {
            const excludedName = where?.name?.not;
            const orClauses = (where?.OR ?? []) as Array<Record<string, any>>;
            return Promise.resolve(
              storeRoles.filter((r) => {
                if (excludedName && r.name === excludedName) return false;
                return orClauses.some((clause) => {
                  if (clause.isDefault && r.isDefault) return true;
                  if (clause.name && r.name === clause.name) return true;
                  if (clause.id?.in && clause.id.in.includes(r.id)) return true;
                  return false;
                });
              }),
            );
          }),
        },
        auditLog: {
          create: vi.fn().mockResolvedValue({ id: 'audit-2' }),
        },
      },
      bus: { publish: vi.fn().mockResolvedValue(undefined) },
      sessions: {
        resolve: vi.fn().mockResolvedValue({
          user: { id: adminUserId, username: 'admin' },
          sessionId: 'sess-1',
        }),
      },
      guild: {
        ensureGuild: vi.fn().mockResolvedValue(guildId),
        getMemberContext: vi.fn().mockResolvedValue({
          userId: adminUserId,
          memberId: 'mem-admin',
          roleIds: [roleAdminId],
          permissions: ALL_PERMISSIONS,
        }),
        getMemberDTO: vi.fn().mockImplementation((uid: string) =>
          Promise.resolve(
            uid === humanUserId
              ? {
                  userId: humanUserId,
                  user: {
                    id: humanUserId,
                    username: 'bob',
                    displayName: 'Bob',
                    avatarUrl: null,
                    isBot: false,
                  },
                  nickname: null,
                  roleIds: humanMember.roleIds,
                  joinedAt: new Date().toISOString(),
                  status: 'online',
                }
              : null,
          ),
        ),
      },
    } as any;

    const app = Fastify();
    await app.register(cookie);
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof HttpError) {
        return reply.code(err.statusCode).send({ error: err.message, ...err.extra });
      }
      return reply.code(500).send({ error: err instanceof Error ? err.message : 'Internal server error' });
    });
    await roleRoutes(app, mockCtx);

    const botRes = await app.inject({
      method: 'PUT',
      url: `/api/members/${botUserId}/roles`,
      headers: { authorization: 'Bearer tok' },
      payload: { roleIds: [roleAdminId] },
    });
    expect(botRes.statusCode).toBe(400);
    expect(memberUpdate).not.toHaveBeenCalled();

    const humanRes = await app.inject({
      method: 'PUT',
      url: `/api/members/${humanUserId}/roles`,
      headers: { authorization: 'Bearer tok' },
      payload: { roleIds: [roleAiId, roleMemberId] },
    });
    expect(humanRes.statusCode).toBe(200);
    expect(humanMember.roleIds).toContain(roleInitiateId);
    expect(humanMember.roleIds).toContain(roleMemberId);
    expect(humanMember.roleIds).not.toContain(roleAiId);

    await app.close();
  });

  it('upgrades legacy 3-role guilds in ensureBuiltinRoles without overwriting already-upgraded guilds', async () => {
    const guildId = '11111111-1111-4111-8111-111111111111';
    const rolesStore = [
      {
        id: 'r-admin',
        guildId,
        name: 'Admin',
        color: '#f43f5e',
        position: 100,
        permissions: ALL_PERMISSIONS,
        isDefault: false,
      },
      {
        id: 'r-ai',
        guildId,
        name: 'AI Agent',
        color: '#a855f7',
        position: 50,
        permissions: DEFAULT_AI_AGENT_PERMISSIONS,
        isDefault: false,
      },
      {
        id: 'r-member',
        guildId,
        name: 'Member',
        color: '#94a3b8',
        position: 0,
        permissions: DEFAULT_INITIATE_PERMISSIONS,
        isDefault: true,
      },
    ];
    const membersStore = [
      { id: 'm-human', guildId, isBot: false, roleIds: ['r-member'] },
      { id: 'm-bot', guildId, isBot: true, roleIds: ['r-ai', 'r-member'] },
    ];

    const tx = {
      role: {
        update: vi.fn().mockImplementation(({ where, data }: any) => {
          const role = rolesStore.find((r) => r.id === where.id)!;
          if (data.isDefault !== undefined) role.isDefault = data.isDefault;
          if (data.position !== undefined) role.position = data.position;
          if (data.color !== undefined) role.color = data.color;
          if (data.permissions !== undefined) role.permissions = data.permissions;
          if (data.members?.connect) {
            for (const c of data.members.connect as Array<{ id: string }>) {
              const m = membersStore.find((mem) => mem.id === c.id);
              if (m && !m.roleIds.includes(role.id)) m.roleIds.push(role.id);
            }
          }
          return Promise.resolve(role);
        }),
        updateMany: vi.fn().mockImplementation(({ where, data }: any) => {
          for (const r of rolesStore) {
            const notExcluded = !where.name?.not || r.name !== where.name.not;
            if (r.guildId === where.guildId && notExcluded && (!where.isDefault || r.isDefault)) {
              r.isDefault = data.isDefault;
            }
          }
          return Promise.resolve({ count: 1 });
        }),
        create: vi.fn().mockImplementation(({ data }: any) => {
          const created = { id: `r-${data.name.toLowerCase()}`, ...data };
          rolesStore.push(created);
          return Promise.resolve(created);
        }),
        upsert: vi.fn().mockImplementation(({ where, create, update }: any) => {
          const existing = rolesStore.find(
            (r) => r.guildId === where.guildId_name.guildId && r.name === where.guildId_name.name,
          );
          if (existing) {
            Object.assign(existing, update);
            return Promise.resolve(existing);
          }
          const created = { id: `r-${create.name.toLowerCase()}`, ...create };
          rolesStore.push(created);
          return Promise.resolve(created);
        }),
      },
      guildMember: {
        findMany: vi.fn().mockImplementation(({ where }: any) => {
          return Promise.resolve(
            membersStore
              .filter((m) => m.guildId === where.guildId && m.isBot === where.user.isBot)
              .map((m) => ({ id: m.id })),
          );
        }),
        update: vi.fn().mockImplementation(({ where, data }: any) => {
          const m = membersStore.find((mem) => mem.id === where.id)!;
          if (data.roles?.set) {
            m.roleIds = data.roles.set.map((r: { id: string }) => r.id);
          }
          return Promise.resolve(m);
        }),
      },
    };

    const $transaction = vi.fn().mockImplementation((fn: (client: typeof tx) => Promise<void>) => fn(tx));
    const mockPrisma = {
      role: {
        findMany: vi.fn().mockImplementation(() => Promise.resolve([...rolesStore])),
      },
      $transaction,
    } as any;

    const service = new GuildService(mockPrisma, {} as any, {} as any);
    await service.ensureBuiltinRoles(guildId);

    expect($transaction).toHaveBeenCalledTimes(1);
    const initiate = rolesStore.find((r) => r.name === 'Initiate')!;
    const member = rolesStore.find((r) => r.name === 'Member')!;
    const moderator = rolesStore.find((r) => r.name === 'Moderator')!;

    expect(initiate.isDefault).toBe(true);
    expect(initiate.permissions).toBe(DEFAULT_INITIATE_PERMISSIONS);
    expect(member.isDefault).toBe(false);
    expect(member.position).toBe(10);
    expect(member.permissions).toBe(DEFAULT_MEMBER_PERMISSIONS);
    expect(moderator.isDefault).toBe(false);
    expect(moderator.position).toBe(20);
    expect(moderator.permissions).toBe(DEFAULT_MODERATOR_PERMISSIONS);

    expect(membersStore.find((m) => m.id === 'm-human')!.roleIds).toContain(initiate.id);
    expect(membersStore.find((m) => m.id === 'm-bot')!.roleIds).toEqual(['r-ai']);

    // Second call is a no-op once all 5 roles match
    await service.ensureBuiltinRoles(guildId);
    expect($transaction).toHaveBeenCalledTimes(1);

    // If Initiate exists but Member/Moderator have outdated permissions, ensureBuiltinRoles reconciles them
    initiate.permissions = 0n;
    member.permissions = DEFAULT_INITIATE_PERMISSIONS;
    moderator.permissions = DEFAULT_INITIATE_PERMISSIONS;
    await service.ensureBuiltinRoles(guildId);
    expect($transaction).toHaveBeenCalledTimes(2);
    expect(initiate.permissions).toBe(DEFAULT_INITIATE_PERMISSIONS);
    expect(member.permissions).toBe(DEFAULT_MEMBER_PERMISSIONS);
    expect(moderator.permissions).toBe(DEFAULT_MODERATOR_PERMISSIONS);
  });

  it('prevents deleting or renaming built-in Admin, Moderator, Member, Initiate, and AI Agent roles', async () => {
    const guildId = '11111111-1111-4111-8111-111111111111';
    const roleAdminId = '22222222-2222-4222-8222-222222222221';
    const roleModeratorId = '22222222-2222-4222-8222-222222222225';
    const roleMemberId = '22222222-2222-4222-8222-222222222223';
    const roleInitiateId = '22222222-2222-4222-8222-222222222224';
    const roleAiId = '22222222-2222-4222-8222-222222222222';

    const storeRoles = [
      { id: roleAdminId, guildId, name: 'Admin', color: '#f43f5e', position: 100, permissions: ALL_PERMISSIONS, isDefault: false },
      { id: roleModeratorId, guildId, name: 'Moderator', color: '#f59e0b', position: 20, permissions: DEFAULT_MODERATOR_PERMISSIONS, isDefault: false },
      { id: roleMemberId, guildId, name: 'Member', color: '#10b981', position: 10, permissions: DEFAULT_MEMBER_PERMISSIONS, isDefault: false },
      { id: roleInitiateId, guildId, name: 'Initiate', color: '#94a3b8', position: 0, permissions: DEFAULT_INITIATE_PERMISSIONS, isDefault: true },
      { id: roleAiId, guildId, name: 'AI Agent', color: '#a855f7', position: 50, permissions: DEFAULT_AI_AGENT_PERMISSIONS, isDefault: false },
    ];

    const roleDelete = vi.fn();
    const roleUpdate = vi.fn().mockImplementation(({ where, data }: any) => {
      const target = storeRoles.find((r) => r.id === where.id)!;
      Object.assign(target, data);
      return Promise.resolve(target);
    });

    const mockCtx = {
      prisma: {
        role: {
          findUnique: vi.fn().mockImplementation(({ where }: any) =>
            Promise.resolve(storeRoles.find((r) => r.id === where.id) ?? null),
          ),
          delete: roleDelete,
          update: roleUpdate,
        },
        auditLog: {
          create: vi.fn().mockResolvedValue({ id: 'audit-3' }),
        },
      },
      bus: { publish: vi.fn().mockResolvedValue(undefined) },
      sessions: {
        resolve: vi.fn().mockResolvedValue({
          user: { id: 'admin-user-1', username: 'admin' },
          sessionId: 'sess-1',
        }),
      },
      guild: {
        ensureGuild: vi.fn().mockResolvedValue(guildId),
        getMemberContext: vi.fn().mockResolvedValue({
          userId: 'admin-user-1',
          memberId: 'mem-1',
          roleIds: [roleAdminId],
          permissions: ALL_PERMISSIONS,
        }),
      },
    } as any;

    const app = Fastify();
    await app.register(cookie);
    app.setErrorHandler((err, _req, reply) => {
      if (err instanceof HttpError) {
        return reply.code(err.statusCode).send({ error: err.message, ...err.extra });
      }
      return reply.code(500).send({ error: err instanceof Error ? err.message : 'Internal server error' });
    });
    await roleRoutes(app, mockCtx);

    for (const id of [roleAdminId, roleModeratorId, roleMemberId, roleInitiateId, roleAiId]) {
      const delRes = await app.inject({
        method: 'DELETE',
        url: `/api/roles/${id}`,
        headers: { authorization: 'Bearer tok' },
      });
      expect(delRes.statusCode).toBe(400);
    }
    expect(roleDelete).not.toHaveBeenCalled();

    const renameMod = await app.inject({
      method: 'PATCH',
      url: `/api/roles/${roleModeratorId}`,
      headers: { authorization: 'Bearer tok' },
      payload: { name: 'Renamed Mod', position: 45 },
    });
    expect(renameMod.statusCode).toBe(200);
    expect(renameMod.json().role.name).toBe('Moderator');
    expect(renameMod.json().role.position).toBe(20);

    const renameMem = await app.inject({
      method: 'PATCH',
      url: `/api/roles/${roleMemberId}`,
      headers: { authorization: 'Bearer tok' },
      payload: { name: 'Renamed Member', position: 45 },
    });
    expect(renameMem.statusCode).toBe(200);
    expect(renameMem.json().role.name).toBe('Member');
    expect(renameMem.json().role.position).toBe(10);

    await app.close();
  });
});
