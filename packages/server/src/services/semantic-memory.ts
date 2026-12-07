import { Prisma, type BotConfig, type PrismaClient } from '@prisma/client';
import {
  canReadChannelMessages,
  normalizeProviderEndpoint,
  type CanvasBookmark,
  type CanvasTaskCard,
} from '@guildly/shared';
import type { AppConfig } from '../config';
import { CHANNEL_ACCESS_INCLUDE, type GuildService } from './guild';
import { toChannelDTO } from './serializers';

export interface SemanticMemoryLogger {
  info?: (obj: unknown, msg?: string) => void;
  warn?: (obj: unknown, msg?: string) => void;
  debug?: (obj: unknown, msg?: string) => void;
}

export interface SemanticMemoryMatch {
  kind: 'message' | 'canvas';
  channelId: string;
  channelName: string;
  similarity: number;
  content: string;
  timestamp: string;
  messageId?: string;
  authorUsername?: string;
  authorDisplayName?: string;
}

export interface MemorySearchOptions {
  query: string;
  channelFilter?: string;
  invokerUserId: string;
  bot?: BotConfig;
  excludeMessageId?: string | null;
  limit?: number;
  minSimilarity?: number;
}

export interface BackfillResult {
  channelsProcessed: number;
  messagesIndexed: number;
  canvasesIndexed: number;
}

export type EmbeddingGeneratorFn = (
  text: string,
  purpose: 'document' | 'query',
) => Promise<number[] | null>;

const MAX_MESSAGE_EMBED_CHARS = 4000;
const MAX_CANVAS_EMBED_CHARS = 8000;
const EMBED_TIMEOUT_MS = 30000;

function normalizeVector(vec: number[]): number[] | null {
  if (!Array.isArray(vec) || vec.length === 0) return null;
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const val = vec[i];
    if (typeof val !== 'number' || !Number.isFinite(val)) return null;
    sumSq += val * val;
  }
  if (sumSq === 0) return null;
  const norm = Math.sqrt(sumSq);
  return vec.map((v) => v / norm);
}

export function formatCanvasStateText(
  channelName: string,
  rawState: unknown,
): string {
  const obj = rawState && typeof rawState === 'object' ? (rawState as Record<string, unknown>) : {};
  const notes = typeof obj.notes === 'string' ? obj.notes.trim() : '';
  const tasks = Array.isArray(obj.tasks) ? (obj.tasks as CanvasTaskCard[]) : [];
  const bookmarks = Array.isArray(obj.bookmarks) ? (obj.bookmarks as CanvasBookmark[]) : [];

  const parts: string[] = [`Project Canvas in #${channelName}`];

  if (notes) {
    parts.push(`Notes:\n${notes}`);
  }

  if (tasks.length > 0) {
    const taskLines = tasks.map(
      (t) => `- [${t.column}] (${t.priority} priority) ${t.title} — added by ${t.authorName}`,
    );
    parts.push(`Tasks:\n${taskLines.join('\n')}`);
  }

  if (bookmarks.length > 0) {
    const bmLines = bookmarks.map(
      (b) => `- [${b.category}] ${b.title}: ${b.url} (added by ${b.addedBy})`,
    );
    parts.push(`Bookmarks:\n${bmLines.join('\n')}`);
  }

  return parts.join('\n\n').slice(0, MAX_CANVAS_EMBED_CHARS);
}

/**
 * Pure-PostgreSQL Long-Term Semantic Memory service.
 *
 * Uses Ollama embeddings (`nomic-embed-text` by default) stored natively as
 * `double precision[]` (`Float[]`) in PostgreSQL and queried via the pure
 * PL/pgSQL `guildly_cosine_similarity` function — requiring zero C extensions
 * (`pgvector` not needed) and leaving shared homelab databases completely untouched.
 */
export class SemanticMemoryService {
  private customEmbedder: EmbeddingGeneratorFn | null = null;
  private initialized = false;

  constructor(
    private prisma: PrismaClient,
    private config: AppConfig,
    private guild: GuildService,
    private log?: SemanticMemoryLogger,
  ) {}

  /** Optional hook for deterministic unit/integration tests. */
  setEmbedder(fn: EmbeddingGeneratorFn | null) {
    this.customEmbedder = fn;
  }

  /**
   * Ensures the pure PL/pgSQL cosine similarity helper function exists in PostgreSQL.
   */
  async init(): Promise<void> {
    if (this.initialized) return;

    try {
      const existing = await this.prisma.$queryRaw<Array<{ exists: number }>>`
        SELECT 1 AS exists
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'guildly_cosine_similarity'
        LIMIT 1
      `;

      if (existing.length === 0) {
        await this.prisma.$executeRawUnsafe(`
          CREATE OR REPLACE FUNCTION public.guildly_cosine_similarity(
            a double precision[],
            b double precision[]
          )
          RETURNS double precision
          LANGUAGE plpgsql
          IMMUTABLE
          PARALLEL SAFE
          AS $$
          DECLARE
            dot double precision := 0;
            norm_a double precision := 0;
            norm_b double precision := 0;
            i int;
            len_a int;
            len_b int;
          BEGIN
            len_a := array_length(a, 1);
            len_b := array_length(b, 1);
            IF len_a IS NULL OR len_b IS NULL OR len_a = 0 OR len_a <> len_b THEN
              RETURN 0;
            END IF;
            FOR i IN 1..len_a LOOP
              dot := dot + (a[i] * b[i]);
              norm_a := norm_a + (a[i] * a[i]);
              norm_b := norm_b + (b[i] * b[i]);
            END LOOP;
            IF norm_a = 0 OR norm_b = 0 THEN
              RETURN 0;
            END IF;
            RETURN dot / (sqrt(norm_a) * sqrt(norm_b));
          END;
          $$;
        `);
      }
      this.initialized = true;
    } catch (err) {
      this.log?.warn?.({ err }, 'semantic-memory: failed to initialize cosine similarity SQL function');
    }
  }

  /**
   * Generates unit-normalized embedding vectors for a batch of texts via Ollama.
   *
   * Ollama's modern `/api/embed` endpoint natively accepts `input: string[]`,
   * generating embeddings for multiple messages in a single batched network round-trip.
   */
  async generateEmbeddings(
    texts: string[],
    purpose: 'document' | 'query' = 'document',
  ): Promise<(number[] | null)[]> {
    if (texts.length === 0) return [];

    if (this.customEmbedder) {
      return Promise.all(
        texts.map(async (t) => {
          const trimmed = t.trim();
          if (!trimmed) return null;
          const vec = await this.customEmbedder!(trimmed, purpose);
          return vec ? normalizeVector(vec) : null;
        }),
      );
    }

    const base =
      normalizeProviderEndpoint('ollama', this.config.embeddingApiEndpoint) ??
      'http://127.0.0.1:11434';
    const model = this.config.embeddingModel || 'nomic-embed-text';
    const isNomic = model.toLowerCase().includes('nomic-embed-text');
    const inputs = texts.map((t) => {
      const trimmed = t.trim();
      if (!trimmed) return '';
      return isNomic
        ? `${purpose === 'query' ? 'search_query' : 'search_document'}: ${trimmed}`
        : trimmed;
    });

    const singleInput = texts.length === 1;
    const payloadInput = singleInput ? inputs[0] : inputs;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), EMBED_TIMEOUT_MS);

    try {
      // Modern Ollama endpoint: POST /api/embed with batch support
      const res = await fetch(`${base}/api/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, input: payloadInput }),
        signal: controller.signal,
      });

      if (res.ok) {
        const data = (await res.json()) as {
          embeddings?: number[][];
          embedding?: number[];
        };
        if (Array.isArray(data.embeddings)) {
          return data.embeddings.map((v) => normalizeVector(v));
        }
        if (Array.isArray(data.embedding)) {
          return [normalizeVector(data.embedding)];
        }
      }

      // Fallback for older Ollama servers (<0.2): sequential POST /api/embeddings
      if (res.status === 404) {
        const results: (number[] | null)[] = [];
        for (const prompt of inputs) {
          if (!prompt) {
            results.push(null);
            continue;
          }
          const legacyRes = await fetch(`${base}/api/embeddings`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, prompt }),
            signal: controller.signal,
          });
          if (legacyRes.ok) {
            const legacyData = (await legacyRes.json()) as { embedding?: number[] };
            results.push(legacyData.embedding ? normalizeVector(legacyData.embedding) : null);
          } else {
            results.push(null);
          }
        }
        return results;
      }

      this.log?.warn?.({ status: res.status, base, model }, 'semantic-memory: Ollama /api/embed batch failed');
      return texts.map(() => null);
    } catch (err) {
      this.log?.debug?.({ err, base, model }, 'semantic-memory: batch embedding request failed');
      return texts.map(() => null);
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Generates a unit-normalized embedding vector for text via Ollama.
   */
  async generateEmbedding(
    text: string,
    purpose: 'document' | 'query' = 'document',
  ): Promise<number[] | null> {
    const trimmed = text.trim();
    if (!trimmed) return null;
    const [vec] = await this.generateEmbeddings([trimmed], purpose);
    return vec ?? null;
  }

  /**
   * Returns true if at least one enabled bot has memory indexing enabled for `channelId`.
   */
  async isChannelIndexed(channelId: string): Promise<boolean> {
    const channel = await this.prisma.channel.findUnique({
      where: { id: channelId },
      select: { allowAiAgents: true, type: true },
    });
    if (!channel || !channel.allowAiAgents || channel.type === 'DM' || channel.type === 'GROUP_DM') {
      return false;
    }

    const bots = await this.prisma.botConfig.findMany({
      where: { isEnabled: true, memoryIndexingEnabled: true },
      select: { indexedChannelIds: true },
    });

    for (const bot of bots) {
      if (Array.isArray(bot.indexedChannelIds) && bot.indexedChannelIds.includes(channelId)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Indexes or updates a single message in `MessageEmbedding`.
   */
  async indexMessage(messageId: string, opts: { force?: boolean } = {}): Promise<boolean> {
    const message = await this.prisma.message.findUnique({
      where: { id: messageId },
      include: {
        channel: { select: { id: true, name: true, type: true, allowAiAgents: true } },
        author: { select: { username: true, displayName: true } },
      },
    });
    if (!message) return false;

    const cleanContent = message.content.trim();
    if (!cleanContent || cleanContent === '▍') return false;
    if (!message.channel.allowAiAgents || message.channel.type === 'DM' || message.channel.type === 'GROUP_DM') {
      return false;
    }

    if (!opts.force) {
      const indexed = await this.isChannelIndexed(message.channelId);
      if (!indexed) return false;
    }

    const docText = `[#${message.channel.name}] ${message.author.displayName} (@${message.author.username}): ${cleanContent}`.slice(
      0,
      MAX_MESSAGE_EMBED_CHARS,
    );

    const embedding = await this.generateEmbedding(docText, 'document');
    if (!embedding) return false;

    await this.prisma.messageEmbedding.upsert({
      where: { messageId: message.id },
      create: {
        messageId: message.id,
        channelId: message.channelId,
        embedding,
      },
      update: {
        embedding,
      },
    });

    return true;
  }

  /**
   * Indexes or updates a channel's Project Canvas in `CanvasEmbedding`.
   */
  async indexCanvas(channelId: string, opts: { force?: boolean } = {}): Promise<boolean> {
    const canvas = await this.prisma.channelCanvas.findUnique({
      where: { channelId },
      include: {
        channel: { select: { id: true, name: true, type: true, allowAiAgents: true } },
      },
    });
    if (!canvas) return false;
    if (!canvas.channel.allowAiAgents || canvas.channel.type === 'DM' || canvas.channel.type === 'GROUP_DM') {
      return false;
    }

    if (!opts.force) {
      const indexed = await this.isChannelIndexed(channelId);
      if (!indexed) return false;
    }

    const contentText = formatCanvasStateText(canvas.channel.name, canvas.state);
    if (!contentText.trim()) return false;

    const embedding = await this.generateEmbedding(contentText, 'document');
    if (!embedding) return false;

    await this.prisma.canvasEmbedding.upsert({
      where: { channelId: canvas.channelId },
      create: {
        canvasId: canvas.id,
        channelId: canvas.channelId,
        contentText,
        embedding,
      },
      update: {
        contentText,
        embedding,
      },
    });

    return true;
  }

  scheduleMessageIndex(messageId: string): void {
    void this.indexMessage(messageId).catch((err) => {
      this.log?.warn?.({ err, messageId }, 'semantic-memory: background message indexing failed');
    });
  }

  scheduleCanvasIndex(channelId: string): void {
    void this.indexCanvas(channelId).catch((err) => {
      this.log?.warn?.({ err, channelId }, 'semantic-memory: background canvas indexing failed');
    });
  }

  /**
   * Backfills embeddings for existing messages and canvases in the specified channels.
   */
  async backfillChannels(
    channelIds: string[],
    opts: { force?: boolean; maxMessagesPerChannel?: number } = {},
  ): Promise<BackfillResult> {
    const uniqueIds = Array.from(new Set(channelIds)).filter(Boolean);
    if (uniqueIds.length === 0) {
      return { channelsProcessed: 0, messagesIndexed: 0, canvasesIndexed: 0 };
    }

    const channels = await this.prisma.channel.findMany({
      where: {
        id: { in: uniqueIds },
        allowAiAgents: true,
        type: { notIn: ['DM', 'GROUP_DM'] },
      },
      select: { id: true },
    });

    const maxMessages = opts.maxMessagesPerChannel ?? 500;
    let messagesIndexed = 0;
    let canvasesIndexed = 0;

    for (const ch of channels) {
      // 1. Canvas backfill
      const canvas = await this.prisma.channelCanvas.findUnique({
        where: { channelId: ch.id },
        include: { embedding: { select: { updatedAt: true } } },
      });
      if (canvas && (opts.force || !canvas.embedding || canvas.updatedAt > canvas.embedding.updatedAt)) {
        if (await this.indexCanvas(ch.id, { force: true })) {
          canvasesIndexed++;
        }
      }

      // 2. Message backfill (unindexed or edited messages)
      const messages = await this.prisma.message.findMany({
        where: {
          channelId: ch.id,
          ...(opts.force ? {} : { embedding: { is: null } }),
        },
        include: {
          channel: { select: { name: true } },
          author: { select: { username: true, displayName: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: maxMessages,
      });

      const validMessages = messages.filter((msg) => {
        const clean = msg.content.trim();
        return clean && clean !== '▍';
      });

      // Batch in chunks of 25 for fast embedding
      const CHUNK_SIZE = 25;
      for (let i = 0; i < validMessages.length; i += CHUNK_SIZE) {
        const chunk = validMessages.slice(i, i + CHUNK_SIZE);
        const docs = chunk.map((m) =>
          `[#${m.channel.name}] ${m.author.displayName} (@${m.author.username}): ${m.content.trim()}`.slice(
            0,
            MAX_MESSAGE_EMBED_CHARS,
          ),
        );
        const embeddings = await this.generateEmbeddings(docs, 'document');

        await Promise.all(
          chunk.map(async (msg, idx) => {
            const embedding = embeddings[idx];
            if (!embedding) return;
            await this.prisma.messageEmbedding.upsert({
              where: { messageId: msg.id },
              create: {
                messageId: msg.id,
                channelId: msg.channelId,
                embedding,
              },
              update: {
                embedding,
              },
            });
            messagesIndexed++;
          }),
        );
      }
    }

    return {
      channelsProcessed: channels.length,
      messagesIndexed,
      canvasesIndexed,
    };
  }

  /**
   * Performs cosine similarity search across message and canvas embeddings,
   * strictly filtered by the invoking user's channel read permissions (`canViewChannel`)
   * and the bot's configured `indexedChannelIds`.
   */
  async searchMemory(opts: MemorySearchOptions): Promise<SemanticMemoryMatch[]> {
    await this.init();

    const query = opts.query.trim();
    if (!query) return [];

    const member = await this.guild.getMemberContext(opts.invokerUserId);
    if (!member) return [];

    const guildId = await this.guild.ensureGuild();
    const allChannels = await this.prisma.channel.findMany({
      where: { guildId, type: { notIn: ['DM', 'GROUP_DM'] } },
      include: CHANNEL_ACCESS_INCLUDE,
    });

    const viewer = {
      userId: opts.invokerUserId,
      roleIds: member.roleIds,
      defaultRoleId: member.defaultRoleId,
    };
    let permittedChannels = allChannels
      .map(toChannelDTO)
      .filter((ch) => ch.allowAiAgents && canReadChannelMessages(member.permissions, ch, viewer));

    if (opts.bot && opts.bot.memoryIndexingEnabled) {
      const botIndexedIds = Array.isArray(opts.bot.indexedChannelIds)
        ? (opts.bot.indexedChannelIds as unknown[]).filter((id): id is string => typeof id === 'string')
        : [];
      if (botIndexedIds.length === 0) {
        return [];
      }
      const allowedSet = new Set(botIndexedIds);
      permittedChannels = permittedChannels.filter((ch) => allowedSet.has(ch.id));
    }

    if (opts.channelFilter && opts.channelFilter.trim().length > 0) {
      const rawFilter = opts.channelFilter.trim();
      const normalized = rawFilter.replace(/^#/, '').toLowerCase();
      const exactMatches = permittedChannels.filter(
        (ch) => ch.id === rawFilter || ch.name.toLowerCase() === normalized,
      );
      permittedChannels =
        exactMatches.length > 0
          ? exactMatches
          : permittedChannels.filter((ch) => ch.name.toLowerCase().includes(normalized));
    }

    if (permittedChannels.length === 0) return [];

    const queryEmbedding = await this.generateEmbedding(query, 'query');
    if (!queryEmbedding) return [];

    const channelIds = permittedChannels.map((ch) => ch.id);
    const limit = Math.min(Math.max(opts.limit ?? 8, 1), 25);
    const minSimilarity = opts.minSimilarity ?? 0.15;

    const excludeClause = opts.excludeMessageId
      ? Prisma.sql`AND me."messageId" <> ${opts.excludeMessageId}`
      : Prisma.empty;

    const [messageRows, canvasRows] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{
          messageId: string;
          channelId: string;
          channelName: string;
          content: string;
          createdAt: Date;
          authorUsername: string;
          authorDisplayName: string;
          similarity: number;
        }>
      >`
        SELECT
          me."messageId" AS "messageId",
          me."channelId" AS "channelId",
          c.name AS "channelName",
          m.content AS "content",
          m."createdAt" AS "createdAt",
          u.username AS "authorUsername",
          u."displayName" AS "authorDisplayName",
          public.guildly_cosine_similarity(me.embedding, ${queryEmbedding}::double precision[]) AS "similarity"
        FROM public."MessageEmbedding" me
        JOIN public."Message" m ON m.id = me."messageId"
        JOIN public."Channel" c ON c.id = me."channelId"
        JOIN public."User" u ON u.id = m."authorId"
        WHERE me."channelId" = ANY(${channelIds}::text[])
          ${excludeClause}
        ORDER BY "similarity" DESC, m."createdAt" DESC
        LIMIT ${limit}
      `,
      this.prisma.$queryRaw<
        Array<{
          canvasId: string;
          channelId: string;
          channelName: string;
          contentText: string;
          updatedAt: Date;
          similarity: number;
        }>
      >`
        SELECT
          ce."canvasId" AS "canvasId",
          ce."channelId" AS "channelId",
          c.name AS "channelName",
          ce."contentText" AS "contentText",
          ce."updatedAt" AS "updatedAt",
          public.guildly_cosine_similarity(ce.embedding, ${queryEmbedding}::double precision[]) AS "similarity"
        FROM public."CanvasEmbedding" ce
        JOIN public."Channel" c ON c.id = ce."channelId"
        WHERE ce."channelId" = ANY(${channelIds}::text[])
        ORDER BY "similarity" DESC, ce."updatedAt" DESC
        LIMIT 4
      `,
    ]);

    const combined: SemanticMemoryMatch[] = [
      ...messageRows.map((r) => ({
        kind: 'message' as const,
        messageId: r.messageId,
        channelId: r.channelId,
        channelName: r.channelName,
        similarity: Number(r.similarity ?? 0),
        content: r.content,
        timestamp: new Date(r.createdAt).toISOString(),
        authorUsername: r.authorUsername,
        authorDisplayName: r.authorDisplayName,
      })),
      ...canvasRows.map((r) => ({
        kind: 'canvas' as const,
        channelId: r.channelId,
        channelName: r.channelName,
        similarity: Number(r.similarity ?? 0),
        content: r.contentText,
        timestamp: new Date(r.updatedAt).toISOString(),
      })),
    ];

    return combined
      .filter((m) => m.similarity >= minSimilarity)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, limit);
  }
}
