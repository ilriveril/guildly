import { describe, expect, it } from 'vitest';
import { decodeHtmlEntities } from '@guildly/shared';
import {
  isPrivateIp,
  isPrivateIPv4,
  isPrivateIPv6,
  validateHostSafety,
} from '../src/services/unfurler/ssrf-guard';
import { extractUnfurlableUrls } from '../src/services/unfurler/url-extractor';
import {
  detectUrlMedia,
  extractRedditEmbedInfo,
  extractTikTokVideoId,
  isRedditUrl,
  isTikTokUrl,
  parseHtmlMetadata,
} from '../src/services/unfurler/og-parser';
import { extractKlipySlug, normalizeKlipyItem } from '../src/services/klipy';
import { LruCache } from '../src/services/unfurler/lru-cache';

describe('SSRF Guard', () => {
  it('blocks private, loopback, and link-local IPv4 addresses', () => {
    expect(isPrivateIPv4('127.0.0.1')).toBe(true);
    expect(isPrivateIPv4('127.1.2.3')).toBe(true);
    expect(isPrivateIPv4('10.0.0.1')).toBe(true);
    expect(isPrivateIPv4('192.168.1.1')).toBe(true);
    expect(isPrivateIPv4('172.16.0.1')).toBe(true);
    expect(isPrivateIPv4('172.31.255.255')).toBe(true);
    expect(isPrivateIPv4('169.254.169.254')).toBe(true); // AWS/cloud metadata
    expect(isPrivateIPv4('0.0.0.0')).toBe(true);
    expect(isPrivateIPv4('100.64.0.1')).toBe(true); // CGNAT
    expect(isPrivateIPv4('224.0.0.1')).toBe(true); // Multicast
  });

  it('allows public IPv4 addresses', () => {
    expect(isPrivateIPv4('8.8.8.8')).toBe(false);
    expect(isPrivateIPv4('1.1.1.1')).toBe(false);
    expect(isPrivateIPv4('142.250.190.46')).toBe(false);
    expect(isPrivateIPv4('172.32.0.1')).toBe(false);
  });

  it('blocks private, loopback, and IPv4-mapped IPv6 addresses', () => {
    expect(isPrivateIPv6('::1')).toBe(true);
    expect(isPrivateIPv6('[::1]')).toBe(true);
    expect(isPrivateIPv6('fe80::1')).toBe(true);
    expect(isPrivateIPv6('fc00::1')).toBe(true);
    expect(isPrivateIPv6('fd12:3456:789a::1')).toBe(true);
    expect(isPrivateIPv6('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateIPv6('::ffff:192.168.1.5')).toBe(true);
    expect(isPrivateIPv6('::ffff:7f00:1')).toBe(true);
    expect(isPrivateIPv6('0:0:0:0:0:ffff:c0a8:0105')).toBe(true);
    expect(isPrivateIPv6('::127.0.0.1')).toBe(true);
    expect(isPrivateIPv6('2002:7f00:0001::')).toBe(true);
    expect(isPrivateIPv6('2606:4700:4700::1111')).toBe(false);
  });

  it('isPrivateIp validates correctly for any IP string', () => {
    expect(isPrivateIp('127.0.0.1')).toBe(true);
    expect(isPrivateIp('::1')).toBe(true);
    expect(isPrivateIp('[::ffff:169.254.169.254]')).toBe(true);
    expect(isPrivateIp('8.8.4.4')).toBe(false);
    expect(isPrivateIp('invalid-ip')).toBe(true); // Non-IP treated as unsafe
  });

  it('validateHostSafety rejects bracketed private IPv6 literals and private IPv4 literals', async () => {
    expect(await validateHostSafety('[::1]')).toBe(false);
    expect(await validateHostSafety('[::ffff:7f00:1]')).toBe(false);
    expect(await validateHostSafety('169.254.169.254')).toBe(false);
    expect(await validateHostSafety('1.1.1.1')).toBe(true);
  });
});

describe('URL Extractor with Syntax Suppression', () => {
  it('extracts bare URLs up to default limit of 3', () => {
    const text = 'Look at https://guildly.app and https://example.com/page and https://test.org plus https://fourth.com';
    const urls = extractUnfurlableUrls(text, 3);
    expect(urls).toEqual([
      'https://guildly.app/',
      'https://example.com/page',
      'https://test.org/',
    ]);
  });

  it('suppresses URLs wrapped in angle brackets <...>', () => {
    const text = 'Check out <https://secret.local/admin> and https://public.com/watch and <https://ignore.me>';
    const urls = extractUnfurlableUrls(text);
    expect(urls).toEqual(['https://public.com/watch']);
  });

  it('strips trailing sentence punctuation from URLs', () => {
    const text = 'Did you see https://example.com/item? Yes! Also check https://site.org/docs.';
    const urls = extractUnfurlableUrls(text);
    expect(urls).toEqual(['https://example.com/item', 'https://site.org/docs']);
  });

  it('ignores duplicate URLs in the same message', () => {
    const text = 'Here is https://example.com and again https://example.com';
    const urls = extractUnfurlableUrls(text);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toBe('https://example.com/');
  });
});

describe('OpenGraph & Media Detection', () => {
  it('detects YouTube video URLs and builds embed & thumbnail', () => {
    const media = detectUrlMedia('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(media).not.toBeNull();
    expect(media?.type).toBe('youtube');
    expect(media?.embedUrl).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(media?.thumbnail).toContain('dQw4w9WgXcQ');
  });

  it('detects youtu.be shortlinks', () => {
    const media = detectUrlMedia('https://youtu.be/dQw4w9WgXcQ');
    expect(media?.type).toBe('youtube');
    expect(media?.embedUrl).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  });

  it('detects Spotify tracks and playlists', () => {
    const track = detectUrlMedia('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT');
    expect(track?.type).toBe('spotify');
    expect(track?.embedUrl).toContain('/embed/track/4cOdK2wGLETKBW3PvgPWqT');

    const playlist = detectUrlMedia('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M');
    expect(playlist?.type).toBe('spotify');
    expect(playlist?.embedUrl).toContain('/embed/playlist/37i9dQZF1DXcBWIGoYBM5M');
  });

  it('detects Vimeo videos', () => {
    const media = detectUrlMedia('https://vimeo.com/76979871');
    expect(media?.type).toBe('vimeo');
    expect(media?.embedUrl).toBe('https://player.vimeo.com/video/76979871');
  });

  it('detects TikTok video URLs and recognizes TikTok short links', () => {
    const canonical = detectUrlMedia('https://www.tiktok.com/@scout2015/video/6718335390845095173');
    expect(canonical?.type).toBe('tiktok');
    expect(canonical?.embedUrl).toBe('https://www.tiktok.com/player/v1/6718335390845095173');
    expect(canonical?.aspectRatio).toBe('9/16');

    const mobile = detectUrlMedia('https://m.tiktok.com/v/6718335390845095173.html');
    expect(mobile?.type).toBe('tiktok');
    expect(mobile?.embedUrl).toBe('https://www.tiktok.com/player/v1/6718335390845095173');

    const embed = detectUrlMedia('https://www.tiktok.com/embed/v2/6718335390845095173');
    expect(embed?.type).toBe('tiktok');
    expect(embed?.embedUrl).toBe('https://www.tiktok.com/player/v1/6718335390845095173');

    expect(extractTikTokVideoId('https://www.tiktok.com/t/ZPLR49GXj/')).toBeNull();
    expect(isTikTokUrl('https://www.tiktok.com/t/ZPLR49GXj/')).toBe(true);
    expect(isTikTokUrl('https://vm.tiktok.com/ZM8abcdef/')).toBe(true);
    expect(isTikTokUrl('https://vt.tiktok.com/ZS8abcdef/')).toBe(true);
    expect(isTikTokUrl('https://not-tiktok.com/t/ZPLR49GXj/')).toBe(false);
  });

  it('detects Twitch clips, VODs, and live channels while ignoring reserved routes', () => {
    const subClip = detectUrlMedia('https://clips.twitch.tv/AwkwardHelplessSalamanderSwiftRage');
    expect(subClip?.type).toBe('twitch');
    expect(subClip?.embedUrl).toBe('https://clips.twitch.tv/embed?clip=AwkwardHelplessSalamanderSwiftRage');

    const channelClip = detectUrlMedia('https://www.twitch.tv/shroud/clip/AwkwardHelplessSalamanderSwiftRage?filter=clips');
    expect(channelClip?.type).toBe('twitch');
    expect(channelClip?.embedUrl).toBe('https://clips.twitch.tv/embed?clip=AwkwardHelplessSalamanderSwiftRage');

    const vod = detectUrlMedia('https://www.twitch.tv/videos/1234567890');
    expect(vod?.type).toBe('twitch');
    expect(vod?.embedUrl).toBe('https://player.twitch.tv/?video=1234567890');

    const live = detectUrlMedia('https://www.twitch.tv/Shroud');
    expect(live?.type).toBe('twitch');
    expect(live?.embedUrl).toBe('https://player.twitch.tv/?channel=shroud');

    expect(detectUrlMedia('https://www.twitch.tv/directory')).toBeNull();
    expect(detectUrlMedia('https://www.twitch.tv/settings')).toBeNull();
  });

  it('detects Reddit post URLs and recognizes Reddit share/short links', () => {
    const subPost = detectUrlMedia('https://www.reddit.com/r/gaming/comments/1abc2de/cool_clip_here/');
    expect(subPost?.type).toBe('reddit');
    expect(subPost?.embedUrl).toBe('https://embed.reddit.com/r/gaming/comments/1abc2de/?embed=true&theme=dark&showmedia=true');

    const oldPost = detectUrlMedia('https://old.reddit.com/r/programming/comments/9xyz8w/title');
    expect(oldPost?.type).toBe('reddit');
    expect(oldPost?.embedUrl).toBe('https://embed.reddit.com/r/programming/comments/9xyz8w/?embed=true&theme=dark&showmedia=true');

    const userPost = extractRedditEmbedInfo('https://www.reddit.com/u/spez/comments/abc123/announcement/');
    expect(userPost?.embedUrl).toBe('https://embed.reddit.com/user/spez/comments/abc123/?embed=true&theme=dark&showmedia=true');
    expect(userPost?.subredditOrUser).toBe('u/spez');

    expect(extractRedditEmbedInfo('https://www.reddit.com/r/gaming/s/abc123XYZ')).toBeNull();
    expect(isRedditUrl('https://www.reddit.com/r/gaming/s/abc123XYZ')).toBe(true);
    expect(isRedditUrl('https://redd.it/1abc2de')).toBe(true);
    expect(isRedditUrl('https://not-reddit.com/r/gaming/comments/1abc2de/test')).toBe(false);
  });

  it('detects direct GIF and Klipy CDN animated media URLs', () => {
    const gif = detectUrlMedia('https://media.example.com/reaction/party.gif?v=1');
    expect(gif?.type).toBe('gif');
    expect(gif?.streamUrl).toBe('https://media.example.com/reaction/party.gif?v=1');

    const klipyWebp = detectUrlMedia('https://static.klipy.com/ii/abc123/smoking-that.webp');
    expect(klipyWebp?.type).toBe('gif');
    expect(klipyWebp?.streamUrl).toBe('https://static.klipy.com/ii/abc123/smoking-that.webp');
  });

  it('promotes HTML pages with .gif og:image to gif media', () => {
    const html = `
      <head>
        <meta property="og:title" content="Dancing Cat" />
        <meta property="og:image" content="https://cdn.example.com/cat.gif" />
        <meta property="og:image:width" content="480" />
        <meta property="og:image:height" content="360" />
      </head>
    `;
    const parsed = parseHtmlMetadata(html, 'https://example.com/gifs/dancing-cat');
    expect(parsed.media?.type).toBe('gif');
    expect(parsed.media?.streamUrl).toBe('https://cdn.example.com/cat.gif');
    expect(parsed.media?.width).toBe(480);
    expect(parsed.media?.height).toBe(360);
  });

  it('extracts Klipy slugs and normalizes v1 and v2 API items', () => {
    expect(extractKlipySlug('https://klipy.com/gifs/smoking-that')).toBe('smoking-that');
    expect(extractKlipySlug('https://www.klipy.com/gifs/smoking-that/?ref=share')).toBe('smoking-that');
    expect(extractKlipySlug('https://example.com/gifs/smoking-that')).toBeNull();

    const v1 = normalizeKlipyItem({
      id: 42,
      slug: 'smoking-that',
      title: 'Smoking That',
      file: {
        hd: {
          gif: { url: 'https://static.klipy.com/hd.gif', width: 498, height: 280 },
          mp4: { url: 'https://static.klipy.com/hd.mp4', width: 498, height: 280 },
          jpg: { url: 'https://static.klipy.com/hd.jpg', width: 498, height: 280 },
        },
        sm: { webp: { url: 'https://static.klipy.com/sm.webp', width: 220, height: 124 } },
      },
    });
    expect(v1).toMatchObject({
      id: '42',
      slug: 'smoking-that',
      title: 'Smoking That',
      pageUrl: 'https://klipy.com/gifs/smoking-that',
      gifUrl: 'https://static.klipy.com/hd.gif',
      previewUrl: 'https://static.klipy.com/sm.webp',
      mp4Url: 'https://static.klipy.com/hd.mp4',
      posterUrl: 'https://static.klipy.com/hd.jpg',
      width: 498,
      height: 280,
    });

    const v2 = normalizeKlipyItem({
      id: 'abc',
      slug: 'cat-vibe',
      content_description: 'Cat Vibing',
      media_formats: {
        gif: { url: 'https://static.klipy.com/v2.gif', width: 400, height: 400 },
        tinygif: { url: 'https://static.klipy.com/v2-tiny.gif', width: 180, height: 180 },
        gifpreview: { url: 'https://static.klipy.com/v2-still.png', width: 400, height: 400 },
        mp4: { url: 'https://static.klipy.com/v2.mp4', width: 400, height: 400 },
      },
    });
    expect(v2).toMatchObject({
      id: 'abc',
      slug: 'cat-vibe',
      title: 'Cat Vibing',
      gifUrl: 'https://static.klipy.com/v2.gif',
      previewUrl: 'https://static.klipy.com/v2-tiny.gif',
      mp4Url: 'https://static.klipy.com/v2.mp4',
      posterUrl: 'https://static.klipy.com/v2-still.png',
    });
  });

  it('detects direct video and audio streaming extensions', () => {
    const video = detectUrlMedia('https://cdn.example.com/clips/trailer.mp4');
    expect(video?.type).toBe('video');
    expect(video?.streamUrl).toBe('https://cdn.example.com/clips/trailer.mp4');

    const audio = detectUrlMedia('https://cdn.example.com/podcasts/episode1.mp3');
    expect(audio?.type).toBe('audio');
    expect(audio?.streamUrl).toBe('https://cdn.example.com/podcasts/episode1.mp3');
  });

  it('parses HTML OpenGraph metadata correctly', () => {
    const html = `
      <!DOCTYPE html>
      <html>
        <head>
          <title>Fallback Title</title>
          <meta property="og:title" content="Awesome Show &amp; Tell" />
          <meta property="og:description" content="A demonstration of rich media embeds" />
          <meta property="og:site_name" content="Guildly World" />
          <meta property="og:image" content="/assets/hero.png" />
          <link rel="icon" href="/favicon.png" />
        </head>
        <body>Hello</body>
      </html>
    `;

    const parsed = parseHtmlMetadata(html, 'https://example.com/show');
    expect(parsed.title).toBe('Awesome Show & Tell');
    expect(parsed.description).toBe('A demonstration of rich media embeds');
    expect(parsed.siteName).toBe('Guildly World');
    expect(parsed.image?.url).toBe('https://example.com/assets/hero.png');
    expect(parsed.favicon).toBe('https://example.com/favicon.png');
    expect(parsed.domain).toBe('example.com');
  });

  it('decodes hex, decimal, and named HTML entities in link preview metadata', () => {
    const html = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta property="og:title" content="What&#x27;s Going On" />
          <meta content="Listen &amp; make your own &mdash; it&#39;s fun&#x21; &ldquo;Live&rdquo; &#x1F3B5;" property="og:description" />
          <meta property="og:site_name" content="Suno&apos;s Studio &amp; Co." />
          <meta property="og:image" content="https://cdn.suno.com/cover.jpg?w=800&amp;q=90" />
        </head>
      </html>
    `;

    const parsed = parseHtmlMetadata(html, 'https://suno.com/s/xVUhWu8qn6APbcMA');
    expect(parsed.title).toBe("What's Going On");
    expect(parsed.description).toBe('Listen & make your own — it\'s fun! “Live” 🎵');
    expect(parsed.siteName).toBe("Suno's Studio & Co.");
    expect(parsed.image?.url).toBe('https://cdn.suno.com/cover.jpg?w=800&q=90');
  });

  it('handles literal apostrophes inside double-quoted meta content and avoids double-decoding', () => {
    const html = `
      <head>
        <meta property="og:title" content="What's Going On (&amp;#x27; literal)" />
      </head>
    `;

    const parsed = parseHtmlMetadata(html, 'https://example.com/song');
    expect(parsed.title).toBe("What's Going On (&#x27; literal)");
    expect(decodeHtmlEntities('&#x27;&#X27;&#39;&apos;&amp;quot;&#0;&#xD800;')).toBe("''''&quot;&#0;&#xD800;");
  });
});

describe('LRU Cache', () => {
  it('stores and retrieves values with LRU eviction and TTL', () => {
    const cache = new LruCache<string, number>(3, 5000);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);

    expect(cache.get('a')).toBe(1);
    expect(cache.get('b')).toBe(2);

    // Adding a 4th item evicts 'c' because 'a' and 'b' were accessed recently
    cache.set('d', 4);
    expect(cache.has('c')).toBe(false);
    expect(cache.get('a')).toBe(1);
    expect(cache.get('d')).toBe(4);
  });

  it('expires entries after TTL', async () => {
    const cache = new LruCache<string, string>(10, 50); // 50ms TTL
    cache.set('key', 'val');
    expect(cache.get('key')).toBe('val');

    await new Promise((r) => setTimeout(r, 60));
    expect(cache.get('key')).toBeUndefined();
  });
});

describe('Link Preview Widget Action Handler', () => {
  it('allows author to dismiss link preview', async () => {
    const { linkPreviewWidgetHandler } = await import('../src/extensions/widgets/link-preview.widget');
    const { Permissions } = await import('@guildly/shared');

    const widget = {
      id: 'w-1',
      type: 'link-preview' as const,
      url: 'https://example.com',
      domain: 'example.com',
      title: 'Example',
      authorId: 'user-1',
    };

    const res = await linkPreviewWidgetHandler.handleAction({
      app: {} as never,
      userId: 'user-1',
      userPermissions: Permissions.SEND_MESSAGES,
      widget,
      action: 'dismiss',
      payload: {},
    });

    expect(res).toBeNull();
  });

  it('allows moderator with MANAGE_MESSAGES to dismiss', async () => {
    const { linkPreviewWidgetHandler } = await import('../src/extensions/widgets/link-preview.widget');
    const { Permissions } = await import('@guildly/shared');

    const widget = {
      id: 'w-2',
      type: 'link-preview' as const,
      url: 'https://example.com',
      domain: 'example.com',
      title: 'Example',
      authorId: 'user-1',
    };

    const res = await linkPreviewWidgetHandler.handleAction({
      app: {} as never,
      userId: 'mod-1',
      userPermissions: Permissions.MANAGE_MESSAGES,
      widget,
      action: 'dismiss',
      payload: {},
    });

    expect(res).toBeNull();
  });

  it('blocks unauthorized users from dismissing', async () => {
    const { linkPreviewWidgetHandler } = await import('../src/extensions/widgets/link-preview.widget');
    const { Permissions } = await import('@guildly/shared');

    const widget = {
      id: 'w-3',
      type: 'link-preview' as const,
      url: 'https://example.com',
      domain: 'example.com',
      title: 'Example',
      authorId: 'user-1',
    };

    expect(() =>
      linkPreviewWidgetHandler.handleAction({
        app: {} as never,
        userId: 'other-user',
        userPermissions: Permissions.SEND_MESSAGES,
        widget,
        action: 'dismiss',
        payload: {},
      }),
    ).toThrow();
  });

  describe('AI Tools - Safe Web Page Fetcher', () => {
    it('isSafePublicUrl rejects internal and private hostnames', async () => {
      const { isSafePublicUrl } = await import('../src/extensions/ai-tools/fetch-web-page.tool');
      expect(isSafePublicUrl('http://localhost:3000/')).toBeNull();
      expect(isSafePublicUrl('http://127.0.0.1:8080/')).toBeNull();
      expect(isSafePublicUrl('http://10.0.0.1/')).toBeNull();
      expect(isSafePublicUrl('http://192.168.1.1/admin')).toBeNull();
      expect(isSafePublicUrl('http://169.254.169.254/latest/meta-data/')).toBeNull();
      expect(isSafePublicUrl('http://my-service.local/')).toBeNull();
      expect(isSafePublicUrl('http://backend.internal/')).toBeNull();
      expect(isSafePublicUrl('http://0.0.0.0/')).toBeNull();

      expect(isSafePublicUrl('https://example.com/blog')?.hostname).toBe('example.com');
    });

    it('fetchSafeWebPreview returns null for SSRF targets', async () => {
      const { fetchSafeWebPreview } = await import('../src/extensions/ai-tools/fetch-web-page.tool');
      const loopbackResult = await fetchSafeWebPreview('http://127.0.0.1:8080/secret');
      expect(loopbackResult).toBeNull();

      const metadataResult = await fetchSafeWebPreview('http://169.254.169.254/latest/meta-data/');
      expect(metadataResult).toBeNull();
    });

    it('fetchWebPageTool.execute ignores SSRF attempts in prompt', async () => {
      const { fetchWebPageTool } = await import('../src/extensions/ai-tools/fetch-web-page.tool');
      const output = await fetchWebPageTool.execute({
        prompt: 'Check out http://169.254.169.254/latest/meta-data/credentials',
        app: {} as never,
        channel: {} as never,
        invokerUserId: 'user-1',
      });
      expect(output).toBeNull();
    });
  });
});
