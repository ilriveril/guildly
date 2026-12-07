import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import Fastify from 'fastify';
import { MusicLibraryService } from '../src/services/music-library';
import { extractAudioArtwork } from '../src/services/audio-artwork';
import { EMPTY_CHANNEL_CLEAR_DELAY_MS, VoiceMusicManager } from '../src/realtime/music';
import {
  assertCanModifyPlaylist,
  musicRoutes,
  resolveMusicTrack,
  resolveCustomPlaylistTracks,
} from '../src/http/routes/music';
import { HttpError } from '../src/http/auth';
import {
  MusicCommandError,
  executeMusicCommand,
  extractYouTubeWatchPageMeta,
} from '../src/services/voice-music-commands';
import {
  DEFAULT_INITIATE_PERMISSIONS,
  DEFAULT_MEMBER_PERMISSIONS,
  LOCAL_MUSIC_NONE_FILTER,
  LOCAL_MUSIC_ROOT_FOLDER_FILTER,
  Permissions,
  parseYouTubeUrl,
  parseYouTubePlaylistId,
  isYouTubePlaylistUrl,
  buildYouTubeTrackDTO,
  extractLocalMusicFacets,
  filterAndSortLocalTracks,
  type ChannelDTO,
  type VoiceMusicTrackDTO,
} from '@guildly/shared';

const TEST_MUSIC_DIR = path.resolve(process.cwd(), '.test-music-dir');

describe('MusicLibraryService', () => {
  beforeEach(async () => {
    await mkdir(path.join(TEST_MUSIC_DIR, 'Rock'), { recursive: true });
    // Write sample dummy audio files
    await writeFile(
      path.join(TEST_MUSIC_DIR, 'Rock', 'Queen - Bohemian Rhapsody.mp3'),
      Buffer.alloc(64000),
    );
    await writeFile(
      path.join(TEST_MUSIC_DIR, '01 - Daft Punk - Get Lucky.flac'),
      Buffer.alloc(128000),
    );
    await writeFile(
      path.join(TEST_MUSIC_DIR, 'ambient_soundtrack.ogg'),
      Buffer.alloc(32000),
    );
    await writeFile(
      path.join(TEST_MUSIC_DIR, 'notes.txt'),
      'not an audio file',
    );
  });

  afterEach(async () => {
    try {
      await rm(TEST_MUSIC_DIR, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it('scans audio files and extracts metadata correctly', async () => {
    const lib = new MusicLibraryService(TEST_MUSIC_DIR);
    await lib.init();

    expect(lib.getTotalCount()).toBe(3);

    const queen = lib.searchTracks('Bohemian');
    expect(queen.length).toBe(1);
    expect(queen[0]!.title).toBe('Bohemian Rhapsody');
    expect(queen[0]!.artist).toBe('Queen');
    expect(queen[0]!.album).toBe('Rock');
    expect(queen[0]!.mimeType).toBe('audio/mpeg');

    const daftPunk = lib.searchTracks('Get Lucky');
    expect(daftPunk.length).toBe(1);
    expect(daftPunk[0]!.title).toBe('Get Lucky');
    expect(daftPunk[0]!.artist).toBe('Daft Punk');
    expect(daftPunk[0]!.mimeType).toBe('audio/flac');

    const ambient = lib.searchTracks('ambient');
    expect(ambient.length).toBe(1);
    expect(ambient[0]!.title).toBe('ambient soundtrack');
    expect(ambient[0]!.artist).toBe('Local Library');
  });

  it('prevents directory traversal attacks', async () => {
    const lib = new MusicLibraryService(TEST_MUSIC_DIR);
    await lib.init();

    // Fake track ID not in library
    expect(lib.resolveTrackPath('non-existent-id')).toBeNull();

    // Valid track ID resolves safely
    const tracks = lib.searchTracks();
    expect(tracks.length).toBeGreaterThan(0);
    const valid = lib.resolveTrackPath(tracks[0]!.id);
    expect(valid).not.toBeNull();
    expect(valid!.path.startsWith(TEST_MUSIC_DIR)).toBe(true);
  });

  it('separates local files from recent streams and preserves recents during rescanning', async () => {
    const lib = new MusicLibraryService(TEST_MUSIC_DIR);
    await lib.init();

    expect(lib.getLocalCount()).toBe(3);
    expect(lib.getRecentCount()).toBe(0);

    const customYt1: VoiceMusicTrackDTO = {
      id: 'yt-abc12345678',
      title: 'Synthwave Dreams',
      artist: 'Retro Artist',
      filename: 'stream.opus',
      durationSec: 210,
      sizeBytes: 0,
      mimeType: 'audio/webm',
      sourceType: 'youtube',
    };
    const customYt2: VoiceMusicTrackDTO = {
      id: 'yt-xyz98765432',
      title: 'Lofi Chill',
      artist: 'Chill Beats',
      filename: 'stream.opus',
      durationSec: 180,
      sizeBytes: 0,
      mimeType: 'audio/webm',
      sourceType: 'youtube',
    };

    lib.registerCustomTrack(customYt1);
    lib.registerCustomTrack(customYt2);

    expect(lib.getLocalCount()).toBe(3);
    expect(lib.getRecentCount()).toBe(2);
    expect(lib.getTotalCount()).toBe(5);

    // Most recent is customYt2
    const recents = lib.getRecentTracks();
    expect(recents.length).toBe(2);
    expect(recents[0]!.id).toBe('yt-xyz98765432');
    expect(recents[1]!.id).toBe('yt-abc12345678');

    // Rescan local library: local files are rescanned, recent tracks survive!
    await lib.refreshLibrary();
    expect(lib.getLocalCount()).toBe(3);
    expect(lib.getRecentCount()).toBe(2);
    expect(lib.getTrack('yt-xyz98765432')).toBeDefined();

    // Clear recents
    lib.clearRecentTracks();
    expect(lib.getRecentCount()).toBe(0);
    expect(lib.getLocalCount()).toBe(3);
  });

  it('extracts embedded album cover artwork from MP3, FLAC, M4A, and Ogg metadata', async () => {
    const sampleJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const samplePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);

    // 1. MP3 with ID3v2.3 APIC frame
    const apicPayload = Buffer.concat([
      Buffer.from([0x00]), // ISO-8859-1
      Buffer.from('image/jpeg\0', 'ascii'),
      Buffer.from([0x03]), // Front cover
      Buffer.from('Cover\0', 'ascii'),
      sampleJpeg,
    ]);
    const apicHeader = Buffer.alloc(10);
    apicHeader.write('APIC', 0, 'ascii');
    apicHeader.writeUInt32BE(apicPayload.length, 4);
    const id3Body = Buffer.concat([apicHeader, apicPayload]);
    const id3Header = Buffer.alloc(10);
    id3Header.write('ID3', 0, 'ascii');
    id3Header[3] = 3; // v2.3
    id3Header[6] = (id3Body.length >> 21) & 0x7f;
    id3Header[7] = (id3Body.length >> 14) & 0x7f;
    id3Header[8] = (id3Body.length >> 7) & 0x7f;
    id3Header[9] = id3Body.length & 0x7f;
    const mp3Path = path.join(TEST_MUSIC_DIR, 'Cover Band - Neon Lights.mp3');
    await writeFile(mp3Path, Buffer.concat([id3Header, id3Body, Buffer.alloc(64)]));

    // 2. FLAC with PICTURE metadata block (type 6)
    const buildFlacPictureBlock = (mime: string, img: Buffer): Buffer => {
      const mimeBuf = Buffer.from(mime, 'utf8');
      const picBuf = Buffer.alloc(32 + mimeBuf.length + img.length);
      let p = 0;
      picBuf.writeUInt32BE(3, p); p += 4; // Front cover
      picBuf.writeUInt32BE(mimeBuf.length, p); p += 4;
      mimeBuf.copy(picBuf, p); p += mimeBuf.length;
      picBuf.writeUInt32BE(0, p); p += 4; // empty description
      p += 16; // dimensions/colors
      picBuf.writeUInt32BE(img.length, p); p += 4;
      img.copy(picBuf, p);
      return picBuf;
    };
    const flacPicPayload = buildFlacPictureBlock('image/png', samplePng);
    const flacBlockHeader = Buffer.from([
      0x86, // last block + type 6 (PICTURE)
      (flacPicPayload.length >> 16) & 0xff,
      (flacPicPayload.length >> 8) & 0xff,
      flacPicPayload.length & 0xff,
    ]);
    const flacPath = path.join(TEST_MUSIC_DIR, 'Flac Artist - Crystal.flac');
    await writeFile(flacPath, Buffer.concat([Buffer.from('fLaC', 'ascii'), flacBlockHeader, flacPicPayload]));

    // 3. M4A / MP4 with moov -> udta -> meta -> ilst -> covr -> data
    const makeMp4Box = (type: string, body: Buffer): Buffer => {
      const box = Buffer.alloc(8 + body.length);
      box.writeUInt32BE(box.length, 0);
      box.write(type, 4, 'ascii');
      body.copy(box, 8);
      return box;
    };
    const dataPayload = Buffer.concat([Buffer.from([0, 0, 0, 13, 0, 0, 0, 0]), sampleJpeg]);
    const covrBox = makeMp4Box('covr', makeMp4Box('data', dataPayload));
    const ilstBox = makeMp4Box('ilst', covrBox);
    const metaBox = makeMp4Box('meta', Buffer.concat([Buffer.alloc(4), ilstBox]));
    const moovBox = makeMp4Box('moov', makeMp4Box('udta', metaBox));
    const ftypBox = makeMp4Box('ftyp', Buffer.from('M4A \0\0\0\0', 'ascii'));
    const m4aPath = path.join(TEST_MUSIC_DIR, 'Apple Artist - Sunset.m4a');
    await writeFile(m4aPath, Buffer.concat([ftypBox, moovBox]));

    // 4. Ogg Opus with METADATA_BLOCK_PICTURE
    const b64Pic = Buffer.from(`METADATA_BLOCK_PICTURE=${flacPicPayload.toString('base64')}`, 'utf8');
    const vendor = Buffer.from('test', 'utf8');
    const commentPacket = Buffer.alloc(8 + 4 + vendor.length + 4 + 4 + b64Pic.length);
    let cp = 0;
    commentPacket.write('OpusTags', cp, 'ascii'); cp += 8;
    commentPacket.writeUInt32LE(vendor.length, cp); cp += 4;
    vendor.copy(commentPacket, cp); cp += vendor.length;
    commentPacket.writeUInt32LE(1, cp); cp += 4;
    commentPacket.writeUInt32LE(b64Pic.length, cp); cp += 4;
    b64Pic.copy(commentPacket, cp);

    const makeOggPage = (packet: Buffer, seq: number): Buffer => {
      const segs: number[] = [];
      let rem = packet.length;
      while (rem >= 255) {
        segs.push(255);
        rem -= 255;
      }
      segs.push(rem);
      const hdr = Buffer.alloc(27 + segs.length);
      hdr.write('OggS', 0, 'ascii');
      hdr.writeUInt32LE(seq, 18);
      hdr[26] = segs.length;
      for (let i = 0; i < segs.length; i++) hdr[27 + i] = segs[i]!;
      return Buffer.concat([hdr, packet]);
    };
    const opusPath = path.join(TEST_MUSIC_DIR, 'Opus Artist - Horizon.opus');
    await writeFile(
      opusPath,
      Buffer.concat([
        makeOggPage(Buffer.from('OpusHead\x01\x02', 'ascii'), 0),
        makeOggPage(commentPacket, 1),
      ]),
    );

    const lib = new MusicLibraryService(TEST_MUSIC_DIR);
    await lib.init();

    // Dummy track without artwork keeps thumbnailUrl undefined
    const noCover = lib.searchTracks('Bohemian')[0]!;
    expect(noCover.thumbnailUrl).toBeUndefined();
    expect(await lib.getTrackArtwork(noCover.id)).toBeNull();

    // Tracks with embedded artwork get /artwork URLs and extract exact bytes
    const mp3Track = lib.searchTracks('Neon Lights')[0]!;
    expect(mp3Track.thumbnailUrl).toBe(`/api/voice/music/tracks/${mp3Track.id}/artwork`);
    const mp3Art = await lib.getTrackArtwork(mp3Track.id);
    expect(mp3Art?.mimeType).toBe('image/jpeg');
    expect(mp3Art?.data.equals(sampleJpeg)).toBe(true);

    const flacArt = await extractAudioArtwork(flacPath, flacPicPayload.length + 8);
    expect(flacArt?.mimeType).toBe('image/png');
    expect(flacArt?.data.equals(samplePng)).toBe(true);

    const m4aTrack = lib.searchTracks('Sunset')[0]!;
    expect(m4aTrack.thumbnailUrl).toBe(`/api/voice/music/tracks/${m4aTrack.id}/artwork`);
    const m4aArt = await lib.getTrackArtwork(m4aTrack.id);
    expect(m4aArt?.mimeType).toBe('image/jpeg');
    expect(m4aArt?.data.equals(sampleJpeg)).toBe(true);

    const opusTrack = lib.searchTracks('Horizon')[0]!;
    expect(opusTrack.thumbnailUrl).toBe(`/api/voice/music/tracks/${opusTrack.id}/artwork`);
    const opusArt = await lib.getTrackArtwork(opusTrack.id);
    expect(opusArt?.mimeType).toBe('image/png');
    expect(opusArt?.data.equals(samplePng)).toBe(true);
  });

  it('extracts embedded genre/album/title tags and supports sorting and filtering local tracks', async () => {
    const buildId3Frame = (id: string, text: string): Buffer => {
      const textBuf = Buffer.from(text, 'utf8');
      const payload = Buffer.concat([Buffer.from([0x03]), textBuf]);
      const hdr = Buffer.alloc(10);
      hdr.write(id, 0, 'ascii');
      hdr.writeUInt32BE(payload.length, 4);
      return Buffer.concat([hdr, payload]);
    };
    const buildId3v23 = (frames: Buffer[]): Buffer => {
      const body = Buffer.concat(frames);
      const hdr = Buffer.alloc(10);
      hdr.write('ID3', 0, 'ascii');
      hdr[3] = 3;
      hdr[6] = (body.length >> 21) & 0x7f;
      hdr[7] = (body.length >> 14) & 0x7f;
      hdr[8] = (body.length >> 7) & 0x7f;
      hdr[9] = body.length & 0x7f;
      return Buffer.concat([hdr, body, Buffer.alloc(64)]);
    };

    await mkdir(path.join(TEST_MUSIC_DIR, 'Electronic', 'Synthwave'), { recursive: true });
    await writeFile(
      path.join(TEST_MUSIC_DIR, 'Electronic', 'Synthwave', 'track1.mp3'),
      buildId3v23([
        buildId3Frame('TIT2', 'Midnight Run'),
        buildId3Frame('TPE1', 'FM-84'),
        buildId3Frame('TALB', 'Atlas'),
        buildId3Frame('TCON', '(17)Synthwave'),
      ]),
    );

    // FLAC with Vorbis Comment
    const flacComments = ['TITLE=Starlight', 'ARTIST=Muse', 'ALBUM=Black Holes', 'GENRE=Alternative'];
    const vendor = Buffer.from('test', 'utf8');
    const encodedComments = flacComments.map((c) => {
      const b = Buffer.from(c, 'utf8');
      const len = Buffer.alloc(4);
      len.writeUInt32LE(b.length, 0);
      return Buffer.concat([len, b]);
    });
    const countBuf = Buffer.alloc(4);
    countBuf.writeUInt32LE(flacComments.length, 0);
    const vendorLen = Buffer.alloc(4);
    vendorLen.writeUInt32LE(vendor.length, 0);
    const vorbisBlockPayload = Buffer.concat([vendorLen, vendor, countBuf, ...encodedComments]);
    const vorbisHdr = Buffer.from([
      0x84,
      (vorbisBlockPayload.length >> 16) & 0xff,
      (vorbisBlockPayload.length >> 8) & 0xff,
      vorbisBlockPayload.length & 0xff,
    ]);
    await writeFile(
      path.join(TEST_MUSIC_DIR, 'Rock', 'starlight.flac'),
      Buffer.concat([Buffer.from('fLaC', 'ascii'), vorbisHdr, vorbisBlockPayload]),
    );

    // M4A with ©gen
    const makeMp4Box = (type: string, body: Buffer): Buffer => {
      const box = Buffer.alloc(8 + body.length);
      box.writeUInt32BE(box.length, 0);
      box.write(type, 4, 'latin1');
      body.copy(box, 8);
      return box;
    };
    const makeIlstText = (atom: string, text: string): Buffer =>
      makeMp4Box(
        atom,
        makeMp4Box('data', Buffer.concat([Buffer.from([0, 0, 0, 1, 0, 0, 0, 0]), Buffer.from(text, 'utf8')])),
      );
    const ilst = makeMp4Box(
      'ilst',
      Buffer.concat([
        makeIlstText('\xa9nam', 'Blue in Green'),
        makeIlstText('\xa9ART', 'Miles Davis'),
        makeIlstText('\xa9alb', 'Kind of Blue'),
        makeIlstText('\xa9gen', 'Jazz'),
      ]),
    );
    const meta = makeMp4Box('meta', Buffer.concat([Buffer.alloc(4), ilst]));
    const moov = makeMp4Box('moov', makeMp4Box('udta', meta));
    const ftyp = makeMp4Box('ftyp', Buffer.from('M4A \0\0\0\0', 'ascii'));
    await writeFile(path.join(TEST_MUSIC_DIR, 'blue_in_green.m4a'), Buffer.concat([ftyp, moov]));

    const lib = new MusicLibraryService(TEST_MUSIC_DIR);
    await lib.init();

    const facets = lib.getLocalFacets();
    expect(facets.genres).toEqual(['Alternative', 'Jazz', 'Synthwave']);
    expect(facets.albums).toEqual(['Atlas', 'Black Holes', 'Kind of Blue', 'Rock']);
    expect(facets.folders).toEqual(['Electronic/Synthwave', 'Rock']);
    expect(facets.hasRootFolderTracks).toBe(true);

    // Filter by genre
    const jazz = lib.getLocalTracks({ genre: 'Jazz' });
    expect(jazz.map((t) => t.title)).toEqual(['Blue in Green']);
    expect(jazz[0]!.folder).toBeUndefined();

    // Filter by nested folder
    const synthFolder = lib.getLocalTracks({ folder: 'Electronic/Synthwave' });
    expect(synthFolder.map((t) => t.title)).toEqual(['Midnight Run']);
    expect(synthFolder[0]!.genre).toBe('Synthwave');
    expect(synthFolder[0]!.album).toBe('Atlas');

    // Filter by root folder
    const rootTracks = lib.getLocalTracks({ folder: LOCAL_MUSIC_ROOT_FOLDER_FILTER });
    expect(rootTracks.every((t) => !t.folder)).toBe(true);
    expect(rootTracks.some((t) => t.title === 'Blue in Green')).toBe(true);

    // Filter by title-only search field should NOT match artist/album
    const titleOnlyMatch = lib.getLocalTracks({ query: 'Atlas', searchField: 'title' });
    expect(titleOnlyMatch).toEqual([]);
    const albumMatch = lib.getLocalTracks({ query: 'Atlas', searchField: 'album' });
    expect(albumMatch.map((t) => t.title)).toEqual(['Midnight Run']);

    // Sort by title descending
    const descTitles = lib.getLocalTracks({ sortBy: 'title', sortOrder: 'desc' }).map((t) => t.title);
    expect(descTitles[0]).toBe('Starlight');
    expect(descTitles[descTitles.length - 1]).toBe('ambient soundtrack');

    // Sort by genre ascending keeps missing genres at the bottom
    const byGenre = lib.getLocalTracks({ sortBy: 'genre', sortOrder: 'asc' });
    expect(byGenre.slice(0, 3).map((t) => t.genre)).toEqual(['Alternative', 'Jazz', 'Synthwave']);
    expect(byGenre.slice(3).every((t) => !t.genre)).toBe(true);

    // Filter tracks with no genre via LOCAL_MUSIC_NONE_FILTER
    const noGenre = filterAndSortLocalTracks(lib.getLocalTracks(), { genre: LOCAL_MUSIC_NONE_FILTER });
    expect(noGenre.length).toBe(3);
  });

  it('handles shared extractLocalMusicFacets and duration sorting', () => {
    const tracks: VoiceMusicTrackDTO[] = [
      {
        id: '1',
        title: 'Zebra',
        artist: 'Beta',
        album: 'Second',
        genre: 'Pop',
        folder: 'FolderB',
        filename: 'z.mp3',
        durationSec: 300,
        sizeBytes: 100,
        mimeType: 'audio/mpeg',
      },
      {
        id: '2',
        title: 'Alpha',
        artist: 'AlphaArtist',
        album: 'First',
        genre: 'Ambient',
        folder: 'FolderA',
        filename: 'a.mp3',
        durationSec: 90,
        sizeBytes: 100,
        mimeType: 'audio/mpeg',
      },
    ];

    const facets = extractLocalMusicFacets(tracks);
    expect(facets.genres).toEqual(['Ambient', 'Pop']);
    expect(facets.albums).toEqual(['First', 'Second']);
    expect(facets.folders).toEqual(['FolderA', 'FolderB']);
    expect(facets.hasRootFolderTracks).toBe(false);

    expect(
      filterAndSortLocalTracks(tracks, { sortBy: 'duration', sortOrder: 'asc' }).map((t) => t.id),
    ).toEqual(['2', '1']);
    expect(
      filterAndSortLocalTracks(tracks, { sortBy: 'folder', sortOrder: 'desc' }).map((t) => t.id),
    ).toEqual(['1', '2']);
  });
});

describe('VoiceMusicManager', () => {
  const channelId = '11111111-2222-3333-4444-555555555555';
  const trackA: VoiceMusicTrackDTO = {
    id: 'track-a',
    title: 'Song A',
    artist: 'Artist A',
    filename: 'song_a.mp3',
    durationSec: 180,
    sizeBytes: 100000,
    mimeType: 'audio/mpeg',
  };
  const trackB: VoiceMusicTrackDTO = {
    id: 'track-b',
    title: 'Song B',
    artist: 'Artist B',
    filename: 'song_b.mp3',
    durationSec: 210,
    sizeBytes: 120000,
    mimeType: 'audio/mpeg',
  };
  const trackC: VoiceMusicTrackDTO = {
    id: 'track-c',
    title: 'Song C',
    artist: 'Artist C',
    filename: 'song_c.mp3',
    durationSec: 200,
    sizeBytes: 110000,
    mimeType: 'audio/mpeg',
  };

  it('plays, pauses, resumes, and seeks accurately', () => {
    const mgr = new VoiceMusicManager();

    // Play track A
    const st1 = mgr.play(channelId, trackA, { id: 'u1', name: 'Alice' });
    expect(st1.status).toBe('playing');
    expect(st1.currentTrack?.id).toBe('track-a');
    expect(st1.startedBy?.name).toBe('Alice');

    // Pause
    const st2 = mgr.pause(channelId);
    expect(st2.status).toBe('paused');

    // Resume
    const st3 = mgr.resume(channelId);
    expect(st3.status).toBe('playing');

    // Seek
    const st4 = mgr.seek(channelId, 45);
    expect(st4.positionSec).toBeGreaterThanOrEqual(45);
  });

  it('manages queue, skip, and history', () => {
    const mgr = new VoiceMusicManager();
    mgr.play(channelId, trackA);
    mgr.addToQueue(channelId, trackB);
    mgr.addToQueue(channelId, trackC);

    const initial = mgr.getState(channelId);
    expect(initial.currentTrack?.id).toBe('track-a');
    expect(initial.queue.map((t) => t.id)).toEqual(['track-b', 'track-c']);

    // Skip to next track
    const skipped = mgr.skip(channelId);
    expect(skipped.currentTrack?.id).toBe('track-b');
    expect(skipped.queue.map((t) => t.id)).toEqual(['track-c']);

    // Previous track returns to track A
    const prev = mgr.previous(channelId);
    expect(prev.currentTrack?.id).toBe('track-a');
    expect(prev.queue.map((t) => t.id)).toEqual(['track-b', 'track-c']);
  });

  it('handles track end and advances queue to next track', () => {
    const mgr = new VoiceMusicManager();
    mgr.play(channelId, trackA);
    mgr.addToQueue(channelId, trackB);

    // Advances to track B
    const end1 = mgr.handleTrackEnd(channelId, 'track-a');
    expect(end1.currentTrack?.id).toBe('track-b');
    expect(end1.queue.length).toBe(0);

    // When last track ends, status becomes stopped
    const end2 = mgr.handleTrackEnd(channelId, 'track-b');
    expect(end2.status).toBe('stopped');
    expect(end2.currentTrack).toBeNull();
  });

  it('clamps seek and ignores seeks for mismatched trackId', () => {
    const mgr = new VoiceMusicManager();
    mgr.play(channelId, trackA); // durationSec: 180

    // Seeking past duration clamps to durationSec - 1
    const s1 = mgr.seek(channelId, 250, 'track-a');
    expect(s1.positionSec).toBe(179);

    // Seeking with mismatched trackId is ignored
    const s2 = mgr.seek(channelId, 50, 'wrong-track');
    expect(s2.positionSec).toBe(179);
  });

  it('syncs track duration in current session and queue', () => {
    const mgr = new VoiceMusicManager();
    mgr.play(channelId, trackA);
    mgr.addToQueue(channelId, trackB);

    const updated = mgr.syncDuration(channelId, 'track-a', 245);
    expect(updated.currentTrack?.durationSec).toBe(245);

    const updatedQ = mgr.syncDuration(channelId, 'track-b', 310);
    expect(updatedQ.queue[0]?.durationSec).toBe(310);
  });

  it('pauses playback when room is empty', () => {
    const mgr = new VoiceMusicManager();
    mgr.play(channelId, trackA);

    const paused = mgr.handleEmptyChannel(channelId);
    expect(paused).not.toBeNull();
    expect(paused!.status).toBe('paused');
  });

  it('clears current track, queue, history, and metadata after 1 minute of empty channel', async () => {
    vi.useFakeTimers();
    try {
      const mgr = new VoiceMusicManager();
      mgr.playPlaylist(
        channelId,
        [trackA, trackB, trackC],
        { id: 'u1', name: 'Alice' },
        undefined,
        'Late Night Mix',
      );
      mgr.skip(channelId); // Moves trackA to history, trackB current, trackC queued

      const paused = mgr.handleEmptyChannel(channelId);
      expect(paused?.status).toBe('paused');

      const onCleared = vi.fn();
      const scheduled = mgr.scheduleEmptyChannelClear(channelId, onCleared);
      expect(scheduled).toBe(true);

      await vi.advanceTimersByTimeAsync(EMPTY_CHANNEL_CLEAR_DELAY_MS - 1);
      expect(onCleared).not.toHaveBeenCalled();
      expect(mgr.getState(channelId).currentTrack?.id).toBe('track-b');
      expect(mgr.getState(channelId).queue.map((t) => t.id)).toEqual(['track-c']);

      await vi.advanceTimersByTimeAsync(1);
      expect(onCleared).toHaveBeenCalledTimes(1);
      const clearedState = onCleared.mock.calls[0]![0];
      expect(clearedState.status).toBe('stopped');
      expect(clearedState.currentTrack).toBeNull();
      expect(clearedState.queue).toEqual([]);
      expect(clearedState.positionSec).toBe(0);
      expect(clearedState.activePlaylistTitle).toBeUndefined();
      expect(clearedState.startedBy).toBeUndefined();

      // History was also cleared so previous() cannot revive old tracks
      const afterPrev = mgr.previous(channelId);
      expect(afterPrev.currentTrack).toBeNull();
      expect(afterPrev.status).toBe('stopped');
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears queued tracks after 1 minute even if playback was already paused', async () => {
    vi.useFakeTimers();
    try {
      const mgr = new VoiceMusicManager();
      mgr.play(channelId, trackA);
      mgr.addToQueue(channelId, trackB);
      mgr.pause(channelId);

      expect(mgr.handleEmptyChannel(channelId)?.status).toBe('paused');

      const onCleared = vi.fn();
      expect(mgr.scheduleEmptyChannelClear(channelId, onCleared)).toBe(true);

      await vi.advanceTimersByTimeAsync(EMPTY_CHANNEL_CLEAR_DELAY_MS);
      expect(onCleared).toHaveBeenCalledTimes(1);
      expect(mgr.getState(channelId).currentTrack).toBeNull();
      expect(mgr.getState(channelId).queue).toEqual([]);
      expect(mgr.getState(channelId).status).toBe('stopped');
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels the 1-minute clear timer when cancelEmptyChannelTimer is called or shouldClear returns false', async () => {
    vi.useFakeTimers();
    try {
      const mgr = new VoiceMusicManager();
      mgr.play(channelId, trackA);
      mgr.addToQueue(channelId, trackB);
      mgr.handleEmptyChannel(channelId);

      const onClearedCancelled = vi.fn();
      mgr.scheduleEmptyChannelClear(channelId, onClearedCancelled);
      await vi.advanceTimersByTimeAsync(30_000);
      mgr.cancelEmptyChannelTimer(channelId);
      await vi.advanceTimersByTimeAsync(EMPTY_CHANNEL_CLEAR_DELAY_MS);

      expect(onClearedCancelled).not.toHaveBeenCalled();
      expect(mgr.getState(channelId).currentTrack?.id).toBe('track-a');
      expect(mgr.getState(channelId).queue.map((t) => t.id)).toEqual(['track-b']);

      const onClearedGuarded = vi.fn();
      mgr.scheduleEmptyChannelClear(channelId, onClearedGuarded, () => false);
      await vi.advanceTimersByTimeAsync(EMPTY_CHANNEL_CLEAR_DELAY_MS);

      expect(onClearedGuarded).not.toHaveBeenCalled();
      expect(mgr.getState(channelId).currentTrack?.id).toBe('track-a');
      expect(mgr.getState(channelId).queue.map((t) => t.id)).toEqual(['track-b']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('YouTube URL support & custom tracks', () => {
  it('parses various YouTube and YouTube Music URLs correctly', () => {
    expect(parseYouTubeUrl('https://music.youtube.com/watch?v=dQw4w9WgXcQ')?.videoId).toBe(
      'dQw4w9WgXcQ',
    );
    expect(parseYouTubeUrl('https://music.youtube.com/watch?v=dQw4w9WgXcQ&si=1234')?.videoId).toBe(
      'dQw4w9WgXcQ',
    );
    expect(parseYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')?.videoId).toBe(
      'dQw4w9WgXcQ',
    );
    expect(parseYouTubeUrl('https://youtu.be/dQw4w9WgXcQ')?.videoId).toBe('dQw4w9WgXcQ');
    expect(parseYouTubeUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ')?.videoId).toBe(
      'dQw4w9WgXcQ',
    );
    expect(parseYouTubeUrl('dQw4w9WgXcQ')?.videoId).toBe('dQw4w9WgXcQ');
    expect(parseYouTubeUrl('https://example.com/not-youtube')).toBeNull();
    expect(parseYouTubeUrl('just a random phrase')).toBeNull();
  });

  it('builds YouTube track DTO with proper metadata and fallback', () => {
    const track = buildYouTubeTrackDTO('dQw4w9WgXcQ', {
      title: 'Never Gonna Give You Up',
      artist: 'Rick Astley',
    });
    expect(track.id).toBe('yt-dQw4w9WgXcQ');
    expect(track.sourceType).toBe('youtube');
    expect(track.title).toBe('Never Gonna Give You Up');
    expect(track.artist).toBe('Rick Astley');
    expect(track.mimeType).toBe('audio/youtube');
    expect(track.sourceUrl).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(track.thumbnailUrl).toBe('https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
  });

  it('resolves and registers YouTube tracks into MusicLibraryService', async () => {
    const lib = new MusicLibraryService(TEST_MUSIC_DIR);
    const resolved = await resolveMusicTrack(
      { url: 'https://music.youtube.com/watch?v=dQw4w9WgXcQ' },
      lib,
    );
    expect(resolved).not.toBeNull();
    expect(resolved!.id).toBe('yt-dQw4w9WgXcQ');
    expect(resolved!.sourceType).toBe('youtube');
    expect(lib.getTrack('yt-dQw4w9WgXcQ')).toBeDefined();
    expect(lib.resolveTrackPath('yt-dQw4w9WgXcQ')).toBeNull(); // External stream, not a file on disk
  });

  it('resolves metadata even when trackId is passed alongside url or oEmbed is blocked', async () => {
    const lib = new MusicLibraryService(TEST_MUSIC_DIR);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const target = String(input);
      if (target.includes('/oembed')) {
        return new Response(
          JSON.stringify({ title: 'Midnight City', author_name: 'M83 - Topic' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        '<html><script>var ytInitialPlayerResponse = {"videoDetails":{"videoId":"PdF7Ssm6tEU","title":"Midnight City","lengthSeconds":"243","author":"M83 - Topic"}};</script></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      );
    });

    try {
      // Previously passing trackId alongside url short-circuited to "YouTube Track (PdF7Ssm6tEU)"
      const resolved = await resolveMusicTrack(
        {
          url: 'https://music.youtube.com/watch?v=PdF7Ssm6tEU&si=awyUxtizA0is54p7',
          trackId: 'yt-PdF7Ssm6tEU',
        },
        lib,
      );
      expect(resolved?.title).toBe('Midnight City');
      expect(resolved?.artist).toBe('M83');
      expect(resolved?.durationSec).toBe(243);

      // Should not overwrite resolved track when a placeholder DTO is sent later
      const preserved = await resolveMusicTrack(
        {
          track: buildYouTubeTrackDTO('PdF7Ssm6tEU'),
          url: 'https://music.youtube.com/watch?v=PdF7Ssm6tEU',
        },
        lib,
      );
      expect(preserved?.title).toBe('Midnight City');
      expect(preserved?.artist).toBe('M83');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('falls back to watch-page metadata when oEmbed returns 401/403', async () => {
    const lib = new MusicLibraryService(TEST_MUSIC_DIR);
    // Pre-seed with a placeholder entry to verify it gets upgraded when resolved
    lib.registerCustomTrack(buildYouTubeTrackDTO('PdF7Ssm6tEU'));

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const target = String(input);
      if (target.includes('/oembed')) {
        return new Response('Unauthorized', { status: 401 });
      }
      return new Response(
        '<html><head><meta name="title" content="Starlight &amp; Echoes"></head><body><script>var ytInitialPlayerResponse = {"videoDetails":{"videoId":"PdF7Ssm6tEU","title":"Starlight & Echoes","lengthSeconds":"195","author":"Synth Artist - Topic"}};</script></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } },
      );
    });

    try {
      const resolved = await resolveMusicTrack(
        { url: 'https://music.youtube.com/watch?v=PdF7Ssm6tEU' },
        lib,
      );
      expect(resolved?.title).toBe('Starlight & Echoes');
      expect(resolved?.artist).toBe('Synth Artist');
      expect(resolved?.durationSec).toBe(195);
    } finally {
      fetchSpy.mockRestore();
    }

    const htmlMeta = extractYouTubeWatchPageMeta(
      '<meta name="title" content="Ocean &amp; Sky"><link itemprop="name" content="Wave Band"><meta itemprop="duration" content="PT3M42S">',
    );
    expect(htmlMeta).toEqual({
      title: 'Ocean & Sky',
      artist: 'Wave Band',
      durationSec: 222,
    });
  });

  it('detects and parses YouTube Playlist URLs and IDs', () => {
    const plUrl1 = 'https://music.youtube.com/playlist?list=PLbpi6ZahtOH6Blw3RGYpWkSByi_T7Rygb';
    expect(isYouTubePlaylistUrl(plUrl1)).toBe(true);
    expect(parseYouTubePlaylistId(plUrl1)).toBe('PLbpi6ZahtOH6Blw3RGYpWkSByi_T7Rygb');
    expect(parseYouTubeUrl(plUrl1)?.isPlaylist).toBe(true);
    expect(parseYouTubeUrl(plUrl1)?.videoId).toBeUndefined();

    const plUrl2 = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLbpi6ZahtOH6Blw3RGYpWkSByi_T7Rygb';
    expect(isYouTubePlaylistUrl(plUrl2)).toBe(true);
    expect(parseYouTubeUrl(plUrl2)?.isPlaylist).toBe(true);
    expect(parseYouTubeUrl(plUrl2)?.videoId).toBe('dQw4w9WgXcQ');
    expect(parseYouTubeUrl(plUrl2)?.listId).toBe('PLbpi6ZahtOH6Blw3RGYpWkSByi_T7Rygb');

    const directListId = 'PLbpi6ZahtOH6Blw3RGYpWkSByi_T7Rygb';
    expect(parseYouTubePlaylistId(directListId)).toBe('PLbpi6ZahtOH6Blw3RGYpWkSByi_T7Rygb');
  });

  it('plays playlist and batches tracks into queue accurately', () => {
    const mgr = new VoiceMusicManager();
    const tracks: VoiceMusicTrackDTO[] = [
      buildYouTubeTrackDTO('vid-1', { title: 'Track 1' }),
      buildYouTubeTrackDTO('vid-2', { title: 'Track 2' }),
      buildYouTubeTrackDTO('vid-3', { title: 'Track 3' }),
    ];

    // Play playlist
    const st1 = mgr.playPlaylist('test-channel', tracks, { id: 'u1', name: 'Alice' });
    expect(st1.status).toBe('playing');
    expect(st1.currentTrack?.id).toBe('yt-vid-1');
    expect(st1.queue.length).toBe(2);
    expect(st1.queue[0]?.id).toBe('yt-vid-2');
    expect(st1.queue[1]?.id).toBe('yt-vid-3');

    // Add additional tracks to queue
    const moreTracks: VoiceMusicTrackDTO[] = [
      buildYouTubeTrackDTO('vid-4', { title: 'Track 4' }),
      buildYouTubeTrackDTO('vid-5', { title: 'Track 5' }),
    ];
    const st2 = mgr.addTracksToQueue('test-channel', moreTracks);
    expect(st2.queue.length).toBe(4);
    expect(st2.queue[2]?.id).toBe('yt-vid-4');
    expect(st2.queue[3]?.id).toBe('yt-vid-5');
  });

  it('supports playlistTitle and queue shuffling without interrupting playback', () => {
    const mgr = new VoiceMusicManager();
    const tracks: VoiceMusicTrackDTO[] = [
      buildYouTubeTrackDTO('vid-1', { title: 'Track 1' }),
      buildYouTubeTrackDTO('vid-2', { title: 'Track 2' }),
      buildYouTubeTrackDTO('vid-3', { title: 'Track 3' }),
      buildYouTubeTrackDTO('vid-4', { title: 'Track 4' }),
    ];

    const st = mgr.playPlaylist('test-channel', tracks, { id: 'u1', name: 'Alice' }, undefined, 'Lo-Fi Chill');
    expect(st.activePlaylistTitle).toBe('Lo-Fi Chill');
    expect(st.currentTrack?.title).toBe('Track 1');
    expect(st.queue.length).toBe(3);

    // Shuffle queue
    const shuffled = mgr.shuffleQueue('test-channel');
    expect(shuffled.activePlaylistTitle).toBe('Lo-Fi Chill');
    expect(shuffled.currentTrack?.title).toBe('Track 1');
    expect(shuffled.queue.length).toBe(3);

    // Stop clears activePlaylistTitle
    const stopped = mgr.stop('test-channel');
    expect(stopped.activePlaylistTitle).toBeUndefined();
    expect(stopped.status).toBe('stopped');
  });

  it('resolves custom playlists from database and enforces access permissions', async () => {
    const mockPrisma = {
      playlist: {
        findUnique: async ({ where }: any) => {
          if (where.id === 'pl-private') {
            return {
              id: 'pl-private',
              name: 'Private Playlist',
              userId: 'user-1',
              isGuildShared: false,
              tracks: [
                {
                  trackId: 'track-1',
                  title: 'Song 1',
                  artist: 'Artist 1',
                  album: null,
                  filename: 'song1.mp3',
                  durationSec: 200,
                  sizeBytes: 1000n,
                  mimeType: 'audio/mpeg',
                  sourceType: 'local',
                  sourceUrl: null,
                  thumbnailUrl: null,
                  position: 0,
                },
              ],
            };
          }
          if (where.id === 'pl-shared') {
            return {
              id: 'pl-shared',
              name: 'Shared Vibes',
              userId: 'user-1',
              isGuildShared: true,
              tracks: [
                {
                  trackId: 'yt-abc',
                  title: 'YouTube Track',
                  artist: 'YT Artist',
                  album: null,
                  filename: null,
                  durationSec: 180,
                  sizeBytes: 0n,
                  mimeType: 'audio/youtube',
                  sourceType: 'youtube',
                  sourceUrl: 'https://youtube.com/watch?v=abc',
                  thumbnailUrl: null,
                  position: 0,
                },
              ],
            };
          }
          return null;
        },
      },
    };

    // Owner can access private playlist
    const res1 = await resolveCustomPlaylistTracks('pl-private', mockPrisma as any, 'user-1');
    expect(res1).not.toBeNull();
    expect(res1?.title).toBe('Private Playlist');
    expect(res1?.tracks.length).toBe(1);
    expect(res1?.tracks[0]?.id).toBe('track-1');

    // Non-owner cannot access private playlist
    const res2 = await resolveCustomPlaylistTracks('pl-private', mockPrisma as any, 'user-2');
    expect(res2).toBeNull();

    // Non-owner CAN access guild-shared playlist
    const res3 = await resolveCustomPlaylistTracks('pl-shared', mockPrisma as any, 'user-2');
    expect(res3).not.toBeNull();
    expect(res3?.title).toBe('Shared Vibes');
    expect(res3?.tracks[0]?.sourceType).toBe('youtube');
  });

  it('detects duplicate songs by id, filename, or sourceUrl', () => {
    const existing = [
      { trackId: 'local-123', filename: 'song1.mp3', sourceUrl: null },
      { trackId: 'yt-xyz', filename: null, sourceUrl: 'https://youtube.com/watch?v=xyz' },
    ];
    const existingTrackIds = new Set(existing.map((t) => t.trackId));
    const existingFilenames = new Set(existing.map((t) => t.filename?.toLowerCase()).filter(Boolean));
    const existingSourceUrls = new Set(existing.map((t) => t.sourceUrl?.toLowerCase()).filter(Boolean));

    const isDuplicate = (t: Partial<VoiceMusicTrackDTO>) => {
      if (t.id && existingTrackIds.has(t.id)) return true;
      if (t.filename && existingFilenames.has(t.filename.toLowerCase())) return true;
      if (t.sourceUrl && existingSourceUrls.has(t.sourceUrl.trim().toLowerCase())) return true;
      return false;
    };

    // Duplicate by trackId
    expect(isDuplicate({ id: 'local-123', title: 'Song 1' })).toBe(true);

    // Duplicate by filename (case-insensitive)
    expect(isDuplicate({ id: 'different-id', filename: 'SONG1.MP3', title: 'Song 1' })).toBe(true);

    // Duplicate by YouTube sourceUrl
    expect(isDuplicate({ id: 'yt-other', sourceUrl: 'https://youtube.com/watch?v=xyz' })).toBe(true);

    // Non-duplicate new track
    expect(isDuplicate({ id: 'local-456', filename: 'song2.mp3', title: 'Song 2' })).toBe(false);
  });

  it('eliminates client-server clock skew using local reference timestamps', () => {
    // Simulate server state where track just started (positionSec: 0, updatedAt on server)
    const serverTimestamp = 1000000;
    const track: VoiceMusicTrackDTO = {
      id: 'track-skew',
      title: 'Sync Test',
      artist: 'Sync Artist',
      durationSec: 180,
      filename: 'sync.mp3',
      sizeBytes: 1000,
      mimeType: 'audio/mpeg',
    };

    const state = {
      channelId: 'channel-test',
      currentTrack: track,
      status: 'playing' as const,
      positionSec: 0,
      updatedAt: serverTimestamp,
      queue: [],
    };

    // Simulate Remote Client whose clock is 22 seconds ahead of server (clock skew = +22s)
    const remoteClientClockOffsetMs = 22000;
    const clientReceiveTimestamp = serverTimestamp + remoteClientClockOffsetMs; // Client's Date.now() when packet arrives

    // Without fix: comparing client's Date.now() with server's updatedAt caused +22s jump every time
    const buggyElapsed = (clientReceiveTimestamp - state.updatedAt) / 1000;
    expect(buggyElapsed).toBe(22); // Replicates the user's bug!

    // With fix: attaching localUpdatedAt on client receipt
    const stateWithLocalReceipt = {
      ...state,
      localUpdatedAt: clientReceiveTimestamp,
    };

    const computePlaybackPosition = (st: typeof stateWithLocalReceipt, nowMs: number) => {
      if (st.status !== 'playing' || !st.currentTrack) return st.positionSec;
      const baseline = st.localUpdatedAt ?? st.updatedAt;
      const elapsed = Math.max(0, (nowMs - baseline) / 1000);
      return Math.min(st.currentTrack.durationSec, Math.max(0, st.positionSec + elapsed));
    };

    // Upon arrival, the track starts at 0s, not 22s!
    expect(computePlaybackPosition(stateWithLocalReceipt, clientReceiveTimestamp)).toBe(0);

    // After 10 real seconds have elapsed on client clock:
    expect(computePlaybackPosition(stateWithLocalReceipt, clientReceiveTimestamp + 10000)).toBe(10);
  });

  it('safely clamps negative, zero, and NaN seek positions without desync or errors', () => {
    const manager = new VoiceMusicManager();
    const channelId = 'channel-clamp-test';
    const track: VoiceMusicTrackDTO = {
      id: 'track-clamp',
      title: 'Clamp Test',
      artist: 'Artist',
      durationSec: 100,
      filename: 'song.mp3',
      sizeBytes: 1000,
      mimeType: 'audio/mpeg',
    };

    manager.play(channelId, track);

    // Negative position (e.g. dragged past origin to the left) should clamp to 0
    const stateNeg = manager.seek(channelId, -15);
    expect(stateNeg.positionSec).toBe(0);

    // Zero position
    const stateZero = manager.seek(channelId, 0);
    expect(stateZero.positionSec).toBe(0);

    // NaN position
    const stateNan = manager.seek(channelId, NaN as any);
    expect(stateNan.positionSec).toBe(0);

    // Position beyond duration should clamp to durationSec - 1
    const stateOver = manager.seek(channelId, 250);
    expect(stateOver.positionSec).toBe(99);
  });
});

describe('executeMusicCommand RBAC enforcement', () => {
  const track: VoiceMusicTrackDTO = {
    id: 'local-track-1',
    title: 'Test Track',
    artist: 'Test Artist',
    durationSec: 180,
    filename: 'test.mp3',
    sizeBytes: 1024,
    mimeType: 'audio/mpeg',
  };

  function makeMockContext(managerUserIds: string[] = []) {
    const music = new VoiceMusicManager();
    const channel: ChannelDTO = {
      id: 'channel-voice-1',
      categoryId: 'cat-1',
      name: 'voice-lounge',
      topic: 'Stage',
      type: 'VOICE_STAGE',
      position: 0,
      isPrivate: false,
      allowAiAgents: true,
      participantIds: [],
      managerUserIds,
    };

    const voiceStates = new Map<string, { channelId: string }>([
      ['user-member', { channelId: channel.id }],
      ['user-dj', { channelId: channel.id }],
      ['user-host', { channelId: channel.id }],
    ]);

    const published: Array<{ op: string; d: unknown }> = [];

    const ctx = {
      guild: {
        getChannelDTO: vi.fn().mockResolvedValue(channel),
        channelAudience: vi.fn().mockReturnValue({ type: 'all' }),
      },
      voice: {
        getUserState: (uid: string) => voiceStates.get(uid),
      },
      music,
      musicLib: {
        getTrack: (id: string) => (id === track.id ? track : undefined),
        registerCustomTrack: vi.fn(),
        updateTrackDuration: vi.fn(),
      },
      bus: {
        publish: vi.fn(async (event: { op: string; d: unknown }) => {
          published.push(event);
        }),
      },
      prisma: {
        playlistTrack: {
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        user: {
          findUnique: vi.fn().mockResolvedValue({ displayName: 'Member' }),
        },
      },
    } as any;

    return { ctx, music, channel, published, voiceStates };
  }

  it('blocks default members without MANAGE_VOICE_MUSIC from all music commands including track_end and sync_duration', async () => {
    const { ctx, music, channel } = makeMockContext();
    music.play(channel.id, track, { id: 'admin', name: 'Admin' });
    music.addToQueue(channel.id, { ...track, id: 'local-track-2', title: 'Next Track' });

    const forbiddenActions = [
      { action: 'pause' as const },
      { action: 'resume' as const },
      { action: 'skip' as const },
      { action: 'previous' as const },
      { action: 'stop' as const },
      { action: 'seek' as const, positionSec: 30 },
      { action: 'shuffle' as const },
      { action: 'queue_add' as const, trackId: track.id },
      { action: 'play' as const, trackId: track.id },
      { action: 'track_end' as const, trackId: track.id },
      { action: 'sync_duration' as const, trackId: track.id, durationSec: 200 },
    ];

    for (const command of forbiddenActions) {
      await expect(
        executeMusicCommand(ctx, {
          userId: 'user-member',
          roleIds: ['role-member'],
          permissions: DEFAULT_INITIATE_PERMISSIONS,
          userDisplayName: 'Regular Member',
          channelId: channel.id,
          command,
          requireVoiceMembership: true,
        }),
      ).rejects.toMatchObject({
        code: 'MISSING_PERMISSION',
        httpStatus: 403,
      } satisfies Partial<MusicCommandError>);
    }

    // State must remain completely unchanged
    expect(music.getState(channel.id).currentTrack?.id).toBe(track.id);
    expect(music.getState(channel.id).status).toBe('playing');
    expect(music.getState(channel.id).queue).toHaveLength(1);
  });

  it('allows members with MANAGE_VOICE_MUSIC when connected to the voice room and blocks when disconnected', async () => {
    const { ctx, channel, published } = makeMockContext();
    const djPerms = DEFAULT_INITIATE_PERMISSIONS | Permissions.MANAGE_VOICE_MUSIC;

    await expect(
      executeMusicCommand(ctx, {
        userId: 'user-outside',
        roleIds: ['role-dj'],
        permissions: djPerms,
        userDisplayName: 'Outside DJ',
        channelId: channel.id,
        command: { action: 'play', trackId: track.id },
        requireVoiceMembership: true,
      }),
    ).rejects.toMatchObject({
      code: 'NOT_IN_CHANNEL',
      httpStatus: 403,
    });

    const played = await executeMusicCommand(ctx, {
      userId: 'user-dj',
      roleIds: ['role-dj'],
      permissions: djPerms,
      userDisplayName: 'DJ Member',
      channelId: channel.id,
      command: { action: 'play', trackId: track.id },
      requireVoiceMembership: true,
    });
    expect(played.status).toBe('playing');

    const paused = await executeMusicCommand(ctx, {
      userId: 'user-dj',
      roleIds: ['role-dj'],
      permissions: djPerms,
      userDisplayName: 'DJ Member',
      channelId: channel.id,
      command: { action: 'pause' },
      requireVoiceMembership: true,
    });
    expect(paused.status).toBe('paused');

    const synced = await executeMusicCommand(ctx, {
      userId: 'user-dj',
      roleIds: ['role-dj'],
      permissions: djPerms,
      userDisplayName: 'DJ Member',
      channelId: channel.id,
      command: { action: 'sync_duration', trackId: track.id, durationSec: 215 },
      requireVoiceMembership: true,
    });
    expect(synced.currentTrack?.durationSec).toBe(215);

    const ended = await executeMusicCommand(ctx, {
      userId: 'user-dj',
      roleIds: ['role-dj'],
      permissions: djPerms,
      userDisplayName: 'DJ Member',
      channelId: channel.id,
      command: { action: 'track_end', trackId: track.id },
      requireVoiceMembership: true,
    });
    expect(ended.status).toBe('stopped');
    expect(published.some((p) => p.op === 'VOICE_MUSIC_UPDATE')).toBe(true);
  });

  it('allows designated Stage Hosts to control music without guild-wide MANAGE_VOICE_MUSIC', async () => {
    const { ctx, channel } = makeMockContext(['user-host']);

    const played = await executeMusicCommand(ctx, {
      userId: 'user-host',
      roleIds: ['role-member'],
      permissions: DEFAULT_INITIATE_PERMISSIONS,
      userDisplayName: 'Stage Host',
      channelId: channel.id,
      command: { action: 'play', trackId: track.id },
      requireVoiceMembership: true,
    });
    expect(played.status).toBe('playing');

    const ended = await executeMusicCommand(ctx, {
      userId: 'user-host',
      roleIds: ['role-member'],
      permissions: DEFAULT_INITIATE_PERMISSIONS,
      userDisplayName: 'Stage Host',
      channelId: channel.id,
      command: { action: 'track_end', trackId: track.id },
      requireVoiceMembership: true,
    });
    expect(ended.status).toBe('stopped');
  });

  it('blocks ADMINISTRATOR and designated Stage Hosts when not connected to the target voice channel', async () => {
    const { ctx, music, channel, voiceStates } = makeMockContext([
      'user-host-outside',
      'user-host-other-room',
    ]);
    voiceStates.set('user-admin-other-room', { channelId: 'channel-voice-2' });
    voiceStates.set('user-host-other-room', { channelId: 'channel-voice-2' });

    music.play(channel.id, track, { id: 'admin', name: 'Admin' });
    music.addToQueue(channel.id, { ...track, id: 'local-track-2', title: 'Next Track' });

    const callers = [
      { userId: 'user-admin-outside', permissions: Permissions.ADMINISTRATOR, name: 'Outside Admin' },
      { userId: 'user-admin-other-room', permissions: Permissions.ADMINISTRATOR, name: 'Other Room Admin' },
      { userId: 'user-host-outside', permissions: DEFAULT_INITIATE_PERMISSIONS, name: 'Outside Host' },
      { userId: 'user-host-other-room', permissions: DEFAULT_INITIATE_PERMISSIONS, name: 'Other Room Host' },
    ];

    for (const caller of callers) {
      await expect(
        executeMusicCommand(ctx, {
          userId: caller.userId,
          roleIds: ['role-member'],
          permissions: caller.permissions,
          userDisplayName: caller.name,
          channelId: channel.id,
          command: { action: 'pause' },
          requireVoiceMembership: true,
        }),
      ).rejects.toMatchObject({
        code: 'NOT_IN_CHANNEL',
        httpStatus: 403,
      } satisfies Partial<MusicCommandError>);
    }

    expect(music.getState(channel.id).status).toBe('playing');
    expect(music.getState(channel.id).queue).toHaveLength(1);
  });

  it('queues a batch of filtered local tracks in one command without polluting recent streams', async () => {
    const local1: VoiceMusicTrackDTO = {
      id: 'local-1',
      title: 'First Filtered',
      artist: 'Artist 1',
      genre: 'Synthwave',
      folder: 'Synth',
      filename: 'first.mp3',
      durationSec: 120,
      sizeBytes: 1024,
      mimeType: 'audio/mpeg',
      sourceType: 'local',
    };
    const local2: VoiceMusicTrackDTO = {
      id: 'local-2',
      title: 'Second Filtered',
      artist: 'Artist 2',
      genre: 'Synthwave',
      folder: 'Synth',
      filename: 'second.mp3',
      durationSec: 150,
      sizeBytes: 2048,
      mimeType: 'audio/mpeg',
      sourceType: 'local',
    };

    const lib = new MusicLibraryService(TEST_MUSIC_DIR);
    await lib.init();
    const { ctx, channel } = makeMockContext(['user-host']);
    (ctx as unknown as { musicLib: MusicLibraryService }).musicLib = lib;

    const firstBatch = await executeMusicCommand(ctx, {
      userId: 'user-host',
      roleIds: ['role-member'],
      permissions: DEFAULT_INITIATE_PERMISSIONS,
      userDisplayName: 'Stage Host',
      channelId: channel.id,
      command: {
        action: 'queue_add',
        tracks: [local1, local2],
      },
      requireVoiceMembership: true,
    });

    expect(firstBatch.status).toBe('playing');
    expect(firstBatch.currentTrack?.id).toBe('local-1');
    expect(firstBatch.queue.map((t) => t.id)).toEqual(['local-2']);
    expect(lib.getRecentCount()).toBe(0);
  });

  it('plays a queued track immediately via queue_play and reorders queue via queue_reorder', async () => {
    const t1: VoiceMusicTrackDTO = {
      id: 'q-1',
      title: 'Track 1',
      artist: 'Artist 1',
      filename: 't1.mp3',
      durationSec: 120,
      sizeBytes: 1000,
      mimeType: 'audio/mpeg',
      sourceType: 'local',
    };
    const t2: VoiceMusicTrackDTO = {
      id: 'q-2',
      title: 'Track 2',
      artist: 'Artist 2',
      filename: 't2.mp3',
      durationSec: 130,
      sizeBytes: 1000,
      mimeType: 'audio/mpeg',
      sourceType: 'local',
    };
    const t3: VoiceMusicTrackDTO = {
      id: 'q-3',
      title: 'Track 3',
      artist: 'Artist 3',
      filename: 't3.mp3',
      durationSec: 140,
      sizeBytes: 1000,
      mimeType: 'audio/mpeg',
      sourceType: 'local',
    };
    const t4: VoiceMusicTrackDTO = {
      id: 'q-4',
      title: 'Track 4',
      artist: 'Artist 4',
      filename: 't4.mp3',
      durationSec: 150,
      sizeBytes: 1000,
      mimeType: 'audio/mpeg',
      sourceType: 'local',
    };

    const { ctx, channel, music } = makeMockContext(['user-host']);
    music.playPlaylist(channel.id, [t1, t2, t3, t4], { id: 'user-host', name: 'Stage Host' });

    expect(music.getState(channel.id).currentTrack?.id).toBe('q-1');
    expect(music.getState(channel.id).queue.map((t) => t.id)).toEqual(['q-2', 'q-3', 'q-4']);

    const reordered = await executeMusicCommand(ctx, {
      userId: 'user-host',
      roleIds: ['role-member'],
      permissions: DEFAULT_INITIATE_PERMISSIONS,
      userDisplayName: 'Stage Host',
      channelId: channel.id,
      command: {
        action: 'queue_reorder',
        fromIndex: 2,
        toIndex: 0,
      },
      requireVoiceMembership: true,
    });

    expect(reordered.queue.map((t) => t.id)).toEqual(['q-4', 'q-2', 'q-3']);

    const playedFromQueue = await executeMusicCommand(ctx, {
      userId: 'user-host',
      roleIds: ['role-member'],
      permissions: DEFAULT_INITIATE_PERMISSIONS,
      userDisplayName: 'Stage Host',
      channelId: channel.id,
      command: {
        action: 'queue_play',
        trackId: 'q-3',
        index: 2,
      },
      requireVoiceMembership: true,
    });

    expect(playedFromQueue.status).toBe('playing');
    expect(playedFromQueue.currentTrack?.id).toBe('q-3');
    expect(playedFromQueue.queue.map((t) => t.id)).toEqual(['q-4', 'q-2']);
  });
});

describe('Personal playlist ownership protection', () => {
  const sampleTrack: VoiceMusicTrackDTO = {
    id: 'local-track-1',
    title: 'Sample Song',
    artist: 'Sample Artist',
    durationSec: 180,
    filename: 'sample.mp3',
    sizeBytes: 1024,
    mimeType: 'audio/mpeg',
    sourceType: 'local',
  };

  it('assertCanModifyPlaylist blocks everyone except the creator for personal playlists', () => {
    const personal = { userId: 'owner-1', isGuildShared: false };

    expect(() =>
      assertCanModifyPlaylist(personal, 'owner-1', DEFAULT_INITIATE_PERMISSIONS, 'edit'),
    ).not.toThrow();

    expect(() =>
      assertCanModifyPlaylist(personal, 'admin-1', Permissions.ADMINISTRATOR, 'edit'),
    ).toThrow(HttpError);

    expect(() =>
      assertCanModifyPlaylist(personal, 'member-1', DEFAULT_MEMBER_PERMISSIONS, 'delete'),
    ).toThrow(HttpError);

    const shared = { userId: 'owner-1', isGuildShared: true };
    expect(() =>
      assertCanModifyPlaylist(shared, 'member-1', Permissions.MANAGE_VOICE_MUSIC, 'edit'),
    ).not.toThrow();
    expect(() =>
      assertCanModifyPlaylist(shared, 'initiate-1', DEFAULT_INITIATE_PERMISSIONS, 'edit'),
    ).toThrow(HttpError);
  });

  async function buildPlaylistTestServer() {
    const playlists = new Map<string, { id: string; userId: string; isGuildShared: boolean; name: string }>([
      ['pl-personal', { id: 'pl-personal', userId: 'owner-1', isGuildShared: false, name: 'My Private Mix' }],
      ['pl-shared', { id: 'pl-shared', userId: 'owner-1', isGuildShared: true, name: 'Guild Mix' }],
    ]);

    const users = new Map<string, { id: string; displayName: string; permissions: bigint }>([
      ['owner-1', { id: 'owner-1', displayName: 'Owner', permissions: DEFAULT_MEMBER_PERMISSIONS }],
      ['admin-2', { id: 'admin-2', displayName: 'Admin', permissions: Permissions.ADMINISTRATOR }],
      ['member-2', { id: 'member-2', displayName: 'Member', permissions: DEFAULT_MEMBER_PERMISSIONS }],
      ['initiate-2', { id: 'initiate-2', displayName: 'Initiate', permissions: DEFAULT_INITIATE_PERMISSIONS }],
    ]);

    const playlistUpdate = vi.fn(async ({ where, data }: any) => ({
      ...playlists.get(where.id),
      ...data,
    }));
    const playlistDelete = vi.fn(async ({ where }: any) => ({ id: where.id }));
    const playlistTrackCreate = vi.fn(async ({ data }: any) => ({ id: 'pt-new', ...data }));
    const playlistTrackDelete = vi.fn(async ({ where }: any) => ({ id: where.id }));
    const playlistTrackUpdate = vi.fn(async ({ where, data }: any) => ({ id: where.id, ...data }));

    const prismaMock = {
      playlist: {
        findUnique: vi.fn(async ({ where }: any) => {
          const pl = playlists.get(where.id);
          return pl ? { ...pl, tracks: [] } : null;
        }),
        update: playlistUpdate,
        delete: playlistDelete,
      },
      playlistTrack: {
        findFirst: vi.fn(async ({ where }: any) => ({
          id: 'pt-1',
          playlistId: where.playlistId,
          trackId: 'local-track-1',
        })),
        findMany: vi.fn(async () => [{ id: 'pt-1', trackId: 'local-track-1', position: 0 }]),
        deleteMany: vi.fn(async () => ({ count: 0 })),
        createMany: vi.fn(async () => ({ count: 0 })),
        create: playlistTrackCreate,
        delete: playlistTrackDelete,
        update: playlistTrackUpdate,
      },
      $transaction: vi.fn(async (arg: any) => {
        if (typeof arg === 'function') {
          return arg(prismaMock);
        }
        return Promise.all(arg);
      }),
    };

    const ctx = {
      sessions: {
        resolve: async (token?: string) => {
          const u = token ? users.get(token) : undefined;
          return u ? { user: u, sessionId: `sess-${u.id}` } : null;
        },
      },
      guild: {
        getMemberContext: async (userId: string) => {
          const u = users.get(userId);
          return u ? { roleIds: [], permissions: u.permissions } : null;
        },
      },
      musicLib: {
        registerCustomTrack: vi.fn((t) => t),
      },
      prisma: prismaMock,
    } as any;

    const app = Fastify();
    app.decorateRequest('auth', null);
    app.addHook('onRequest', async (req) => {
      (req as any).cookies = {};
    });
    app.setErrorHandler((err: any, _req, reply) => {
      if (err instanceof HttpError) {
        return reply.code(err.statusCode).send({ error: err.message, ...err.extra });
      }
      return reply.code(err.statusCode ?? 500).send({ error: err.message });
    });

    await musicRoutes(app, ctx);
    await app.ready();

    return {
      app,
      spies: {
        playlistUpdate,
        playlistDelete,
        playlistTrackCreate,
        playlistTrackDelete,
        playlistTrackUpdate,
      },
    };
  }

  it('rejects all playlist modification and deletion routes for another user personal playlist even for admins', async () => {
    const { app, spies } = await buildPlaylistTestServer();

    const requests = [
      {
        method: 'PATCH' as const,
        url: '/api/voice/music/playlists/pl-personal',
        payload: { name: 'Hijacked Name', isGuildShared: true },
      },
      {
        method: 'POST' as const,
        url: '/api/voice/music/playlists/pl-personal/resolve-url',
        payload: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
      },
      {
        method: 'DELETE' as const,
        url: '/api/voice/music/playlists/pl-personal',
      },
      {
        method: 'POST' as const,
        url: '/api/voice/music/playlists/pl-personal/tracks',
        payload: { track: sampleTrack },
      },
      {
        method: 'DELETE' as const,
        url: '/api/voice/music/playlists/pl-personal/tracks/pt-1',
      },
      {
        method: 'PUT' as const,
        url: '/api/voice/music/playlists/pl-personal/reorder',
        payload: { trackIds: ['local-track-1'] },
      },
    ];

    for (const actorToken of ['admin-2', 'member-2', 'initiate-2']) {
      for (const reqSpec of requests) {
        const res = await app.inject({
          method: reqSpec.method,
          url: reqSpec.url,
          headers: { authorization: `Bearer ${actorToken}` },
          payload: reqSpec.payload,
        });
        expect(res.statusCode).toBe(403);
      }
    }

    expect(spies.playlistUpdate).not.toHaveBeenCalled();
    expect(spies.playlistDelete).not.toHaveBeenCalled();
    expect(spies.playlistTrackCreate).not.toHaveBeenCalled();
    expect(spies.playlistTrackDelete).not.toHaveBeenCalled();
    expect(spies.playlistTrackUpdate).not.toHaveBeenCalled();

    // Owner CAN still edit and delete their own personal playlist
    const ownerPatch = await app.inject({
      method: 'PATCH',
      url: '/api/voice/music/playlists/pl-personal',
      headers: { authorization: 'Bearer owner-1' },
      payload: { name: 'Renamed By Owner' },
    });
    expect(ownerPatch.statusCode).toBe(200);

    const ownerDelete = await app.inject({
      method: 'DELETE',
      url: '/api/voice/music/playlists/pl-personal',
      headers: { authorization: 'Bearer owner-1' },
    });
    expect(ownerDelete.statusCode).toBe(200);

    await app.close();
  });

  it('still allows MANAGE_VOICE_MUSIC users to moderate guild-shared playlists while blocking initiates', async () => {
    const { app } = await buildPlaylistTestServer();

    const initiateRes = await app.inject({
      method: 'PATCH',
      url: '/api/voice/music/playlists/pl-shared',
      headers: { authorization: 'Bearer initiate-2' },
      payload: { name: 'Unauthorized Edit' },
    });
    expect(initiateRes.statusCode).toBe(403);

    const djRes = await app.inject({
      method: 'PATCH',
      url: '/api/voice/music/playlists/pl-shared',
      headers: { authorization: 'Bearer member-2' },
      payload: { name: 'Moderated Guild Mix' },
    });
    expect(djRes.statusCode).toBe(200);

    await app.close();
  });
});
