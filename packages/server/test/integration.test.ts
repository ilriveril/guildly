import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { authenticator } from 'otplib';
import WebSocket from 'ws';
import {
  DEFAULT_MEMBER_PERMISSIONS,
  Permissions,
  extractMessageWidgets,
  serializePermissions,
  type AttachmentWidgetPayload,
  type AuditLogDTO,
  type BotConfigDTO,
  type CanvasStateDTO,
  type ChannelDTO,
  type ChannelNotificationSetting,
  type GuildDTO,
  type GuildMemberAccountDTO,
  type GuildSnapshot,
  type MemberDTO,
  type MessageDTO,
  type RoleDTO,
  type ServerFrame,
  type WebhookDTO,
} from '@guildly/shared';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';

const TEST_PORT = 5439;
const DB_NAME = 'guildly_vitest';
const DB_URL = `postgresql://guildly:guildly-test@localhost:${TEST_PORT}/${DB_NAME}?schema=public`;
const ORIGIN = 'http://localhost:3000';

function extractCookieToken(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  const match = raw?.match(/guildly_session=([^;]+)/);
  if (!match?.[1]) throw new Error(`Missing guildly_session cookie in: ${String(raw)}`);
  return decodeURIComponent(match[1]);
}

function waitForOp<K extends ServerFrame['op']>(
  frames: ServerFrame[],
  ws: WebSocket,
  op: K,
  predicate?: (frame: Extract<ServerFrame, { op: K }>) => boolean,
): Promise<Extract<ServerFrame, { op: K }>> {
  for (const f of frames) {
    if (f.op === op && (!predicate || predicate(f as Extract<ServerFrame, { op: K }>))) {
      return Promise.resolve(f as Extract<ServerFrame, { op: K }>);
    }
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${op}`)), 8000);
    const onMessage = (raw: WebSocket.RawData) => {
      const frame = JSON.parse(raw.toString()) as ServerFrame;
      if (frame.op === op && (!predicate || predicate(frame as Extract<ServerFrame, { op: K }>))) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(frame as Extract<ServerFrame, { op: K }>);
      }
    };
    ws.on('message', onMessage);
  });
}

describe('Guildly Step 1 & Step 2 — Auth, RBAC, Rich Chat, DMs & Gateway', () => {
  let pg: EmbeddedPostgres;
  let serverUrl = '';
  let wsUrl = '';
  let testUploadDir = '';
  let closeApp: (() => Promise<void>) | null = null;

  let aliceToken = '';
  let bobToken = '';
  let bobUserId = '';
  let generalChannelId = '';
  let firstMessageId = '';
  let testCategoryId = '';

  beforeAll(async () => {
    const dataDir = path.resolve(import.meta.dirname, '../../../.data/pg-vitest');
    pg = new EmbeddedPostgres({
      databaseDir: dataDir,
      user: 'guildly',
      password: 'guildly-test',
      port: TEST_PORT,
      persistent: true,
      initdbFlags: ['--encoding=UTF8', '--locale=C'],
      onLog: () => {},
      onError: () => {},
    });

    if (!existsSync(path.join(dataDir, 'PG_VERSION'))) {
      await pg.initialise();
    }
    await pg.start();
    try {
      await pg.dropDatabase(DB_NAME);
    } catch {
      // ignore
    }
    await pg.createDatabase(DB_NAME);

    // Push Prisma schema into the fresh test database.
    const serverDir = path.resolve(import.meta.dirname, '..');
    const prismaCli = path.resolve(serverDir, '../../node_modules/prisma/build/index.js');
    execFileSync(process.execPath, [prismaCli, 'db', 'push', '--skip-generate'], {
      cwd: serverDir,
      env: { ...process.env, DATABASE_URL: DB_URL },
      stdio: 'pipe',
    });

    testUploadDir = mkdtempSync(path.join(tmpdir(), 'guildly-int-uploads-'));

    const config = loadConfig({
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: '0',
      LOG_LEVEL: 'silent',
      DATABASE_URL: DB_URL,
      GUILDLY_SECRET: 'vitest-master-secret-at-least-32-bytes-long-9999',
      ALLOWED_ORIGINS: ORIGIN,
      PUBLIC_URL: ORIGIN,
      REGISTRATION: 'invite',
      GUILD_NAME: 'Aegis Guild',
      UPLOAD_DIR: testUploadDir,
    });

    const built = await buildApp(config);
    const addr = await built.app.listen({ host: '127.0.0.1', port: 0 });
    serverUrl = addr;
    wsUrl = `${addr.replace(/^http/, 'ws')}/gateway`;
    closeApp = async () => {
      await built.app.close();
    };
  });

  afterAll(async () => {
    if (closeApp) await closeApp();
    if (pg) await pg.stop().catch(() => undefined);
    if (testUploadDir) rmSync(testUploadDir, { recursive: true, force: true });
  });

  it('reports needsSetup=true before any human user registers', async () => {
    const res = await fetch(`${serverUrl}/api/instance`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { guildName: string; needsSetup: boolean; registration: string };
    expect(body).toEqual({
      guildName: 'Aegis Guild',
      needsSetup: true,
      registration: 'invite',
    });
  });

  it('registers first user as Instance Owner & Admin with Argon2id', async () => {
    const res = await fetch(`${serverUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({
        username: 'alice',
        displayName: 'Alice Vance',
        password: 'correct-horse-battery-staple',
      }),
    });
    expect(res.status).toBe(201);
    aliceToken = extractCookieToken(res.headers.get('set-cookie') ?? undefined);
    const body = (await res.json()) as { user: { username: string; isInstanceAdmin: boolean } };
    expect(body.user.username).toBe('alice');
    expect(body.user.isInstanceAdmin).toBe(true);
  });

  it('enforces signed invite tokens for subsequent registrations', async () => {
    const denied = await fetch(`${serverUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({
        username: 'bob',
        displayName: 'Bob Mercer',
        password: 'bob-strong-password-123',
      }),
    });
    expect(denied.status).toBe(403);

    const forged = await fetch(`${serverUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({
        username: 'bob',
        displayName: 'Bob Mercer',
        password: 'bob-strong-password-123',
        inviteCode: 'fakeNonce12345.forgedSignature999',
      }),
    });
    expect(forged.status).toBe(400);

    const invRes = await fetch(`${serverUrl}/api/invites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({ maxUses: 1, expiresInHours: 1 }),
    });
    expect(invRes.status).toBe(201);
    const { code } = (await invRes.json()) as { code: string };

    const ok = await fetch(`${serverUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({
        username: 'bob',
        displayName: 'Bob Mercer',
        password: 'bob-strong-password-123',
        inviteCode: code,
      }),
    });
    expect(ok.status).toBe(201);
    bobToken = extractCookieToken(ok.headers.get('set-cookie') ?? undefined);
    const bobBody = (await ok.json()) as { user: { id: string } };
    bobUserId = bobBody.user.id;
  });

  it('provisions, enables, and enforces TOTP 2FA on login', async () => {
    const setupRes = await fetch(`${serverUrl}/api/auth/totp/setup`, {
      method: 'POST',
      headers: { Origin: ORIGIN, Authorization: `Bearer ${aliceToken}` },
    });
    expect(setupRes.status).toBe(200);
    const { secret } = (await setupRes.json()) as { secret: string };
    expect(secret.length).toBeGreaterThan(10);

    const code = authenticator.generate(secret);
    const enableRes = await fetch(`${serverUrl}/api/auth/totp/enable`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({ code }),
    });
    expect(enableRes.status).toBe(200);

    const step1 = await fetch(`${serverUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({
        username: 'alice',
        password: 'correct-horse-battery-staple',
      }),
    });
    expect(step1.status).toBe(200);
    expect(await step1.json()).toEqual({ totpRequired: true });

    const step2 = await fetch(`${serverUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({
        username: 'alice',
        password: 'correct-horse-battery-staple',
        totpCode: authenticator.generate(secret),
      }),
    });
    expect(step2.status).toBe(200);
    aliceToken = extractCookieToken(step2.headers.get('set-cookie') ?? undefined);
  });

  it('completes WebSocket IDENTIFY and supports replies, edits, reactions, pins & search', async () => {
    const aliceFrames: ServerFrame[] = [];
    const bobFrames: ServerFrame[] = [];

    const aliceWs = new WebSocket(wsUrl, { headers: { Origin: ORIGIN } });
    const bobWs = new WebSocket(wsUrl, { headers: { Origin: ORIGIN } });

    aliceWs.on('message', (raw) => aliceFrames.push(JSON.parse(raw.toString()) as ServerFrame));
    bobWs.on('message', (raw) => bobFrames.push(JSON.parse(raw.toString()) as ServerFrame));

    await Promise.all([waitForOp(aliceFrames, aliceWs, 'HELLO'), waitForOp(bobFrames, bobWs, 'HELLO')]);

    aliceWs.send(JSON.stringify({ op: 'IDENTIFY', d: { token: aliceToken } }));
    bobWs.send(JSON.stringify({ op: 'IDENTIFY', d: { token: bobToken } }));

    const [aliceReady] = await Promise.all([
      waitForOp(aliceFrames, aliceWs, 'READY'),
      waitForOp(bobFrames, bobWs, 'READY'),
    ]);

    const general = aliceReady.d.channels.find((c) => c.name === 'general');
    expect(general).toBeDefined();
    generalChannelId = general!.id;
    testCategoryId = aliceReady.d.categories[0]!.id;

    // 1. Alice sends initial message
    aliceWs.send(
      JSON.stringify({
        op: 'MESSAGE_SEND',
        d: { channelId: generalChannelId, content: 'Hello from **sovereign** gateway!', nonce: 'n-1' },
      }),
    );

    const bobMsg1 = await waitForOp(bobFrames, bobWs, 'MESSAGE_CREATE', (f) => f.d.nonce === 'n-1');
    firstMessageId = bobMsg1.d.message.id;

    // 2. Bob sends an inline quoted reply to Alice's message
    bobWs.send(
      JSON.stringify({
        op: 'MESSAGE_SEND',
        d: {
          channelId: generalChannelId,
          content: 'Replying with `inline code`!',
          replyToId: firstMessageId,
          nonce: 'n-2',
        },
      }),
    );

    const aliceReply = await waitForOp(aliceFrames, aliceWs, 'MESSAGE_CREATE', (f) => f.d.nonce === 'n-2');
    expect(aliceReply.d.message.replyToId).toBe(firstMessageId);
    expect(aliceReply.d.message.replyTo?.author.username).toBe('alice');

    // 3. Alice edits her original message -> Bob receives MESSAGE_UPDATE
    aliceWs.send(
      JSON.stringify({
        op: 'MESSAGE_EDIT',
        d: { messageId: firstMessageId, content: 'Hello from **sovereign** gateway (edited)!' },
      }),
    );
    const edited = await waitForOp(
      bobFrames,
      bobWs,
      'MESSAGE_UPDATE',
      (f) => f.d.message.id === firstMessageId && f.d.message.isEdited === true,
    );
    expect(edited.d.message.content).toContain('(edited)');

    // 4. Bob reacts with 🚀 -> Alice receives MESSAGE_UPDATE with reaction
    bobWs.send(
      JSON.stringify({
        op: 'MESSAGE_REACT',
        d: { messageId: firstMessageId, emoji: '🚀' },
      }),
    );
    const reacted = await waitForOp(
      aliceFrames,
      aliceWs,
      'MESSAGE_UPDATE',
      (f) => f.d.message.id === firstMessageId && f.d.message.reactions.length === 1,
    );
    expect(reacted.d.message.reactions[0]).toEqual({ emoji: '🚀', userIds: [bobUserId] });

    // 5. Alice pins her message -> verify GET /api/channels/:id/pins
    aliceWs.send(
      JSON.stringify({
        op: 'MESSAGE_PIN',
        d: { messageId: firstMessageId, pinned: true },
      }),
    );
    await waitForOp(
      bobFrames,
      bobWs,
      'MESSAGE_UPDATE',
      (f) => f.d.message.id === firstMessageId && f.d.message.isPinned === true,
    );

    const pinsRes = await fetch(`${serverUrl}/api/channels/${generalChannelId}/pins`, {
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    expect(pinsRes.status).toBe(200);
    const pinsBody = (await pinsRes.json()) as { messages: MessageDTO[] };
    expect(pinsBody.messages.map((m) => m.id)).toContain(firstMessageId);

    // 6. Full-text search finds the message
    const searchRes = await fetch(`${serverUrl}/api/messages/search?q=sovereign`, {
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    expect(searchRes.status).toBe(200);
    const searchBody = (await searchRes.json()) as { messages: MessageDTO[] };
    expect(searchBody.messages.some((m) => m.id === firstMessageId)).toBe(true);

    aliceWs.close();
    bobWs.close();
  });

  it('supports 1-on-1 DMs, custom roles, and role-gated private channel access', async () => {
    // 1. Open a 1-on-1 DM between Alice and Bob
    const dmRes = await fetch(`${serverUrl}/api/dms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({ recipientIds: [bobUserId] }),
    });
    expect(dmRes.status).toBe(201);
    const { channel: dmChannel } = (await dmRes.json()) as { channel: ChannelDTO };
    expect(dmChannel.type).toBe('DM');
    expect(dmChannel.participantIds).toContain(bobUserId);

    // Calling POST /api/dms again returns the existing 1-on-1 DM
    const dmAgain = await fetch(`${serverUrl}/api/dms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Authorization: `Bearer ${bobToken}`,
      },
      body: JSON.stringify({ recipientIds: [dmChannel.participantIds.find((id) => id !== bobUserId)!] }),
    });
    expect(dmAgain.status).toBe(200);
    const dmAgainBody = (await dmAgain.json()) as { channel: ChannelDTO; existing: boolean };
    expect(dmAgainBody.existing).toBe(true);
    expect(dmAgainBody.channel.id).toBe(dmChannel.id);

    // 2. Alice creates a custom role "Ops"
    const roleRes = await fetch(`${serverUrl}/api/roles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({
        name: 'Ops',
        color: '#10b981',
        position: 30,
        permissions: serializePermissions(DEFAULT_MEMBER_PERMISSIONS | Permissions.MANAGE_CANVAS),
      }),
    });
    expect(roleRes.status).toBe(201);
    const { role: opsRole } = (await roleRes.json()) as { role: RoleDTO };

    // 3. Alice creates a private channel #ops-vault (AI agents default to disabled)
    const chRes = await fetch(`${serverUrl}/api/channels`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({
        name: 'ops-vault',
        categoryId: testCategoryId,
        type: 'TEXT',
        isPrivate: true,
      }),
    });
    expect(chRes.status).toBe(201);
    const { channel: opsChannel } = (await chRes.json()) as { channel: ChannelDTO };
    expect(opsChannel.allowAiAgents).toBe(false);

    // 4. Alice assigns the "Ops" role to Bob -> custom roles do not grant private channel access
    const assignRes = await fetch(`${serverUrl}/api/members/${bobUserId}/roles`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({ roleIds: [opsRole.id] }),
    });
    expect(assignRes.status).toBe(200);

    // Bob is not in participantIds -> 404 when trying to view #ops-vault messages
    const bobDenied = await fetch(`${serverUrl}/api/channels/${opsChannel.id}/messages`, {
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    expect(bobDenied.status).toBe(404);

    // 5. Alice grants Bob member access to #ops-vault via /access
    const accessRes = await fetch(`${serverUrl}/api/channels/${opsChannel.id}/access`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({
        isPrivate: true,
        allowAiAgents: false,
        participantIds: [bobUserId],
      }),
    });
    expect(accessRes.status).toBe(200);
    const { channel: updatedOps } = (await accessRes.json()) as { channel: ChannelDTO };
    expect(updatedOps.participantIds).toContain(bobUserId);
    expect(updatedOps.allowAiAgents).toBe(false);

    const bobAllowed = await fetch(`${serverUrl}/api/channels/${opsChannel.id}/messages`, {
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    expect(bobAllowed.status).toBe(200);

    // 6. Verify AI bot mentions are ignored when allowAiAgents is false
    const aliceWs = new WebSocket(wsUrl, { headers: { Origin: ORIGIN } });
    const aliceFrames: ServerFrame[] = [];
    aliceWs.on('message', (raw) => aliceFrames.push(JSON.parse(raw.toString()) as ServerFrame));
    await new Promise<void>((resolve) => aliceWs.once('open', () => resolve()));
    aliceWs.send(JSON.stringify({ op: 'IDENTIFY', d: { token: aliceToken } }));
    await waitForOp(aliceFrames, aliceWs, 'READY');

    aliceWs.send(
      JSON.stringify({
        op: 'MESSAGE_SEND',
        d: { channelId: opsChannel.id, content: '@guildly-ai hello', nonce: 'ai-disabled-1' },
      }),
    );
    await waitForOp(aliceFrames, aliceWs, 'MESSAGE_CREATE', (f) => f.d.nonce === 'ai-disabled-1');
    await new Promise((r) => setTimeout(r, 200));
    expect(aliceFrames.some((f) => f.op === 'AI_STREAM_START' && f.d.channelId === opsChannel.id)).toBe(false);
    aliceWs.close();
  });

  it('supports Step 3 Modular Registries: AI Tools, @guildly-ai Live Streaming, LAN Ollama Bot Config & Incoming Webhooks', async () => {
    // 1. Verify Extension Registry endpoint lists AI Tools
    const extRes = await fetch(`${serverUrl}/api/extensions`, {
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(extRes.status).toBe(200);
    const extBody = (await extRes.json()) as {
      tools: Array<{ name: string }>;
    };
    expect(extBody.tools.map((t) => t.name)).toEqual(
      expect.arrayContaining(['channel_history', 'guild_overview', 'fetch_web_page']),
    );

    // 2. Open WebSocket for Alice to test @guildly-ai streaming
    const aliceFrames: ServerFrame[] = [];
    const aliceWs = new WebSocket(wsUrl, { headers: { Origin: ORIGIN } });
    aliceWs.on('message', (raw) => aliceFrames.push(JSON.parse(raw.toString()) as ServerFrame));
    await waitForOp(aliceFrames, aliceWs, 'HELLO');
    aliceWs.send(JSON.stringify({ op: 'IDENTIFY', d: { token: aliceToken } }));
    await waitForOp(aliceFrames, aliceWs, 'READY');

    // 3. Mention @guildly-ai and verify live AI_STREAM_START -> AI_STREAM_CHUNK -> AI_STREAM_END
    aliceWs.send(
      JSON.stringify({
        op: 'MESSAGE_SEND',
        d: {
          channelId: generalChannelId,
          content: 'Hey @guildly-ai what channels exist in this guild?',
          nonce: 'ai-mention-1',
        },
      }),
    );

    const streamStart = await waitForOp(aliceFrames, aliceWs, 'AI_STREAM_START');
    expect(streamStart.d.channelId).toBe(generalChannelId);
    expect(streamStart.d.provider).toBe('builtin');

    const streamChunk = await waitForOp(
      aliceFrames,
      aliceWs,
      'AI_STREAM_CHUNK',
      (f) => f.d.messageId === streamStart.d.messageId,
    );
    expect(streamChunk.d.content.length).toBeGreaterThan(0);

    const streamEnd = await waitForOp(
      aliceFrames,
      aliceWs,
      'AI_STREAM_END',
      (f) => f.d.messageId === streamStart.d.messageId,
    );
    expect(streamEnd.d.message.author.username).toBe('guildly-ai');
    expect(streamEnd.d.message.content).toContain('general');

    // 4. Create a custom AI bot with a bare LAN Ollama IP ("192.168.1.50") -> normalizes to http://192.168.1.50:11434
    const createBotRes = await fetch(`${serverUrl}/api/bots`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({
        username: 'lan-ollama',
        displayName: 'LAN Ollama Bot',
        provider: 'ollama',
        modelName: 'llama3.2',
        apiEndpoint: '192.168.1.50',
        apiKey: 'optional-lan-token',
      }),
    });
    expect(createBotRes.status).toBe(201);
    const { bot: lanBot } = (await createBotRes.json()) as { bot: BotConfigDTO };
    expect(lanBot.apiEndpoint).toBe('http://192.168.1.50:11434');
    expect(lanBot.hasApiKey).toBe(true);

    // 5. Create an Incoming Webhook and POST an external event (without browser Origin header)
    const hookRes = await fetch(`${serverUrl}/api/webhooks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({
        name: 'GitHub Actions',
        channelId: generalChannelId,
      }),
    });
    expect(hookRes.status).toBe(201);
    const hookBody = (await hookRes.json()) as {
      webhook: WebhookDTO;
      token: string;
      path: string;
    };
    expect(hookBody.webhook.name).toBe('GitHub Actions');

    const incomingRes = await fetch(`${serverUrl}${hookBody.path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'GitHub CI',
        title: 'Build #42 Passed',
        status: 'success',
        body: 'All monorepo checks succeeded.',
        fields: [{ label: 'Branch', value: 'main' }],
      }),
    });
    expect(incomingRes.status).toBe(201);
    const incomingData = (await incomingRes.json()) as { ok: boolean; messageId: string };
    expect(incomingData.ok).toBe(true);

    const webhookMsgFrame = await waitForOp(
      aliceFrames,
      aliceWs,
      'MESSAGE_CREATE',
      (f) => f.d.message.id === incomingData.messageId,
    );
    const webhookWidgets = extractMessageWidgets(webhookMsgFrame.d.message.metadata);
    expect(webhookWidgets[0]?.type).toBe('webhook-card');

    aliceWs.close();
  });

  it('supports Step 4 Sovereign Media Vault, Interactive Web Canvas Channels, Profile/Guild Settings & Security Audit Log', async () => {
    const aliceFrames: ServerFrame[] = [];
    const aliceWs = new WebSocket(wsUrl, { headers: { Origin: ORIGIN } });
    aliceWs.on('message', (raw) => aliceFrames.push(JSON.parse(raw.toString()) as ServerFrame));
    await waitForOp(aliceFrames, aliceWs, 'HELLO');
    aliceWs.send(JSON.stringify({ op: 'IDENTIFY', d: { token: aliceToken } }));
    const readyFrame = await waitForOp(aliceFrames, aliceWs, 'READY');

    // 1. Verify #project-board (CANVAS_WIDGET) is seeded by default
    const projectBoard = readyFrame.d.channels.find((c) => c.type === 'CANVAS_WIDGET');
    expect(projectBoard).toBeDefined();
    expect(projectBoard!.name).toBe('project-board');

    // 2. Upload a file to Sovereign Media Vault & attach it to a message
    const sampleText = 'Guildly Sovereign Media Vault Test Payload';
    const dataBase64 = Buffer.from(sampleText, 'utf8').toString('base64');
    const uploadRes = await fetch(
      `${serverUrl}/api/channels/${generalChannelId}/attachments`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Authorization: `Bearer ${aliceToken}`,
        },
        body: JSON.stringify({
          filename: 'architecture-notes.txt',
          mimeType: 'text/plain',
          dataBase64,
        }),
      },
    );
    expect(uploadRes.status).toBe(201);
    const { attachment } = (await uploadRes.json()) as { attachment: AttachmentWidgetPayload };
    expect(attachment.type).toBe('attachment');
    expect(attachment.filename).toBe('architecture-notes.txt');
    expect(attachment.sha256).toMatch(/^[a-f0-9]{64}$/);

    // Send a message referencing the uploaded attachmentId
    aliceWs.send(
      JSON.stringify({
        op: 'MESSAGE_SEND',
        d: {
          channelId: generalChannelId,
          content: 'Uploaded architecture notes:',
          nonce: 'att-msg-1',
          attachmentIds: [attachment.attachmentId],
        },
      }),
    );

    const attMsgFrame = await waitForOp(
      aliceFrames,
      aliceWs,
      'MESSAGE_CREATE',
      (f) => f.d.nonce === 'att-msg-1',
    );
    const attWidgets = extractMessageWidgets(attMsgFrame.d.message.metadata);
    expect(attWidgets).toHaveLength(1);
    expect(attWidgets[0]?.type).toBe('attachment');

    // Download the uploaded file from /api/uploads/:id/:filename and verify contents
    const downloadRes = await fetch(`${serverUrl}${attachment.url}`, {
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    expect(downloadRes.status).toBe(200);
    const downloadedText = await downloadRes.text();
    expect(downloadedText).toBe(sampleText);

    // Verify guild channel attachment is stored in channels/<channelId>/
    const channelUploadSubdir = path.join(testUploadDir, 'channels', generalChannelId);
    expect(existsSync(channelUploadSubdir)).toBe(true);
    expect(readdirSync(channelUploadSubdir).some((f) => f.endsWith('.txt'))).toBe(true);

    // Upload an arbitrary executable (.exe) and verify its extension & MIME type are preserved (not converted to .txt)
    const exeBytes = Buffer.from('MZ\x90\x00dummy-exe', 'latin1');
    const exeUploadRes = await fetch(
      `${serverUrl}/api/channels/${generalChannelId}/attachments`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Authorization: `Bearer ${aliceToken}`,
        },
        body: JSON.stringify({
          filename: 'guildly-installer.exe',
          mimeType: 'application/vnd.microsoft.portable-executable',
          dataBase64: exeBytes.toString('base64'),
        }),
      },
    );
    expect(exeUploadRes.status).toBe(201);
    const { attachment: exeAttachment } = (await exeUploadRes.json()) as {
      attachment: AttachmentWidgetPayload;
    };
    expect(exeAttachment.mimeType).toBe('application/vnd.microsoft.portable-executable');
    const channelFilesAfterExe = readdirSync(channelUploadSubdir);
    expect(channelFilesAfterExe.some((f) => f.endsWith('.exe'))).toBe(true);

    const exeDownloadRes = await fetch(`${serverUrl}${exeAttachment.url}`, {
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    expect(exeDownloadRes.status).toBe(200);
    expect(exeDownloadRes.headers.get('content-type')).toBe('application/vnd.microsoft.portable-executable');
    expect(exeDownloadRes.headers.get('content-disposition')).toContain('attachment');
    expect(Buffer.from(await exeDownloadRes.arrayBuffer())).toEqual(exeBytes);

    // 3. Fetch & mutate the Interactive Web Canvas board (#project-board)
    const getCanvasRes = await fetch(
      `${serverUrl}/api/channels/${projectBoard!.id}/canvas`,
      {
        headers: { Authorization: `Bearer ${aliceToken}` },
      },
    );
    expect(getCanvasRes.status).toBe(200);
    const initialCanvas = (await getCanvasRes.json()) as { canvas: CanvasStateDTO };
    expect(initialCanvas.canvas.tasks.length).toBeGreaterThanOrEqual(3);

    const addTaskRes = await fetch(
      `${serverUrl}/api/channels/${projectBoard!.id}/canvas/action`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Authorization: `Bearer ${bobToken}`,
        },
        body: JSON.stringify({
          action: 'add_task',
          title: 'Ship Step 4 Canvas & Vault',
          column: 'in_progress',
          priority: 'high',
        }),
      },
    );
    expect(addTaskRes.status).toBe(200);

    const canvasUpdateFrame = await waitForOp(
      aliceFrames,
      aliceWs,
      'CANVAS_UPDATE',
      (f) => f.d.canvas.channelId === projectBoard!.id,
    );
    expect(
      canvasUpdateFrame.d.canvas.tasks.some((t) => t.title === 'Ship Step 4 Canvas & Vault'),
    ).toBe(true);

    // 4. Update Member Profile & Guild Settings, then verify Security Audit Log
    const profileRes = await fetch(`${serverUrl}/api/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Authorization: `Bearer ${bobToken}`,
      },
      body: JSON.stringify({
        displayName: 'Bob The Builder',
        nickname: 'BobOps',
      }),
    });
    expect(profileRes.status).toBe(200);
    const { member: updatedBob } = (await profileRes.json()) as { member: MemberDTO };
    expect(updatedBob.nickname).toBe('BobOps');
    expect(updatedBob.user.displayName).toBe('Bob The Builder');

    const guildPatchRes = await fetch(`${serverUrl}/api/guild`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({
        name: 'Guildly Sovereign Hub',
        description: 'Self-hosted real-time community hub',
      }),
    });
    expect(guildPatchRes.status).toBe(200);
    const { guild: updatedGuild } = (await guildPatchRes.json()) as { guild: GuildDTO };
    expect(updatedGuild.name).toBe('Guildly Sovereign Hub');

    const guildUpdateFrame = await waitForOp(aliceFrames, aliceWs, 'GUILD_UPDATE');
    expect(guildUpdateFrame.d.guild.name).toBe('Guildly Sovereign Hub');

    const auditRes = await fetch(`${serverUrl}/api/audit-logs?limit=20`, {
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(auditRes.status).toBe(200);
    const { logs } = (await auditRes.json()) as { logs: AuditLogDTO[] };
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.some((l) => l.action === 'GUILD_UPDATE')).toBe(true);

    aliceWs.close();
  });

  it('supports Step 5 WebRTC Voice, Video & Screen-Sharing Stage Rooms (VOICE_JOIN, VOICE_STATE_SET, VOICE_SIGNAL_RELAY & VOICE_LEAVE)', async () => {
    const aliceFrames: ServerFrame[] = [];
    const bobFrames: ServerFrame[] = [];

    const aliceWs = new WebSocket(wsUrl, { headers: { Origin: ORIGIN } });
    aliceWs.on('message', (raw) => aliceFrames.push(JSON.parse(raw.toString()) as ServerFrame));
    await waitForOp(aliceFrames, aliceWs, 'HELLO');
    aliceWs.send(JSON.stringify({ op: 'IDENTIFY', d: { token: aliceToken } }));
    const aliceReady = await waitForOp(aliceFrames, aliceWs, 'READY');

    const bobWs = new WebSocket(wsUrl, { headers: { Origin: ORIGIN } });
    bobWs.on('message', (raw) => bobFrames.push(JSON.parse(raw.toString()) as ServerFrame));
    await waitForOp(bobFrames, bobWs, 'HELLO');
    bobWs.send(JSON.stringify({ op: 'IDENTIFY', d: { token: bobToken } }));
    await waitForOp(bobFrames, bobWs, 'READY');

    // 1. Verify #voice-lounge (VOICE_STAGE) is seeded by default
    const voiceLounge = aliceReady.d.channels.find((c) => c.type === 'VOICE_STAGE');
    expect(voiceLounge).toBeDefined();
    expect(voiceLounge!.name).toBe('voice-lounge');

    // 2. Alice and Bob both join #voice-lounge
    aliceWs.send(
      JSON.stringify({
        op: 'VOICE_JOIN',
        d: { channelId: voiceLounge!.id, muted: false, deafened: false },
      }),
    );
    await waitForOp(
      aliceFrames,
      aliceWs,
      'VOICE_STATE_UPDATE',
      (f) => f.d.states.some((s) => s.userId === aliceReady.d.self.id),
    );

    bobWs.send(
      JSON.stringify({
        op: 'VOICE_JOIN',
        d: { channelId: voiceLounge!.id, muted: false, deafened: false },
      }),
    );
    const bothInRoom = await waitForOp(
      aliceFrames,
      aliceWs,
      'VOICE_STATE_UPDATE',
      (f) => f.d.states.filter((s) => s.channelId === voiceLounge!.id).length === 2,
    );
    expect(bothInRoom.d.states).toHaveLength(2);

    // 3. Alice turns on screen sharing & camera
    aliceWs.send(
      JSON.stringify({
        op: 'VOICE_STATE_SET',
        d: { screenSharing: true, videoEnabled: true, speaking: true },
      }),
    );
    const screenUpdate = await waitForOp(
      bobFrames,
      bobWs,
      'VOICE_STATE_UPDATE',
      (f) =>
        f.d.states.some(
          (s) => s.userId === aliceReady.d.self.id && s.screenSharing && s.videoEnabled,
        ),
    );
    expect(screenUpdate.d.states.find((s) => s.userId === aliceReady.d.self.id)?.speaking).toBe(
      true,
    );

    // 4. Alice sends a WebRTC SDP offer to Bob via VOICE_SIGNAL -> Bob receives VOICE_SIGNAL_RELAY
    aliceWs.send(
      JSON.stringify({
        op: 'VOICE_SIGNAL',
        d: {
          targetUserId: bobUserId,
          signalType: 'offer',
          payload: { sdp: { type: 'offer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' } },
        },
      }),
    );

    const relayed = await waitForOp(bobFrames, bobWs, 'VOICE_SIGNAL_RELAY');
    expect(relayed.d.fromUserId).toBe(aliceReady.d.self.id);
    expect(relayed.d.channelId).toBe(voiceLounge!.id);
    expect(relayed.d.signalType).toBe('offer');

    // 5. Bob leaves the voice room
    bobWs.send(JSON.stringify({ op: 'VOICE_LEAVE', d: {} }));
    const afterLeave = await waitForOp(
      aliceFrames,
      aliceWs,
      'VOICE_STATE_UPDATE',
      (f) => !f.d.states.some((s) => s.userId === bobUserId),
    );
    expect(afterLeave.d.states).toHaveLength(1);

    aliceWs.close();
    bobWs.close();
  });

  it('Step 6: Security audit log, kick member, and ban/unban moderation', async () => {
    // 1. Alice creates an invite and Charlie registers
    const invRes = await fetch(`${serverUrl}/api/invites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `guildly_session=${aliceToken}`,
        Origin: ORIGIN,
      },
      body: JSON.stringify({}),
    });
    expect(invRes.status).toBe(201);
    const charlieInvite = (await invRes.json()) as { code: string };

    const charlieReg = await fetch(`${serverUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({
        username: 'charlie',
        displayName: 'Charlie Brown',
        password: 'CharliePassword123!',
        inviteCode: charlieInvite.code,
      }),
    });
    expect(charlieReg.status).toBe(201);
    const charlieUser = ((await charlieReg.json()) as { user: { id: string } }).user;

    // 2. Alice inspects the Security Audit Log
    const auditRes = await fetch(`${serverUrl}/api/audit-logs`, {
      headers: { Cookie: `guildly_session=${aliceToken}`, Origin: ORIGIN },
    });
    expect(auditRes.status).toBe(200);
    const auditData = (await auditRes.json()) as { logs: AuditLogDTO[] };
    expect(auditData.logs.length).toBeGreaterThan(0);
    expect(auditData.logs.some((l) => l.action === 'INVITE_CREATE')).toBe(true);

    // 3. Alice kicks Charlie
    const kickRes = await fetch(`${serverUrl}/api/members/${charlieUser.id}/kick`, {
      method: 'DELETE',
      headers: { Cookie: `guildly_session=${aliceToken}`, Origin: ORIGIN },
    });
    expect(kickRes.status).toBe(200);

    const auditAfterKick = await fetch(`${serverUrl}/api/audit-logs`, {
      headers: { Cookie: `guildly_session=${aliceToken}`, Origin: ORIGIN },
    });
    const kickLogs = ((await auditAfterKick.json()) as { logs: AuditLogDTO[] }).logs;
    expect(kickLogs.some((l) => l.action === 'MEMBER_KICK' && l.target === '@charlie')).toBe(true);

    // Verify AI agents cannot be kicked, banned, or DM'd
    const botsListRes = await fetch(`${serverUrl}/api/bots`, {
      headers: { Cookie: `guildly_session=${aliceToken}`, Origin: ORIGIN },
    });
    expect(botsListRes.status).toBe(200);
    const { bots } = (await botsListRes.json()) as { bots: BotConfigDTO[] };
    expect(bots.length).toBeGreaterThan(0);
    const targetBotUserId = bots[0]!.userId;

    const kickBotRes = await fetch(`${serverUrl}/api/members/${targetBotUserId}/kick`, {
      method: 'DELETE',
      headers: { Cookie: `guildly_session=${aliceToken}`, Origin: ORIGIN },
    });
    expect(kickBotRes.status).toBe(403);

    const banBotRes = await fetch(`${serverUrl}/api/members/${targetBotUserId}/ban`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `guildly_session=${aliceToken}`,
        Origin: ORIGIN,
      },
      body: JSON.stringify({ reason: 'cannot ban bots' }),
    });
    expect(banBotRes.status).toBe(403);

    const dmBotRes = await fetch(`${serverUrl}/api/dms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `guildly_session=${aliceToken}`,
        Origin: ORIGIN,
      },
      body: JSON.stringify({ recipientIds: [targetBotUserId] }),
    });
    expect(dmBotRes.status).toBe(400);

    // 4. Alice bans Bob with a reason
    const banRes = await fetch(`${serverUrl}/api/members/${bobUserId}/ban`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `guildly_session=${aliceToken}`,
        Origin: ORIGIN,
      },
      body: JSON.stringify({ reason: 'Inappropriate conduct in voice lounge' }),
    });
    expect(banRes.status).toBe(200);

    // Bob's login must now be blocked with 403 Forbidden
    const bobLoginRes = await fetch(`${serverUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({ username: 'bob', password: 'bob-strong-password-123' }),
    });
    expect(bobLoginRes.status).toBe(403);
    const bobErr = await bobLoginRes.text();
    expect(bobErr).toContain('banned');

    // 5. Alice inspects the active Bans list
    const bansListRes = await fetch(`${serverUrl}/api/guild/bans`, {
      headers: { Cookie: `guildly_session=${aliceToken}`, Origin: ORIGIN },
    });
    expect(bansListRes.status).toBe(200);
    const bansData = (await bansListRes.json()) as { bans: any[] };
    expect(bansData.bans).toHaveLength(1);
    expect(bansData.bans[0].username).toBe('bob');
    expect(bansData.bans[0].reason).toBe('Inappropriate conduct in voice lounge');

    // 6. Alice revokes the ban (Unbans Bob)
    const unbanRes = await fetch(`${serverUrl}/api/guild/bans/${bobUserId}`, {
      method: 'DELETE',
      headers: { Cookie: `guildly_session=${aliceToken}`, Origin: ORIGIN },
    });
    expect(unbanRes.status).toBe(200);

    const bansAfterUnban = await fetch(`${serverUrl}/api/guild/bans`, {
      headers: { Cookie: `guildly_session=${aliceToken}`, Origin: ORIGIN },
    });
    const bansAfterData = (await bansAfterUnban.json()) as { bans: any[] };
    expect(bansAfterData.bans).toHaveLength(0);

    // Verify MEMBER_UNBAN audit log was recorded
    const finalAudit = await fetch(`${serverUrl}/api/audit-logs`, {
      headers: { Cookie: `guildly_session=${aliceToken}`, Origin: ORIGIN },
    });
    const finalLogs = ((await finalAudit.json()) as { logs: AuditLogDTO[] }).logs;
    expect(finalLogs.some((l) => l.action === 'MEMBER_UNBAN' && l.target === '@bob')).toBe(true);
  });

  it('11. supports VAPID Web Push subscription management and one-click guild notification muting', async () => {
    // 1. Fetch sovereign VAPID public key
    const vapidRes = await fetch(`${serverUrl}/api/notifications/vapid-key`);
    expect(vapidRes.status).toBe(200);
    const { publicKey } = (await vapidRes.json()) as { publicKey: string };
    expect(publicKey).toBeDefined();
    expect(publicKey.length).toBeGreaterThan(20);

    // 2. Subscribe a browser push endpoint for Alice
    const testEndpoint = 'https://fcm.googleapis.com/fcm/send/test-sub-token-123';
    const subRes = await fetch(`${serverUrl}/api/notifications/subscribe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `guildly_session=${aliceToken}`,
        Origin: ORIGIN,
      },
      body: JSON.stringify({
        endpoint: testEndpoint,
        keys: {
          p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4Ywf',
          auth: 'tBHItJI5svbpez7KI4CCXg',
        },
      }),
    });
    expect(subRes.status).toBe(200);
    const subData = (await subRes.json()) as { ok: boolean };
    expect(subData.ok).toBe(true);

    // 3. Alice mutes the entire guild
    const muteRes = await fetch(`${serverUrl}/api/guild/notifications/mute`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `guildly_session=${aliceToken}`,
        Origin: ORIGIN,
      },
      body: JSON.stringify({ muted: true }),
    });
    expect(muteRes.status).toBe(200);
    const muteData = (await muteRes.json()) as { muted: boolean };
    expect(muteData.muted).toBe(true);

    // Check preferences endpoint
    const prefRes = await fetch(`${serverUrl}/api/guild/notifications/preferences`, {
      headers: { Cookie: `guildly_session=${aliceToken}`, Origin: ORIGIN },
    });
    expect(prefRes.status).toBe(200);
    expect(((await prefRes.json()) as { muted: boolean }).muted).toBe(true);

    // 4. Alice unmutes the entire guild
    const unmuteRes = await fetch(`${serverUrl}/api/guild/notifications/mute`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `guildly_session=${aliceToken}`,
        Origin: ORIGIN,
      },
      body: JSON.stringify({ muted: false }),
    });
    expect(unmuteRes.status).toBe(200);
    expect(((await unmuteRes.json()) as { muted: boolean }).muted).toBe(false);

    // 4b. Per-channel notification overrides persist in DB and hydrate in GET /api/guild snapshot
    const setChannelNotifRes = await fetch(`${serverUrl}/api/channels/${generalChannelId}/notifications`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `guildly_session=${aliceToken}`,
        Origin: ORIGIN,
      },
      body: JSON.stringify({ level: 'ALL' }),
    });
    expect(setChannelNotifRes.status).toBe(200);
    const setChannelNotifData = (await setChannelNotifRes.json()) as {
      setting: ChannelNotificationSetting;
    };
    expect(setChannelNotifData.setting.channelId).toBe(generalChannelId);
    expect(setChannelNotifData.setting.level).toBe('ALL');

    const snapshotWithNotifRes = await fetch(`${serverUrl}/api/guild`, {
      headers: { Cookie: `guildly_session=${aliceToken}`, Origin: ORIGIN },
    });
    expect(snapshotWithNotifRes.status).toBe(200);
    const snapshotWithNotif = (await snapshotWithNotifRes.json()) as GuildSnapshot;
    expect(
      snapshotWithNotif.channelNotificationSettings?.some(
        (s) => s.channelId === generalChannelId && s.level === 'ALL',
      ),
    ).toBe(true);

    // Reset back to DEFAULT removes the override
    const resetChannelNotifRes = await fetch(
      `${serverUrl}/api/channels/${generalChannelId}/notifications`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `guildly_session=${aliceToken}`,
          Origin: ORIGIN,
        },
        body: JSON.stringify({ level: 'DEFAULT' }),
      },
    );
    expect(resetChannelNotifRes.status).toBe(200);
    const resetData = (await resetChannelNotifRes.json()) as {
      setting: ChannelNotificationSetting;
    };
    expect(resetData.setting.level).toBe('DEFAULT');

    // 5. Unsubscribe push endpoint
    const unsubRes = await fetch(`${serverUrl}/api/notifications/unsubscribe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `guildly_session=${aliceToken}`,
        Origin: ORIGIN,
      },
      body: JSON.stringify({ endpoint: testEndpoint }),
    });
    expect(unsubRes.status).toBe(200);
    expect(((await unsubRes.json()) as { ok: boolean }).ok).toBe(true);
  });

  it('12. supports comprehensive member governance (active, kicked, banned) and account purging', async () => {
    // 1. Fetch governance members list (Alice is Admin)
    const govRes = await fetch(`${serverUrl}/api/guild/members/governance`, {
      headers: { Cookie: `guildly_session=${aliceToken}`, Origin: ORIGIN },
    });
    expect(govRes.status).toBe(200);
    const { members } = (await govRes.json()) as { members: GuildMemberAccountDTO[] };
    expect(members.length).toBeGreaterThanOrEqual(2);

    const aliceEntry = members.find((m) => m.username === 'alice');
    expect(aliceEntry).toBeDefined();
    expect(aliceEntry!.status).toBe('active');
    expect(aliceEntry!.isInstanceAdmin).toBe(true);

    const bobEntry = members.find((m) => m.username === 'bob');
    expect(bobEntry).toBeDefined();
    expect(bobEntry!.status).toBe('kicked');

    // 2. Restore Bob to guild
    const restoreRes = await fetch(`${serverUrl}/api/members/${bobEntry!.id}/restore`, {
      method: 'POST',
      headers: { Cookie: `guildly_session=${aliceToken}`, Origin: ORIGIN },
    });
    expect(restoreRes.status).toBe(200);

    // Verify Bob is now active
    const govRes2 = await fetch(`${serverUrl}/api/guild/members/governance`, {
      headers: { Cookie: `guildly_session=${aliceToken}`, Origin: ORIGIN },
    });
    const members2 = ((await govRes2.json()) as { members: GuildMemberAccountDTO[] }).members;
    const restoredBob = members2.find((m) => m.username === 'bob');
    expect(restoredBob!.status).toBe('active');

    // 3. Purge Bob's account completely
    const purgeRes = await fetch(`${serverUrl}/api/members/${bobEntry!.id}/purge`, {
      method: 'DELETE',
      headers: { Cookie: `guildly_session=${aliceToken}`, Origin: ORIGIN },
    });
    expect(purgeRes.status).toBe(200);
    const purgeData = (await purgeRes.json()) as { ok: boolean; username: string };
    expect(purgeData.ok).toBe(true);
    expect(purgeData.username).toBe('bob');

    // 4. Verify username 'bob' is now freed and can be registered again!
    const inviteRes = await fetch(`${serverUrl}/api/invites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `guildly_session=${aliceToken}`,
        Origin: ORIGIN,
      },
      body: JSON.stringify({}),
    });
    const { code: newInviteCode } = (await inviteRes.json()) as { code: string };

    const reRegRes = await fetch(`${serverUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({
        username: 'bob',
        displayName: 'Reborn Bob',
        password: 'Password123!',
        inviteCode: newInviteCode,
      }),
    });
    expect(reRegRes.status).toBe(201);
  });

  it('keeps DM and Group DM message/conversation deletion strictly per-user and blocks purge', async () => {
    // 1. Invite & register two fresh members (`dm_dan`, `dm_eve`)
    const inviteRes = await fetch(`${serverUrl}/api/invites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({ maxUses: 2, expiresInHours: 1 }),
    });
    expect(inviteRes.status).toBe(201);
    const { code: dmInvite } = (await inviteRes.json()) as { code: string };

    const regUser = async (username: string, displayName: string) => {
      const res = await fetch(`${serverUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          username,
          displayName,
          password: 'DmStrongPassword123!',
          inviteCode: dmInvite,
        }),
      });
      expect(res.status).toBe(201);
      const token = extractCookieToken(res.headers.get('set-cookie') ?? undefined);
      const body = (await res.json()) as { user: { id: string } };
      return { token, userId: body.user.id };
    };

    const dan = await regUser('dm_dan', 'DM Dan');
    const eve = await regUser('dm_eve', 'DM Eve');

    const guildSnapForRoles = (await (
      await fetch(`${serverUrl}/api/guild`, {
        headers: { Authorization: `Bearer ${aliceToken}` },
      })
    ).json()) as { roles: Array<{ id: string; name: string }> };
    const memberRole = guildSnapForRoles.roles.find((r) => r.name === 'Member');
    expect(memberRole).toBeDefined();
    const promoteDanRes = await fetch(`${serverUrl}/api/members/${dan.userId}/roles`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({ roleIds: [memberRole!.id] }),
    });
    expect(promoteDanRes.status).toBe(200);

    const connectWs = async (token: string) => {
      const frames: ServerFrame[] = [];
      const ws = new WebSocket(wsUrl, { headers: { Origin: ORIGIN } });
      ws.on('message', (raw) => frames.push(JSON.parse(raw.toString()) as ServerFrame));
      await waitForOp(frames, ws, 'HELLO');
      ws.send(JSON.stringify({ op: 'IDENTIFY', d: { token } }));
      await waitForOp(frames, ws, 'READY');
      return { ws, frames };
    };

    const aliceConn = await connectWs(aliceToken);
    const danConn = await connectWs(dan.token);
    const eveConn = await connectWs(eve.token);

    try {
      // 2. Open 1-on-1 DM between Alice and Dan
      const dmCreateRes = await fetch(`${serverUrl}/api/dms`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Authorization: `Bearer ${aliceToken}`,
        },
        body: JSON.stringify({ recipientIds: [dan.userId] }),
      });
      expect(dmCreateRes.status).toBe(201);
      const { channel: dmChannel } = (await dmCreateRes.json()) as { channel: { id: string } };
      const dmId = dmChannel.id;

      // Recipient (Dan) does NOT see the 1-on-1 DM until the first message is sent
      const danGuildBeforeDmMsg = (await (
        await fetch(`${serverUrl}/api/guild`, {
          headers: { Authorization: `Bearer ${dan.token}` },
        })
      ).json()) as { channels: Array<{ id: string }> };
      expect(danGuildBeforeDmMsg.channels.some((c) => c.id === dmId)).toBe(false);
      expect(
        danConn.frames.some((f) => f.op === 'CHANNEL_CREATE' && f.d.channel.id === dmId),
      ).toBe(false);

      // Alice sends m1 & pins it; Dan receives CHANNEL_CREATE + MESSAGE_CREATE and replies with m2
      const danIdxBeforeM1 = danConn.frames.length;
      aliceConn.ws.send(
        JSON.stringify({
          op: 'MESSAGE_SEND',
          d: { channelId: dmId, content: 'dmsecret alpha message', nonce: 'dm-m1' },
        }),
      );
      const m1Frame = await waitForOp(
        aliceConn.frames,
        aliceConn.ws,
        'MESSAGE_CREATE',
        (f) => f.d.nonce === 'dm-m1',
      );
      const m1Id = m1Frame.d.message.id;
      await waitForOp(
        danConn.frames,
        danConn.ws,
        'MESSAGE_CREATE',
        (f) => f.d.nonce === 'dm-m1',
      );
      const danM1Frames = danConn.frames.slice(danIdxBeforeM1);
      const danDmCreateIdx = danM1Frames.findIndex(
        (f) => f.op === 'CHANNEL_CREATE' && f.d.channel.id === dmId,
      );
      const danM1Idx = danM1Frames.findIndex(
        (f) => f.op === 'MESSAGE_CREATE' && f.d.message.id === m1Id,
      );
      expect(danDmCreateIdx).toBeGreaterThanOrEqual(0);
      expect(danM1Idx).toBeGreaterThan(danDmCreateIdx);

      aliceConn.ws.send(JSON.stringify({ op: 'MESSAGE_PIN', d: { messageId: m1Id, pinned: true } }));
      await waitForOp(
        aliceConn.frames,
        aliceConn.ws,
        'MESSAGE_UPDATE',
        (f) => f.d.message.id === m1Id && f.d.message.isPinned === true,
      );

      danConn.ws.send(
        JSON.stringify({
          op: 'MESSAGE_SEND',
          d: { channelId: dmId, content: 'dmsecret peer reply', replyToId: m1Id, nonce: 'dm-m2' },
        }),
      );
      const m2Frame = await waitForOp(
        danConn.frames,
        danConn.ws,
        'MESSAGE_CREATE',
        (f) => f.d.nonce === 'dm-m2',
      );
      const m2Id = m2Frame.d.message.id;

      // Alice uploads an attachment in the DM, sends a message, and deletes her own message -> deleted for both & upload purged
      const dmAttUploadRes = await fetch(`${serverUrl}/api/channels/${dmId}/attachments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Authorization: `Bearer ${aliceToken}`,
        },
        body: JSON.stringify({
          filename: 'dm-secret.exe',
          mimeType: 'application/octet-stream',
          dataBase64: Buffer.from('MZ-sensitive-dm-exe').toString('base64'),
        }),
      });
      expect(dmAttUploadRes.status).toBe(201);
      const { attachment: dmAtt } = (await dmAttUploadRes.json()) as {
        attachment: AttachmentWidgetPayload;
      };
      const dmUploadSubdir = path.join(testUploadDir, 'dms', dmId);
      expect(existsSync(dmUploadSubdir)).toBe(true);
      expect(readdirSync(dmUploadSubdir).some((f) => f.endsWith('.exe'))).toBe(true);
      aliceConn.ws.send(
        JSON.stringify({
          op: 'MESSAGE_SEND',
          d: {
            channelId: dmId,
            content: 'check this dm attachment',
            attachmentIds: [dmAtt.attachmentId],
            nonce: 'dm-att-own',
          },
        }),
      );
      const dmOwnAttFrame = await waitForOp(
        danConn.frames,
        danConn.ws,
        'MESSAGE_CREATE',
        (f) => f.d.nonce === 'dm-att-own',
      );
      const dmOwnAttMsgId = dmOwnAttFrame.d.message.id;

      const dmAttBeforeDel = await fetch(`${serverUrl}${dmAtt.url}`, {
        headers: { Authorization: `Bearer ${dan.token}` },
      });
      expect(dmAttBeforeDel.status).toBe(200);

      aliceConn.ws.send(JSON.stringify({ op: 'MESSAGE_DELETE', d: { messageId: dmOwnAttMsgId } }));
      await waitForOp(
        aliceConn.frames,
        aliceConn.ws,
        'MESSAGE_DELETE',
        (f) => f.d.channelId === dmId && f.d.messageId === dmOwnAttMsgId,
      );
      await waitForOp(
        danConn.frames,
        danConn.ws,
        'MESSAGE_DELETE',
        (f) => f.d.channelId === dmId && f.d.messageId === dmOwnAttMsgId,
      );
      const dmAttAfterDel = await fetch(`${serverUrl}${dmAtt.url}`, {
        headers: { Authorization: `Bearer ${dan.token}` },
      });
      expect(dmAttAfterDel.status).toBe(404);
      expect(existsSync(dmUploadSubdir)).toBe(false);

      // Dan uploads an attachment and sends a message; Alice deleting Dan's message only hides it for Alice and preserves Dan's upload until Dan also deletes it
      const danAttUploadRes = await fetch(`${serverUrl}/api/channels/${dmId}/attachments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Authorization: `Bearer ${dan.token}`,
        },
        body: JSON.stringify({
          filename: 'dan-photo.txt',
          mimeType: 'text/plain',
          dataBase64: Buffer.from('dan shared file').toString('base64'),
        }),
      });
      expect(danAttUploadRes.status).toBe(201);
      const { attachment: danAtt } = (await danAttUploadRes.json()) as {
        attachment: AttachmentWidgetPayload;
      };
      danConn.ws.send(
        JSON.stringify({
          op: 'MESSAGE_SEND',
          d: {
            channelId: dmId,
            content: 'dan attachment message',
            attachmentIds: [danAtt.attachmentId],
            nonce: 'dm-att-peer',
          },
        }),
      );
      const dmPeerAttFrame = await waitForOp(
        aliceConn.frames,
        aliceConn.ws,
        'MESSAGE_CREATE',
        (f) => f.d.nonce === 'dm-att-peer',
      );
      const dmPeerAttMsgId = dmPeerAttFrame.d.message.id;

      // Alice deletes Dan's messages (m2 and dmPeerAttMsgId) -> hidden for Alice only
      const danLenBeforeDelete = danConn.frames.length;
      aliceConn.ws.send(JSON.stringify({ op: 'MESSAGE_DELETE', d: { messageId: dmPeerAttMsgId } }));
      await waitForOp(
        aliceConn.frames,
        aliceConn.ws,
        'MESSAGE_DELETE',
        (f) => f.d.channelId === dmId && f.d.messageId === dmPeerAttMsgId,
      );
      aliceConn.ws.send(JSON.stringify({ op: 'MESSAGE_DELETE', d: { messageId: m2Id } }));
      await waitForOp(
        aliceConn.frames,
        aliceConn.ws,
        'MESSAGE_DELETE',
        (f) => f.d.channelId === dmId && f.d.messageId === m2Id,
      );

      // Dan still accesses his uploaded file and replies to m2 with m3; settles any realtime frames
      const danAttWhileHidden = await fetch(`${serverUrl}${danAtt.url}`, {
        headers: { Authorization: `Bearer ${dan.token}` },
      });
      expect(danAttWhileHidden.status).toBe(200);

      danConn.ws.send(
        JSON.stringify({
          op: 'MESSAGE_SEND',
          d: { channelId: dmId, content: 'dmreplyafter still referencing m2', replyToId: m2Id, nonce: 'dm-m3' },
        }),
      );
      const m3Frame = await waitForOp(
        aliceConn.frames,
        aliceConn.ws,
        'MESSAGE_CREATE',
        (f) => f.d.nonce === 'dm-m3',
      );
      const m3Id = m3Frame.d.message.id;

      // Dan must NOT have received MESSAGE_DELETE for m2 or dmPeerAttMsgId
      const danDeletes = danConn.frames
        .slice(danLenBeforeDelete)
        .filter((f) => f.op === 'MESSAGE_DELETE' && f.d.channelId === dmId);
      expect(danDeletes).toHaveLength(0);

      // Dan now deletes his own attachment message -> upload is immediately removed
      danConn.ws.send(JSON.stringify({ op: 'MESSAGE_DELETE', d: { messageId: dmPeerAttMsgId } }));
      await waitForOp(
        danConn.frames,
        danConn.ws,
        'MESSAGE_DELETE',
        (f) => f.d.channelId === dmId && f.d.messageId === dmPeerAttMsgId,
      );
      const danAttAfterOwnDel = await fetch(`${serverUrl}${danAtt.url}`, {
        headers: { Authorization: `Bearer ${dan.token}` },
      });
      expect(danAttAfterOwnDel.status).toBe(404);

      // Alice sees m1 and m3 with m3.replyTo nulled out (m2 is hidden for Alice)
      const aliceMsgsRes = await fetch(`${serverUrl}/api/channels/${dmId}/messages`, {
        headers: { Authorization: `Bearer ${aliceToken}` },
      });
      const aliceMsgs = ((await aliceMsgsRes.json()) as {
        messages: Array<{ id: string; replyToId: string | null; replyTo: unknown }>;
      }).messages;
      expect(aliceMsgs.map((m) => m.id)).toEqual([m1Id, m3Id]);
      expect(aliceMsgs[1]?.replyToId).toBeNull();
      expect(aliceMsgs[1]?.replyTo).toBeNull();

      const alicePinsRes = await fetch(`${serverUrl}/api/channels/${dmId}/pins`, {
        headers: { Authorization: `Bearer ${aliceToken}` },
      });
      const alicePins = ((await alicePinsRes.json()) as { messages: Array<{ id: string }> }).messages;
      expect(alicePins.map((m) => m.id)).toEqual([m1Id]);

      const aliceSearchRes = await fetch(`${serverUrl}/api/messages/search?q=dmsecret`, {
        headers: { Authorization: `Bearer ${aliceToken}` },
      });
      const aliceSearch = ((await aliceSearchRes.json()) as { messages: Array<{ id: string }> }).messages;
      expect(aliceSearch.map((m) => m.id)).toEqual([m1Id]);

      // Dan still sees m1, m2, m3 (with m3.replyTo preserved), pinned m1, and search results
      const danMsgsRes = await fetch(`${serverUrl}/api/channels/${dmId}/messages`, {
        headers: { Authorization: `Bearer ${dan.token}` },
      });
      const danMsgs = ((await danMsgsRes.json()) as {
        messages: Array<{ id: string; replyToId: string | null; replyTo: { id: string } | null }>;
      }).messages;
      expect(danMsgs.map((m) => m.id)).toEqual([m1Id, m2Id, m3Id]);
      expect(danMsgs[2]?.replyToId).toBe(m2Id);
      expect(danMsgs[2]?.replyTo?.id).toBe(m2Id);

      const danPinsRes = await fetch(`${serverUrl}/api/channels/${dmId}/pins`, {
        headers: { Authorization: `Bearer ${dan.token}` },
      });
      const danPins = ((await danPinsRes.json()) as { messages: Array<{ id: string }> }).messages;
      expect(danPins.map((m) => m.id)).toEqual([m1Id]);

      const danSearchRes = await fetch(`${serverUrl}/api/messages/search?q=dmsecret`, {
        headers: { Authorization: `Bearer ${dan.token}` },
      });
      const danSearch = ((await danSearchRes.json()) as { messages: Array<{ id: string }> }).messages;
      expect(danSearch.map((m) => m.id).sort()).toEqual([m1Id, m2Id].sort());

      // 3. Group DM (3-way) + purge block + peer deletion isolation
      const grpRes = await fetch(`${serverUrl}/api/dms`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Authorization: `Bearer ${aliceToken}`,
        },
        body: JSON.stringify({ recipientIds: [dan.userId, eve.userId], name: 'Trio Chat' }),
      });
      expect(grpRes.status).toBe(201);
      const { channel: grpChannel } = (await grpRes.json()) as { channel: { id: string } };
      const groupDmId = grpChannel.id;

      // Recipients (Dan & Eve) do NOT see the Group DM until the first message is sent
      const [danGuildBeforeGrp, eveGuildBeforeGrp] = await Promise.all([
        fetch(`${serverUrl}/api/guild`, {
          headers: { Authorization: `Bearer ${dan.token}` },
        }).then((r) => r.json() as Promise<{ channels: Array<{ id: string }> }>),
        fetch(`${serverUrl}/api/guild`, {
          headers: { Authorization: `Bearer ${eve.token}` },
        }).then((r) => r.json() as Promise<{ channels: Array<{ id: string }> }>),
      ]);
      expect(danGuildBeforeGrp.channels.some((c) => c.id === groupDmId)).toBe(false);
      expect(eveGuildBeforeGrp.channels.some((c) => c.id === groupDmId)).toBe(false);
      expect(
        danConn.frames.some((f) => f.op === 'CHANNEL_CREATE' && f.d.channel.id === groupDmId),
      ).toBe(false);
      expect(
        eveConn.frames.some((f) => f.op === 'CHANNEL_CREATE' && f.d.channel.id === groupDmId),
      ).toBe(false);

      const purgeRes = await fetch(`${serverUrl}/api/channels/${groupDmId}/messages/purge`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Authorization: `Bearer ${aliceToken}`,
        },
        body: JSON.stringify({ count: 10 }),
      });
      expect(purgeRes.status).toBe(400);

      aliceConn.ws.send(
        JSON.stringify({
          op: 'MESSAGE_SEND',
          d: { channelId: groupDmId, content: 'grpsecret alice line', nonce: 'grp-g1' },
        }),
      );
      const g1Frame = await waitForOp(
        aliceConn.frames,
        aliceConn.ws,
        'MESSAGE_CREATE',
        (f) => f.d.nonce === 'grp-g1',
      );
      const g1Id = g1Frame.d.message.id;

      danConn.ws.send(
        JSON.stringify({
          op: 'MESSAGE_SEND',
          d: { channelId: groupDmId, content: 'grpsecret dan line', nonce: 'grp-g2' },
        }),
      );
      const g2Frame = await waitForOp(
        eveConn.frames,
        eveConn.ws,
        'MESSAGE_CREATE',
        (f) => f.d.nonce === 'grp-g2',
      );
      const g2Id = g2Frame.d.message.id;

      const danLenBeforeGrpDel = danConn.frames.length;
      const eveLenBeforeGrpDel = eveConn.frames.length;
      aliceConn.ws.send(JSON.stringify({ op: 'MESSAGE_DELETE', d: { messageId: g2Id } }));
      await waitForOp(
        aliceConn.frames,
        aliceConn.ws,
        'MESSAGE_DELETE',
        (f) => f.d.channelId === groupDmId && f.d.messageId === g2Id,
      );

      // Sync barrier on Group DM so Dan & Eve process any frames before assertions
      eveConn.ws.send(
        JSON.stringify({
          op: 'MESSAGE_SEND',
          d: { channelId: groupDmId, content: 'grp ping', nonce: 'grp-ping' },
        }),
      );
      await waitForOp(danConn.frames, danConn.ws, 'MESSAGE_CREATE', (f) => f.d.nonce === 'grp-ping');
      await waitForOp(eveConn.frames, eveConn.ws, 'MESSAGE_CREATE', (f) => f.d.nonce === 'grp-ping');

      expect(
        danConn.frames
          .slice(danLenBeforeGrpDel)
          .filter((f) => f.op === 'MESSAGE_DELETE' && f.d.channelId === groupDmId),
      ).toHaveLength(0);
      expect(
        eveConn.frames
          .slice(eveLenBeforeGrpDel)
          .filter((f) => f.op === 'MESSAGE_DELETE' && f.d.channelId === groupDmId),
      ).toHaveLength(0);

      const aliceGrpSearch = (await (
        await fetch(`${serverUrl}/api/messages/search?q=grpsecret`, {
          headers: { Authorization: `Bearer ${aliceToken}` },
        })
      ).json()) as { messages: Array<{ id: string }> };
      expect(aliceGrpSearch.messages.map((m) => m.id)).toEqual([g1Id]);

      const eveGrpMsgs = (await (
        await fetch(`${serverUrl}/api/channels/${groupDmId}/messages`, {
          headers: { Authorization: `Bearer ${eve.token}` },
        })
      ).json()) as { messages: Array<{ id: string }> };
      expect(eveGrpMsgs.messages.map((m) => m.id)).toContain(g2Id);

      // 4. Delete DM conversation for Alice: hides from Alice only, clears history, unhides on new message or POST /api/dms
      const danLenBeforeConvDel = danConn.frames.length;
      const delDmRes = await fetch(`${serverUrl}/api/dms/${dmId}`, {
        method: 'DELETE',
        headers: { Origin: ORIGIN, Authorization: `Bearer ${aliceToken}` },
      });
      expect(delDmRes.status).toBe(200);
      await waitForOp(
        aliceConn.frames,
        aliceConn.ws,
        'CHANNEL_DELETE',
        (f) => f.d.channelId === dmId,
      );

      // Alice's guild snapshot & search no longer show the DM or its pre-clear messages
      const aliceGuildAfterDel = (await (
        await fetch(`${serverUrl}/api/guild`, {
          headers: { Authorization: `Bearer ${aliceToken}` },
        })
      ).json()) as { channels: Array<{ id: string }> };
      expect(aliceGuildAfterDel.channels.some((c) => c.id === dmId)).toBe(false);

      const aliceSearchAfterDel = (await (
        await fetch(`${serverUrl}/api/messages/search?q=dmreplyafter`, {
          headers: { Authorization: `Bearer ${aliceToken}` },
        })
      ).json()) as { messages: Array<{ id: string }> };
      expect(aliceSearchAfterDel.messages).toHaveLength(0);

      // Dan's guild snapshot & full DM history remain intact
      const danGuildAfterDel = (await (
        await fetch(`${serverUrl}/api/guild`, {
          headers: { Authorization: `Bearer ${dan.token}` },
        })
      ).json()) as { channels: Array<{ id: string }> };
      expect(danGuildAfterDel.channels.some((c) => c.id === dmId)).toBe(true);

      const danMsgsAfterDel = (await (
        await fetch(`${serverUrl}/api/channels/${dmId}/messages`, {
          headers: { Authorization: `Bearer ${dan.token}` },
        })
      ).json()) as { messages: Array<{ id: string }> };
      expect(danMsgsAfterDel.messages.map((m) => m.id)).toEqual([m1Id, m2Id, m3Id]);

      // Dan sends a new message -> CHANNEL_CREATE unhides the DM for Alice before MESSAGE_CREATE
      const aliceIdxBeforeM4 = aliceConn.frames.length;
      danConn.ws.send(
        JSON.stringify({
          op: 'MESSAGE_SEND',
          d: { channelId: dmId, content: 'after-clear hello alice', nonce: 'dm-m4' },
        }),
      );
      const m4Frame = await waitForOp(
        aliceConn.frames,
        aliceConn.ws,
        'MESSAGE_CREATE',
        (f) => f.d.nonce === 'dm-m4',
      );
      const m4Id = m4Frame.d.message.id;

      // Dan still should never have received CHANNEL_DELETE for dmId
      expect(
        danConn.frames
          .slice(danLenBeforeConvDel)
          .filter((f) => f.op === 'CHANNEL_DELETE' && f.d.channelId === dmId),
      ).toHaveLength(0);

      const recentAliceFrames = aliceConn.frames.slice(aliceIdxBeforeM4);
      const unhideIdx = recentAliceFrames.findIndex(
        (f) => f.op === 'CHANNEL_CREATE' && f.d.channel.id === dmId,
      );
      const m4Idx = recentAliceFrames.findIndex(
        (f) => f.op === 'MESSAGE_CREATE' && f.d.message.id === m4Id,
      );
      expect(unhideIdx).toBeGreaterThanOrEqual(0);
      expect(m4Idx).toBeGreaterThan(unhideIdx);

      // Alice sees ONLY post-clear m4
      const aliceMsgsPostUnhide = (await (
        await fetch(`${serverUrl}/api/channels/${dmId}/messages`, {
          headers: { Authorization: `Bearer ${aliceToken}` },
        })
      ).json()) as { messages: Array<{ id: string }> };
      expect(aliceMsgsPostUnhide.messages.map((m) => m.id)).toEqual([m4Id]);

      // Alice deletes DM a second time and explicitly re-opens it via POST /api/dms
      expect(
        (
          await fetch(`${serverUrl}/api/dms/${dmId}`, {
            method: 'DELETE',
            headers: { Origin: ORIGIN, Authorization: `Bearer ${aliceToken}` },
          })
        ).status,
      ).toBe(200);
      await waitForOp(
        aliceConn.frames,
        aliceConn.ws,
        'CHANNEL_DELETE',
        (f) => f.d.channelId === dmId,
      );

      const reopenRes = await fetch(`${serverUrl}/api/dms`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Authorization: `Bearer ${aliceToken}`,
        },
        body: JSON.stringify({ recipientIds: [dan.userId] }),
      });
      expect(reopenRes.status).toBe(200);
      const reopenBody = (await reopenRes.json()) as { channel: { id: string }; existing: boolean };
      expect(reopenBody.existing).toBe(true);
      expect(reopenBody.channel.id).toBe(dmId);

      const aliceGuildReopened = (await (
        await fetch(`${serverUrl}/api/guild`, {
          headers: { Authorization: `Bearer ${aliceToken}` },
        })
      ).json()) as { channels: Array<{ id: string }> };
      expect(aliceGuildReopened.channels.some((c) => c.id === dmId)).toBe(true);

      const aliceMsgsReopened = (await (
        await fetch(`${serverUrl}/api/channels/${dmId}/messages`, {
          headers: { Authorization: `Bearer ${aliceToken}` },
        })
      ).json()) as { messages: Array<{ id: string }> };
      expect(aliceMsgsReopened.messages).toHaveLength(0);

      // 5. Branching a new Group DM from a 2-person DM, Group DM renaming, history toggles, & leaving
      // Cannot use ?leave=true or PATCH rename on a 1-on-1 DM
      const leave1on1Res = await fetch(`${serverUrl}/api/dms/${dmId}?leave=true`, {
        method: 'DELETE',
        headers: { Origin: ORIGIN, Authorization: `Bearer ${aliceToken}` },
      });
      expect(leave1on1Res.status).toBe(400);

      const rename1on1Res = await fetch(`${serverUrl}/api/dms/${dmId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Authorization: `Bearer ${aliceToken}`,
        },
        body: JSON.stringify({ name: 'Should Fail' }),
      });
      expect(rename1on1Res.status).toBe(400);

      // Alice sends m4b in the 2-person DM before adding Eve
      aliceConn.ws.send(
        JSON.stringify({
          op: 'MESSAGE_SEND',
          d: { channelId: dmId, content: 'pre-eve private message', nonce: 'dm-m4b' },
        }),
      );
      await waitForOp(danConn.frames, danConn.ws, 'MESSAGE_CREATE', (f) => f.d.nonce === 'dm-m4b');

      // Cannot share message history when branching from a 2-person DM
      const addEveWithHistoryRes = await fetch(`${serverUrl}/api/dms/${dmId}/participants`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Authorization: `Bearer ${aliceToken}`,
        },
        body: JSON.stringify({ recipientIds: [eve.userId], includeHistory: true }),
      });
      expect(addEveWithHistoryRes.status).toBe(400);

      // Alice adds Eve from the 2-person DM -> creates a brand-new GROUP_DM and leaves dmId as a 2-person DM
      const addEveRes = await fetch(`${serverUrl}/api/dms/${dmId}/participants`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Authorization: `Bearer ${aliceToken}`,
        },
        body: JSON.stringify({ recipientIds: [eve.userId], name: 'Trio Chat' }),
      });
      expect(addEveRes.status).toBe(201);
      const addEveBody = (await addEveRes.json()) as {
        channel: { id: string; type: string; name: string; participantIds: string[] };
        createdNewGroup: boolean;
      };
      const branchedGroupId = addEveBody.channel.id;
      expect(addEveBody.createdNewGroup).toBe(true);
      expect(branchedGroupId).not.toBe(dmId);
      expect(addEveBody.channel.type).toBe('GROUP_DM');
      expect(addEveBody.channel.name).toBe('Trio Chat');
      expect(addEveBody.channel.participantIds).toContain(eve.userId);

      // Neither Dan nor Eve sees the branched Group DM until the first message is sent
      expect(
        eveConn.frames.some((f) => f.op === 'CHANNEL_CREATE' && f.d.channel.id === branchedGroupId),
      ).toBe(false);
      expect(
        danConn.frames.some((f) => f.op === 'CHANNEL_CREATE' && f.d.channel.id === branchedGroupId),
      ).toBe(false);

      // Original 2-person DM remains a 2-person DM without Eve, and branchedGroupId is still hidden for Dan & Eve
      const [danGuildAfterBranch, eveGuildAfterBranch] = await Promise.all([
        fetch(`${serverUrl}/api/guild`, {
          headers: { Authorization: `Bearer ${dan.token}` },
        }).then((r) => r.json() as Promise<{ channels: Array<{ id: string; type: string; participantIds: string[] }> }>),
        fetch(`${serverUrl}/api/guild`, {
          headers: { Authorization: `Bearer ${eve.token}` },
        }).then((r) => r.json() as Promise<{ channels: Array<{ id: string }> }>),
      ]);
      const originalDm = danGuildAfterBranch.channels.find((c) => c.id === dmId);
      expect(originalDm?.type).toBe('DM');
      expect(originalDm?.participantIds).not.toContain(eve.userId);
      expect(danGuildAfterBranch.channels.some((c) => c.id === branchedGroupId)).toBe(false);
      expect(eveGuildAfterBranch.channels.some((c) => c.id === branchedGroupId)).toBe(false);

      // Eve sees zero history in the new Group DM (and cannot access the 2-person DM)
      const eveBranchedHistory = (await (
        await fetch(`${serverUrl}/api/channels/${branchedGroupId}/messages`, {
          headers: { Authorization: `Bearer ${eve.token}` },
        })
      ).json()) as { messages: Array<{ id: string }> };
      expect(eveBranchedHistory.messages).toHaveLength(0);
      const eveDmAccess = await fetch(`${serverUrl}/api/channels/${dmId}/messages`, {
        headers: { Authorization: `Bearer ${eve.token}` },
      });
      expect(eveDmAccess.status).toBe(404);

      // Alice sends the first message (m5) in the new Group DM -> Dan & Eve now receive CHANNEL_CREATE + MESSAGE_CREATE
      const danIdxBeforeM5 = danConn.frames.length;
      const eveIdxBeforeM5 = eveConn.frames.length;
      aliceConn.ws.send(
        JSON.stringify({
          op: 'MESSAGE_SEND',
          d: { channelId: branchedGroupId, content: 'welcome eve to trio', nonce: 'dm-m5' },
        }),
      );
      const m5Frame = await waitForOp(
        eveConn.frames,
        eveConn.ws,
        'MESSAGE_CREATE',
        (f) => f.d.nonce === 'dm-m5',
      );
      await waitForOp(
        danConn.frames,
        danConn.ws,
        'MESSAGE_CREATE',
        (f) => f.d.nonce === 'dm-m5',
      );
      expect(
        eveConn.frames
          .slice(eveIdxBeforeM5)
          .some((f) => f.op === 'CHANNEL_CREATE' && f.d.channel.id === branchedGroupId),
      ).toBe(true);
      expect(
        danConn.frames
          .slice(danIdxBeforeM5)
          .some((f) => f.op === 'CHANNEL_CREATE' && f.d.channel.id === branchedGroupId),
      ).toBe(true);
      const evePostJoin = (await (
        await fetch(`${serverUrl}/api/channels/${branchedGroupId}/messages`, {
          headers: { Authorization: `Bearer ${eve.token}` },
        })
      ).json()) as { messages: Array<{ id: string }> };
      expect(evePostJoin.messages.map((m) => m.id)).toEqual([m5Frame.d.message.id]);

      // Any participant (e.g. Eve) can rename the Group DM
      const renameGroupRes = await fetch(`${serverUrl}/api/dms/${branchedGroupId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Authorization: `Bearer ${eve.token}`,
        },
        body: JSON.stringify({ name: 'Squad Alpha' }),
      });
      expect(renameGroupRes.status).toBe(200);
      const renameGroupBody = (await renameGroupRes.json()) as {
        channel: { id: string; name: string };
      };
      expect(renameGroupBody.channel.name).toBe('Squad Alpha');
      await waitForOp(
        danConn.frames,
        danConn.ws,
        'CHANNEL_UPDATE',
        (f) => f.d.channel.id === branchedGroupId && f.d.channel.name === 'Squad Alpha',
      );

      // Fetch Alice's userId via /api/auth/me
      const aliceMeRes = await fetch(`${serverUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${aliceToken}` },
      });
      const aliceId = ((await aliceMeRes.json()) as { user: { id: string } }).user.id;

      // Alice uses "Delete & Leave Group" (?leave=true) on groupDmId (still remains GROUP_DM with 2 members)
      const aliceIdxBeforeLeave = aliceConn.frames.length;
      const leaveGrpRes = await fetch(`${serverUrl}/api/dms/${groupDmId}?leave=true`, {
        method: 'DELETE',
        headers: { Origin: ORIGIN, Authorization: `Bearer ${aliceToken}` },
      });
      expect(leaveGrpRes.status).toBe(200);
      await waitForOp(
        aliceConn.frames,
        aliceConn.ws,
        'CHANNEL_DELETE',
        (f) => f.d.channelId === groupDmId,
      );
      await waitForOp(
        danConn.frames,
        danConn.ws,
        'CHANNEL_UPDATE',
        (f) =>
          f.d.channel.id === groupDmId &&
          f.d.channel.type === 'GROUP_DM' &&
          !f.d.channel.participantIds.includes(aliceId),
      );

      // Non-participant (Alice after leaving) cannot rename the Group DM
      const forbiddenRenameRes = await fetch(`${serverUrl}/api/dms/${groupDmId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Authorization: `Bearer ${aliceToken}`,
        },
        body: JSON.stringify({ name: 'Hijacked' }),
      });
      expect(forbiddenRenameRes.status).toBe(403);

      // Subsequent messages in groupDmId do NOT unhide or deliver to Alice
      eveConn.ws.send(
        JSON.stringify({
          op: 'MESSAGE_SEND',
          d: { channelId: groupDmId, content: 'post-leave secret', nonce: 'grp-after-leave' },
        }),
      );
      await waitForOp(
        danConn.frames,
        danConn.ws,
        'MESSAGE_CREATE',
        (f) => f.d.nonce === 'grp-after-leave',
      );

      const alicePostLeaveFrames = aliceConn.frames.slice(aliceIdxBeforeLeave);
      expect(
        alicePostLeaveFrames.filter(
          (f) => f.op === 'CHANNEL_CREATE' && f.d.channel.id === groupDmId,
        ),
      ).toHaveLength(0);
      expect(
        alicePostLeaveFrames.filter(
          (f) => f.op === 'MESSAGE_CREATE' && f.d.message.channelId === groupDmId,
        ),
      ).toHaveLength(0);
      const aliceGuildPostLeave = (await (
        await fetch(`${serverUrl}/api/guild`, {
          headers: { Authorization: `Bearer ${aliceToken}` },
        })
      ).json()) as { channels: Array<{ id: string }> };
      expect(aliceGuildPostLeave.channels.some((c) => c.id === groupDmId)).toBe(false);

      // Dan re-adds Alice to groupDmId WITH history (includeHistory: true)
      const aliceIdxBeforeReadd = aliceConn.frames.length;
      const readdRes = await fetch(`${serverUrl}/api/dms/${groupDmId}/participants`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Authorization: `Bearer ${dan.token}`,
        },
        body: JSON.stringify({ recipientIds: [aliceId], includeHistory: true }),
      });
      expect(readdRes.status).toBe(200);

      await waitForOp(
        eveConn.frames,
        eveConn.ws,
        'CHANNEL_UPDATE',
        (f) => f.d.channel.id === groupDmId && f.d.channel.participantIds.includes(aliceId),
      );
      eveConn.ws.send(
        JSON.stringify({
          op: 'MESSAGE_SEND',
          d: { channelId: groupDmId, content: 'welcome back alice', nonce: 'grp-readd-ping' },
        }),
      );
      await waitForOp(
        aliceConn.frames,
        aliceConn.ws,
        'MESSAGE_CREATE',
        (f) => f.d.nonce === 'grp-readd-ping',
      );
      expect(
        aliceConn.frames
          .slice(aliceIdxBeforeReadd)
          .some((f) => f.op === 'CHANNEL_CREATE' && f.d.channel.id === groupDmId),
      ).toBe(true);

      const aliceReaddedMsgs = (await (
        await fetch(`${serverUrl}/api/channels/${groupDmId}/messages`, {
          headers: { Authorization: `Bearer ${aliceToken}` },
        })
      ).json()) as { messages: Array<{ content: string }> };
      expect(aliceReaddedMsgs.messages.map((m) => m.content)).toEqual(
        expect.arrayContaining(['grpsecret alice line', 'post-leave secret']),
      );

      // Alice leaves branchedGroupId and is re-added WITHOUT history (includeHistory: false)
      expect(
        (
          await fetch(`${serverUrl}/api/dms/${branchedGroupId}?leave=true`, {
            method: 'DELETE',
            headers: { Origin: ORIGIN, Authorization: `Bearer ${aliceToken}` },
          })
        ).status,
      ).toBe(200);
      await waitForOp(
        aliceConn.frames,
        aliceConn.ws,
        'CHANNEL_DELETE',
        (f) => f.d.channelId === branchedGroupId,
      );
      expect(
        (
          await fetch(`${serverUrl}/api/dms/${branchedGroupId}/participants`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: ORIGIN,
              Authorization: `Bearer ${dan.token}`,
            },
            body: JSON.stringify({ recipientIds: [aliceId], includeHistory: false }),
          })
        ).status,
      ).toBe(200);
      const aliceBranchedNoHist = (await (
        await fetch(`${serverUrl}/api/channels/${branchedGroupId}/messages`, {
          headers: { Authorization: `Bearer ${aliceToken}` },
        })
      ).json()) as { messages: Array<{ id: string }> };
      expect(aliceBranchedNoHist.messages).toHaveLength(0);
    } finally {
      aliceConn.ws.close();
      danConn.ws.close();
      eveConn.ws.close();
    }
  });
});
