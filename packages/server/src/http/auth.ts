import type { FastifyReply, FastifyRequest } from 'fastify';
import type { User } from '@prisma/client';
import type { ZodType, ZodTypeDef } from 'zod';
import { hasPermission } from '@guildly/shared';
import { getTrustedTunnelUrl } from '../config';
import type { AppContext } from '../context';
import type { MemberContext } from '../services/guild';

export const SESSION_COOKIE = 'guildly_session';

export interface RequestAuth {
  user: User;
  sessionId: string;
  member: MemberContext;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: RequestAuth | null;
  }
}

export class HttpError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** Bearer header (bots / API clients) takes precedence over the browser cookie. */
export function getRequestToken(req: FastifyRequest): string | undefined {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice(7).trim();
  return req.cookies[SESSION_COOKIE];
}

export function parse<T>(schema: ZodType<T, ZodTypeDef, unknown>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new HttpError(400, first?.message ?? 'Invalid request', {
      issues: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return result.data;
}

export function makeAuthGuards(ctx: AppContext) {
  async function requireAuth(req: FastifyRequest, _reply: FastifyReply) {
    const resolved = await ctx.sessions.resolve(getRequestToken(req));
    if (!resolved) throw new HttpError(401, 'Not authenticated');
    const member = await ctx.guild.getMemberContext(resolved.user.id);
    if (!member) throw new HttpError(403, 'Not a member of this guild');
    req.auth = { user: resolved.user, sessionId: resolved.sessionId, member };
  }

  function requirePermission(permission: bigint) {
    return async (req: FastifyRequest, reply: FastifyReply) => {
      if (!req.auth) await requireAuth(req, reply);
      if (!hasPermission(req.auth!.member.permissions, permission)) {
        throw new HttpError(403, 'Missing permission');
      }
    };
  }

  return { requireAuth, requirePermission };
}

export function sessionCookieOptions(ctx: AppContext, req?: FastifyRequest) {
  const isHttps =
    req?.headers['x-forwarded-proto'] === 'https' ||
    req?.protocol === 'https' ||
    Boolean(req?.headers.origin?.startsWith('https://'));

  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: ctx.config.cookieSecure ?? isHttps,
    path: '/',
    maxAge: Math.floor(ctx.config.sessionTtlMs / 1000),
  };
}

/**
 * Resolves the public web-client base URL for shareable links (invites, one-time
 * password resets), honoring configured PUBLIC_URL, verified launcher tunnel URLs,
 * and reverse-proxy forwarded host headers when running with the default localhost URL.
 */
export function resolvePublicBaseUrl(req: FastifyRequest, ctx: AppContext): string {
  const trustedTunnelUrl = getTrustedTunnelUrl(req.headers, ctx.config.proxyToken);
  const rawHost = req.headers['x-forwarded-host'] ?? req.headers.host;
  const hostHeader = (Array.isArray(rawHost) ? rawHost[0] : rawHost)?.split(',')[0]?.trim();
  const socketEncrypted =
    'encrypted' in req.raw.socket &&
    Boolean((req.raw.socket as { encrypted?: boolean }).encrypted);
  const rawProto = req.headers['x-forwarded-proto'];
  const protoHeader =
    (Array.isArray(rawProto) ? rawProto[0] : rawProto)?.split(',')[0]?.trim() ||
    (socketEncrypted ? 'https' : req.protocol || 'http');

  let baseUrl = ctx.config.publicUrl;
  const isDefaultLocalBase =
    !baseUrl ||
    baseUrl === 'http://localhost:3000' ||
    baseUrl === 'http://localhost' ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(baseUrl);

  if (isDefaultLocalBase) {
    if (trustedTunnelUrl) {
      baseUrl = trustedTunnelUrl;
    } else if (
      hostHeader &&
      !/[\s/\\]/.test(hostHeader) &&
      !hostHeader.startsWith('localhost') &&
      !hostHeader.startsWith('127.0.0.1')
    ) {
      baseUrl = `${protoHeader}://${hostHeader}`;
    }
  }

  return baseUrl.replace(/\/$/, '');
}

/**
 * Formats an RFC 6266 / RFC 5987 safe `Content-Disposition` header value,
 * stripping control characters, quotes, and path separators from the ASCII fallback.
 */
export function contentDisposition(
  type: 'inline' | 'attachment',
  rawFilename: string,
): string {
  const cleaned = rawFilename.replace(/[\r\n\0"\\\/;]/g, '_').trim() || 'download';
  const asciiFallback = cleaned.replace(/[^\x20-\x7e]/g, '_') || 'download';
  const encoded = encodeURIComponent(cleaned).replace(/['()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

const SAFE_RESTORE_ERROR_PREFIXES = [
  'Invalid ',
  'Archive ',
  'Checksum ',
  'Passphrase',
  'A recovery passphrase',
  'Confirmation phrase',
  'Backup file',
  'Unsupported ',
  'Failed to decrypt',
  'Corrupted ',
  'Missing ',
];

/** Converts thrown restore errors into client-safe messages without leaking paths or DB internals. */
export function safeRestoreErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof HttpError) return err.message;
  if (err instanceof Error) {
    const msg = err.message.trim();
    if (
      msg.length > 0 &&
      msg.length <= 200 &&
      !/[\r\n]/.test(msg) &&
      SAFE_RESTORE_ERROR_PREFIXES.some((prefix) => msg.startsWith(prefix))
    ) {
      return msg;
    }
  }
  return fallback;
}
