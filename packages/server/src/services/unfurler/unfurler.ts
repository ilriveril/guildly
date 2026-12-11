import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { Audience, EventBus } from '../../realtime/bus';
import {
  extractMessageWidgets,
  safeHttpUrl,
  type LinkPreviewWidgetPayload,
  type MessageMetadataEnvelope,
} from '@guildly/shared';
import { LruCache } from './lru-cache';
import { resolveSafeRedirectUrl, safeFetch } from './ssrf-guard';
import {
  buildLinkPreviewPayload,
  detectUrlMedia,
  extractRedditEmbedInfo,
  extractTikTokVideoId,
  isRedditUrl,
  isTikTokUrl,
  parseHtmlMetadata,
} from './og-parser';
import { extractUnfurlableUrls } from './url-extractor';
import { updateMessagePayload } from '../messages';
import { extractKlipySlug, type KlipyService } from '../klipy';

// Singleton in-memory LRU cache: up to 1,000 URLs, 24-hour TTL
const previewCache = new LruCache<string, LinkPreviewWidgetPayload | null>(1000, 24 * 60 * 60 * 1000);

export function getPreviewCache(): LruCache<string, LinkPreviewWidgetPayload | null> {
  return previewCache;
}

interface TikTokOEmbedResponse {
  title?: string;
  author_name?: string;
  author_unique_id?: string;
  thumbnail_url?: string;
  thumbnail_width?: number;
  thumbnail_height?: number;
  embed_product_id?: string;
}

/**
 * Resolves a TikTok video URL (including short links like tiktok.com/t/... and vm.tiktok.com/...)
 * into a playable TikTok embed preview using redirect resolution and TikTok's public oEmbed API.
 */
async function resolveTikTokPreview(
  rawUrl: string,
  authorId?: string,
): Promise<LinkPreviewWidgetPayload | null> {
  let canonicalUrl = rawUrl;
  let videoId = extractTikTokVideoId(rawUrl);

  if (!videoId) {
    const resolved = await resolveSafeRedirectUrl(rawUrl, { maxRedirects: 5, timeoutMs: 4000 });
    if (resolved) {
      canonicalUrl = resolved;
      videoId = extractTikTokVideoId(resolved);
    }
  }

  // Strip tracking query params before passing to oEmbed (keep path intact)
  let oembedTargetUrl = canonicalUrl;
  try {
    const parsedCanonical = new URL(canonicalUrl);
    oembedTargetUrl = `${parsedCanonical.origin}${parsedCanonical.pathname}`;
  } catch {
    // keep canonicalUrl as-is
  }

  let oembed: TikTokOEmbedResponse | null = null;
  try {
    const oembedUrl = `https://www.tiktok.com/oembed?url=${encodeURIComponent(oembedTargetUrl)}`;
    const res = await safeFetch(oembedUrl, {
      timeoutMs: 4000,
      maxBytes: 256 * 1024,
      maxRedirects: 2,
    });
    if (res && res.body) {
      const parsed = JSON.parse(res.body) as TikTokOEmbedResponse;
      if (parsed && typeof parsed === 'object') {
        oembed = parsed;
        if (!videoId && typeof parsed.embed_product_id === 'string' && /^\d+$/.test(parsed.embed_product_id)) {
          videoId = parsed.embed_product_id;
        }
      }
    }
  } catch {
    // oEmbed is best-effort; if we already have videoId we can still build a playable embed
  }

  if (!videoId) {
    return null;
  }

  const thumbnailUrl = safeHttpUrl(oembed?.thumbnail_url) ?? undefined;
  const authorName = oembed?.author_name?.trim() || undefined;
  const title =
    oembed?.title?.trim().slice(0, 200) ||
    (authorName ? `${authorName} on TikTok` : 'TikTok Video');
  const description = oembed?.author_unique_id
    ? `@${oembed.author_unique_id}`
    : authorName;

  return buildLinkPreviewPayload(
    rawUrl,
    {
      domain: 'tiktok.com',
      siteName: 'TikTok',
      title,
      description,
      image: thumbnailUrl
        ? {
            url: thumbnailUrl,
            width: typeof oembed?.thumbnail_width === 'number' ? oembed.thumbnail_width : undefined,
            height: typeof oembed?.thumbnail_height === 'number' ? oembed.thumbnail_height : undefined,
          }
        : undefined,
      media: {
        type: 'tiktok',
        embedUrl: `https://www.tiktok.com/player/v1/${videoId}`,
        thumbnail: thumbnailUrl,
        aspectRatio: '9/16',
        artist: authorName,
        width: typeof oembed?.thumbnail_width === 'number' ? oembed.thumbnail_width : undefined,
        height: typeof oembed?.thumbnail_height === 'number' ? oembed.thumbnail_height : undefined,
      },
    },
    authorId,
  );
}

interface RedditOEmbedResponse {
  title?: string;
  author_name?: string;
  provider_name?: string;
  thumbnail_url?: string;
}

/**
 * Resolves a Reddit post URL (including mobile share links /r/.../s/... and redd.it/...)
 * into a playable Reddit embed preview using redirect resolution and Reddit's public oEmbed API.
 */
async function resolveRedditPreview(
  rawUrl: string,
  authorId?: string,
): Promise<LinkPreviewWidgetPayload | null> {
  let info = extractRedditEmbedInfo(rawUrl);

  if (!info) {
    const resolved = await resolveSafeRedirectUrl(rawUrl, { maxRedirects: 5, timeoutMs: 4000 });
    if (resolved) {
      info = extractRedditEmbedInfo(resolved);
    }
  }

  if (!info) {
    return null;
  }

  let oembed: RedditOEmbedResponse | null = null;
  try {
    const oembedUrl = `https://www.reddit.com/oembed?url=${encodeURIComponent(info.canonicalUrl)}`;
    const res = await safeFetch(oembedUrl, {
      timeoutMs: 4000,
      maxBytes: 256 * 1024,
      maxRedirects: 2,
    });
    if (res && res.body) {
      const parsed = JSON.parse(res.body) as RedditOEmbedResponse;
      if (parsed && typeof parsed === 'object') {
        oembed = parsed;
      }
    }
  } catch {
    // oEmbed is best-effort; we already have the canonical embed URL
  }

  // Best-effort OpenGraph thumbnail if oEmbed didn't include one
  let thumbnailUrl = safeHttpUrl(oembed?.thumbnail_url) ?? undefined;
  let ogTitle: string | undefined;
  if (!thumbnailUrl || !oembed?.title) {
    try {
      const htmlRes = await safeFetch(info.canonicalUrl, {
        timeoutMs: 3000,
        maxBytes: 512 * 1024,
        maxRedirects: 2,
      });
      if (htmlRes?.body) {
        const htmlMeta = parseHtmlMetadata(htmlRes.body, htmlRes.url);
        if (!thumbnailUrl && htmlMeta.image?.url) {
          thumbnailUrl = htmlMeta.image.url;
        }
        if (htmlMeta.title && htmlMeta.title !== 'www.reddit.com' && htmlMeta.title !== 'reddit.com') {
          ogTitle = htmlMeta.title;
        }
      }
    } catch {
      // Ignore HTML fetch failures; Reddit often blocks non-browser HTML fetches
    }
  }

  const authorName = oembed?.author_name?.trim() || undefined;
  const title =
    oembed?.title?.trim().slice(0, 200) ||
    ogTitle?.slice(0, 200) ||
    `${info.subredditOrUser} on Reddit`;
  const description = authorName
    ? `${info.subredditOrUser} • u/${authorName}`
    : info.subredditOrUser;

  return buildLinkPreviewPayload(
    rawUrl,
    {
      domain: 'reddit.com',
      siteName: 'Reddit',
      title,
      description,
      image: thumbnailUrl ? { url: thumbnailUrl } : undefined,
      media: {
        type: 'reddit',
        embedUrl: info.embedUrl,
        thumbnail: thumbnailUrl,
        aspectRatio: '16/9',
        artist: authorName,
      },
    },
    authorId,
  );
}

/**
 * Resolves OpenGraph and media metadata for a single URL with SSRF guards.
 */
export async function unfurlUrl(
  rawUrl: string,
  authorId?: string,
  options?: { klipy?: KlipyService },
): Promise<LinkPreviewWidgetPayload | null> {
  // 1. Check LRU cache
  const cached = previewCache.get(rawUrl);
  if (cached !== undefined) {
    if (cached === null) return null;
    return {
      ...cached,
      id: randomUUID(),
      authorId,
    };
  }

  // 1b. Resolve Klipy page URLs (e.g. https://klipy.com/gifs/smoking-that) via official Klipy API
  const klipySlug = extractKlipySlug(rawUrl);
  if (klipySlug && options?.klipy) {
    const gif = await options.klipy.getBySlug(klipySlug);
    if (gif) {
      const payload = buildLinkPreviewPayload(
        rawUrl,
        {
          domain: 'klipy.com',
          siteName: 'KLIPY',
          title: gif.title,
          image: {
            url: gif.gifUrl,
            width: gif.width,
            height: gif.height,
          },
          media: {
            type: 'gif',
            streamUrl: gif.gifUrl,
            mp4Url: gif.mp4Url,
            posterUrl: gif.posterUrl,
            thumbnail: gif.previewUrl,
            width: gif.width,
            height: gif.height,
          },
        },
        authorId,
      );
      previewCache.set(rawUrl, payload);
      return payload;
    }
  }

  // 1c. Resolve TikTok video URLs (including short links like tiktok.com/t/...) via redirect + oEmbed
  if (isTikTokUrl(rawUrl)) {
    const tiktokPayload = await resolveTikTokPreview(rawUrl, authorId);
    if (tiktokPayload) {
      previewCache.set(rawUrl, tiktokPayload);
      return tiktokPayload;
    }
  }

  // 1d. Resolve Reddit post URLs (including /r/.../s/... share links and redd.it) via redirect + oEmbed
  if (isRedditUrl(rawUrl)) {
    const redditPayload = await resolveRedditPreview(rawUrl, authorId);
    if (redditPayload) {
      previewCache.set(rawUrl, redditPayload);
      return redditPayload;
    }
  }

  // 2. Pre-check if direct URL has known media patterns (fallback if network fetch fails)
  const fallbackMedia = detectUrlMedia(rawUrl);

  // Direct GIF/animated-WebP URLs do not need an HTML fetch — render immediately as a GIF widget
  if (fallbackMedia?.type === 'gif') {
    const parsed = new URL(rawUrl);
    const filename = decodeURIComponent(parsed.pathname.split('/').pop() || 'GIF');
    const isKlipyCdn = /(?:^|\.)klipy\.com$/i.test(parsed.hostname);
    const payload = buildLinkPreviewPayload(
      rawUrl,
      {
        domain: parsed.hostname.replace(/^www\./, ''),
        siteName: isKlipyCdn ? 'KLIPY' : undefined,
        title: filename,
        image: { url: rawUrl },
        media: fallbackMedia,
      },
      authorId,
    );
    previewCache.set(rawUrl, payload);
    return payload;
  }

  try {
    const fetchRes = await safeFetch(rawUrl, {
      timeoutMs: 4000,
      maxBytes: 1024 * 1024 * 2, // 2MB
      maxRedirects: 3,
    });

    if (!fetchRes) {
      // If network fetch failed/blocked, but we know it is a platform or media URL, generate baseline widget
      if (fallbackMedia) {
        const parsed = new URL(rawUrl);
        const baseline = buildLinkPreviewPayload(
          rawUrl,
          {
            domain: parsed.hostname.replace(/^www\./, ''),
            title: parsed.hostname,
            media: fallbackMedia,
          },
          authorId,
        );
        previewCache.set(rawUrl, baseline);
        return baseline;
      }

      // Negative cache for 10 minutes to prevent spamming unreachable / private addresses
      previewCache.set(rawUrl, null, 10 * 60 * 1000);
      return null;
    }

    // 3. Parse HTML metadata
    const parsed = parseHtmlMetadata(fetchRes.body, fetchRes.url);
    if (!parsed.title && !parsed.image && !parsed.media) {
      previewCache.set(rawUrl, null, 10 * 60 * 1000);
      return null;
    }

    const payload = buildLinkPreviewPayload(rawUrl, parsed, authorId);
    previewCache.set(rawUrl, payload);
    return payload;
  } catch {
    if (fallbackMedia) {
      const parsed = new URL(rawUrl);
      const baseline = buildLinkPreviewPayload(
        rawUrl,
        {
          domain: parsed.hostname.replace(/^www\./, ''),
          title: parsed.hostname,
          media: fallbackMedia,
        },
        authorId,
      );
      previewCache.set(rawUrl, baseline);
      return baseline;
    }

    previewCache.set(rawUrl, null, 10 * 60 * 1000);
    return null;
  }
}

/**
 * Asynchronously unfurls links in a newly created or edited message, updates DB,
 * and emits MESSAGE_UPDATE over the gateway.
 */
export async function unfurlMessageBackground(
  prisma: PrismaClient,
  bus: EventBus,
  params: {
    messageId: string;
    content: string;
    authorId: string;
    audience: Audience;
    klipy?: KlipyService;
  },
): Promise<void> {
  const { messageId, content, authorId, audience, klipy } = params;

  const urls = extractUnfurlableUrls(content, 3);
  if (urls.length === 0) return;

  const results = await Promise.allSettled(urls.map((u) => unfurlUrl(u, authorId, { klipy })));
  const newWidgets: LinkPreviewWidgetPayload[] = [];

  for (const res of results) {
    if (res.status === 'fulfilled' && res.value) {
      newWidgets.push(res.value);
    }
  }

  if (newWidgets.length === 0) return;

  const updatedMessage = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Message" WHERE id = ${messageId} FOR UPDATE`;
    const currentMsg = await tx.message.findUnique({
      where: { id: messageId },
      select: { id: true, metadata: true },
    });
    if (!currentMsg) return null;

    const existingWidgets = extractMessageWidgets(currentMsg.metadata);
    const existingUrls = new Set(
      existingWidgets
        .filter((w): w is LinkPreviewWidgetPayload => w.type === 'link-preview')
        .map((w) => w.url),
    );

    const widgetsToAdd = newWidgets.filter((w) => !existingUrls.has(w.url));
    if (widgetsToAdd.length === 0) return null;

    const currentEnvelope =
      currentMsg.metadata && typeof currentMsg.metadata === 'object'
        ? (currentMsg.metadata as MessageMetadataEnvelope)
        : {};

    const mergedWidgets = [...existingWidgets, ...widgetsToAdd];
    const nextMetadata: MessageMetadataEnvelope = {
      ...currentEnvelope,
      widgets: mergedWidgets,
    };

    return updateMessagePayload(tx, messageId, {
      metadata: nextMetadata as never,
    });
  });

  if (!updatedMessage) return;

  await bus.publish({
    op: 'MESSAGE_UPDATE',
    d: { message: updatedMessage },
    audience,
  });
}
