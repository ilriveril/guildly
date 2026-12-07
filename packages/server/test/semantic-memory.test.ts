import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import WebSocket from 'ws';
import {
  GUILD_MEMORY_TOOL_DESCRIPTOR,
  guildMemoryToolArgsSchema,
  type BotConfigDTO,
  type ChannelDTO,
  type RoleDTO,
  type ServerFrame,
} from '@guildly/shared';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { aiToolRegistry } from '../src/extensions/ai-tools';

const TEST_PORT = 5441;
const DB_NAME = 'guildly_memory_test';
const DB_URL = `postgresql://guildly:guildly-test@localhost:${TEST_PORT}/${DB_NAME}?schema=public`;
const ORIGIN = 'http://localhost:3000';

/**
 * Generates deterministic 768-dimensional semantic vectors based on topic keywords
 * so cosine similarity accurately reflects topic overlap in pure PostgreSQL.
 */
function deterministic768Embedding(text: string): number[] {
  const vec = new Array<number>(768).fill(0);
  const lower = text.toLowerCase();

  // Semantic topic subspaces
  if (/stone|foundation|concrete|footing|mortar/.test(lower)) vec[0] = 1.0;
  if (/bug|bugs|crash|error|exception|issue|logged/.test(lower)) vec[1] = 1.0;
  if (/docker|deploy|container|nginx/.test(lower)) vec[2] = 1.0;
  if (/secret|vault|password|classified|token/.test(lower)) vec[3] = 1.0;
  if (/canvas|kanban|task|bookmark|board/.test(lower)) vec[4] = 0.6;
  if (/alpha|bravo|charlie/.test(lower)) vec[5] = 1.0;

  // Small baseline component if no topic matched
  if (!vec.some((v) => v !== 0)) {
    vec[10] = 1.0;
  }

  return vec;
}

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

describe('Long-Term Semantic Memory (Pure PostgreSQL + Ollama Embeddings)', () => {
  let pg: EmbeddedPostgres;
  const dbDir = path.resolve(import.meta.dirname, '..', '.data', 'test-pg-memory');
  let serverUrl = '';
  let wsUrl = '';
  let ctx: Awaited<ReturnType<typeof buildApp>>['ctx'];
  let closeApp: (() => Promise<void>) | null = null;

  let aliceToken = '';
  let bobToken = '';
  let aliceId = '';
  let bobId = '';
  let generalChannelId = '';
  let announcementChannelId = '';
  let stageChannelId = '';
  let bugsChannelId = '';
  let canvasChannelId = '';
  let privateAdminChannelId = '';
  let unindexedChannelId = '';
  let mogwaiBot: BotConfigDTO;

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
      HOST: '127.0.0.1',
      PORT: '0',
      LOG_LEVEL: 'silent',
      DATABASE_URL: DB_URL,
      GUILDLY_SECRET: 'vitest-memory-secret-at-least-32-bytes-long-9999',
      ALLOWED_ORIGINS: ORIGIN,
      PUBLIC_URL: ORIGIN,
      REGISTRATION: 'open',
      EMBEDDING_API_ENDPOINT: 'http://127.0.0.1:11434',
      EMBEDDING_MODEL: 'nomic-embed-text',
    });

    const built = await buildApp(config);
    ctx = built.ctx;
    ctx.semanticMemory.setEmbedder(async (text) => deterministic768Embedding(text));

    const address = await built.app.listen({ host: '127.0.0.1', port: 0 });
    serverUrl = address;
    wsUrl = address.replace(/^http/, 'ws') + '/gateway';
    closeApp = async () => {
      await built.app.close();
    };

    // Register Alice (instance admin) & Bob (regular member)
    const regAlice = await fetch(`${serverUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({
        username: 'alice',
        displayName: 'Alice',
        password: 'correct-horse-battery-staple',
      }),
    });
    expect(regAlice.status).toBe(201);
    aliceToken = extractCookieToken(regAlice.headers.getSetCookie?.() ?? regAlice.headers.get('set-cookie') ?? undefined);
    aliceId = ((await regAlice.json()) as { user: { id: string } }).user.id;

    const regBob = await fetch(`${serverUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({
        username: 'bob',
        displayName: 'Bob',
        password: 'correct-horse-battery-staple',
      }),
    });
    expect(regBob.status).toBe(201);
    bobToken = extractCookieToken(regBob.headers.getSetCookie?.() ?? regBob.headers.get('set-cookie') ?? undefined);
    bobId = ((await regBob.json()) as { user: { id: string } }).user.id;

    // Fetch guild snapshot to get categories, roles, and starter channels
    const guildRes = await fetch(`${serverUrl}/api/guild`, {
      headers: { Cookie: `guildly_session=${aliceToken}` },
    });
    const snapshot = (await guildRes.json()) as {
      categories: Array<{ id: string }>;
      channels: ChannelDTO[];
      roles: RoleDTO[];
    };
    const memberRole = snapshot.roles.find((r) => r.name === 'Member');
    expect(memberRole).toBeDefined();
    const assignBobRes = await fetch(`${serverUrl}/api/members/${bobId}/roles`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Cookie: `guildly_session=${aliceToken}`,
      },
      body: JSON.stringify({ roleIds: [memberRole!.id] }),
    });
    expect(assignBobRes.status).toBe(200);
    const categoryId = snapshot.categories[0]!.id;
    generalChannelId = snapshot.channels.find((c) => c.name === 'general')!.id;
    announcementChannelId = snapshot.channels.find((c) => c.type === 'ANNOUNCEMENT')!.id;
    stageChannelId = snapshot.channels.find((c) => c.type === 'VOICE_STAGE')!.id;
    canvasChannelId = snapshot.channels.find((c) => c.type === 'CANVAS_WIDGET')!.id;

    // Create #bugs, #admin-secrets (private), and #random-unindexed
    const createChannel = async (payload: Record<string, unknown>) => {
      const r = await fetch(`${serverUrl}/api/channels`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Cookie: `guildly_session=${aliceToken}`,
        },
        body: JSON.stringify({ categoryId, ...payload }),
      });
      expect(r.status).toBe(201);
      return ((await r.json()) as { channel: ChannelDTO }).channel;
    };

    bugsChannelId = (await createChannel({ name: 'bugs', topic: 'Bug reports' })).id;
    privateAdminChannelId = (
      await createChannel({
        name: 'admin-secrets',
        isPrivate: true,
        allowAiAgents: true,
        topic: 'Admins only',
      })
    ).id;
    unindexedChannelId = (await createChannel({ name: 'random-unindexed', topic: 'Not indexed' })).id;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    if (closeApp) await closeApp();
    if (pg) await pg.stop().catch(() => undefined);
    if (existsSync(dbDir)) {
      rmSync(dbDir, { recursive: true, force: true });
    }
  });

  it('registers guild_memory in @guildly/shared and aiToolRegistry', () => {
    expect(GUILD_MEMORY_TOOL_DESCRIPTOR.name).toBe('guild_memory');
    expect(GUILD_MEMORY_TOOL_DESCRIPTOR.parameters?.search_query?.required).toBe(true);
    expect(GUILD_MEMORY_TOOL_DESCRIPTOR.parameters?.channel_filter?.type).toBe('string');

    const parsed = guildMemoryToolArgsSchema.safeParse({
      search_query: 'stone foundation',
      channel_filter: 'bugs',
    });
    expect(parsed.success).toBe(true);

    const descriptors = aiToolRegistry.listDescriptors();
    const memoryDesc = descriptors.find((d) => d.name === 'guild_memory');
    expect(memoryDesc).toBeDefined();
    expect(memoryDesc?.parameters?.search_query).toBeDefined();
  });

  it('calls Ollama /api/embed on 127.0.0.1:11434 and normalizes embeddings', async () => {
    ctx.semanticMemory.setEmbedder(null);
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: 'nomic-embed-text',
          embeddings: [new Array(768).fill(2)],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', mockFetch);

    try {
      const vec = await ctx.semanticMemory.generateEmbedding('stone foundation', 'query');
      expect(vec).toHaveLength(768);
      // L2 norm should be 1
      const norm = Math.sqrt(vec!.reduce((sum, x) => sum + x * x, 0));
      expect(norm).toBeCloseTo(1, 5);
      expect(mockFetch).toHaveBeenCalledWith(
        'http://127.0.0.1:11434/api/embed',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            model: 'nomic-embed-text',
            input: 'search_query: stone foundation',
          }),
        }),
      );
    } finally {
      vi.unstubAllGlobals();
      ctx.semanticMemory.setEmbedder(async (text) => deterministic768Embedding(text));
    }
  });

  it('falls back to legacy Ollama /api/embeddings when /api/embed returns 404', async () => {
    ctx.semanticMemory.setEmbedder(null);
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            embedding: new Array(768).fill(1),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    vi.stubGlobal('fetch', mockFetch);

    try {
      const vec = await ctx.semanticMemory.generateEmbedding('legacy test', 'document');
      expect(vec).toHaveLength(768);
      expect(mockFetch).toHaveBeenNthCalledWith(
        2,
        'http://127.0.0.1:11434/api/embeddings',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            model: 'nomic-embed-text',
            prompt: 'search_document: legacy test',
          }),
        }),
      );
    } finally {
      vi.unstubAllGlobals();
      ctx.semanticMemory.setEmbedder(async (text) => deterministic768Embedding(text));
    }
  });

  it('creates and updates a bot with Memory Indexing and backfills existing messages', async () => {
    // Seed existing historical messages in #general, #announcements, and #voice-lounge BEFORE enabling memory indexing
    await ctx.prisma.message.createMany({
      data: [
        {
          channelId: generalChannelId,
          authorId: aliceId,
          content: 'Historical note: we poured the stone foundation with reinforced rebar.',
        },
        {
          channelId: announcementChannelId,
          authorId: aliceId,
          content: 'Announcement: maintenance window scheduled for the stone foundation bridge.',
        },
        {
          channelId: stageChannelId,
          authorId: aliceId,
          content: 'Stage chat note: town hall Q&A discussed stone foundation timelines.',
        },
      ],
    });

    // Create Mogwai bot with memory indexing enabled for general, announcements, voice-lounge, bugs, canvas, and admin-secrets
    const createRes = await fetch(`${serverUrl}/api/bots`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Cookie: `guildly_session=${aliceToken}`,
      },
      body: JSON.stringify({
        username: 'mogwai',
        displayName: 'Mogwai',
        provider: 'builtin',
        modelName: 'guildly-smart-v1',
        memoryIndexingEnabled: true,
        indexedChannelIds: [
          generalChannelId,
          announcementChannelId,
          stageChannelId,
          bugsChannelId,
          canvasChannelId,
          privateAdminChannelId,
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const createdPayload = (await createRes.json()) as { bot: BotConfigDTO };
    mogwaiBot = createdPayload.bot;

    expect(mogwaiBot.memoryIndexingEnabled).toBe(true);
    expect(mogwaiBot.indexedChannelIds).toHaveLength(6);
    expect(mogwaiBot.enabledTools).toContain('guild_memory');

    // Run synchronous reindex to verify backfill count deterministically
    const reindexRes = await fetch(`${serverUrl}/api/bots/${mogwaiBot.id}/memory/reindex`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Cookie: `guildly_session=${aliceToken}`,
      },
      body: JSON.stringify({}),
    });
    expect(reindexRes.status).toBe(200);
    const reindexData = (await reindexRes.json()) as {
      ok: boolean;
      totalMessageEmbeddings: number;
    };
    expect(reindexData.ok).toBe(true);
    expect(reindexData.totalMessageEmbeddings).toBeGreaterThanOrEqual(3);
  });

  it('automatically embeds new messages, edited messages, and project canvas updates', async () => {
    // Open WS as Alice
    const frames: ServerFrame[] = [];
    const ws = new WebSocket(wsUrl, {
      headers: { Origin: ORIGIN, Cookie: `guildly_session=${aliceToken}` },
    });
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    ws.on('message', (raw) => frames.push(JSON.parse(raw.toString()) as ServerFrame));
    ws.send(JSON.stringify({ op: 'IDENTIFY', d: {} }));
    await waitForOp(frames, ws, 'READY');

    // 1. Send a message in #bugs
    ws.send(
      JSON.stringify({
        op: 'MESSAGE_SEND',
        d: {
          channelId: bugsChannelId,
          content: 'Logged bug #42: crash when loading textures without stone foundation mesh.',
          nonce: 'n-bug-1',
        },
      }),
    );
    const bugCreated = await waitForOp(
      frames,
      ws,
      'MESSAGE_CREATE',
      (f) => f.d.nonce === 'n-bug-1',
    );
    const bugMsgId = bugCreated.d.message.id;

    // 2. Send a private secret message in #admin-secrets
    ws.send(
      JSON.stringify({
        op: 'MESSAGE_SEND',
        d: {
          channelId: privateAdminChannelId,
          content: 'Classified secret token rotation plan for stone foundation vault.',
          nonce: 'n-secret-1',
        },
      }),
    );
    await waitForOp(frames, ws, 'MESSAGE_CREATE', (f) => f.d.nonce === 'n-secret-1');

    // 3. Send a message in #random-unindexed (should NOT be indexed)
    ws.send(
      JSON.stringify({
        op: 'MESSAGE_SEND',
        d: {
          channelId: unindexedChannelId,
          content: 'Stone foundation chatter in an unindexed channel.',
          nonce: 'n-unindexed-1',
        },
      }),
    );
    const unindexedCreated = await waitForOp(
      frames,
      ws,
      'MESSAGE_CREATE',
      (f) => f.d.nonce === 'n-unindexed-1',
    );

    // 4. Edit #bugs message
    ws.send(
      JSON.stringify({
        op: 'MESSAGE_EDIT',
        d: {
          messageId: bugMsgId,
          content: 'Logged bug #42 (updated): crash on startup error when stone foundation mesh missing.',
        },
      }),
    );
    await waitForOp(frames, ws, 'MESSAGE_UPDATE', (f) => f.d.message.id === bugMsgId);

    // 5. Update Project Canvas in #project-board
    const canvasRes = await fetch(`${serverUrl}/api/channels/${canvasChannelId}/canvas/action`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Cookie: `guildly_session=${aliceToken}`,
      },
      body: JSON.stringify({
        action: 'add_task',
        title: 'Inspect stone foundation mortar curing checklist',
        column: 'in_progress',
        priority: 'high',
      }),
    });
    expect(canvasRes.status).toBe(200);

    // Wait briefly for async background embedding promises to flush
    await new Promise((r) => setTimeout(r, 400));

    const bugEmbedding = await ctx.prisma.messageEmbedding.findUnique({
      where: { messageId: bugMsgId },
    });
    expect(bugEmbedding).not.toBeNull();
    expect(bugEmbedding?.embedding).toHaveLength(768);

    const unindexedEmbedding = await ctx.prisma.messageEmbedding.findUnique({
      where: { messageId: unindexedCreated.d.message.id },
    });
    expect(unindexedEmbedding).toBeNull();

    const canvasEmbedding = await ctx.prisma.canvasEmbedding.findUnique({
      where: { channelId: canvasChannelId },
    });
    expect(canvasEmbedding).not.toBeNull();
    expect(canvasEmbedding?.contentText).toContain('Inspect stone foundation mortar curing checklist');

    ws.close();
  });

  it('recalls semantic memories via guild_memory filtered by channel_filter and user RBAC', async () => {
    const botRow = await ctx.prisma.botConfig.findUniqueOrThrow({ where: { id: mogwaiBot.id } });
    const generalChannel = await ctx.guild.getChannelDTO(generalChannelId);
    expect(generalChannel).not.toBeNull();

    const tool = aiToolRegistry.get('guild_memory')!;
    expect(tool).toBeDefined();

    // 1. Bob (non-admin) queries about stone foundation:
    //    Should recall #general message, #bugs message, and #project-board canvas,
    //    but MUST NOT see #admin-secrets!
    const bobRecall = await tool.execute({
      app: ctx,
      channel: generalChannel!,
      invokerUserId: bobId,
      prompt: 'what did we say about the stone foundation?',
      bot: botRow,
    });
    expect(bobRecall).not.toBeNull();
    expect(bobRecall).toContain('reinforced rebar');
    expect(bobRecall).toContain('Inspect stone foundation mortar');
    expect(bobRecall).not.toContain('Classified secret token');
    expect(bobRecall).not.toContain('unindexed channel');

    // 2. Alice (admin) queries about secret token:
    //    Alice CAN recall from #admin-secrets
    const aliceRecall = await tool.execute({
      app: ctx,
      channel: generalChannel!,
      invokerUserId: aliceId,
      prompt: 'what was our classified secret token plan?',
      bot: botRow,
    });
    expect(aliceRecall).not.toBeNull();
    expect(aliceRecall).toContain('Classified secret token rotation plan');

    // 3. Explicit channel_filter: "bugs" scopes strictly to #bugs
    const bugsOnlyRecall = await tool.execute({
      app: ctx,
      channel: generalChannel!,
      invokerUserId: bobId,
      prompt: 'what bugs are logged?',
      bot: botRow,
      args: { search_query: 'what bugs are logged?', channel_filter: 'bugs' },
    });
    expect(bugsOnlyRecall).not.toBeNull();
    expect(bugsOnlyRecall).toContain('Logged bug #42');
    expect(bugsOnlyRecall).not.toContain('reinforced rebar');

    // 3b. Explicit channel_filter for announcement and stage channels
    const announcementRecall = await tool.execute({
      app: ctx,
      channel: generalChannel!,
      invokerUserId: bobId,
      prompt: 'any maintenance announcements about the stone foundation?',
      bot: botRow,
      args: { search_query: 'maintenance window stone foundation', channel_filter: 'announcements' },
    });
    expect(announcementRecall).not.toBeNull();
    expect(announcementRecall).toContain('maintenance window scheduled');

    const stageRecall = await tool.execute({
      app: ctx,
      channel: generalChannel!,
      invokerUserId: bobId,
      prompt: 'what was discussed in the stage chat?',
      bot: botRow,
      args: { search_query: 'town hall Q&A stone foundation timelines', channel_filter: 'voice-lounge' },
    });
    expect(stageRecall).not.toBeNull();
    expect(stageRecall).toContain('town hall Q&A discussed stone foundation timelines');

    // 4. End-to-end @mogwai mention over WebSocket triggers semantic memory recall
    const bobFrames: ServerFrame[] = [];
    const bobWs = new WebSocket(wsUrl, {
      headers: { Origin: ORIGIN, Cookie: `guildly_session=${bobToken}` },
    });
    await new Promise<void>((resolve) => bobWs.once('open', () => resolve()));
    bobWs.on('message', (raw) => bobFrames.push(JSON.parse(raw.toString()) as ServerFrame));
    bobWs.send(JSON.stringify({ op: 'IDENTIFY', d: {} }));
    await waitForOp(bobFrames, bobWs, 'READY');

    bobWs.send(
      JSON.stringify({
        op: 'MESSAGE_SEND',
        d: {
          channelId: generalChannelId,
          content: '@mogwai what did we say about the stone foundation?',
          nonce: 'n-ask-mogwai',
        },
      }),
    );

    const botReplyEnd = await waitForOp(
      bobFrames,
      bobWs,
      'AI_STREAM_END',
      (f) => f.d.channelId === generalChannelId,
    );
    expect(botReplyEnd.d.message.content).toContain('Long-Term Semantic Memory');
    expect(botReplyEnd.d.message.content).toContain('reinforced rebar');
    expect(botReplyEnd.d.message.content).not.toContain('Classified secret token');

    bobWs.close();
  });
});
