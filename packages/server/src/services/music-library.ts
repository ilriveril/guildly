import { createHash } from 'node:crypto';
import { readdir, stat, mkdir } from 'node:fs/promises';
import path from 'node:path';
import {
  extractLocalMusicFacets,
  filterAndSortLocalTracks,
  type LocalMusicFacetsDTO,
  type LocalMusicFilterOptions,
  type VoiceMusicTrackDTO,
} from '@guildly/shared';
import { getAudioFileDuration } from './audio-duration';
import { extractAudioArtwork, type ExtractedArtwork } from './audio-artwork';
import { extractAudioMetadata } from './audio-metadata';

const AUDIO_EXTENSIONS: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.webm': 'audio/webm',
  '.wma': 'audio/x-ms-wma',
};

interface TrackRecord {
  dto: VoiceMusicTrackDTO;
  absolutePath: string;
}

export class MusicLibraryService {
  private readonly musicDir: string;
  private localTracks = new Map<string, TrackRecord>();
  private recentTracks = new Map<string, VoiceMusicTrackDTO>();
  private readonly maxRecentTracks = 200;
  private initialized = false;

  constructor(musicDir: string) {
    this.musicDir = path.resolve(musicDir);
  }

  getDirectory(): string {
    return this.musicDir;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    try {
      await mkdir(this.musicDir, { recursive: true });
    } catch {
      // Ignore if directory exists
    }
    await this.refreshLibrary();
    this.initialized = true;
  }

  async refreshLibrary(): Promise<number> {
    const nextTracks = new Map<string, TrackRecord>();

    try {
      const entries = await readdir(this.musicDir, { recursive: true, withFileTypes: true });

      for (const entry of entries) {
        if (!entry.isFile()) continue;

        const ext = path.extname(entry.name).toLowerCase();
        const mimeType = AUDIO_EXTENSIONS[ext];
        if (!mimeType) continue;

        // In Node 20+, entry.parentPath is available, otherwise compute from entry
        const entryDir = (entry as { parentPath?: string }).parentPath ?? this.musicDir;
        const absolutePath = path.join(entryDir, entry.name);
        const relativePath = path.relative(this.musicDir, absolutePath).replace(/\\/g, '/');

        // Prevent escaping outside musicDir
        if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) continue;

        try {
          const fileStat = await stat(absolutePath);
          const trackId = createHash('sha256').update(relativePath).digest('hex').slice(0, 16);
          const parsed = this.parseTrackInfo(entry.name, relativePath);

          // Parse accurate audio duration, embedded cover art, and text tags from file metadata
          const [parsedDuration, artwork, metadata] = await Promise.all([
            getAudioFileDuration(absolutePath, fileStat.size),
            extractAudioArtwork(absolutePath, fileStat.size),
            extractAudioMetadata(absolutePath, fileStat.size),
          ]);
          const durationSec =
            parsedDuration ??
            Math.max(15, Math.min(1800, Math.round((fileStat.size * 8) / (192 * 1000))));

          const dto: VoiceMusicTrackDTO = {
            id: trackId,
            title: metadata.title || parsed.title,
            artist: metadata.artist || parsed.artist,
            album: metadata.album || parsed.album,
            genre: metadata.genre,
            folder: parsed.folder,
            filename: entry.name,
            durationSec,
            sizeBytes: fileStat.size,
            mimeType,
            sourceType: 'local',
            thumbnailUrl: artwork ? `/api/voice/music/tracks/${trackId}/artwork` : undefined,
          };

          nextTracks.set(trackId, { dto, absolutePath });
        } catch {
          // Skip file if inaccessible
        }
      }
    } catch {
      // Directory may be unreadable or empty
    }

    this.localTracks = nextTracks;
    return this.localTracks.size;
  }

  private parseTrackInfo(
    filename: string,
    relativePath: string,
  ): { title: string; artist: string; album?: string; folder?: string } {
    const nameWithoutExt = filename.slice(0, -path.extname(filename).length);
    // Strip leading track numbers like "01 - " or "01. " or "01 "
    const cleaned = nameWithoutExt.replace(/^\d+[\s.-]+/, '').trim();

    let artist = 'Local Library';
    let title = cleaned;

    if (cleaned.includes(' - ')) {
      const parts = cleaned.split(' - ');
      artist = (parts[0] ?? '').trim();
      title = parts.slice(1).join(' - ').trim();
    } else {
      title = cleaned.replace(/_/g, ' ');
    }

    // If file is inside a subfolder, preserve normalized folder path and use leaf folder as fallback album
    const parentDir = path.dirname(relativePath).replace(/\\/g, '/');
    const folder = parentDir && parentDir !== '.' ? parentDir : undefined;
    const album = folder ? path.posix.basename(folder) : undefined;

    return {
      title: title || 'Unknown Title',
      artist: artist || 'Local Library',
      album,
      folder,
    };
  }

  getTrack(trackId: string): VoiceMusicTrackDTO | undefined {
    return this.localTracks.get(trackId)?.dto ?? this.recentTracks.get(trackId);
  }

  updateTrackDuration(trackId: string, durationSec: number): void {
    if (durationSec <= 0) return;
    const local = this.localTracks.get(trackId);
    if (local) {
      local.dto.durationSec = durationSec;
    }
    const recent = this.recentTracks.get(trackId);
    if (recent) {
      recent.durationSec = durationSec;
    }
  }

  registerCustomTrack(track: VoiceMusicTrackDTO): VoiceMusicTrackDTO {
    // Never duplicate local disk tracks into the Recent Streams cache
    if (track.sourceType === 'local' || this.localTracks.has(track.id)) {
      return this.localTracks.get(track.id)?.dto ?? track;
    }

    // If track already exists in recent, remove it first to bump it to latest position
    if (this.recentTracks.has(track.id)) {
      this.recentTracks.delete(track.id);
    }
    this.recentTracks.set(track.id, track);

    // Evict oldest if exceeding capacity
    if (this.recentTracks.size > this.maxRecentTracks) {
      const oldestKey = this.recentTracks.keys().next().value;
      if (oldestKey) {
        this.recentTracks.delete(oldestKey);
      }
    }

    return track;
  }

  clearRecentTracks(): void {
    this.recentTracks.clear();
  }

  resolveTrackPath(trackId: string): { path: string; mimeType: string; size: number } | null {
    const record = this.localTracks.get(trackId);
    if (!record || !record.absolutePath) return null;

    const normalizedRoot = path.resolve(this.musicDir);
    const normalizedTarget = path.resolve(record.absolutePath);
    const relative = path.relative(normalizedRoot, normalizedTarget);

    // Guard against path traversal (require strictly inside root, never root itself or parent)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      return null;
    }

    return {
      path: normalizedTarget,
      mimeType: record.dto.mimeType,
      size: record.dto.sizeBytes,
    };
  }

  async getTrackArtwork(trackId: string): Promise<ExtractedArtwork | null> {
    const resolved = this.resolveTrackPath(trackId);
    if (!resolved) return null;
    try {
      const fileStat = await stat(resolved.path);
      return await extractAudioArtwork(resolved.path, fileStat.size);
    } catch {
      return null;
    }
  }

  getLocalTracks(options?: string | LocalMusicFilterOptions): VoiceMusicTrackDTO[] {
    const all = Array.from(this.localTracks.values()).map((r) => r.dto);
    const filterOptions: LocalMusicFilterOptions =
      typeof options === 'string' ? { query: options } : (options ?? {});
    return filterAndSortLocalTracks(all, filterOptions);
  }

  getLocalFacets(): LocalMusicFacetsDTO {
    const all = Array.from(this.localTracks.values()).map((r) => r.dto);
    return extractLocalMusicFacets(all);
  }

  getRecentTracks(query?: string): VoiceMusicTrackDTO[] {
    // Return in reverse insertion order (most recent first)
    const all = Array.from(this.recentTracks.values()).reverse();
    return this.filterAndSort(all, query, false);
  }

  searchTracks(query?: string): VoiceMusicTrackDTO[] {
    const all = [
      ...Array.from(this.localTracks.values()).map((r) => r.dto),
      ...Array.from(this.recentTracks.values()),
    ];
    return this.filterAndSort(all, query, true);
  }

  private filterAndSort(
    tracks: VoiceMusicTrackDTO[],
    query?: string,
    sortAlphabetical = true,
  ): VoiceMusicTrackDTO[] {
    if (!query || !query.trim()) {
      return sortAlphabetical ? tracks.sort((a, b) => a.title.localeCompare(b.title)) : tracks;
    }

    const q = query.trim().toLowerCase();
    const filtered = tracks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        (t.album && t.album.toLowerCase().includes(q)) ||
        (t.genre && t.genre.toLowerCase().includes(q)) ||
        (t.folder && t.folder.toLowerCase().includes(q)) ||
        t.filename.toLowerCase().includes(q),
    );

    return sortAlphabetical ? filtered.sort((a, b) => a.title.localeCompare(b.title)) : filtered;
  }

  getLocalCount(): number {
    return this.localTracks.size;
  }

  getRecentCount(): number {
    return this.recentTracks.size;
  }

  getTotalCount(): number {
    return this.localTracks.size + this.recentTracks.size;
  }
}
