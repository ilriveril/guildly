import {
  decodeHtmlEntities,
  safeHttpUrl,
  type LinkPreviewMedia,
  type LinkPreviewWidgetPayload,
} from '@guildly/shared';
import { randomUUID } from 'node:crypto';

const DIRECT_GIF_EXT = /\.gif(\?.*)?$/i;
const KLIPY_CDN_MEDIA_EXT = /^https?:\/\/(?:static|media)\.klipy\.com\/.+\.(gif|webp)(\?.*)?$/i;
const DIRECT_VIDEO_EXT = /\.(mp4|webm|mov|m4v)(\?.*)?$/i;
const DIRECT_AUDIO_EXT = /\.(mp3|wav|ogg|m4a|aac|flac)(\?.*)?$/i;

const YOUTUBE_REGEX =
  /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/i;
const SPOTIFY_REGEX =
  /https?:\/\/open\.spotify\.com\/(track|album|playlist|episode|show)\/([a-zA-Z0-9]+)/i;
const VIMEO_REGEX =
  /https?:\/\/(?:www\.)?(?:vimeo\.com\/|player\.vimeo\.com\/video\/)(\d+)/i;
const SOUNDCLOUD_REGEX =
  /https?:\/\/(?:www\.)?soundcloud\.com\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)/i;
const TIKTOK_VIDEO_REGEX =
  /https?:\/\/(?:(?:www|m)\.)?tiktok\.com\/(?:@[^/?#]+\/(?:video|photo)\/|v\/|embed\/v[23]\/|player\/v1\/)(\d+)/i;
const TIKTOK_HOST_REGEX = /(?:^|\.)tiktok\.com$/i;

const TWITCH_CLIP_SUBDOMAIN_REGEX =
  /^https?:\/\/clips\.twitch\.tv\/([a-zA-Z0-9_-]+)(?:[/?#]|$)/i;
const TWITCH_CHANNEL_CLIP_REGEX =
  /^https?:\/\/(?:(?:www|m)\.)?twitch\.tv\/[a-zA-Z0-9_]+\/clip\/([a-zA-Z0-9_-]+)(?:[/?#]|$)/i;
const TWITCH_VIDEO_REGEX =
  /^https?:\/\/(?:(?:www|m)\.)?twitch\.tv\/videos\/(\d+)(?:[/?#]|$)/i;
const TWITCH_CHANNEL_REGEX =
  /^https?:\/\/(?:(?:www|m)\.)?twitch\.tv\/([a-zA-Z0-9_]{2,25})\/?(?:[?#].*)?$/i;
const TWITCH_RESERVED_PATHS = new Set([
  'directory',
  'downloads',
  'drops',
  'embed',
  'friends',
  'inventory',
  'jobs',
  'login',
  'messages',
  'moderator',
  'p',
  'popout',
  'search',
  'settings',
  'signup',
  'subscriptions',
  'team',
  'turbo',
  'u',
  'videos',
  'wallet',
]);

const REDDIT_POST_REGEX =
  /^https?:\/\/(?:(?:www|old|new|np|m|sh)\.)?reddit\.com\/(r|u|user)\/([a-zA-Z0-9_]+)\/comments\/([a-zA-Z0-9]+)(?:\/[^?#]*)?/i;
const REDDIT_HOST_REGEX = /^(?:(?:www|old|new|np|m|sh)\.)?reddit\.com$|^redd\.it$/i;

/**
 * Extracts a numeric TikTok video ID from canonical, mobile, or embed TikTok URLs.
 */
export function extractTikTokVideoId(rawUrl: string): string | null {
  const match = rawUrl.match(TIKTOK_VIDEO_REGEX);
  return match?.[1] ?? null;
}

/**
 * Returns true if the URL belongs to TikTok (including short links like /t/, vm.tiktok.com, vt.tiktok.com).
 */
export function isTikTokUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && TIKTOK_HOST_REGEX.test(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Extracts a canonical Reddit embed URL from a Reddit post link (/r/<sub>/comments/<id> or /u/<user>/comments/<id>).
 */
export function extractRedditEmbedInfo(
  rawUrl: string,
): { embedUrl: string; canonicalUrl: string; subredditOrUser: string; postId: string } | null {
  const match = rawUrl.match(REDDIT_POST_REGEX);
  if (!match?.[1] || !match?.[2] || !match?.[3]) return null;
  const prefix = match[1].toLowerCase() === 'r' ? 'r' : 'user';
  const name = match[2];
  const postId = match[3];
  return {
    embedUrl: `https://embed.reddit.com/${prefix}/${name}/comments/${postId}/?embed=true&theme=dark&showmedia=true`,
    canonicalUrl: `https://www.reddit.com/${prefix}/${name}/comments/${postId}/`,
    subredditOrUser: prefix === 'r' ? `r/${name}` : `u/${name}`,
    postId,
  };
}

/**
 * Returns true if the URL belongs to Reddit (including mobile share links /r/.../s/... and redd.it).
 */
export function isRedditUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && REDDIT_HOST_REGEX.test(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Extracts platform media or direct audio/video streaming info from URL alone
 * without needing an HTML fetch, or to enrich HTML metadata.
 */
export function detectUrlMedia(rawUrl: string): LinkPreviewMedia | null {
  try {
    const parsed = new URL(rawUrl);

    // 1. YouTube
    const ytMatch = rawUrl.match(YOUTUBE_REGEX);
    if (ytMatch?.[1]) {
      const videoId = ytMatch[1];
      return {
        type: 'youtube',
        embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}`,
        thumbnail: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
        aspectRatio: '16/9',
      };
    }

    // 2. Spotify
    const spotifyMatch = rawUrl.match(SPOTIFY_REGEX);
    if (spotifyMatch?.[1] && spotifyMatch?.[2]) {
      const kind = spotifyMatch[1];
      const id = spotifyMatch[2];
      return {
        type: 'spotify',
        embedUrl: `https://open.spotify.com/embed/${kind}/${id}?utm_source=generator&theme=0`,
        aspectRatio: kind === 'track' ? 'auto' : '16/9',
      };
    }

    // 3. Vimeo
    const vimeoMatch = rawUrl.match(VIMEO_REGEX);
    if (vimeoMatch?.[1]) {
      const id = vimeoMatch[1];
      return {
        type: 'vimeo',
        embedUrl: `https://player.vimeo.com/video/${id}`,
        aspectRatio: '16/9',
      };
    }

    // 4. SoundCloud
    const scMatch = rawUrl.match(SOUNDCLOUD_REGEX);
    if (scMatch) {
      return {
        type: 'soundcloud',
        embedUrl: `https://w.soundcloud.com/player/?url=${encodeURIComponent(rawUrl)}&color=%236366f1&auto_play=false&hide_related=true&show_comments=false&show_user=true&show_reposts=false&show_teaser=false`,
      };
    }

    // 4b. TikTok
    const tiktokId = extractTikTokVideoId(rawUrl);
    if (tiktokId) {
      return {
        type: 'tiktok',
        embedUrl: `https://www.tiktok.com/player/v1/${tiktokId}`,
        aspectRatio: '9/16',
      };
    }

    // 4c. Twitch (clips, VODs, live channels)
    const twitchClipMatch =
      rawUrl.match(TWITCH_CLIP_SUBDOMAIN_REGEX) ?? rawUrl.match(TWITCH_CHANNEL_CLIP_REGEX);
    if (twitchClipMatch?.[1]) {
      return {
        type: 'twitch',
        embedUrl: `https://clips.twitch.tv/embed?clip=${encodeURIComponent(twitchClipMatch[1])}`,
        aspectRatio: '16/9',
      };
    }

    const twitchVideoMatch = rawUrl.match(TWITCH_VIDEO_REGEX);
    if (twitchVideoMatch?.[1]) {
      return {
        type: 'twitch',
        embedUrl: `https://player.twitch.tv/?video=${encodeURIComponent(twitchVideoMatch[1])}`,
        aspectRatio: '16/9',
      };
    }

    const twitchChannelMatch = rawUrl.match(TWITCH_CHANNEL_REGEX);
    if (twitchChannelMatch?.[1] && !TWITCH_RESERVED_PATHS.has(twitchChannelMatch[1].toLowerCase())) {
      return {
        type: 'twitch',
        embedUrl: `https://player.twitch.tv/?channel=${encodeURIComponent(twitchChannelMatch[1].toLowerCase())}`,
        aspectRatio: '16/9',
      };
    }

    // 4d. Reddit posts
    const redditInfo = extractRedditEmbedInfo(rawUrl);
    if (redditInfo) {
      return {
        type: 'reddit',
        embedUrl: redditInfo.embedUrl,
        aspectRatio: '16/9',
      };
    }

    // 5. Direct GIF / Klipy animated WebP
    if (DIRECT_GIF_EXT.test(parsed.pathname) || KLIPY_CDN_MEDIA_EXT.test(rawUrl)) {
      return {
        type: 'gif',
        streamUrl: rawUrl,
        thumbnail: rawUrl,
      };
    }

    // 6. Direct Video File
    if (DIRECT_VIDEO_EXT.test(parsed.pathname)) {
      return {
        type: 'video',
        streamUrl: rawUrl,
        aspectRatio: '16/9',
      };
    }

    // 7. Direct Audio File
    if (DIRECT_AUDIO_EXT.test(parsed.pathname)) {
      return {
        type: 'audio',
        streamUrl: rawUrl,
      };
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Resolves relative URLs (e.g. /favicon.ico or /images/og.jpg) against the base URL.
 */
function resolveUrl(relativeOrAbsolute: string | undefined, baseUrl: string): string | undefined {
  if (!relativeOrAbsolute) return undefined;
  try {
    const decoded = decodeHtmlEntities(relativeOrAbsolute).trim();
    if (!decoded) return undefined;
    const resolved = new URL(decoded, baseUrl).toString();
    return safeHttpUrl(resolved) ?? undefined;
  } catch {
    return undefined;
  }
}

function cleanHtmlText(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const cleaned = decodeHtmlEntities(text).replace(/\s+/g, ' ').trim();
  return cleaned || undefined;
}

function extractMetaContent(
  html: string,
  attr: 'property' | 'name',
  valuePattern: string,
): string | undefined {
  const forward = new RegExp(
    `<meta\\b[^>]*\\b${attr}\\s*=\\s*(?:"(?:${valuePattern})"|'(?:${valuePattern})')[^>]*\\bcontent\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
    'i',
  );
  const forwardMatch = html.match(forward);
  const forwardVal = forwardMatch?.[1] ?? forwardMatch?.[2];
  if (forwardVal && forwardVal.trim()) return forwardVal;

  const reversed = new RegExp(
    `<meta\\b[^>]*\\bcontent\\s*=\\s*(?:"([^"]*)"|'([^']*)')[^>]*\\b${attr}\\s*=\\s*(?:"(?:${valuePattern})"|'(?:${valuePattern})')`,
    'i',
  );
  const reversedMatch = html.match(reversed);
  const reversedVal = reversedMatch?.[1] ?? reversedMatch?.[2];
  if (reversedVal && reversedVal.trim()) return reversedVal;

  return undefined;
}

/**
 * Parses HTML for OpenGraph, Twitter Card, and standard meta tags.
 */
export function parseHtmlMetadata(html: string, pageUrl: string): Partial<LinkPreviewWidgetPayload> {
  const headSlice = html.slice(0, 128_000); // Check within first 128KB
  const parsedPageUrl = new URL(pageUrl);

  // Title extraction
  const ogTitle = extractMetaContent(headSlice, 'property', 'og:title');
  const twTitle = extractMetaContent(headSlice, 'name', 'twitter:title');
  const htmlTitle = headSlice.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1];
  const rawTitle = ogTitle ?? twTitle ?? htmlTitle ?? parsedPageUrl.hostname;
  const title = cleanHtmlText(rawTitle)?.slice(0, 200) || parsedPageUrl.hostname;

  // Description extraction
  const ogDesc = extractMetaContent(headSlice, 'property', 'og:description');
  const twDesc = extractMetaContent(headSlice, 'name', 'twitter:description');
  const metaDesc = extractMetaContent(headSlice, 'name', 'description');
  const description = cleanHtmlText(ogDesc ?? twDesc ?? metaDesc)?.slice(0, 400);

  // Site name
  const ogSiteName = extractMetaContent(headSlice, 'property', 'og:site_name');
  const siteName = cleanHtmlText(ogSiteName);

  // Lead image
  const ogImg =
    extractMetaContent(headSlice, 'property', 'og:image(?::url|:secure_url)?') ??
    extractMetaContent(headSlice, 'name', 'twitter:image(?::src)?');
  const resolvedImg = resolveUrl(ogImg, pageUrl);

  const ogImgWidth = extractMetaContent(headSlice, 'property', 'og:image:width');
  const ogImgHeight = extractMetaContent(headSlice, 'property', 'og:image:height');

  // Favicon
  const iconHref =
    headSlice.match(/<link[^>]+rel=["'](?:shortcut )?icon["'][^>]+href=(?:"([^"]+)"|'([^']+)')/i) ??
    headSlice.match(/<link[^>]+rel=["']apple-touch-icon["'][^>]+href=(?:"([^"]+)"|'([^']+)')/i);
  const favicon = resolveUrl(iconHref?.[1] ?? iconHref?.[2], pageUrl) ?? `${parsedPageUrl.origin}/favicon.ico`;

  // Check OpenGraph video/audio tags
  const ogVideo = extractMetaContent(headSlice, 'property', 'og:video(?::url|:secure_url)?');
  const ogAudio = extractMetaContent(headSlice, 'property', 'og:audio(?::url|:secure_url)?');

  let media: LinkPreviewMedia | undefined;

  // First priority: platform or direct URL extension
  const detectedMedia = detectUrlMedia(pageUrl);
  if (detectedMedia) {
    media = detectedMedia;
    // Enrich with og:image if media doesn't have thumbnail
    if (!media.thumbnail && resolvedImg) {
      media.thumbnail = resolvedImg;
    }
  } else if (ogVideo) {
    const resolvedVideo = resolveUrl(ogVideo, pageUrl);
    if (resolvedVideo) {
      // Check if direct video stream
      if (DIRECT_VIDEO_EXT.test(resolvedVideo) || resolvedVideo.includes('.mp4') || resolvedVideo.includes('.webm')) {
        media = {
          type: 'video',
          streamUrl: resolvedVideo,
          thumbnail: resolvedImg,
          aspectRatio: '16/9',
        };
      }
    }
  } else if (ogAudio) {
    const resolvedAudio = resolveUrl(ogAudio, pageUrl);
    if (resolvedAudio) {
      media = {
        type: 'audio',
        streamUrl: resolvedAudio,
      };
    }
  } else if (resolvedImg && DIRECT_GIF_EXT.test(resolvedImg)) {
    media = {
      type: 'gif',
      streamUrl: resolvedImg,
      thumbnail: resolvedImg,
      width: ogImgWidth ? Number(ogImgWidth) || undefined : undefined,
      height: ogImgHeight ? Number(ogImgHeight) || undefined : undefined,
    };
  }

  return {
    url: pageUrl,
    domain: parsedPageUrl.hostname.replace(/^www\./, ''),
    title,
    description,
    siteName,
    favicon,
    image: resolvedImg
      ? {
          url: resolvedImg,
          width: ogImgWidth ? Number(ogImgWidth) : undefined,
          height: ogImgHeight ? Number(ogImgHeight) : undefined,
        }
      : undefined,
    media,
  };
}

/**
 * Builds a complete LinkPreviewWidgetPayload for a given URL.
 */
export function buildLinkPreviewPayload(
  rawUrl: string,
  partial: Partial<LinkPreviewWidgetPayload>,
  authorId?: string,
): LinkPreviewWidgetPayload {
  const parsed = new URL(rawUrl);
  return {
    id: randomUUID(),
    type: 'link-preview',
    url: rawUrl,
    domain: partial.domain || parsed.hostname.replace(/^www\./, ''),
    title: partial.title || parsed.hostname,
    description: partial.description,
    siteName: partial.siteName,
    favicon: partial.favicon,
    image: partial.image,
    media: partial.media,
    authorId,
  };
}
