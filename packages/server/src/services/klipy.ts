import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { safeHttpUrl, type KlipyGifDTO, type KlipyStatusDTO } from '@guildly/shared';
import type { AppConfig } from '../config';
import { decrypt, encrypt } from '../auth/crypto';
import { LruCache } from './unfurler/lru-cache';

const KLIPY_API_BASE = 'https://api.klipy.com/api/v1';
const KLIPY_GIF_PAGE_REGEX = /^https?:\/\/(?:www\.)?klipy\.com\/gifs\/([a-zA-Z0-9._-]+)\/?(?:[?#].*)?$/i;

interface GuildIntegrationsFile {
  klipyApiKeyEncrypted?: string;
}

interface KlipyMediaVariant {
  url?: string;
  width?: number;
  height?: number;
  size?: number;
}

interface KlipyMediaTier {
  gif?: KlipyMediaVariant;
  webp?: KlipyMediaVariant;
  mp4?: KlipyMediaVariant;
  jpg?: KlipyMediaVariant;
}

interface KlipyRawItem {
  id?: string | number;
  slug?: string;
  title?: string;
  content_description?: string;
  url?: string;
  preview?: string;
  file?: {
    hd?: KlipyMediaTier;
    md?: KlipyMediaTier;
    sm?: KlipyMediaTier;
    xs?: KlipyMediaTier;
  };
  media_formats?: {
    gif?: KlipyMediaVariant;
    mediumgif?: KlipyMediaVariant;
    tinygif?: KlipyMediaVariant;
    nanogif?: KlipyMediaVariant;
    gifpreview?: KlipyMediaVariant;
    tinygifpreview?: KlipyMediaVariant;
    nanogifpreview?: KlipyMediaVariant;
    webp?: KlipyMediaVariant;
    mp4?: KlipyMediaVariant;
  };
}

export interface KlipySearchResult {
  items: KlipyGifDTO[];
  hasNext: boolean;
}

/**
 * Extracts the Klipy GIF slug from a Klipy share/page URL like:
 * https://klipy.com/gifs/smoking-that
 */
export function extractKlipySlug(rawUrl: string): string | null {
  const match = rawUrl.trim().match(KLIPY_GIF_PAGE_REGEX);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function pickVariant(candidates: Array<KlipyMediaVariant | undefined>): KlipyMediaVariant | undefined {
  for (const candidate of candidates) {
    if (candidate?.url && safeHttpUrl(candidate.url)) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Normalizes a raw Klipy API v1 (file.hd/md/sm/xs) or v2 (media_formats) item into a KlipyGifDTO.
 */
export function normalizeKlipyItem(raw: unknown): KlipyGifDTO | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as KlipyRawItem;

  const file = item.file;
  const mf = item.media_formats;

  const primary = pickVariant([
    file?.md?.gif,
    file?.hd?.gif,
    file?.sm?.gif,
    file?.md?.webp,
    file?.hd?.webp,
    mf?.gif,
    mf?.mediumgif,
    mf?.webp,
  ]);

  if (!primary?.url) return null;
  const gifUrl = safeHttpUrl(primary.url);
  if (!gifUrl) return null;

  const preview = pickVariant([
    file?.sm?.webp,
    file?.sm?.gif,
    file?.xs?.webp,
    file?.xs?.gif,
    file?.md?.webp,
    mf?.tinygif,
    mf?.nanogif,
    mf?.webp,
    primary,
  ]);
  const previewUrl =
    (preview?.url ? safeHttpUrl(preview.url) : null) ??
    (item.preview ? safeHttpUrl(item.preview) : null) ??
    gifUrl;

  const mp4 = pickVariant([file?.md?.mp4, file?.hd?.mp4, file?.sm?.mp4, mf?.mp4]);
  const mp4Url = mp4?.url ? safeHttpUrl(mp4.url) ?? undefined : undefined;

  const poster = pickVariant([
    file?.md?.jpg,
    file?.hd?.jpg,
    file?.sm?.jpg,
    file?.xs?.jpg,
    mf?.gifpreview,
    mf?.tinygifpreview,
    mf?.nanogifpreview,
  ]);
  const posterUrl = poster?.url ? safeHttpUrl(poster.url) ?? undefined : undefined;

  const slug = typeof item.slug === 'string' && item.slug.trim() ? item.slug.trim() : '';
  const id = item.id !== undefined && item.id !== null ? String(item.id) : slug || gifUrl;
  const title =
    (typeof item.title === 'string' && item.title.trim()) ||
    (typeof item.content_description === 'string' && item.content_description.trim()) ||
    slug.replace(/[-_]+/g, ' ').trim() ||
    'Klipy GIF';

  const pageUrl = slug
    ? `https://klipy.com/gifs/${encodeURIComponent(slug)}`
    : (item.url && safeHttpUrl(item.url)) || gifUrl;

  return {
    id,
    slug,
    title: title.slice(0, 200),
    pageUrl,
    gifUrl,
    previewUrl,
    posterUrl,
    mp4Url,
    width: typeof primary.width === 'number' && primary.width > 0 ? primary.width : undefined,
    height: typeof primary.height === 'number' && primary.height > 0 ? primary.height : undefined,
  };
}

function extractItemsArray(payload: unknown): { rawItems: unknown[]; hasNext: boolean } {
  if (!payload || typeof payload !== 'object') {
    return { rawItems: [], hasNext: false };
  }
  const root = payload as Record<string, unknown>;

  // Klipy v1 paginated shape: { result: true, data: { data: [...], has_next: bool } }
  if (root.data && typeof root.data === 'object' && !Array.isArray(root.data)) {
    const inner = root.data as Record<string, unknown>;
    if (Array.isArray(inner.data)) {
      const hasNext =
        typeof inner.has_next === 'boolean'
          ? inner.has_next
          : typeof inner.current_page === 'number' &&
              typeof inner.per_page === 'number' &&
              typeof inner.total === 'number'
            ? inner.current_page * inner.per_page < inner.total
            : inner.data.length > 0;
      return { rawItems: inner.data, hasNext };
    }
  }

  // Klipy v1 array shape: { result: true, data: [...] }
  if (Array.isArray(root.data)) {
    return { rawItems: root.data, hasNext: false };
  }

  // Tenor-compatible v2 shape: { results: [...], next: "..." }
  if (Array.isArray(root.results)) {
    return { rawItems: root.results, hasNext: Boolean(root.next) };
  }

  return { rawItems: [], hasNext: false };
}

export class KlipyService {
  private cachedGuildKey: string | null | undefined = undefined;
  private searchCache = new LruCache<string, KlipySearchResult>(200, 5 * 60 * 1000);
  private slugCache = new LruCache<string, KlipyGifDTO | null>(500, 24 * 60 * 60 * 1000);

  constructor(
    private config: AppConfig,
    private encryptionKey: Buffer,
  ) {}

  private get integrationsFilePath(): string {
    return path.join(this.config.uploadDir, 'guild-integrations.json');
  }

  private async loadGuildApiKey(): Promise<string | null> {
    if (this.cachedGuildKey !== undefined) {
      return this.cachedGuildKey;
    }
    try {
      const raw = await readFile(this.integrationsFilePath, 'utf8');
      const parsed = JSON.parse(raw) as GuildIntegrationsFile;
      if (parsed.klipyApiKeyEncrypted) {
        const decrypted = decrypt(this.encryptionKey, parsed.klipyApiKeyEncrypted).trim();
        this.cachedGuildKey = decrypted || null;
        return this.cachedGuildKey;
      }
    } catch {
      // File missing or unreadable; fall back to env key.
    }
    this.cachedGuildKey = null;
    return null;
  }

  async getEffectiveApiKey(): Promise<string | null> {
    const guildKey = await this.loadGuildApiKey();
    if (guildKey) return guildKey;
    const envKey = this.config.klipyApiKey?.trim();
    return envKey || null;
  }

  async getStatus(): Promise<KlipyStatusDTO> {
    const guildKey = await this.loadGuildApiKey();
    if (guildKey) {
      return { configured: true, source: 'guild' };
    }
    if (this.config.klipyApiKey?.trim()) {
      return { configured: true, source: 'env' };
    }
    return { configured: false, source: 'none' };
  }

  async setGuildApiKey(apiKey: string | null): Promise<KlipyStatusDTO> {
    const trimmed = apiKey?.trim() ?? '';
    let existing: GuildIntegrationsFile = {};
    try {
      const raw = await readFile(this.integrationsFilePath, 'utf8');
      existing = JSON.parse(raw) as GuildIntegrationsFile;
    } catch {
      existing = {};
    }

    if (trimmed) {
      existing.klipyApiKeyEncrypted = encrypt(this.encryptionKey, trimmed);
      this.cachedGuildKey = trimmed;
    } else {
      delete existing.klipyApiKeyEncrypted;
      this.cachedGuildKey = null;
    }

    await mkdir(this.config.uploadDir, { recursive: true });
    await writeFile(this.integrationsFilePath, JSON.stringify(existing, null, 2), 'utf8');
    this.searchCache.clear();
    this.slugCache.clear();
    return this.getStatus();
  }

  clearCache(): void {
    this.cachedGuildKey = undefined;
    this.searchCache.clear();
    this.slugCache.clear();
  }

  private async fetchKlipyJson(endpointPath: string, params: Record<string, string | number | undefined>): Promise<unknown> {
    const apiKey = await this.getEffectiveApiKey();
    if (!apiKey) {
      throw new Error('KLIPY_NOT_CONFIGURED');
    }

    const url = new URL(`${KLIPY_API_BASE}/${encodeURIComponent(apiKey)}${endpointPath}`);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }

    const res = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Guildly/1.0 (+https://guildly.app)',
      },
      signal: AbortSignal.timeout(5000),
    });

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new Error('KLIPY_INVALID_KEY');
      }
      throw new Error(`KLIPY_UPSTREAM_${res.status}`);
    }

    return res.json();
  }

  async trending(opts: { page?: number; perPage?: number; customerId?: string } = {}): Promise<KlipySearchResult> {
    const page = Math.max(1, Math.min(20, opts.page ?? 1));
    const perPage = Math.max(1, Math.min(50, opts.perPage ?? 24));
    const cacheKey = `trending:${page}:${perPage}`;
    const cached = this.searchCache.get(cacheKey);
    if (cached) return cached;

    const payload = await this.fetchKlipyJson('/gifs/trending', {
      page,
      per_page: perPage,
      customer_id: opts.customerId || 'guildly-user',
      content_filter: 'medium',
    });

    const { rawItems, hasNext } = extractItemsArray(payload);
    const items = rawItems.map(normalizeKlipyItem).filter((g): g is KlipyGifDTO => g !== null);
    for (const gif of items) {
      if (gif.slug) this.slugCache.set(gif.slug, gif);
    }
    const result: KlipySearchResult = { items, hasNext };
    this.searchCache.set(cacheKey, result);
    return result;
  }

  async search(
    query: string,
    opts: { page?: number; perPage?: number; customerId?: string } = {},
  ): Promise<KlipySearchResult> {
    const cleanQuery = query.trim();
    if (!cleanQuery) {
      return this.trending(opts);
    }

    const page = Math.max(1, Math.min(20, opts.page ?? 1));
    const perPage = Math.max(1, Math.min(50, opts.perPage ?? 24));
    const cacheKey = `search:${cleanQuery.toLowerCase()}:${page}:${perPage}`;
    const cached = this.searchCache.get(cacheKey);
    if (cached) return cached;

    const payload = await this.fetchKlipyJson('/gifs/search', {
      q: cleanQuery,
      page,
      per_page: perPage,
      customer_id: opts.customerId || 'guildly-user',
      content_filter: 'medium',
    });

    const { rawItems, hasNext } = extractItemsArray(payload);
    const items = rawItems.map(normalizeKlipyItem).filter((g): g is KlipyGifDTO => g !== null);
    for (const gif of items) {
      if (gif.slug) this.slugCache.set(gif.slug, gif);
    }
    const result: KlipySearchResult = { items, hasNext };
    this.searchCache.set(cacheKey, result);
    return result;
  }

  async getBySlug(slug: string): Promise<KlipyGifDTO | null> {
    const cleanSlug = slug.trim();
    if (!cleanSlug) return null;

    const cached = this.slugCache.get(cleanSlug);
    if (cached !== undefined) return cached;

    const apiKey = await this.getEffectiveApiKey();
    if (!apiKey) return null;

    try {
      const payload = await this.fetchKlipyJson('/gifs/items', {
        slugs: cleanSlug,
      });
      const { rawItems } = extractItemsArray(payload);
      const first = rawItems.map(normalizeKlipyItem).find((g): g is KlipyGifDTO => g !== null) ?? null;
      this.slugCache.set(cleanSlug, first, first ? 24 * 60 * 60 * 1000 : 10 * 60 * 1000);
      return first;
    } catch {
      this.slugCache.set(cleanSlug, null, 5 * 60 * 1000);
      return null;
    }
  }
}
