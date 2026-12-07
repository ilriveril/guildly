import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { getTrustedTunnelUrl, isOriginAllowed, loadConfig } from '../src/config';

const TEST_PORT = 5444;
const DB_NAME = 'guildly_tunnel_vitest';
const DB_URL = `postgresql://guildly:guildly-test@localhost:${TEST_PORT}/${DB_NAME}?schema=public`;
const PROXY_TOKEN = 'test-proxy-token-9f8e7d6c5b4a3210-secret';

function extractCookieHeader(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  const match = raw?.match(/(guildly_session=[^;]+)/);
  if (!match?.[1]) throw new Error(`Missing guildly_session cookie in: ${String(raw)}`);
  return match[1];
}

describe('Cloudflare Tunnel Origin & Dynamic Invite URL Support', () => {
  describe('loadConfig & getTrustedTunnelUrl unit checks', () => {
    it('restricts default allowedOrigins when no proxy tunnel is active, and enables *.trycloudflare.com only with GUILDLY_PROXY_TOKEN', () => {
      const strictCfg = loadConfig({ DATABASE_URL: DB_URL, NODE_ENV: 'production', GUILDLY_SECRET: '0123456789abcdef0123456789abcdef' });
      expect(strictCfg.allowedOrigins).not.toContain('*.trycloudflare.com');
      expect(isOriginAllowed('https://crimson-river-8492.trycloudflare.com', strictCfg.allowedOrigins)).toBe(false);
      expect(isOriginAllowed('http://192.168.1.50:3000', strictCfg.allowedOrigins, { allowPrivateLan: strictCfg.allowLanOrigins })).toBe(false);
      expect(isOriginAllowed('http://localhost:3000', strictCfg.allowedOrigins, { allowPrivateLan: strictCfg.allowLanOrigins })).toBe(true);

      const tunnelCfg = loadConfig({ DATABASE_URL: DB_URL, GUILDLY_PROXY_TOKEN: PROXY_TOKEN });
      expect(tunnelCfg.allowedOrigins).toContain('*.trycloudflare.com');
      expect(isOriginAllowed('https://crimson-river-8492.trycloudflare.com', tunnelCfg.allowedOrigins)).toBe(true);
      expect(isOriginAllowed('https://evil.example.com', tunnelCfg.allowedOrigins)).toBe(false);

      expect(() => loadConfig({ DATABASE_URL: DB_URL, NODE_ENV: 'production' })).toThrow(/GUILDLY_SECRET/);
    });

    it('rejects spoofed or unconfigured x-guildly-tunnel-url headers', () => {
      // Proxy token not configured on server (e.g., standard Docker deployment)
      expect(
        getTrustedTunnelUrl(
          {
            'x-guildly-proxy-token': PROXY_TOKEN,
            'x-guildly-tunnel-url': 'https://chat.example.org',
          },
          undefined,
        ),
      ).toBeUndefined();

      // Missing token header
      expect(
        getTrustedTunnelUrl(
          { 'x-guildly-tunnel-url': 'https://chat.example.org' },
          PROXY_TOKEN,
        ),
      ).toBeUndefined();

      // Wrong token value (same length & different length)
      expect(
        getTrustedTunnelUrl(
          {
            'x-guildly-proxy-token': 'wrong-proxy-token',
            'x-guildly-tunnel-url': 'https://chat.example.org',
          },
          PROXY_TOKEN,
        ),
      ).toBeUndefined();
      expect(
        getTrustedTunnelUrl(
          {
            'x-guildly-proxy-token': 'X'.repeat(PROXY_TOKEN.length),
            'x-guildly-tunnel-url': 'https://chat.example.org',
          },
          PROXY_TOKEN,
        ),
      ).toBeUndefined();

      // Non-http(s) scheme rejected
      expect(
        getTrustedTunnelUrl(
          {
            'x-guildly-proxy-token': PROXY_TOKEN,
            'x-guildly-tunnel-url': 'javascript:alert(1)',
          },
          PROXY_TOKEN,
        ),
      ).toBeUndefined();
    });

    it('normalizes valid trusted tunnel URLs to clean origins', () => {
      expect(
        getTrustedTunnelUrl(
          {
            'x-guildly-proxy-token': PROXY_TOKEN,
            'x-guildly-tunnel-url': 'https://guild.custom-domain.org/some/path?x=1 ',
          },
          PROXY_TOKEN,
        ),
      ).toBe('https://guild.custom-domain.org');
    });
  });

  describe('Fastify integration with proxy-advertised tunnel URLs', () => {
    let pg: EmbeddedPostgres;
    const dbDir = path.resolve(import.meta.dirname, '..', '.data', 'test-pg-tunnel');
    let closeApp: (() => Promise<void>) | undefined;
    let injectApp: Awaited<ReturnType<typeof buildApp>>['app'] | undefined;

    beforeAll(async () => {
      if (existsSync(dbDir)) {
        rmSync(dbDir, { recursive: true, force: true });
      }
      pg = new EmbeddedPostgres({
        databaseDir: dbDir,
        user: 'guildly',
        password: 'guildly-test',
        port: TEST_PORT,
        persistent: false,
        initdbFlags: ['--encoding=UTF8', '--locale=C'],
        onLog: () => {},
        onError: () => {},
      });
      await pg.initialise();
      await pg.start();
      await pg.createDatabase(DB_NAME);

      const serverRoot = path.resolve(import.meta.dirname, '..');
      const prismaCli = path.resolve(serverRoot, '..', '..', 'node_modules', 'prisma', 'build', 'index.js');
      execFileSync(
        process.execPath,
        [prismaCli, 'db', 'push', '--skip-generate', '--schema', path.join(serverRoot, 'prisma', 'schema.prisma')],
        {
          cwd: serverRoot,
          env: { ...process.env, DATABASE_URL: DB_URL },
          stdio: 'pipe',
        },
      );

      const config = loadConfig({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: DB_URL,
        GUILDLY_PROXY_TOKEN: PROXY_TOKEN,
      });
      const built = await buildApp(config);
      injectApp = built.app;
      closeApp = () => built.app.close();
    });

    afterAll(async () => {
      if (closeApp) await closeApp();
      if (pg) await pg.stop().catch(() => undefined);
    });

    it('blocks forged custom-domain origins without valid proxy token, allows authentic ones, and builds tunnel invite links from localhost', async () => {
      const app = injectApp!;

      // 1. Forged tunnel URL header without valid proxy token -> 403 Forbidden origin
      const forgedRes = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers: {
          origin: 'https://guild.custom-domain.org',
          'x-guildly-proxy-token': 'forged-token-value',
          'x-guildly-tunnel-url': 'https://guild.custom-domain.org',
        },
        payload: {
          username: 'hacker',
          displayName: 'Hacker',
          password: 'SuperStrongPassword123!',
        },
      });
      expect(forgedRes.statusCode).toBe(403);

      // 2. Authentic proxy token + custom tunnel domain -> 201 Created
      const regRes = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers: {
          origin: 'https://guild.custom-domain.org',
          'x-guildly-proxy-token': PROXY_TOKEN,
          'x-guildly-tunnel-url': 'https://guild.custom-domain.org',
        },
        payload: {
          username: 'owner',
          displayName: 'Server Owner',
          password: 'SuperStrongPassword123!',
        },
      });
      expect(regRes.statusCode).toBe(201);
      const sessionCookie = extractCookieHeader(regRes.headers['set-cookie']);

      // 3. Host admin creates an invite from http://localhost:3000 while Quick Tunnel is active ->
      //    invite link points to the public trycloudflare.com URL!
      const inviteRes = await app.inject({
        method: 'POST',
        url: '/api/invites',
        headers: {
          host: 'localhost:3000',
          origin: 'http://localhost:3000',
          cookie: sessionCookie,
          'x-guildly-proxy-token': PROXY_TOKEN,
          'x-guildly-tunnel-url': 'https://crimson-river-8492.trycloudflare.com',
        },
        payload: {},
      });
      expect(inviteRes.statusCode).toBe(201);
      const inviteBody = inviteRes.json<{ code: string; url: string }>();
      expect(inviteBody.url).toBe(
        `https://crimson-river-8492.trycloudflare.com/register?invite=${encodeURIComponent(inviteBody.code)}`,
      );
    });
  });
});
