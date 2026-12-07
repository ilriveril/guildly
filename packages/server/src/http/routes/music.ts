import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  Permissions,
  canViewChannel,
  computeChannelPermissions,
  hasPermission,
  isChannelManager,
  type VoiceMusicTrackDTO,
  type VoiceMusicPlaylistDTO,
  type CustomPlaylistDTO,
  type LocalMusicSearchField,
  type LocalMusicSortBy,
  type LocalMusicSortOrder,
  parseYouTubeUrl,
  parseYouTubePlaylistId,
} from '@guildly/shared';
import type { AppContext } from '../../context';
import {
  MusicCommandError,
  executeMusicCommand,
  resolveCustomPlaylistTracks,
  resolveMusicTrack,
  toTrackSourceType,
} from '../../services/voice-music-commands';

export { resolveCustomPlaylistTracks, resolveMusicTrack };
import { resolveYouTubePlaylist } from '../../services/youtube-playlist';
import { HttpError, makeAuthGuards, parse } from '../auth';

const trackPayloadSchema = z.object({
  id: z.string(),
  title: z.string(),
  artist: z.string(),
  album: z.string().optional(),
  genre: z.string().optional(),
  folder: z.string().optional(),
  filename: z.string(),
  durationSec: z.number(),
  sizeBytes: z.number(),
  mimeType: z.string(),
  sourceType: z.enum(['local', 'youtube', 'stream']).optional(),
  sourceUrl: z.string().optional(),
  thumbnailUrl: z.string().optional(),
});

const commandBodySchema = z.object({
  action: z.enum([
    'play',
    'pause',
    'resume',
    'stop',
    'skip',
    'previous',
    'seek',
    'queue_add',
    'queue_remove',
    'queue_clear',
    'queue_play',
    'queue_reorder',
    'track_end',
    'playlist_play',
    'playlist_add',
    'shuffle',
    'sync_duration',
  ]),
  trackId: z.string().optional(),
  index: z.number().int().min(0).optional(),
  fromIndex: z.number().int().min(0).optional(),
  toIndex: z.number().int().min(0).optional(),
  positionSec: z.number().min(0).optional(),
  durationSec: z.number().min(1).optional(),
  track: trackPayloadSchema.optional(),
  tracks: z.array(trackPayloadSchema).optional(),
  url: z.string().optional(),
  playlistId: z.string().optional(),
  customPlaylistId: z.string().optional(),
  playlistTitle: z.string().optional(),
  shuffle: z.boolean().optional(),
});

const libraryQuerySchema = z.object({
  q: z.string().optional(),
  searchField: z.enum(['all', 'title', 'artist', 'album', 'genre', 'folder']).optional(),
  genre: z.string().optional(),
  album: z.string().optional(),
  folder: z.string().optional(),
  sortBy: z.enum(['title', 'artist', 'album', 'genre', 'folder', 'duration']).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional(),
  sort: z.enum(['title', 'artist', 'album', 'genre', 'folder', 'duration']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
});

/**
 * Ensures only the creator can modify or delete a personal playlist, while allowing
 * users with MANAGE_VOICE_MUSIC to moderate guild-shared playlists.
 */
export function assertCanModifyPlaylist(
  playlist: { userId: string; isGuildShared: boolean },
  userId: string,
  permissions: bigint,
  action: 'edit' | 'modify' | 'delete' = 'modify',
): void {
  if (playlist.userId === userId) return;

  if (!playlist.isGuildShared) {
    throw new HttpError(403, `Only the creator can ${action} a personal playlist`);
  }

  if (!hasPermission(permissions, Permissions.MANAGE_VOICE_MUSIC)) {
    throw new HttpError(403, `Only the creator or server manager can ${action} this playlist`);
  }
}

export async function musicRoutes(app: FastifyInstance, ctx: AppContext) {
  const { requireAuth } = makeAuthGuards(ctx);

  /** Search and list tracks in the sovereign music library (local files and recent streams). */
  app.get('/api/voice/music/library', { preHandler: requireAuth }, async (req, reply) => {
    const parsedQuery = libraryQuerySchema.safeParse(req.query);
    const queryParams = parsedQuery.success ? parsedQuery.data : {};
    const q = queryParams.q;
    const sortBy: LocalMusicSortBy | undefined = queryParams.sortBy ?? queryParams.sort;
    const sortOrder: LocalMusicSortOrder | undefined = queryParams.sortOrder ?? queryParams.order;
    const searchField: LocalMusicSearchField | undefined = queryParams.searchField;

    const localTracks = ctx.musicLib.getLocalTracks({
      query: q,
      searchField,
      genre: queryParams.genre,
      album: queryParams.album,
      folder: queryParams.folder,
      sortBy,
      sortOrder,
    });
    const recentTracks = ctx.musicLib.getRecentTracks(q);
    const tracks = ctx.musicLib.searchTracks(q);
    const facets = ctx.musicLib.getLocalFacets();

    return reply.send({
      localTracks,
      recentTracks,
      tracks,
      facets,
      totalLocal: ctx.musicLib.getLocalCount(),
      totalRecent: ctx.musicLib.getRecentCount(),
      total: ctx.musicLib.getTotalCount(),
      directory: ctx.musicLib.getDirectory(),
    });
  });

  async function requireVoiceMusicPermission(
    userId: string,
    roleIds: string[],
    defaultRoleId: string | undefined,
    permissions: bigint,
    channelId?: string,
    message = 'Missing permission to manage voice music',
  ): Promise<void> {
    if (channelId) {
      const channel = await ctx.guild.getChannelDTO(channelId);
      const viewer = { userId, roleIds, defaultRoleId };
      if (channel && canViewChannel(permissions, channel, viewer)) {
        const channelPerms = computeChannelPermissions(permissions, channel, viewer);
        if (
          hasPermission(channelPerms, Permissions.MANAGE_VOICE_MUSIC) ||
          isChannelManager(channel, userId, permissions)
        ) {
          return;
        }
      }
      throw new HttpError(403, message);
    }
    if (hasPermission(permissions, Permissions.MANAGE_VOICE_MUSIC)) return;
    throw new HttpError(403, message);
  }

  /** Rescan the music directory for newly added audio files. */
  app.post('/api/voice/music/refresh', { preHandler: requireAuth }, async (req, reply) => {
    await requireVoiceMusicPermission(
      req.auth!.user.id,
      req.auth!.member.roleIds,
      req.auth!.member.defaultRoleId,
      req.auth!.member.permissions,
      undefined,
      'Missing permission to refresh music library',
    );

    const count = await ctx.musicLib.refreshLibrary();
    return reply.send({ success: true, count });
  });

  /** Clear recently streamed online/YouTube tracks from the library cache. */
  app.post('/api/voice/music/recent/clear', { preHandler: requireAuth }, async (req, reply) => {
    await requireVoiceMusicPermission(
      req.auth!.user.id,
      req.auth!.member.roleIds,
      req.auth!.member.defaultRoleId,
      req.auth!.member.permissions,
      undefined,
      'Missing permission to clear recent tracks',
    );

    ctx.musicLib.clearRecentTracks();
    return reply.send({ success: true });
  });

  /** Resolve a YouTube or streaming music URL into a playable track and/or playlist. */
  app.post('/api/voice/music/resolve-url', { preHandler: requireAuth }, async (req, reply) => {
    const { url, channelId } = parse(
      z.object({ url: z.string().min(1), channelId: z.string().uuid().optional() }),
      req.body,
    );
    await requireVoiceMusicPermission(
      req.auth!.user.id,
      req.auth!.member.roleIds,
      req.auth!.member.defaultRoleId,
      req.auth!.member.permissions,
      channelId,
      'Missing permission to resolve voice music URLs',
    );
    if (channelId) {
      const currentVoiceState = ctx.voice.getUserState(req.auth!.user.id);
      if (!currentVoiceState || currentVoiceState.channelId !== channelId) {
        throw new HttpError(403, 'You must be connected to this voice channel to control music');
      }
    }
    const parsed = parseYouTubeUrl(url);

    let playlist: VoiceMusicPlaylistDTO | null = null;
    if (parsed?.listId) {
      playlist = await resolveYouTubePlaylist(parsed.listId);
      if (playlist) {
        for (const t of playlist.tracks) {
          ctx.musicLib.registerCustomTrack(t);
        }
      }
    }

    let track: VoiceMusicTrackDTO | null = null;
    if (parsed?.videoId) {
      track = await resolveMusicTrack({ url }, ctx.musicLib);
    } else if (playlist && playlist.tracks.length > 0) {
      track = playlist.tracks[0]!;
    } else {
      track = await resolveMusicTrack({ url }, ctx.musicLib);
    }

    if (!track && !playlist) {
      throw new HttpError(
        400,
        'Unsupported or invalid music URL. Please provide a valid YouTube or YouTube Music link.',
      );
    }
    return reply.send({ track, playlist });
  });

  /** Resolve a YouTube or YouTube Music playlist into playable tracks. */
  app.post('/api/voice/music/resolve-playlist', { preHandler: requireAuth }, async (req, reply) => {
    const { url, playlistId, limit, channelId } = parse(
      z.object({
        url: z.string().optional(),
        playlistId: z.string().optional(),
        limit: z.number().min(1).max(100).optional(),
        channelId: z.string().uuid().optional(),
      }),
      req.body,
    );
    await requireVoiceMusicPermission(
      req.auth!.user.id,
      req.auth!.member.roleIds,
      req.auth!.member.defaultRoleId,
      req.auth!.member.permissions,
      channelId,
      'Missing permission to resolve voice music playlists',
    );
    if (channelId) {
      const currentVoiceState = ctx.voice.getUserState(req.auth!.user.id);
      if (!currentVoiceState || currentVoiceState.channelId !== channelId) {
        throw new HttpError(403, 'You must be connected to this voice channel to control music');
      }
    }

    const targetListId = playlistId || (url ? parseYouTubePlaylistId(url) : null);
    if (!targetListId) {
      throw new HttpError(400, 'A valid YouTube playlist URL or listId is required.');
    }

    const playlist = await resolveYouTubePlaylist(targetListId, limit ?? 50);
    if (!playlist || playlist.tracks.length === 0) {
      throw new HttpError(404, 'Could not resolve any tracks from the provided playlist.');
    }

    for (const t of playlist.tracks) {
      ctx.musicLib.registerCustomTrack(t);
    }

    return reply.send({ playlist });
  });

  // ==========================================
  // CUSTOM PLAYLISTS ENDPOINTS
  // ==========================================

  /** List playlists: user's personal + guild shared playlists */
  app.get('/api/voice/music/playlists', { preHandler: requireAuth }, async (req, reply) => {
    const { scope, guildId } = parse(
      z.object({
        scope: z.enum(['all', 'mine', 'guild']).optional().default('all'),
        guildId: z.string().optional(),
      }),
      req.query,
    );

    const userId = req.auth!.user.id;
    const defaultGuildId = await ctx.guild.ensureGuild();
    const activeGuildId = guildId || defaultGuildId;

    const whereClause: Prisma.PlaylistWhereInput = {};
    if (scope === 'mine') {
      whereClause.userId = userId;
    } else if (scope === 'guild') {
      whereClause.isGuildShared = true;
      if (activeGuildId) whereClause.guildId = activeGuildId;
    } else {
      // 'all': personal OR (isGuildShared AND guildId matches)
      whereClause.OR = [
        { userId },
        ...(activeGuildId ? [{ isGuildShared: true, guildId: activeGuildId }] : [{ isGuildShared: true }]),
      ];
    }

    const playlists = await ctx.prisma.playlist.findMany({
      where: whereClause,
      include: {
        user: { select: { displayName: true, username: true } },
        tracks: {
          select: {
            trackId: true,
            filename: true,
            sourceUrl: true,
            durationSec: true,
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });

    const dtos: CustomPlaylistDTO[] = playlists.map((p) => {
      const trackCount = p.tracks.length;
      const totalDurationSec = p.tracks.reduce((sum, t) => sum + t.durationSec, 0);
      return {
        id: p.id,
        name: p.name,
        description: p.description,
        userId: p.userId,
        creatorName: p.user?.displayName || p.user?.username || 'Unknown',
        guildId: p.guildId,
        isGuildShared: p.isGuildShared,
        trackCount,
        totalDurationSec,
        createdAt: p.createdAt.toISOString(),
        updatedAt: p.updatedAt.toISOString(),
        tracks: p.tracks.map((t) => ({
          id: t.trackId,
          title: '',
          artist: '',
          filename: t.filename ?? `${t.trackId}.audio`,
          sourceUrl: t.sourceUrl ?? undefined,
          durationSec: t.durationSec,
          sizeBytes: 0,
          mimeType: '',
        })),
      };
    });

    return reply.send({ playlists: dtos });
  });

  /** Create custom playlist */
  app.post('/api/voice/music/playlists', { preHandler: requireAuth }, async (req, reply) => {
    const body = parse(
      z.object({
        name: z.string().min(1).max(100),
        description: z.string().max(500).optional(),
        isGuildShared: z.boolean().optional().default(false),
        guildId: z.string().optional(),
        tracks: z.array(trackPayloadSchema).optional(),
        url: z.string().optional(),
      }),
      req.body,
    );

    const userId = req.auth!.user.id;
    const defaultGuildId = await ctx.guild.ensureGuild();
    const guildId = body.guildId || defaultGuildId;

    const initialTracks: VoiceMusicTrackDTO[] = body.tracks ? [...body.tracks] : [];

    // If an initial URL is provided (e.g. YouTube video or playlist URL)
    if (body.url) {
      const parsed = parseYouTubeUrl(body.url);
      let resolvedFromPlaylist = false;
      if (parsed?.listId) {
        const pl = await resolveYouTubePlaylist(parsed.listId);
        if (pl && pl.tracks.length > 0) {
          initialTracks.push(...pl.tracks);
          resolvedFromPlaylist = true;
        }
      }
      if (!resolvedFromPlaylist && parsed?.videoId) {
        const resolved = await resolveMusicTrack({ url: body.url }, ctx.musicLib);
        if (resolved) initialTracks.push(resolved);
      }
    }

    // Deduplicate initial tracks by trackId, filename, or sourceUrl
    const seenTrackIds = new Set<string>();
    const seenFilenames = new Set<string>();
    const seenSourceUrls = new Set<string>();
    const dedupedInitialTracks: VoiceMusicTrackDTO[] = [];

    for (const t of initialTracks) {
      const isDup =
        (t.id && seenTrackIds.has(t.id)) ||
        (t.filename && seenFilenames.has(t.filename.toLowerCase())) ||
        (t.sourceUrl && seenSourceUrls.has(t.sourceUrl.trim().toLowerCase()));
      if (!isDup) {
        dedupedInitialTracks.push(t);
        if (t.id) seenTrackIds.add(t.id);
        if (t.filename) seenFilenames.add(t.filename.toLowerCase());
        if (t.sourceUrl) seenSourceUrls.add(t.sourceUrl.trim().toLowerCase());
      }
    }

    const playlist = await ctx.prisma.playlist.create({
      data: {
        name: body.name.trim(),
        description: body.description?.trim() || null,
        userId,
        guildId: guildId || null,
        isGuildShared: body.isGuildShared,
        tracks: {
          create: dedupedInitialTracks.map((t, idx) => ({
            trackId: t.id,
            title: t.title,
            artist: t.artist,
            album: t.album || null,
            filename: t.filename || null,
            durationSec: t.durationSec || 180,
            sizeBytes: BigInt(t.sizeBytes || 0),
            mimeType: t.mimeType || 'audio/mpeg',
            sourceType: t.sourceType || 'local',
            sourceUrl: t.sourceUrl || null,
            thumbnailUrl: t.thumbnailUrl || null,
            position: idx,
          })),
        },
      },
      include: {
        user: { select: { displayName: true } },
        tracks: { orderBy: { position: 'asc' } },
      },
    });

    for (const t of dedupedInitialTracks) {
      ctx.musicLib.registerCustomTrack(t);
    }

    const trackCount = playlist.tracks.length;
    const totalDurationSec = playlist.tracks.reduce((sum, t) => sum + t.durationSec, 0);

    const dto: CustomPlaylistDTO = {
      id: playlist.id,
      name: playlist.name,
      description: playlist.description,
      userId: playlist.userId,
      creatorName: playlist.user?.displayName,
      guildId: playlist.guildId,
      isGuildShared: playlist.isGuildShared,
      trackCount,
      totalDurationSec,
      createdAt: playlist.createdAt.toISOString(),
      updatedAt: playlist.updatedAt.toISOString(),
      tracks: playlist.tracks.map((t) => ({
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
      })),
    };

    return reply.status(201).send({ playlist: dto });
  });

  /** Get single playlist with all tracks */
  app.get('/api/voice/music/playlists/:id', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const userId = req.auth!.user.id;

    const playlist = await ctx.prisma.playlist.findUnique({
      where: { id },
      include: {
        user: { select: { displayName: true, username: true } },
        tracks: { orderBy: { position: 'asc' } },
      },
    });

    if (!playlist) {
      throw new HttpError(404, 'Playlist not found');
    }

    // Check visibility: creator or guild shared
    if (playlist.userId !== userId && !playlist.isGuildShared) {
      throw new HttpError(403, 'You do not have permission to view this playlist');
    }

    const trackCount = playlist.tracks.length;
    const totalDurationSec = playlist.tracks.reduce((sum, t) => sum + t.durationSec, 0);

    const dto: CustomPlaylistDTO = {
      id: playlist.id,
      name: playlist.name,
      description: playlist.description,
      userId: playlist.userId,
      creatorName: playlist.user?.displayName || playlist.user?.username,
      guildId: playlist.guildId,
      isGuildShared: playlist.isGuildShared,
      trackCount,
      totalDurationSec,
      createdAt: playlist.createdAt.toISOString(),
      updatedAt: playlist.updatedAt.toISOString(),
      tracks: playlist.tracks.map((t) => ({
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
      })),
    };

    return reply.send({ playlist: dto, tracks: dto.tracks });
  });

  /** Update playlist metadata (name, description, isGuildShared) and optionally replace tracks */
  app.patch('/api/voice/music/playlists/:id', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const body = parse(
      z.object({
        name: z.string().min(1).max(100).optional(),
        description: z.string().max(500).nullable().optional(),
        isGuildShared: z.boolean().optional(),
        tracks: z.array(trackPayloadSchema).optional(),
      }),
      req.body,
    );

    const existing = await ctx.prisma.playlist.findUnique({ where: { id } });
    if (!existing) throw new HttpError(404, 'Playlist not found');

    assertCanModifyPlaylist(existing, req.auth!.user.id, req.auth!.member.permissions, 'edit');

    const updated = await ctx.prisma.$transaction(async (tx) => {
      const pl = await tx.playlist.update({
        where: { id },
        data: {
          name: body.name ? body.name.trim() : undefined,
          description: body.description !== undefined ? body.description?.trim() || null : undefined,
          isGuildShared: body.isGuildShared !== undefined ? body.isGuildShared : undefined,
        },
      });

      if (body.tracks !== undefined) {
        const seenTrackIds = new Set<string>();
        const seenFilenames = new Set<string>();
        const seenSourceUrls = new Set<string>();
        const dedupedTracks: VoiceMusicTrackDTO[] = [];

        for (const t of body.tracks) {
          const isDup =
            (t.id && seenTrackIds.has(t.id)) ||
            (t.filename && seenFilenames.has(t.filename.toLowerCase())) ||
            (t.sourceUrl && seenSourceUrls.has(t.sourceUrl.trim().toLowerCase()));
          if (!isDup) {
            dedupedTracks.push(t);
            if (t.id) seenTrackIds.add(t.id);
            if (t.filename) seenFilenames.add(t.filename.toLowerCase());
            if (t.sourceUrl) seenSourceUrls.add(t.sourceUrl.trim().toLowerCase());
          }
        }

        for (const t of dedupedTracks) {
          ctx.musicLib.registerCustomTrack(t);
        }

        await tx.playlistTrack.deleteMany({ where: { playlistId: id } });
        if (dedupedTracks.length > 0) {
          await tx.playlistTrack.createMany({
            data: dedupedTracks.map((t, idx) => ({
              playlistId: id,
              trackId: t.id,
              title: t.title,
              artist: t.artist,
              album: t.album || null,
              filename: t.filename || null,
              durationSec: Math.max(0, Math.round(t.durationSec ?? 0)),
              sizeBytes: BigInt(t.sizeBytes || 0),
              mimeType: t.mimeType || 'audio/mpeg',
              sourceType: t.sourceType || 'local',
              sourceUrl: t.sourceUrl || null,
              thumbnailUrl: t.thumbnailUrl || null,
              position: idx,
            })),
          });
        }
      }

      return pl;
    });

    return reply.send({ success: true, playlist: updated });
  });

  /** Resolve a YouTube song or playlist URL into tracks for staged playlist editing */
  app.post('/api/voice/music/playlists/:id/resolve-url', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const { url } = parse(z.object({ url: z.string().min(1) }), req.body);

    const playlist = await ctx.prisma.playlist.findUnique({ where: { id } });
    if (!playlist) throw new HttpError(404, 'Playlist not found');

    assertCanModifyPlaylist(playlist, req.auth!.user.id, req.auth!.member.permissions, 'modify');

    const parsed = parseYouTubeUrl(url);
    const tracks: VoiceMusicTrackDTO[] = [];
    if (parsed?.listId) {
      const pl = await resolveYouTubePlaylist(parsed.listId);
      if (pl && pl.tracks.length > 0) {
        tracks.push(...pl.tracks);
      }
    }
    if (tracks.length === 0 && parsed?.videoId) {
      const resolved = await resolveMusicTrack({ url }, ctx.musicLib);
      if (resolved) tracks.push(resolved);
    }

    if (tracks.length === 0) {
      throw new HttpError(400, 'No valid track or playlist found from URL');
    }

    for (const t of tracks) {
      ctx.musicLib.registerCustomTrack(t);
    }

    return reply.send({ tracks });
  });

  /** Delete playlist */
  app.delete('/api/voice/music/playlists/:id', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const existing = await ctx.prisma.playlist.findUnique({ where: { id } });
    if (!existing) throw new HttpError(404, 'Playlist not found');

    assertCanModifyPlaylist(existing, req.auth!.user.id, req.auth!.member.permissions, 'delete');

    await ctx.prisma.playlist.delete({ where: { id } });
    return reply.send({ success: true });
  });

  /** Append track(s) to playlist */
  app.post('/api/voice/music/playlists/:id/tracks', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const body = parse(
      z.object({
        track: trackPayloadSchema.optional(),
        tracks: z.array(trackPayloadSchema).optional(),
        url: z.string().optional(),
      }),
      req.body,
    );

    const playlist = await ctx.prisma.playlist.findUnique({
      where: { id },
      include: {
        tracks: {
          select: {
            trackId: true,
            filename: true,
            sourceUrl: true,
            position: true,
          },
          orderBy: { position: 'desc' },
        },
      },
    });
    if (!playlist) throw new HttpError(404, 'Playlist not found');

    assertCanModifyPlaylist(playlist, req.auth!.user.id, req.auth!.member.permissions, 'modify');

    const tracksToAdd: VoiceMusicTrackDTO[] = [];
    if (body.track) tracksToAdd.push(body.track);
    if (body.tracks) tracksToAdd.push(...body.tracks);

    if (body.url) {
      const parsed = parseYouTubeUrl(body.url);
      let resolvedFromPlaylist = false;
      if (parsed?.listId) {
        const pl = await resolveYouTubePlaylist(parsed.listId);
        if (pl && pl.tracks.length > 0) {
          tracksToAdd.push(...pl.tracks);
          resolvedFromPlaylist = true;
        }
      }
      if (!resolvedFromPlaylist && parsed?.videoId) {
        const resolved = await resolveMusicTrack({ url: body.url }, ctx.musicLib);
        if (resolved) tracksToAdd.push(resolved);
      }
    }

    if (tracksToAdd.length === 0) {
      throw new HttpError(400, 'No valid track or URL provided');
    }

    // Check for existing tracks and prevent duplicates
    const existingTrackIds = new Set<string>();
    const existingFilenames = new Set<string>();
    const existingSourceUrls = new Set<string>();

    for (const t of playlist.tracks) {
      if (t.trackId) existingTrackIds.add(t.trackId);
      if (t.filename) existingFilenames.add(t.filename.toLowerCase());
      if (t.sourceUrl) existingSourceUrls.add(t.sourceUrl.trim().toLowerCase());
    }

    const isDuplicate = (t: VoiceMusicTrackDTO): boolean => {
      if (t.id && existingTrackIds.has(t.id)) return true;
      if (t.filename && existingFilenames.has(t.filename.toLowerCase())) return true;
      if (t.sourceUrl && existingSourceUrls.has(t.sourceUrl.trim().toLowerCase())) return true;
      return false;
    };

    if (tracksToAdd.length === 1 && isDuplicate(tracksToAdd[0]!)) {
      throw new HttpError(409, `"${tracksToAdd[0]!.title || 'This track'}" is already in this playlist`);
    }

    const filteredTracksToAdd: VoiceMusicTrackDTO[] = [];
    for (const t of tracksToAdd) {
      if (!isDuplicate(t)) {
        filteredTracksToAdd.push(t);
        if (t.id) existingTrackIds.add(t.id);
        if (t.filename) existingFilenames.add(t.filename.toLowerCase());
        if (t.sourceUrl) existingSourceUrls.add(t.sourceUrl.trim().toLowerCase());
      }
    }

    if (filteredTracksToAdd.length === 0) {
      throw new HttpError(409, 'All selected songs are already in this playlist');
    }

    const nextPos = (playlist.tracks[0]?.position ?? -1) + 1;

    for (const t of filteredTracksToAdd) {
      ctx.musicLib.registerCustomTrack(t);
    }

    await ctx.prisma.$transaction(
      filteredTracksToAdd.map((t, idx) =>
        ctx.prisma.playlistTrack.create({
          data: {
            playlistId: id,
            trackId: t.id,
            title: t.title,
            artist: t.artist,
            album: t.album || null,
            filename: t.filename || null,
            durationSec: t.durationSec || 180,
            sizeBytes: BigInt(t.sizeBytes || 0),
            mimeType: t.mimeType || 'audio/mpeg',
            sourceType: t.sourceType || 'local',
            sourceUrl: t.sourceUrl || null,
            thumbnailUrl: t.thumbnailUrl || null,
            position: nextPos + idx,
          },
        }),
      ),
    );

    return reply.status(201).send({ success: true, count: filteredTracksToAdd.length });
  });

  /** Remove track from playlist */
  app.delete('/api/voice/music/playlists/:id/tracks/:trackRecordId', { preHandler: requireAuth }, async (req, reply) => {
    const { id, trackRecordId } = parse(
      z.object({ id: z.string(), trackRecordId: z.string() }),
      req.params,
    );

    const playlist = await ctx.prisma.playlist.findUnique({ where: { id } });
    if (!playlist) throw new HttpError(404, 'Playlist not found');

    assertCanModifyPlaylist(playlist, req.auth!.user.id, req.auth!.member.permissions, 'modify');

    // trackRecordId can match PlaylistTrack.id OR PlaylistTrack.trackId
    const track = await ctx.prisma.playlistTrack.findFirst({
      where: {
        playlistId: id,
        OR: [{ id: trackRecordId }, { trackId: trackRecordId }],
      },
    });

    if (!track) throw new HttpError(404, 'Track not found in playlist');

    await ctx.prisma.playlistTrack.delete({ where: { id: track.id } });
    return reply.send({ success: true });
  });

  /** Reorder tracks in playlist */
  app.put('/api/voice/music/playlists/:id/reorder', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const { trackIds } = parse(z.object({ trackIds: z.array(z.string()) }), req.body);

    const playlist = await ctx.prisma.playlist.findUnique({ where: { id } });
    if (!playlist) throw new HttpError(404, 'Playlist not found');

    assertCanModifyPlaylist(playlist, req.auth!.user.id, req.auth!.member.permissions, 'modify');

    // trackIds is an ordered list of either trackId or PlaylistTrack.id
    const currentTracks = await ctx.prisma.playlistTrack.findMany({
      where: { playlistId: id },
    });

    const updates: Prisma.PrismaPromise<unknown>[] = [];
    for (let idx = 0; idx < trackIds.length; idx++) {
      const tid = trackIds[idx];
      const match = currentTracks.find((ct) => ct.id === tid || ct.trackId === tid);
      if (match) {
        updates.push(
          ctx.prisma.playlistTrack.update({
            where: { id: match.id },
            data: { position: idx },
          }),
        );
      }
    }

    if (updates.length > 0) {
      await ctx.prisma.$transaction(updates);
    }

    return reply.send({ success: true });
  });

  /**
   * Serve embedded album cover artwork extracted from local audio file metadata.
   */
  app.get('/api/voice/music/tracks/:trackId/artwork', { preHandler: requireAuth }, async (req, reply) => {
    const { trackId } = parse(z.object({ trackId: z.string() }), req.params);

    const artwork = await ctx.musicLib.getTrackArtwork(trackId);
    if (!artwork) {
      throw new HttpError(404, 'Artwork not found');
    }

    reply.header('Content-Type', artwork.mimeType);
    reply.header('Content-Length', artwork.data.length);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'public, max-age=86400');
    return reply.send(artwork.data);
  });

  /**
   * High-performance audio streamer supporting HTTP 206 Partial Content (Range requests).
   * Range requests are critical for HTML5 audio buffering and seeking.
   */
  app.get('/api/voice/music/tracks/:trackId/stream', { preHandler: requireAuth }, async (req, reply) => {
    const { trackId } = parse(z.object({ trackId: z.string() }), req.params);

    const resolved = ctx.musicLib.resolveTrackPath(trackId);
    if (!resolved) {
      throw new HttpError(404, 'Track not found');
    }

    let fileStat;
    try {
      fileStat = await stat(resolved.path);
    } catch {
      throw new HttpError(404, 'Track file missing on disk');
    }

    const fileSize = fileStat.size;
    const range = req.headers.range;

    reply.header('Accept-Ranges', 'bytes');
    reply.header('Content-Type', resolved.mimeType);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'public, max-age=3600');

    if (typeof range === 'string') {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
      if (!match || (!match[1] && !match[2]) || fileSize <= 0) {
        reply.header('Content-Range', `bytes */${fileSize}`);
        return reply.code(416).send({ error: 'Requested range not satisfiable' });
      }

      const startStr = match[1]!;
      const endStr = match[2]!;
      let start: number;
      let end: number;

      if (!startStr) {
        // Suffix byte range: bytes=-N
        const suffixLen = Number.parseInt(endStr, 10);
        if (!Number.isSafeInteger(suffixLen) || suffixLen <= 0) {
          reply.header('Content-Range', `bytes */${fileSize}`);
          return reply.code(416).send({ error: 'Requested range not satisfiable' });
        }
        start = Math.max(0, fileSize - suffixLen);
        end = fileSize - 1;
      } else {
        start = Number.parseInt(startStr, 10);
        end = endStr ? Number.parseInt(endStr, 10) : fileSize - 1;
      }

      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end < start ||
        start >= fileSize ||
        end >= fileSize
      ) {
        reply.header('Content-Range', `bytes */${fileSize}`);
        return reply.code(416).send({ error: 'Requested range not satisfiable' });
      }

      const chunkLength = end - start + 1;
      reply.code(206);
      reply.header('Content-Range', `bytes ${start}-${end}/${fileSize}`);
      reply.header('Content-Length', chunkLength);

      const stream = createReadStream(resolved.path, { start, end });
      return reply.send(stream);
    } else {
      reply.header('Content-Length', fileSize);
      const stream = createReadStream(resolved.path);
      return reply.send(stream);
    }
  });

  /** Get music state for a specific channel. */
  app.get('/api/channels/:channelId/music/state', { preHandler: requireAuth }, async (req, reply) => {
    const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
    const channel = await ctx.guild.getChannelDTO(channelId);
    const viewer = {
      userId: req.auth!.user.id,
      roleIds: req.auth!.member.roleIds,
      defaultRoleId: req.auth!.member.defaultRoleId,
    };

    if (!channel || !canViewChannel(req.auth!.member.permissions, channel, viewer)) {
      throw new HttpError(404, 'Channel not found');
    }

    const state = ctx.music.getState(channelId);
    return reply.send({ state });
  });

  /** Execute a music command via HTTP REST fallback. */
  app.post('/api/channels/:channelId/music/command', { preHandler: requireAuth }, async (req, reply) => {
    const { channelId } = parse(z.object({ channelId: z.string().uuid() }), req.params);
    const body = parse(commandBodySchema, req.body);

    try {
      const state = await executeMusicCommand(ctx, {
        userId: req.auth!.user.id,
        roleIds: req.auth!.member.roleIds,
        defaultRoleId: req.auth!.member.defaultRoleId,
        permissions: req.auth!.member.permissions,
        userDisplayName: req.auth!.user.displayName,
        channelId,
        command: body,
        requireVoiceMembership: true,
      });
      return reply.send({ state });
    } catch (err) {
      if (err instanceof MusicCommandError) {
        throw new HttpError(err.httpStatus, err.message);
      }
      throw err;
    }
  });
}
