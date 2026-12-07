import type { PrismaClient, User } from '@prisma/client';
import { randomToken, sha256 } from './crypto';

export interface SessionMeta {
  userAgent?: string;
  ipAddress?: string;
}

/** Refresh lastUsedAt / sliding expiry at most this often. */
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Opaque, server-side sessions. The client holds a 256-bit random token;
 * the database stores only its SHA-256, so a DB leak cannot be replayed.
 */
export class SessionService {
  constructor(
    private prisma: PrismaClient,
    private ttlMs: number,
  ) {}

  async create(userId: string, meta: SessionMeta = {}) {
    const token = randomToken(32);
    const session = await this.prisma.session.create({
      data: {
        userId,
        tokenHash: sha256(token),
        userAgent: meta.userAgent?.slice(0, 256),
        ipAddress: meta.ipAddress?.slice(0, 64),
        expiresAt: new Date(Date.now() + this.ttlMs),
      },
    });
    return { token, session };
  }

  async resolve(token: string | undefined | null): Promise<{ sessionId: string; user: User } | null> {
    if (!token || token.length > 512) return null;
    const session = await this.prisma.session.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: true },
    });
    if (!session) return null;

    const now = Date.now();
    if (session.expiresAt.getTime() <= now) {
      await this.prisma.session.delete({ where: { id: session.id } }).catch(() => undefined);
      return null;
    }

    if (now - session.lastUsedAt.getTime() > TOUCH_INTERVAL_MS) {
      await this.prisma.session
        .update({
          where: { id: session.id },
          data: { lastUsedAt: new Date(now), expiresAt: new Date(now + this.ttlMs) },
        })
        .catch(() => undefined);
    }

    return { sessionId: session.id, user: session.user };
  }

  async revoke(token: string | undefined | null) {
    if (!token) return;
    await this.prisma.session.deleteMany({ where: { tokenHash: sha256(token) } });
  }

  async revokeAllForUser(userId: string, exceptSessionId?: string) {
    await this.prisma.session.deleteMany({
      where: { userId, ...(exceptSessionId ? { NOT: { id: exceptSessionId } } : {}) },
    });
  }

  async purgeExpired() {
    const { count } = await this.prisma.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    return count;
  }
}
