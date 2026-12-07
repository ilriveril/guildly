import type { VoiceMusicTrackDTO } from './models';

export interface ParsedYouTubeResult {
  videoId?: string;
  listId?: string;
  isPlaylist: boolean;
}

/**
 * Extracts YouTube video ID and/or playlist ID from a URL or ID string.
 * Supports:
 * - https://music.youtube.com/playlist?list=PL...
 * - https://www.youtube.com/playlist?list=PL...
 * - https://music.youtube.com/watch?v=...&list=PL...
 * - https://www.youtube.com/watch?v=...
 * - https://youtu.be/...
 * - Direct playlist ID (e.g. PL..., RD..., OLAK5uy_...) or 11-char video ID.
 */
export function parseYouTubeUrl(input: string): ParsedYouTubeResult | null {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();

  // Direct playlist ID string check
  if (
    !trimmed.includes('/') &&
    !trimmed.includes(' ') &&
    (trimmed.startsWith('PL') ||
      trimmed.startsWith('RD') ||
      trimmed.startsWith('OLAK5uy_') ||
      trimmed.startsWith('UU') ||
      trimmed.startsWith('LL')) &&
    trimmed.length >= 13
  ) {
    return {
      listId: trimmed,
      isPlaylist: true,
    };
  }

  // Direct 11-char video ID (alphanumeric, -, _) without url separators
  if (
    !trimmed.includes('.') &&
    !trimmed.includes('/') &&
    !trimmed.includes(' ') &&
    /^[a-zA-Z0-9_-]{11}$/.test(trimmed)
  ) {
    return {
      videoId: trimmed,
      isPlaylist: false,
    };
  }

  try {
    const rawUrl =
      trimmed.startsWith('http://') || trimmed.startsWith('https://')
        ? trimmed
        : `https://${trimmed}`;
    const url = new URL(rawUrl);
    const host = url.hostname.toLowerCase();
    const listParam = url.searchParams.get('list') ?? undefined;

    // youtu.be/VIDEO_ID?list=...
    if (host === 'youtu.be' || host.endsWith('.youtu.be')) {
      const parts = url.pathname.split('/').filter(Boolean);
      const videoId = parts[0];
      if (videoId && /^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
        return {
          videoId,
          listId: listParam,
          isPlaylist: Boolean(listParam),
        };
      }
    }

    // youtube.com, music.youtube.com, m.youtube.com
    if (host.includes('youtube.com')) {
      // /playlist?list=PLAYLIST_ID
      if (url.pathname.includes('/playlist') && listParam) {
        return {
          listId: listParam,
          isPlaylist: true,
        };
      }

      // /watch?v=VIDEO_ID
      const v = url.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) {
        return {
          videoId: v,
          listId: listParam,
          isPlaylist: Boolean(listParam),
        };
      }

      // /embed/VIDEO_ID, /v/VIDEO_ID, /shorts/VIDEO_ID, /live/VIDEO_ID
      const pathParts = url.pathname.split('/').filter(Boolean);
      const prefixIdx = pathParts.findIndex((p) =>
        ['embed', 'v', 'shorts', 'live'].includes(p.toLowerCase()),
      );
      if (prefixIdx !== -1 && pathParts[prefixIdx + 1]) {
        const candidate = pathParts[prefixIdx + 1];
        if (candidate && /^[a-zA-Z0-9_-]{11}$/.test(candidate)) {
          return {
            videoId: candidate,
            listId: listParam,
            isPlaylist: Boolean(listParam),
          };
        }
      }

      // Fallback: URL has ?list= parameter on youtube.com domain
      if (listParam) {
        return {
          listId: listParam,
          isPlaylist: true,
        };
      }
    }
  } catch {
    // Regex fallback
    const listMatch = trimmed.match(/[?&]list=([a-zA-Z0-9_-]+)/);
    const videoMatch = trimmed.match(
      /(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|shorts\/|live\/|watch\?v=|watch\?.+&v=)|music\.youtube\.com\/(?:watch\?v=|watch\?.+&v=))([\w-]{11})/,
    );
    if (videoMatch || listMatch) {
      return {
        videoId: videoMatch ? videoMatch[1] : undefined,
        listId: listMatch ? listMatch[1] : undefined,
        isPlaylist: Boolean(listMatch),
      };
    }
  }

  return null;
}

/** Directly extract playlist ID if present in input */
export function parseYouTubePlaylistId(input: string): string | null {
  const res = parseYouTubeUrl(input);
  return res?.listId ?? null;
}

/** Check if input is a playlist URL or ID */
export function isYouTubePlaylistUrl(input: string): boolean {
  return Boolean(parseYouTubePlaylistId(input));
}

/** Check if a string is a recognizable YouTube or YouTube Music link */
export function isYouTubeUrl(input: string): boolean {
  return parseYouTubeUrl(input) !== null;
}

/** Construct a VoiceMusicTrackDTO for a YouTube video */
export function buildYouTubeTrackDTO(
  videoId: string,
  meta?: { title?: string; artist?: string; durationSec?: number; thumbnailUrl?: string; album?: string },
): VoiceMusicTrackDTO {
  return {
    id: `yt-${videoId}`,
    title: meta?.title?.trim() || `YouTube Track (${videoId})`,
    artist: meta?.artist?.trim() || 'YouTube Music',
    album: meta?.album || 'YouTube Music',
    filename: `${videoId}.yt`,
    durationSec: meta?.durationSec ?? 180,
    sizeBytes: 0,
    mimeType: 'audio/youtube',
    sourceType: 'youtube',
    sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
    thumbnailUrl: meta?.thumbnailUrl || `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
  };
}

export type LocalMusicSortBy = 'title' | 'artist' | 'album' | 'genre' | 'folder' | 'duration';
export type LocalMusicSortOrder = 'asc' | 'desc';
export type LocalMusicSearchField = 'all' | 'title' | 'artist' | 'album' | 'genre' | 'folder';

export const LOCAL_MUSIC_ROOT_FOLDER_FILTER = '__root__';
export const LOCAL_MUSIC_NONE_FILTER = '__none__';

export interface LocalMusicFilterOptions {
  query?: string;
  searchField?: LocalMusicSearchField;
  genre?: string;
  album?: string;
  folder?: string;
  sortBy?: LocalMusicSortBy;
  sortOrder?: LocalMusicSortOrder;
}

export interface LocalMusicFacetsDTO {
  genres: string[];
  albums: string[];
  folders: string[];
  hasRootFolderTracks: boolean;
  hasNoAlbumTracks: boolean;
  hasNoGenreTracks: boolean;
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
}

function compareOptionalText(
  aVal: string | undefined,
  bVal: string | undefined,
  dir: number,
  aFallbackTitle: string,
  bFallbackTitle: string,
): number {
  const aTrimmed = aVal?.trim() || '';
  const bTrimmed = bVal?.trim() || '';
  if (!aTrimmed && !bTrimmed) {
    return compareText(aFallbackTitle, bFallbackTitle);
  }
  if (!aTrimmed) return 1;
  if (!bTrimmed) return -1;
  const primary = compareText(aTrimmed, bTrimmed) * dir;
  return primary !== 0 ? primary : compareText(aFallbackTitle, bFallbackTitle);
}

/** Extract sorted unique genres, albums, and folders from local tracks. */
export function extractLocalMusicFacets(tracks: VoiceMusicTrackDTO[]): LocalMusicFacetsDTO {
  const genreMap = new Map<string, string>();
  const albumMap = new Map<string, string>();
  const folderMap = new Map<string, string>();
  let hasRootFolderTracks = false;
  let hasNoAlbumTracks = false;
  let hasNoGenreTracks = false;

  for (const track of tracks) {
    const genre = track.genre?.trim();
    if (genre) {
      const key = genre.toLowerCase();
      if (!genreMap.has(key)) genreMap.set(key, genre);
    } else {
      hasNoGenreTracks = true;
    }

    const album = track.album?.trim();
    if (album) {
      const key = album.toLowerCase();
      if (!albumMap.has(key)) albumMap.set(key, album);
    } else {
      hasNoAlbumTracks = true;
    }

    const folder = track.folder?.trim();
    if (folder) {
      const key = folder.toLowerCase();
      if (!folderMap.has(key)) folderMap.set(key, folder);
    } else {
      hasRootFolderTracks = true;
    }
  }

  return {
    genres: Array.from(genreMap.values()).sort(compareText),
    albums: Array.from(albumMap.values()).sort(compareText),
    folders: Array.from(folderMap.values()).sort(compareText),
    hasRootFolderTracks,
    hasNoAlbumTracks,
    hasNoGenreTracks,
  };
}

/** Filter and sort local tracks by search field, genre, album, folder, and sort criteria. */
export function filterAndSortLocalTracks(
  tracks: VoiceMusicTrackDTO[],
  options: LocalMusicFilterOptions = {},
): VoiceMusicTrackDTO[] {
  const query = options.query?.trim().toLowerCase() ?? '';
  const searchField = options.searchField ?? 'all';
  const genreFilter = options.genre?.trim() ?? '';
  const albumFilter = options.album?.trim() ?? '';
  const folderFilter = options.folder?.trim() ?? '';
  const sortBy = options.sortBy ?? 'title';
  const sortOrder = options.sortOrder ?? 'asc';
  const dir = sortOrder === 'desc' ? -1 : 1;

  const filtered = tracks.filter((t) => {
    if (genreFilter) {
      const trackGenre = t.genre?.trim() ?? '';
      if (genreFilter === LOCAL_MUSIC_NONE_FILTER) {
        if (trackGenre) return false;
      } else if (trackGenre.toLowerCase() !== genreFilter.toLowerCase()) {
        return false;
      }
    }

    if (albumFilter) {
      const trackAlbum = t.album?.trim() ?? '';
      if (albumFilter === LOCAL_MUSIC_NONE_FILTER) {
        if (trackAlbum) return false;
      } else if (trackAlbum.toLowerCase() !== albumFilter.toLowerCase()) {
        return false;
      }
    }

    if (folderFilter) {
      const trackFolder = t.folder?.trim() ?? '';
      if (folderFilter === LOCAL_MUSIC_ROOT_FOLDER_FILTER) {
        if (trackFolder) return false;
      } else if (trackFolder.toLowerCase() !== folderFilter.toLowerCase()) {
        return false;
      }
    }

    if (query) {
      switch (searchField) {
        case 'title':
          return t.title.toLowerCase().includes(query);
        case 'artist':
          return t.artist.toLowerCase().includes(query);
        case 'album':
          return Boolean(t.album && t.album.toLowerCase().includes(query));
        case 'genre':
          return Boolean(t.genre && t.genre.toLowerCase().includes(query));
        case 'folder':
          return Boolean(t.folder && t.folder.toLowerCase().includes(query));
        case 'all':
        default:
          return (
            t.title.toLowerCase().includes(query) ||
            t.artist.toLowerCase().includes(query) ||
            Boolean(t.album && t.album.toLowerCase().includes(query)) ||
            Boolean(t.genre && t.genre.toLowerCase().includes(query)) ||
            Boolean(t.folder && t.folder.toLowerCase().includes(query)) ||
            t.filename.toLowerCase().includes(query)
          );
      }
    }

    return true;
  });

  return [...filtered].sort((a, b) => {
    switch (sortBy) {
      case 'artist': {
        const byArtist = compareText(a.artist, b.artist) * dir;
        if (byArtist !== 0) return byArtist;
        const byAlbum = compareOptionalText(a.album, b.album, 1, a.title, b.title);
        return byAlbum;
      }
      case 'album':
        return compareOptionalText(a.album, b.album, dir, a.title, b.title);
      case 'genre':
        return compareOptionalText(a.genre, b.genre, dir, a.title, b.title);
      case 'folder':
        return compareOptionalText(a.folder, b.folder, dir, a.title, b.title);
      case 'duration': {
        const diff = (a.durationSec - b.durationSec) * dir;
        return diff !== 0 ? diff : compareText(a.title, b.title);
      }
      case 'title':
      default: {
        const byTitle = compareText(a.title, b.title) * dir;
        return byTitle !== 0 ? byTitle : compareText(a.artist, b.artist);
      }
    }
  });
}
