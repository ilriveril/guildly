import {
  Permissions,
  buildYouTubeTrackDTO,
  canViewChannel,
  computeChannelPermissions,
  decodeHtmlEntities,
  hasPermission,
  isChannelManager,
  parseYouTubePlaylistId,
  parseYouTubeUrl,
  type VoiceMusicStateDTO,
  type VoiceMusicTrackDTO,
} from '@guildly/shared';
import type { AppContext } from '../context';
import type { MusicLibraryService } from './music-library';
import { resolveYouTubePlaylist } from './youtube-playlist';

export type VoiceMusicAction =
  | 'play'
  | 'pause'
  | 'resume'
  | 'stop'
  | 'skip'
  | 'previous'
  | 'seek'
  | 'queue_add'
  | 'queue_remove'
  | 'queue_clear'
  | 'queue_play'
  | 'queue_reorder'
  | 'track_end'
  | 'playlist_play'
  | 'playlist_add'
  | 'shuffle'
  | 'sync_duration';

export class MusicCommandError extends Error {
  constructor(
    public readonly code: string,
    public readonly httpStatus: number,
    message: string,
  ) {
    super(message);
    this.name = 'MusicCommandError';
  }
}

export interface MusicCommandInput {
  action: VoiceMusicAction;
  trackId?: string;
  index?: number;
  fromIndex?: number;
  toIndex?: number;
  positionSec?: number;
  durationSec?: number;
  track?: VoiceMusicTrackDTO;
  tracks?: VoiceMusicTrackDTO[];
  url?: string;
  playlistId?: string;
  customPlaylistId?: string;
  playlistTitle?: string;
  shuffle?: boolean;
}

export function toTrackSourceType(
  sourceType: string | null | undefined,
): NonNullable<VoiceMusicTrackDTO['sourceType']> {
  if (sourceType === 'youtube' || sourceType === 'stream') {
    return sourceType;
  }
  return 'local';
}

const YOUTUBE_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const PLACEHOLDER_YOUTUBE_TITLE_RE = /^YouTube Track \([a-zA-Z0-9_-]{11}\)$/;

function isPlaceholderYouTubeTrack(track: VoiceMusicTrackDTO): boolean {
  return track.sourceType === 'youtube' && PLACEHOLDER_YOUTUBE_TITLE_RE.test(track.title);
}

function cleanYouTubeAuthor(author?: string): string | undefined {
  const trimmed = author?.trim();
  if (!trimmed) return undefined;
  return trimmed.replace(/\s+-\s+Topic$/i, '').trim() || trimmed;
}

function parseYouTubeTitleAndArtist(
  rawTitle?: string,
  rawAuthor?: string,
): { title?: string; artist?: string } {
  const title = rawTitle?.trim();
  const artist = cleanYouTubeAuthor(rawAuthor);
  if (!title) {
    return artist ? { artist } : {};
  }
  if (title.includes(' - ')) {
    const parts = title.split(' - ');
    const parsedArtist = parts[0]?.trim();
    const parsedTitle = parts.slice(1).join(' - ').trim();
    if (parsedArtist && parsedTitle) {
      return { artist: parsedArtist, title: parsedTitle };
    }
  }
  return {
    title,
    artist: artist || 'YouTube Music',
  };
}

function extractBalancedJsonObject(source: string, openBraceIndex: number): string | null {
  if (source[openBraceIndex] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openBraceIndex; i < source.length; i++) {
    const ch = source[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return source.slice(openBraceIndex, i + 1);
      }
    }
  }
  return null;
}

/**
 * Extracts title, artist, and duration from a YouTube watch page HTML document.
 * Exported for testing watch-page fallback parsing when oEmbed is unavailable.
 */
export function extractYouTubeWatchPageMeta(watchHtml: string): {
  title?: string;
  artist?: string;
  durationSec?: number;
} {
  let rawTitle: string | undefined;
  let rawAuthor: string | undefined;
  let durationSec: number | undefined;

  // 1. Prefer structured player response videoDetails when present
  const detailsMarker = '"videoDetails":';
  const detailsIdx = watchHtml.indexOf(detailsMarker);
  if (detailsIdx !== -1) {
    const braceIdx = watchHtml.indexOf('{', detailsIdx + detailsMarker.length);
    const jsonStr = braceIdx !== -1 ? extractBalancedJsonObject(watchHtml, braceIdx) : null;
    if (jsonStr) {
      try {
        const details = JSON.parse(jsonStr) as {
          title?: unknown;
          author?: unknown;
          lengthSeconds?: unknown;
        };
        if (typeof details.title === 'string' && details.title.trim()) {
          rawTitle = details.title;
        }
        if (typeof details.author === 'string' && details.author.trim()) {
          rawAuthor = details.author;
        }
        if (typeof details.lengthSeconds === 'string' || typeof details.lengthSeconds === 'number') {
          const parsedDur = Number(details.lengthSeconds);
          if (Number.isFinite(parsedDur) && parsedDur > 0) {
            durationSec = Math.round(parsedDur);
          }
        }
      } catch {
        // Ignore malformed JSON and fall back to HTML meta tags
      }
    }
  }

  // 2. HTML meta/title fallbacks
  if (!rawTitle) {
    const metaTitle =
      watchHtml.match(/<meta\s+name="title"\s+content="([^"]+)"/i)?.[1] ??
      watchHtml.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i)?.[1] ??
      watchHtml.match(/<title>([^<]+)<\/title>/i)?.[1]?.replace(/\s*-\s*YouTube$/i, '');
    if (metaTitle) {
      const decoded = decodeHtmlEntities(metaTitle).trim();
      if (decoded && decoded.toLowerCase() !== 'youtube') {
        rawTitle = decoded;
      }
    }
  }

  if (!rawAuthor) {
    const metaAuthor = watchHtml.match(/<link\s+itemprop="name"\s+content="([^"]+)"/i)?.[1];
    if (metaAuthor) {
      rawAuthor = decodeHtmlEntities(metaAuthor).trim();
    }
  }

  if (!durationSec) {
    const durMatch = watchHtml.match(
      /itemprop="duration"\s+content="PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?"/i,
    );
    if (durMatch) {
      const h = parseInt(durMatch[1] || '0', 10);
      const m = parseInt(durMatch[2] || '0', 10);
      const s = parseInt(durMatch[3] || '0', 10);
      const total = h * 3600 + m * 60 + s;
      if (total > 0) {
        durationSec = total;
      }
    } else {
      const secMatch = watchHtml.match(/"lengthSeconds":"(\d+)"/);
      if (secMatch?.[1]) {
        const total = parseInt(secMatch[1], 10);
        if (total > 0) {
          durationSec = total;
        }
      }
    }
  }

  return {
    ...parseYouTubeTitleAndArtist(rawTitle, rawAuthor),
    ...(durationSec ? { durationSec } : {}),
  };
}

async function fetchYouTubeOEmbed(
  videoId: string,
): Promise<{ title?: string; artist?: string } | undefined> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 3000);
  try {
    const resp = await fetch(
      `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`,
      { signal: controller.signal },
    );
    if (!resp.ok) return undefined;
    const data = (await resp.json()) as { title?: string; author_name?: string };
    const parsed = parseYouTubeTitleAndArtist(data.title, data.author_name);
    return parsed.title ? parsed : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function fetchYouTubeWatchPageMeta(
  videoId: string,
): Promise<{ title?: string; artist?: string; durationSec?: number } | undefined> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 3000);
  try {
    const watchResp = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    if (!watchResp.ok) return undefined;
    const watchHtml = await watchResp.text();
    return extractYouTubeWatchPageMeta(watchHtml);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function fetchYouTubeTrackMeta(
  videoId: string,
): Promise<{ title?: string; artist?: string; durationSec?: number } | undefined> {
  const [oembedRes, watchRes] = await Promise.allSettled([
    fetchYouTubeOEmbed(videoId),
    fetchYouTubeWatchPageMeta(videoId),
  ]);

  const oembedMeta = oembedRes.status === 'fulfilled' ? oembedRes.value : undefined;
  const watchMeta = watchRes.status === 'fulfilled' ? watchRes.value : undefined;

  const title = oembedMeta?.title || watchMeta?.title;
  const artist = oembedMeta?.artist || watchMeta?.artist;
  const durationSec = watchMeta?.durationSec;

  if (!title && !artist && !durationSec) return undefined;
  return { title, artist, durationSec };
}

export async function resolveMusicTrack(
  input: { url?: string; trackId?: string; track?: VoiceMusicTrackDTO },
  musicLib: MusicLibraryService,
): Promise<VoiceMusicTrackDTO | null> {
  const parsedUrl = input.url ? parseYouTubeUrl(input.url) : null;
  const trackIdFromInput = input.trackId || input.track?.id;
  const ytIdFromTrackId = trackIdFromInput?.startsWith('yt-')
    ? trackIdFromInput.slice(3)
    : undefined;
  const videoId =
    parsedUrl?.videoId ??
    (ytIdFromTrackId && YOUTUBE_VIDEO_ID_RE.test(ytIdFromTrackId) ? ytIdFromTrackId : undefined);

  if (input.track) {
    if (!isPlaceholderYouTubeTrack(input.track)) {
      return musicLib.registerCustomTrack(input.track);
    }
    const existingForTrack = musicLib.getTrack(input.track.id);
    if (existingForTrack && !isPlaceholderYouTubeTrack(existingForTrack)) {
      return existingForTrack;
    }
    if (!videoId) {
      return musicLib.registerCustomTrack(input.track);
    }
    const meta = await fetchYouTubeTrackMeta(videoId);
    if (meta?.title) {
      return musicLib.registerCustomTrack(buildYouTubeTrackDTO(videoId, meta));
    }
    return musicLib.registerCustomTrack(input.track);
  }

  const lookupTrackId = input.trackId || (videoId ? `yt-${videoId}` : undefined);
  const existing = lookupTrackId ? musicLib.getTrack(lookupTrackId) : undefined;
  if (existing && !isPlaceholderYouTubeTrack(existing)) {
    return existing;
  }

  if (videoId) {
    const meta = await fetchYouTubeTrackMeta(videoId);
    const dto = buildYouTubeTrackDTO(videoId, meta);
    return musicLib.registerCustomTrack(dto);
  }

  if (existing) {
    return existing;
  }

  if (input.trackId?.startsWith('yt-')) {
    const vid = input.trackId.slice(3);
    return musicLib.registerCustomTrack(buildYouTubeTrackDTO(vid));
  }

  return null;
}

export async function resolveCustomPlaylistTracks(
  playlistId: string,
  prisma: AppContext['prisma'],
  userId: string,
): Promise<{ title: string; tracks: VoiceMusicTrackDTO[] } | null> {
  const pl = await prisma.playlist.findUnique({
    where: { id: playlistId },
    include: {
      tracks: {
        orderBy: { position: 'asc' },
      },
    },
  });
  if (!pl) return null;
  if (pl.userId !== userId && !pl.isGuildShared) {
    return null;
  }
  const dtos: VoiceMusicTrackDTO[] = pl.tracks.map((t) => ({
    id: t.trackId,
    title: t.title,
    artist: t.artist,
    album: t.album ?? undefined,
    filename: t.filename ?? `${t.trackId}.audio`,
    durationSec: t.durationSec,
    sizeBytes: Number(t.sizeBytes),
    mimeType: t.mimeType,
    sourceType: toTrackSourceType(t.sourceType),
    sourceUrl: t.sourceUrl ?? undefined,
    thumbnailUrl: t.thumbnailUrl ?? undefined,
  }));
  return { title: pl.name, tracks: dtos };
}

async function resolvePlaylistTracksForCommand(
  ctx: AppContext,
  userId: string,
  command: MusicCommandInput,
): Promise<{ tracks: VoiceMusicTrackDTO[]; title?: string }> {
  let tracks = command.tracks ? [...command.tracks] : undefined;
  let playlistTitle: string | undefined = command.playlistTitle;

  const customId =
    command.customPlaylistId ||
    (command.playlistId && !command.playlistId.startsWith('PL') && !command.playlistId.startsWith('RD')
      ? command.playlistId
      : undefined);

  if ((!tracks || tracks.length === 0) && customId) {
    const customRes = await resolveCustomPlaylistTracks(customId, ctx.prisma, userId);
    if (customRes) {
      tracks = [...customRes.tracks];
      playlistTitle = playlistTitle || customRes.title;
    }
  }

  if (!tracks || tracks.length === 0) {
    const targetListId =
      command.playlistId || (command.url ? parseYouTubePlaylistId(command.url) : null);
    if (targetListId) {
      const pl = await resolveYouTubePlaylist(targetListId);
      if (pl) {
        tracks = [...pl.tracks];
        playlistTitle = playlistTitle || pl.title;
      }
    }
  }

  return { tracks: tracks ?? [], title: playlistTitle };
}

async function resolveActorDisplayName(
  ctx: AppContext,
  userId: string,
  displayName?: string,
): Promise<{ id: string; name: string }> {
  if (displayName) return { id: userId, name: displayName };
  const user = await ctx.prisma.user.findUnique({
    where: { id: userId },
    select: { displayName: true },
  });
  return { id: userId, name: user?.displayName ?? 'Member' };
}

/**
 * Validates permissions and executes a voice channel music command across both
 * WebSocket gateway events and HTTP fallback routes, broadcasting `VOICE_MUSIC_UPDATE`.
 */
export async function executeMusicCommand(
  ctx: AppContext,
  params: {
    userId: string;
    roleIds: string[];
    defaultRoleId?: string;
    permissions: bigint;
    userDisplayName?: string;
    channelId: string;
    command: MusicCommandInput;
    requireVoiceMembership?: boolean;
  },
): Promise<VoiceMusicStateDTO> {
  const { userId, roleIds, defaultRoleId, permissions, channelId, command, requireVoiceMembership } = params;

  const channel = await ctx.guild.getChannelDTO(channelId);
  const viewer = { userId, roleIds, defaultRoleId };
  if (!channel || !canViewChannel(permissions, channel, viewer)) {
    throw new MusicCommandError('UNKNOWN_CHANNEL', 404, 'Voice channel not found');
  }
  if (channel.type !== 'VOICE_STAGE') {
    throw new MusicCommandError(
      'INVALID_CHANNEL',
      400,
      'Music player is only supported in Voice & Stage channels',
    );
  }

  const isStageHost = isChannelManager(channel, userId, permissions);
  if (requireVoiceMembership) {
    const currentVoiceState = ctx.voice.getUserState(userId);
    if (!currentVoiceState || currentVoiceState.channelId !== channelId) {
      throw new MusicCommandError(
        'NOT_IN_CHANNEL',
        403,
        'You must be connected to this voice channel to control music',
      );
    }
  }

  const channelPerms = computeChannelPermissions(permissions, channel, viewer);
  const isManager = hasPermission(channelPerms, Permissions.MANAGE_VOICE_MUSIC) || isStageHost;
  if (!isManager) {
    throw new MusicCommandError('MISSING_PERMISSION', 403, 'Missing MANAGE_VOICE_MUSIC permission');
  }

  const publishState = async (state: VoiceMusicStateDTO): Promise<VoiceMusicStateDTO> => {
    await ctx.bus.publish({
      op: 'VOICE_MUSIC_UPDATE',
      d: { channelId, state },
      audience: ctx.guild.channelAudience(channel),
    });
    return state;
  };

  if (
    command.action === 'playlist_add' ||
    (command.action === 'queue_add' &&
      (Boolean(command.tracks && command.tracks.length > 0) ||
        Boolean(command.url && parseYouTubePlaylistId(command.url) && !command.trackId)))
  ) {
    const { tracks } = await resolvePlaylistTracksForCommand(ctx, userId, command);
    if (tracks.length === 0) {
      throw new MusicCommandError(
        'INVALID_PAYLOAD',
        400,
        'No valid tracks found to add playlist to queue',
      );
    }
    for (const t of tracks) {
      ctx.musicLib.registerCustomTrack(t);
    }
    return publishState(ctx.music.addTracksToQueue(channelId, tracks));
  }

  if (command.action === 'queue_add') {
    const track = await resolveMusicTrack(
      { url: command.url, trackId: command.trackId, track: command.track },
      ctx.musicLib,
    );
    if (!track) {
      throw new MusicCommandError(
        'UNKNOWN_TRACK',
        400,
        'Track not found in music library',
      );
    }
    return publishState(ctx.music.addToQueue(channelId, track));
  }

  if (command.action === 'track_end') {
    return publishState(ctx.music.handleTrackEnd(channelId, command.trackId));
  }

  if (command.action === 'sync_duration') {
    if (!command.trackId || !command.durationSec) {
      throw new MusicCommandError('INVALID_PAYLOAD', 400, 'trackId and durationSec required');
    }
    const durationSec = Math.round(command.durationSec);
    ctx.musicLib.updateTrackDuration(command.trackId, durationSec);
    const state = ctx.music.syncDuration(channelId, command.trackId, durationSec);
    void ctx.prisma.playlistTrack
      .updateMany({
        where: { trackId: command.trackId },
        data: { durationSec },
      })
      .catch(() => undefined);
    return publishState(state);
  }

  let state: VoiceMusicStateDTO;
  switch (command.action) {
    case 'playlist_play': {
      const { tracks, title } = await resolvePlaylistTracksForCommand(ctx, userId, command);
      if (tracks.length === 0) {
        throw new MusicCommandError(
          'INVALID_PAYLOAD',
          400,
          'No valid tracks found to play playlist',
        );
      }
      if (command.shuffle && tracks.length > 1) {
        for (let i = tracks.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          const temp = tracks[i]!;
          tracks[i] = tracks[j]!;
          tracks[j] = temp;
        }
      }
      for (const t of tracks) {
        ctx.musicLib.registerCustomTrack(t);
      }
      const actor = await resolveActorDisplayName(ctx, userId, params.userDisplayName);
      state = ctx.music.playPlaylist(channelId, tracks, actor, command.trackId, title);
      break;
    }
    case 'shuffle':
      state = ctx.music.shuffleQueue(channelId);
      break;
    case 'play': {
      const isPl = command.playlistId || (command.url ? parseYouTubePlaylistId(command.url) : null);
      if (isPl && !command.trackId && !command.track) {
        const pl = await resolveYouTubePlaylist(isPl);
        if (pl && pl.tracks.length > 0) {
          for (const t of pl.tracks) ctx.musicLib.registerCustomTrack(t);
          const actor = await resolveActorDisplayName(ctx, userId, params.userDisplayName);
          state = ctx.music.playPlaylist(channelId, pl.tracks, actor);
          break;
        }
      }
      const track = await resolveMusicTrack(
        { url: command.url, trackId: command.trackId, track: command.track },
        ctx.musicLib,
      );
      if (!track) {
        throw new MusicCommandError('UNKNOWN_TRACK', 400, 'Track not found in music library');
      }
      const actor = await resolveActorDisplayName(ctx, userId, params.userDisplayName);
      state = ctx.music.play(channelId, track, actor);
      break;
    }
    case 'pause':
      state = ctx.music.pause(channelId);
      break;
    case 'resume':
      state = ctx.music.resume(channelId);
      break;
    case 'stop':
      state = ctx.music.stop(channelId);
      break;
    case 'skip':
      state = ctx.music.skip(channelId);
      break;
    case 'previous':
      state = ctx.music.previous(channelId);
      break;
    case 'seek': {
      const safePos =
        typeof command.positionSec === 'number' && !isNaN(command.positionSec)
          ? Math.max(0, command.positionSec)
          : 0;
      state = ctx.music.seek(channelId, safePos, command.trackId);
      break;
    }
    case 'queue_remove':
      if (!command.trackId) {
        throw new MusicCommandError('INVALID_PAYLOAD', 400, 'trackId required');
      }
      state = ctx.music.removeFromQueue(channelId, command.trackId);
      break;
    case 'queue_play': {
      if (!command.trackId && typeof command.index !== 'number') {
        throw new MusicCommandError('INVALID_PAYLOAD', 400, 'trackId or index required');
      }
      const actor = await resolveActorDisplayName(ctx, userId, params.userDisplayName);
      state = ctx.music.playFromQueue(channelId, command.trackId, command.index, actor);
      break;
    }
    case 'queue_reorder':
      if (typeof command.fromIndex !== 'number' || typeof command.toIndex !== 'number') {
        throw new MusicCommandError('INVALID_PAYLOAD', 400, 'fromIndex and toIndex required');
      }
      state = ctx.music.reorderQueue(channelId, command.fromIndex, command.toIndex);
      break;
    case 'queue_clear':
      state = ctx.music.clearQueue(channelId);
      break;
    default:
      throw new MusicCommandError('INVALID_ACTION', 400, 'Unsupported music action');
  }

  return publishState(state);
}
