import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  totpCodeSchema,
  type PasswordResetVerifyDTO,
} from '@guildly/shared';
import type { AppContext } from '../../context';
import { sha256 } from '../../auth/crypto';
import { hashPassword, needsRehash, verifyDummyPassword, verifyPassword } from '../../auth/password';
import { buildTotpProvisioning, encryptTotpSecret, generateTotpSecret, verifyTotp } from '../../auth/totp';
import { isInviteSignatureValid } from '../../auth/invites';
import { recordAuditLog } from '../../services/audit';
import { toSelfUser } from '../../services/serializers';
import { HttpError, SESSION_COOKIE, getRequestToken, makeAuthGuards, parse, sessionCookieOptions } from '../auth';

/** Arbitrary constant for pg_advisory_xact_lock during registration. */
const REGISTRATION_LOCK = 774_211;

export async function authRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requireAuth } = makeAuthGuards(ctx);
  const strictLimit = { rateLimit: { max: 10, timeWindow: '15 minutes' } };

  app.post('/api/auth/register', { config: strictLimit }, async (req, reply) => {
    const input = parse(registerSchema, req.body);
    const guildId = await ctx.guild.ensureGuild();

    if (input.inviteCode && !isInviteSignatureValid(ctx.keys.invite, input.inviteCode)) {
      throw new HttpError(400, 'Invalid invite code');
    }

    const passwordHash = await hashPassword(input.password);

    const { user, member } = await ctx.prisma.$transaction(async (tx) => {
      // Serialize registrations so two simultaneous "first users" can't both become owner.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REGISTRATION_LOCK})`;

      const humanCount = await tx.user.count({ where: { isBot: false } });
      const isFirstUser = humanCount === 0;

      if (!isFirstUser && ctx.config.registration === 'invite') {
        if (!input.inviteCode) throw new HttpError(403, 'An invite code is required to join this guild');
        const now = new Date();
        const invite = await tx.invite.findUnique({ where: { code: input.inviteCode } });
        if (
          !invite ||
          invite.guildId !== guildId ||
          invite.revokedAt ||
          (invite.expiresAt && invite.expiresAt <= now)
        ) {
          throw new HttpError(403, 'This invite is invalid or has expired');
        }
        // Atomic use-count increment guarded against races on maxUses.
        const claimed = await tx.invite.updateMany({
          where: { id: invite.id, ...(invite.maxUses !== null ? { uses: { lt: invite.maxUses } } : {}) },
          data: { uses: { increment: 1 } },
        });
        if (claimed.count === 0) throw new HttpError(403, 'This invite has reached its usage limit');
      }

      const taken = await tx.user.findUnique({ where: { username: input.username }, select: { id: true } });
      if (taken) throw new HttpError(409, 'That username is taken');

      const user = await tx.user.create({
        data: {
          username: input.username,
          displayName: input.displayName,
          passwordHash,
          isInstanceAdmin: isFirstUser,
        },
      });
      const member = await ctx.guild.addMember(user, tx);
      return { user, member };
    });

    const { token } = await ctx.sessions.create(user.id, { userAgent: req.headers['user-agent'], ipAddress: req.ip });
    reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions(ctx, req));

    const memberDto = await ctx.guild.getMemberDTO(member.userId);
    if (memberDto) await ctx.bus.publish({ op: 'MEMBER_JOIN', d: { member: memberDto }, audience: { type: 'all' } });

    return reply.code(201).send({ user: toSelfUser(user) });
  });

  app.post('/api/auth/login', { config: strictLimit }, async (req, reply) => {
    const input = parse(loginSchema, req.body);
    const user = await ctx.prisma.user.findUnique({ where: { username: input.username } });

    const ok = user && !user.isBot ? await verifyPassword(user.passwordHash, input.password) : await verifyDummyPassword(input.password);
    if (!user || !ok) throw new HttpError(401, 'Invalid username or password');

    const guildId = await ctx.guild.ensureGuild();
    const ban = await ctx.prisma.guildBan.findUnique({
      where: { guildId_userId: { guildId, userId: user.id } },
    });
    if (ban) {
      throw new HttpError(403, ban.reason ? `You are banned from this guild: ${ban.reason}` : 'You are banned from this guild');
    }

    if (user.totpEnabled && user.totpSecret) {
      if (!input.totpCode) return reply.send({ totpRequired: true });
      if (!verifyTotp(ctx.keys.totp, user.totpSecret, input.totpCode)) {
        throw new HttpError(401, 'Invalid two-factor code', { totpRequired: true });
      }
    }

    if (needsRehash(user.passwordHash)) {
      await ctx.prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(input.password) } });
    }

    const { token } = await ctx.sessions.create(user.id, { userAgent: req.headers['user-agent'], ipAddress: req.ip });
    reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions(ctx, req));
    return reply.send({ user: toSelfUser(user) });
  });

  app.post('/api/auth/logout', async (req, reply) => {
    await ctx.sessions.revoke(getRequestToken(req));
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return reply.send({ ok: true });
  });

  app.get('/api/auth/me', { preHandler: requireAuth }, async (req) => {
    return { user: toSelfUser(req.auth!.user) };
  });

  /* ---------------------------- TOTP 2FA ---------------------------- */

  app.post('/api/auth/totp/setup', { preHandler: requireAuth }, async (req) => {
    const user = req.auth!.user;
    if (user.totpEnabled) throw new HttpError(409, 'Two-factor authentication is already enabled');
    const secret = generateTotpSecret();
    await ctx.prisma.user.update({
      where: { id: user.id },
      data: { totpSecret: encryptTotpSecret(ctx.keys.totp, secret) },
    });
    return buildTotpProvisioning(user.username, ctx.config.guildName, secret);
  });

  app.post('/api/auth/totp/enable', { preHandler: requireAuth, config: strictLimit }, async (req) => {
    const { code } = parse(z.object({ code: totpCodeSchema }), req.body);
    const user = req.auth!.user;
    if (user.totpEnabled) throw new HttpError(409, 'Two-factor authentication is already enabled');
    if (!user.totpSecret || !verifyTotp(ctx.keys.totp, user.totpSecret, code)) {
      throw new HttpError(400, 'That code did not match. Check your authenticator clock and try again.');
    }
    const updated = await ctx.prisma.user.update({ where: { id: user.id }, data: { totpEnabled: true } });
    // Kick every other session so 2FA applies immediately.
    await ctx.sessions.revokeAllForUser(user.id, req.auth!.sessionId);
    return { user: toSelfUser(updated) };
  });

  app.post('/api/auth/totp/disable', { preHandler: requireAuth, config: strictLimit }, async (req) => {
    const { code, password } = parse(z.object({ code: totpCodeSchema, password: z.string().min(1).max(128) }), req.body);
    const user = req.auth!.user;
    if (!user.totpEnabled || !user.totpSecret) throw new HttpError(409, 'Two-factor authentication is not enabled');
    const passwordOk = await verifyPassword(user.passwordHash, password);
    if (!passwordOk || !verifyTotp(ctx.keys.totp, user.totpSecret, code)) {
      throw new HttpError(401, 'Password or code is incorrect');
    }
    const updated = await ctx.prisma.user.update({
      where: { id: user.id },
      data: { totpEnabled: false, totpSecret: null },
    });
    return { user: toSelfUser(updated) };
  });

  /* --------------------- One-Time Password Reset --------------------- */

  app.get(
    '/api/auth/reset-password/verify',
    { config: { rateLimit: { max: 30, timeWindow: '15 minutes' } } },
    async (req): Promise<PasswordResetVerifyDTO> => {
      const { token } = parse(z.object({ token: z.string().trim().min(1).max(512) }), req.query);
      const now = new Date();
      const guildId = await ctx.guild.ensureGuild();
      const record = await ctx.prisma.passwordResetToken.findUnique({
        where: { tokenHash: sha256(token) },
        include: {
          user: {
            select: {
              id: true,
              username: true,
              displayName: true,
              isBot: true,
              bansReceived: { where: { guildId }, select: { id: true } },
            },
          },
        },
      });

      if (
        !record ||
        record.usedAt !== null ||
        record.expiresAt <= now ||
        record.user.isBot ||
        record.user.bansReceived.length > 0
      ) {
        return { valid: false };
      }

      return {
        valid: true,
        username: record.user.username,
        displayName: record.user.displayName,
        clearTotp: record.clearTotp,
        expiresAt: record.expiresAt.toISOString(),
      };
    },
  );

  app.post('/api/auth/reset-password', { config: strictLimit }, async (req, reply) => {
    const input = parse(resetPasswordSchema, req.body);
    const now = new Date();
    const guildId = await ctx.guild.ensureGuild();

    const record = await ctx.prisma.passwordResetToken.findUnique({
      where: { tokenHash: sha256(input.token) },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            isBot: true,
            bansReceived: { where: { guildId }, select: { id: true } },
          },
        },
      },
    });

    if (
      !record ||
      record.usedAt !== null ||
      record.expiresAt <= now ||
      record.user.isBot ||
      record.user.bansReceived.length > 0
    ) {
      throw new HttpError(400, 'This password reset link is invalid or has expired');
    }

    const passwordHash = await hashPassword(input.newPassword);

    await ctx.prisma.$transaction(async (tx) => {
      // Atomic single-use claim guarded against concurrent replays.
      const claimed = await tx.passwordResetToken.updateMany({
        where: { id: record.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claimed.count === 0) {
        throw new HttpError(400, 'This password reset link is invalid or has expired');
      }

      // Clean up any other unused reset tokens for this user.
      await tx.passwordResetToken.deleteMany({
        where: { userId: record.userId, id: { not: record.id } },
      });

      await tx.user.update({
        where: { id: record.userId },
        data: {
          passwordHash,
          ...(record.clearTotp ? { totpEnabled: false, totpSecret: null } : {}),
        },
      });
    });

    await ctx.sessions.revokeAllForUser(record.userId);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });

    await recordAuditLog(ctx.prisma, {
      guildId,
      actorId: record.userId,
      action: 'PASSWORD_RESET_COMPLETE',
      target: `@${record.user.username}`,
      details: {
        clearedTotp: record.clearTotp,
        createdById: record.createdById,
        source: record.createdById ? 'admin_link' : 'cli_link',
      },
      ipAddress: req.ip,
    });

    return reply.send({
      ok: true,
      username: record.user.username,
      clearedTotp: record.clearTotp,
    });
  });
}
