import { decodeHtmlEntities, type VoiceMusicTrackDTO, type VoiceMusicPlaylistDTO } from '@guildly/shared';

export function parseDurationString(str: string): number | null {
  if (!str || typeof str !== 'string') return null;
  const parts = str.trim().split(':');
  if (parts.length === 2) {
    const min = parseInt(parts[0]!, 10);
    const sec = parseInt(parts[1]!, 10);
    if (!isNaN(min) && !isNaN(sec)) return min * 60 + sec;
  } else if (parts.length === 3) {
    const hr = parseInt(parts[0]!, 10);
    const min = parseInt(parts[1]!, 10);
    const sec = parseInt(parts[2]!, 10);
    if (!isNaN(hr) && !isNaN(min) && !isNaN(sec)) return hr * 3600 + min * 60 + sec;
  }
  return null;
}

/**
 * Resolves a YouTube or YouTube Music playlist into a structured list of VoiceMusicTrackDTOs.
 * Scrapes the complete playlist page (up to 100+ tracks with rich titles and artist names)
 * and falls back to the YouTube RSS XML feed if scraping fails.
 */
export async function resolveYouTubePlaylist(
  listId: string,
  limit = 100,
): Promise<VoiceMusicPlaylistDTO | null> {
  const cleanListId = listId.trim();
  if (!cleanListId) return null;

  // 1. Primary Strategy: Scrape YouTube Playlist Page (loads full playlist of 100+ songs)
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);
    const htmlUrl = `https://www.youtube.com/playlist?list=${encodeURIComponent(cleanListId)}`;
    const res = await fetch(htmlUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    clearTimeout(timeoutId);

    if (res.ok) {
      const html = await res.text();
      const rawTitleMatch = html.match(/<title>([^<]+)<\/title>/);
      let playlistTitle = 'YouTube Playlist';
      if (rawTitleMatch && rawTitleMatch[1]) {
        playlistTitle = decodeHtmlEntities(
          rawTitleMatch[1].replace(/ - YouTube( Music)?$/i, '').trim(),
        );
      }

      const extractedTracks: VoiceMusicTrackDTO[] = [];
      const seenVideoIds = new Set<string>();

      // Extract from ytInitialData
      const rawIdx = html.indexOf('var ytInitialData =');
      if (rawIdx !== -1) {
        const endIdx = html.indexOf(';</script>', rawIdx);
        if (endIdx !== -1) {
          const jsonStr = html.slice(rawIdx + 19, endIdx);
          try {
            const data = JSON.parse(jsonStr);

            // Check for header title
            const headerTitle =
              data.header?.pageHeaderRenderer?.pageTitle ||
              data.metadata?.playlistMetadataRenderer?.title ||
              data.header?.playlistHeaderRenderer?.title?.simpleText;
            if (headerTitle && typeof headerTitle === 'string') {
              playlistTitle = decodeHtmlEntities(headerTitle.trim());
            }

            function isRecord(value: unknown): value is Record<string, unknown> {
              return typeof value === 'object' && value !== null;
            }

            function scan(node: unknown) {
              if (!isRecord(node) || extractedTracks.length >= limit) return;

              if (Array.isArray(node)) {
                for (const item of node) scan(item);
                return;
              }

              // Modern YouTube format (lockupViewModel)
              const vm = node.lockupViewModel as
                | {
                    rendererContext?: {
                      commandContext?: {
                        onTap?: { innertubeCommand?: { watchEndpoint?: { videoId?: string } } };
                      };
                    };
                    metadata?: {
                      lockupMetadataViewModel?: {
                        title?: { content?: string };
                        metadata?: {
                          contentMetadataViewModel?: {
                            metadataRows?: Array<{
                              metadataParts?: Array<{ text?: { content?: string } }>;
                            }>;
                          };
                        };
                      };
                    };
                    contentImage?: {
                      collectionThumbnailViewModel?: {
                        primaryThumbnail?: { thumbnailViewModel?: { overlays?: unknown[] } };
                      };
                    };
                    overlays?: unknown[];
                  }
                | undefined;

              if (vm) {
                const videoId =
                  vm.rendererContext?.commandContext?.onTap?.innertubeCommand?.watchEndpoint?.videoId;
                const rawTitle = vm.metadata?.lockupMetadataViewModel?.title?.content;
                const rawArtist =
                  vm.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel
                    ?.metadataRows?.[0]?.metadataParts?.[0]?.text?.content;

                if (
                  typeof videoId === 'string' &&
                  /^[a-zA-Z0-9_-]{11}$/.test(videoId) &&
                  !seenVideoIds.has(videoId)
                ) {
                  seenVideoIds.add(videoId);
                  let title = rawTitle ? decodeHtmlEntities(rawTitle.trim()) : `Track ${extractedTracks.length + 1}`;
                  let artist = rawArtist ? decodeHtmlEntities(rawArtist.trim()) : 'YouTube Music';

                  if (title.includes(' - ') && (!rawArtist || artist === 'YouTube Music')) {
                    const parts = title.split(' - ');
                    artist = parts[0]?.trim() || artist;
                    title = parts.slice(1).join(' - ').trim();
                  }

                  let durationSec = 180;
                  // Look for time status overlay (e.g. "3:45" or "1:02:15")
                  const overlays =
                    vm.contentImage?.collectionThumbnailViewModel?.primaryThumbnail?.thumbnailViewModel?.overlays ||
                    vm.overlays ||
                    [];
                  if (Array.isArray(overlays)) {
                    for (const rawOv of overlays) {
                      const ov = rawOv as {
                        thumbnailOverlayTimeStatusRenderer?: {
                          text?: { simpleText?: string; runs?: Array<{ text?: string }> };
                        };
                      };
                      const text =
                        ov.thumbnailOverlayTimeStatusRenderer?.text?.simpleText ||
                        ov.thumbnailOverlayTimeStatusRenderer?.text?.runs?.[0]?.text;
                      if (text) {
                        const parsedDuration = parseDurationString(text);
                        if (parsedDuration && parsedDuration > 0) {
                          durationSec = parsedDuration;
                          break;
                        }
                      }
                    }
                  }

                  extractedTracks.push({
                    id: `yt-${videoId}`,
                    title,
                    artist,
                    album: playlistTitle,
                    filename: `${videoId}.yt`,
                    durationSec,
                    sizeBytes: 0,
                    mimeType: 'audio/youtube',
                    sourceType: 'youtube',
                    sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
                    thumbnailUrl: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
                  });
                }
              }

              // Classic YouTube format (playlistVideoRenderer)
              const renderer = node.playlistVideoRenderer as
                | {
                    videoId?: string;
                    title?: { runs?: Array<{ text?: string }>; simpleText?: string };
                    shortBylineText?: { runs?: Array<{ text?: string }> };
                    lengthSeconds?: string;
                  }
                | undefined;

              if (renderer) {
                const videoId = renderer.videoId;
                const rawTitle = renderer.title?.runs?.[0]?.text || renderer.title?.simpleText;
                const rawArtist = renderer.shortBylineText?.runs?.[0]?.text;
                const durationSec = parseInt(renderer.lengthSeconds || '180', 10);

                if (
                  typeof videoId === 'string' &&
                  /^[a-zA-Z0-9_-]{11}$/.test(videoId) &&
                  !seenVideoIds.has(videoId)
                ) {
                  seenVideoIds.add(videoId);
                  let title = rawTitle ? decodeHtmlEntities(rawTitle.trim()) : `Track ${extractedTracks.length + 1}`;
                  let artist = rawArtist ? decodeHtmlEntities(rawArtist.trim()) : 'YouTube Music';

                  if (title.includes(' - ') && (!rawArtist || artist === 'YouTube Music')) {
                    const parts = title.split(' - ');
                    artist = parts[0]?.trim() || artist;
                    title = parts.slice(1).join(' - ').trim();
                  }

                  extractedTracks.push({
                    id: `yt-${videoId}`,
                    title,
                    artist,
                    album: playlistTitle,
                    filename: `${videoId}.yt`,
                    durationSec: isNaN(durationSec) ? 180 : durationSec,
                    sizeBytes: 0,
                    mimeType: 'audio/youtube',
                    sourceType: 'youtube',
                    sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
                    thumbnailUrl: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
                  });
                }
              }

              for (const key of Object.keys(node)) scan(node[key]);
            }

            scan(data);
          } catch {}
        }
      }

      // Regex fallback if JSON scan produced no tracks
      if (extractedTracks.length === 0) {
        const matches = [...html.matchAll(/"videoId":"([a-zA-Z0-9_-]{11})"/g)];
        for (const m of matches) {
          const vid = m[1];
          if (vid && !seenVideoIds.has(vid) && extractedTracks.length < limit) {
            seenVideoIds.add(vid);
            extractedTracks.push({
              id: `yt-${vid}`,
              title: `Track ${extractedTracks.length + 1} (${vid})`,
              artist: 'YouTube Music',
              album: playlistTitle,
              filename: `${vid}.yt`,
              durationSec: 180,
              sizeBytes: 0,
              mimeType: 'audio/youtube',
              sourceType: 'youtube',
              sourceUrl: `https://www.youtube.com/watch?v=${vid}`,
              thumbnailUrl: `https://img.youtube.com/vi/${vid}/hqdefault.jpg`,
            });
          }
        }
      }

      if (extractedTracks.length > 0) {
        return {
          id: cleanListId,
          title: playlistTitle,
          tracks: extractedTracks,
          total: extractedTracks.length,
        };
      }
    }
  } catch {
    // Fall through to RSS XML fallback
  }

  // 2. Secondary Strategy: Official YouTube RSS XML feed (Google hard-caps this at 15 items)
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4500);
    const xmlUrl = `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(cleanListId)}`;
    const res = await fetch(xmlUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      },
    });
    clearTimeout(timeoutId);

    if (res.ok) {
      const xml = await res.text();
      const titleMatch = xml.match(/<feed[\s\S]*?<title>([^<]+)<\/title>/);
      const playlistTitle = decodeHtmlEntities(
        titleMatch && titleMatch[1] ? titleMatch[1].trim() : 'YouTube Playlist',
      );

      const entryMatches = [
        ...xml.matchAll(
          /<entry>[\s\S]*?<yt:videoId>([^<]+)<\/yt:videoId>[\s\S]*?<title>([^<]+)<\/title>[\s\S]*?<name>([^<]+)<\/name>[\s\S]*?<\/entry>/g,
        ),
      ];

      if (entryMatches.length > 0) {
        const tracks: VoiceMusicTrackDTO[] = entryMatches.slice(0, limit).map((m) => {
          const videoId = (m[1] ?? '').trim();
          const rawTitle = decodeHtmlEntities((m[2] ?? '').trim());
          const rawAuthor = decodeHtmlEntities((m[3] ?? '').trim());

          let title = rawTitle;
          let artist = rawAuthor;
          if (rawTitle.includes(' - ')) {
            const parts = rawTitle.split(' - ');
            artist = parts[0]?.trim() || rawAuthor;
            title = parts.slice(1).join(' - ').trim();
          }

          return {
            id: `yt-${videoId}`,
            title,
            artist: artist || 'YouTube Music',
            album: playlistTitle,
            filename: `${videoId}.yt`,
            durationSec: 180,
            sizeBytes: 0,
            mimeType: 'audio/youtube',
            sourceType: 'youtube',
            sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
            thumbnailUrl: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
          };
        });

        return {
          id: cleanListId,
          title: playlistTitle,
          tracks,
          total: tracks.length,
        };
      }
    }
  } catch {
    // Both failed
  }

  return null;
}
