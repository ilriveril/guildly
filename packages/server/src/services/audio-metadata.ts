import { open, type FileHandle } from 'node:fs/promises';

export interface ExtractedAudioMetadata {
  title?: string;
  artist?: string;
  album?: string;
  genre?: string;
}

const MAX_TAG_BYTES = 16 * 1024 * 1024;

// Standard ID3v1 genres (0–147) used by ID3v1, ID3v2 TCON numeric references, and MP4 gnre atoms.
const ID3V1_GENRES: readonly string[] = [
  'Blues', 'Classic Rock', 'Country', 'Dance', 'Disco', 'Funk', 'Grunge', 'Hip-Hop',
  'Jazz', 'Metal', 'New Age', 'Oldies', 'Other', 'Pop', 'R&B', 'Rap',
  'Reggae', 'Rock', 'Techno', 'Industrial', 'Alternative', 'Ska', 'Death Metal', 'Pranks',
  'Soundtrack', 'Euro-Techno', 'Ambient', 'Trip-Hop', 'Vocal', 'Jazz+Funk', 'Fusion', 'Trance',
  'Classical', 'Instrumental', 'Acid', 'House', 'Game', 'Sound Clip', 'Gospel', 'Noise',
  'AlternRock', 'Bass', 'Soul', 'Punk', 'Space', 'Meditative', 'Instrumental Pop', 'Instrumental Rock',
  'Ethnic', 'Gothic', 'Darkwave', 'Techno-Industrial', 'Electronic', 'Pop-Folk', 'Eurodance', 'Dream',
  'Southern Rock', 'Comedy', 'Cult', 'Gangsta', 'Top 40', 'Christian Rap', 'Pop/Funk', 'Jungle',
  'Native American', 'Cabaret', 'New Wave', 'Psychadelic', 'Rave', 'Showtunes', 'Trailer', 'Lo-Fi',
  'Tribal', 'Acid Punk', 'Acid Jazz', 'Polka', 'Retro', 'Musical', 'Rock & Roll', 'Hard Rock',
  'Folk', 'Folk-Rock', 'National Folk', 'Swing', 'Fast Fusion', 'Bebob', 'Latin', 'Revival',
  'Celtic', 'Bluegrass', 'Avantgarde', 'Gothic Rock', 'Progressive Rock', 'Psychedelic Rock', 'Symphonic Rock', 'Slow Rock',
  'Big Band', 'Chorus', 'Easy Listening', 'Acoustic', 'Humour', 'Speech', 'Chanson', 'Opera',
  'Chamber Music', 'Sonata', 'Symphony', 'Booty Bass', 'Primus', 'Porn Groove', 'Satire', 'Slow Jam',
  'Club', 'Tango', 'Samba', 'Folklore', 'Ballad', 'Power Ballad', 'Rhythmic Soul', 'Freestyle',
  'Duet', 'Punk Rock', 'Drum Solo', 'A capella', 'Euro-House', 'Dance Hall', 'Goa', 'Drum & Bass',
  'Club-House', 'Hardcore', 'Terror', 'Indie', 'BritPop', 'Negerpunk', 'Polsk Punk', 'Beat',
  'Christian Gangsta Rap', 'Heavy Metal', 'Black Metal', 'Crossover', 'Contemporary Christian', 'Christian Rock', 'Merengue', 'Salsa',
  'Thrash Metal', 'Anime', 'JPop', 'Synthpop',
];

/**
 * Extracts embedded text metadata (title, artist, album, genre) from local audio files
 * (MP3 ID3v2/ID3v1, FLAC Vorbis Comment, Ogg Vorbis/Opus, and MP4/M4A ilst).
 */
export async function extractAudioMetadata(
  filePath: string,
  fileSize: number,
): Promise<ExtractedAudioMetadata> {
  if (fileSize < 12) return {};

  let fileHandle: FileHandle | undefined;
  try {
    fileHandle = await open(filePath, 'r');
    const head = Buffer.alloc(Math.min(16, fileSize));
    await fileHandle.read(head, 0, head.length, 0);
    const magic4 = head.subarray(0, 4).toString('ascii');

    if (head.subarray(0, 3).toString('ascii') === 'ID3') {
      const id3v2 = await extractId3v2Metadata(fileHandle, head, fileSize);
      if (hasAnyMetadata(id3v2)) {
        if (!id3v2.genre) {
          const id3v1 = await extractId3v1Metadata(fileHandle, fileSize);
          if (id3v1.genre) id3v2.genre = id3v1.genre;
        }
        return id3v2;
      }
      return await extractId3v1Metadata(fileHandle, fileSize);
    }

    if (magic4 === 'fLaC') {
      return await extractFlacMetadata(fileHandle, fileSize);
    }

    if (magic4 === 'OggS') {
      return await extractOggMetadata(fileHandle, fileSize);
    }

    if (head.subarray(4, 8).toString('ascii') === 'ftyp') {
      return await extractMp4Metadata(fileHandle, fileSize);
    }

    return await extractId3v1Metadata(fileHandle, fileSize);
  } catch {
    return {};
  } finally {
    if (fileHandle) {
      await fileHandle.close().catch(() => undefined);
    }
  }
}

function hasAnyMetadata(meta: ExtractedAudioMetadata): boolean {
  return Boolean(meta.title || meta.artist || meta.album || meta.genre);
}

function cleanTagString(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const cleaned = value.replace(/\0/g, '').trim();
  return cleaned || undefined;
}

function normalizeId3Genre(raw: string | undefined): string | undefined {
  const cleaned = cleanTagString(raw);
  if (!cleaned) return undefined;

  // Handle "(17)Rock" or "(17)" or pure numeric "17"
  const parenWithText = /^\((\d+)\)(.+)$/.exec(cleaned);
  if (parenWithText) {
    const trailing = parenWithText[2]!.trim();
    if (trailing && !trailing.startsWith('(')) {
      return trailing;
    }
  }

  const parenOnly = /^\((\d+)\)$/.exec(cleaned);
  if (parenOnly) {
    const idx = Number.parseInt(parenOnly[1]!, 10);
    return ID3V1_GENRES[idx];
  }

  if (/^\d{1,3}$/.test(cleaned)) {
    const idx = Number.parseInt(cleaned, 10);
    return ID3V1_GENRES[idx];
  }

  return cleaned;
}

function decodeUtf16Be(buf: Buffer): string {
  const evenLen = buf.length - (buf.length % 2);
  const swapped = Buffer.allocUnsafe(evenLen);
  for (let i = 0; i < evenLen; i += 2) {
    swapped[i] = buf[i + 1]!;
    swapped[i + 1] = buf[i]!;
  }
  return swapped.toString('utf16le');
}

function decodeId3TextPayload(payload: Buffer): string | undefined {
  if (payload.length < 2) return undefined;
  const encoding = payload[0]!;
  const body = payload.subarray(1);

  let decoded: string;
  if (encoding === 0) {
    decoded = body.toString('latin1');
  } else if (encoding === 1) {
    if (body.length >= 2 && body[0] === 0xff && body[1] === 0xfe) {
      decoded = body.subarray(2).toString('utf16le');
    } else if (body.length >= 2 && body[0] === 0xfe && body[1] === 0xff) {
      decoded = decodeUtf16Be(body.subarray(2));
    } else {
      decoded = body.toString('utf16le');
    }
  } else if (encoding === 2) {
    decoded = decodeUtf16Be(body);
  } else if (encoding === 3) {
    decoded = body.toString('utf8');
  } else {
    decoded = body.toString('utf8');
  }

  // ID3v2.4 may separate multi-value strings with NUL bytes; keep the first non-empty segment
  const firstSegment = decoded.split('\0').map((s) => s.trim()).find(Boolean);
  return firstSegment || undefined;
}

function readSynchsafe32(buf: Buffer, offset: number): number {
  return (
    ((buf[offset]! & 0x7f) << 21) |
    ((buf[offset + 1]! & 0x7f) << 14) |
    ((buf[offset + 2]! & 0x7f) << 7) |
    (buf[offset + 3]! & 0x7f)
  );
}

function removeUnsynchronisation(buf: Buffer): Buffer {
  const out: number[] = [];
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i]!;
    out.push(b);
    if (b === 0xff && i + 1 < buf.length && buf[i + 1] === 0x00) {
      i++;
    }
  }
  return Buffer.from(out);
}

async function extractId3v2Metadata(
  fileHandle: FileHandle,
  head: Buffer,
  fileSize: number,
): Promise<ExtractedAudioMetadata> {
  const result: ExtractedAudioMetadata = {};
  if (head.length < 10) return result;
  const majorVersion = head[3]!;
  if (majorVersion < 2 || majorVersion > 4) return result;

  const tagFlags = head[5]!;
  const tagSize = readSynchsafe32(head, 6);
  const readSize = Math.min(tagSize, fileSize - 10, MAX_TAG_BYTES);
  if (readSize <= 0) return result;

  const rawTag = Buffer.alloc(readSize);
  await fileHandle.read(rawTag, 0, readSize, 10);

  const isGlobalUnsync = (tagFlags & 0x80) !== 0;
  const tagBuf = isGlobalUnsync && majorVersion < 4 ? removeUnsynchronisation(rawTag) : rawTag;

  let offset = 0;
  if ((tagFlags & 0x40) !== 0 && majorVersion >= 3 && tagBuf.length >= 4) {
    if (majorVersion === 3) {
      offset += 4 + tagBuf.readUInt32BE(0);
    } else {
      offset += readSynchsafe32(tagBuf, 0);
    }
  }

  const isV22 = majorVersion === 2;
  const headerLen = isV22 ? 6 : 10;

  while (offset + headerLen <= tagBuf.length) {
    if (tagBuf[offset] === 0x00) break;

    const frameId = tagBuf.subarray(offset, offset + (isV22 ? 3 : 4)).toString('ascii');
    if (!/^[A-Z0-9]{3,4}$/.test(frameId)) break;

    let frameSize: number;
    let frameFlags = 0;

    if (isV22) {
      frameSize =
        (tagBuf[offset + 3]! << 16) | (tagBuf[offset + 4]! << 8) | tagBuf[offset + 5]!;
    } else if (majorVersion === 4) {
      const synch = readSynchsafe32(tagBuf, offset + 4);
      const raw = tagBuf.readUInt32BE(offset + 4);
      frameSize = synch <= tagBuf.length - (offset + headerLen) ? synch : raw;
      frameFlags = tagBuf.readUInt16BE(offset + 8);
    } else {
      frameSize = tagBuf.readUInt32BE(offset + 4);
      frameFlags = tagBuf.readUInt16BE(offset + 8);
    }

    offset += headerLen;
    if (frameSize <= 0 || offset + frameSize > tagBuf.length) break;

    const isWanted =
      frameId === 'TIT2' ||
      frameId === 'TPE1' ||
      frameId === 'TALB' ||
      frameId === 'TCON' ||
      frameId === 'TT2' ||
      frameId === 'TP1' ||
      frameId === 'TAL' ||
      frameId === 'TCO';

    if (isWanted) {
      let framePayload = tagBuf.subarray(offset, offset + frameSize);
      if (majorVersion === 4) {
        if ((frameFlags & 0x0001) !== 0 && framePayload.length > 4) {
          framePayload = framePayload.subarray(4);
        }
        if ((frameFlags & 0x0002) !== 0 || isGlobalUnsync) {
          framePayload = removeUnsynchronisation(framePayload);
        }
      }

      const text = decodeId3TextPayload(framePayload);
      if (text) {
        if ((frameId === 'TIT2' || frameId === 'TT2') && !result.title) {
          result.title = text;
        } else if ((frameId === 'TPE1' || frameId === 'TP1') && !result.artist) {
          result.artist = text;
        } else if ((frameId === 'TALB' || frameId === 'TAL') && !result.album) {
          result.album = text;
        } else if ((frameId === 'TCON' || frameId === 'TCO') && !result.genre) {
          result.genre = normalizeId3Genre(text);
        }
      }
    }

    offset += frameSize;
  }

  return result;
}

async function extractId3v1Metadata(
  fileHandle: FileHandle,
  fileSize: number,
): Promise<ExtractedAudioMetadata> {
  if (fileSize < 128) return {};
  const buf = Buffer.alloc(128);
  await fileHandle.read(buf, 0, 128, fileSize - 128);
  if (buf.subarray(0, 3).toString('ascii') !== 'TAG') return {};

  const genreIdx = buf[127]!;
  return {
    title: cleanTagString(buf.subarray(3, 33).toString('latin1')),
    artist: cleanTagString(buf.subarray(33, 63).toString('latin1')),
    album: cleanTagString(buf.subarray(63, 93).toString('latin1')),
    genre: genreIdx < ID3V1_GENRES.length ? ID3V1_GENRES[genreIdx] : undefined,
  };
}

function parseVorbisCommentList(buf: Buffer, startPos: number): ExtractedAudioMetadata {
  const result: ExtractedAudioMetadata = {};
  let pos = startPos;
  if (pos + 4 > buf.length) return result;

  const vendorLen = buf.readUInt32LE(pos);
  pos += 4 + vendorLen;
  if (pos + 4 > buf.length) return result;

  const commentCount = buf.readUInt32LE(pos);
  pos += 4;

  let albumArtist: string | undefined;

  for (let i = 0; i < commentCount && pos + 4 <= buf.length; i++) {
    const commentLen = buf.readUInt32LE(pos);
    pos += 4;
    if (commentLen <= 0 || pos + commentLen > buf.length) break;

    const entry = buf.subarray(pos, pos + commentLen).toString('utf8');
    pos += commentLen;

    const eqIdx = entry.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = entry.slice(0, eqIdx).trim().toUpperCase();
    const val = cleanTagString(entry.slice(eqIdx + 1));
    if (!val) continue;

    if (key === 'TITLE' && !result.title) result.title = val;
    else if (key === 'ARTIST' && !result.artist) result.artist = val;
    else if (key === 'ALBUMARTIST' && !albumArtist) albumArtist = val;
    else if (key === 'ALBUM' && !result.album) result.album = val;
    else if (key === 'GENRE' && !result.genre) result.genre = val;
  }

  if (!result.artist && albumArtist) {
    result.artist = albumArtist;
  }

  return result;
}

async function extractFlacMetadata(
  fileHandle: FileHandle,
  fileSize: number,
): Promise<ExtractedAudioMetadata> {
  let offset = 4;
  const blockHeader = Buffer.alloc(4);

  while (offset + 4 <= fileSize) {
    await fileHandle.read(blockHeader, 0, 4, offset);
    const isLast = (blockHeader[0]! & 0x80) !== 0;
    const blockType = blockHeader[0]! & 0x7f;
    const blockSize = (blockHeader[1]! << 16) | (blockHeader[2]! << 8) | blockHeader[3]!;
    offset += 4;

    if (blockSize < 0 || offset + blockSize > fileSize) break;

    if (blockType === 4 && blockSize <= MAX_TAG_BYTES) {
      const blockData = Buffer.alloc(blockSize);
      await fileHandle.read(blockData, 0, blockSize, offset);
      return parseVorbisCommentList(blockData, 0);
    }

    offset += blockSize;
    if (isLast) break;
  }

  return {};
}

async function extractOggMetadata(
  fileHandle: FileHandle,
  fileSize: number,
): Promise<ExtractedAudioMetadata> {
  const readSize = Math.min(fileSize, MAX_TAG_BYTES);
  const buf = Buffer.alloc(readSize);
  await fileHandle.read(buf, 0, readSize, 0);

  let offset = 0;
  let packetChunks: Buffer[] = [];
  let packetIndex = 0;

  while (offset + 27 <= buf.length) {
    if (buf.subarray(offset, offset + 4).toString('ascii') !== 'OggS') break;
    const numSegments = buf[offset + 26]!;
    if (offset + 27 + numSegments > buf.length) break;

    const lacing = buf.subarray(offset + 27, offset + 27 + numSegments);
    let bodyOffset = offset + 27 + numSegments;

    for (let i = 0; i < numSegments; i++) {
      const segLen = lacing[i]!;
      if (bodyOffset + segLen > buf.length) return {};
      packetChunks.push(buf.subarray(bodyOffset, bodyOffset + segLen));
      bodyOffset += segLen;

      if (segLen < 255) {
        if (packetIndex === 1) {
          const packet = Buffer.concat(packetChunks);
          if (packet.length >= 8 && packet.subarray(0, 8).toString('ascii') === 'OpusTags') {
            return parseVorbisCommentList(packet, 8);
          }
          if (
            packet.length >= 7 &&
            packet[0] === 0x03 &&
            packet.subarray(1, 7).toString('ascii') === 'vorbis'
          ) {
            return parseVorbisCommentList(packet, 7);
          }
          return {};
        }
        packetChunks = [];
        packetIndex++;
        if (packetIndex > 1) return {};
      }
    }

    offset = bodyOffset;
  }

  return {};
}

async function readMp4BoxHeader(
  fileHandle: FileHandle,
  offset: number,
  endOffset: number,
): Promise<{ type: string; headerSize: number; boxSize: number } | null> {
  if (offset + 8 > endOffset) return null;
  const hdr = Buffer.alloc(16);
  const readLen = Math.min(16, endOffset - offset);
  await fileHandle.read(hdr, 0, readLen, offset);

  const size32 = hdr.readUInt32BE(0);
  const type = hdr.subarray(4, 8).toString('latin1');

  if (size32 === 0) {
    return { type, headerSize: 8, boxSize: endOffset - offset };
  }
  if (size32 === 1) {
    if (readLen < 16) return null;
    const size64 = Number(hdr.readBigUInt64BE(8));
    if (!Number.isSafeInteger(size64) || size64 < 16) return null;
    return { type, headerSize: 16, boxSize: size64 };
  }
  if (size32 < 8) return null;
  return { type, headerSize: 8, boxSize: size32 };
}

async function findMp4ChildBox(
  fileHandle: FileHandle,
  startOffset: number,
  endOffset: number,
  targetType: string,
): Promise<{ start: number; end: number } | null> {
  let offset = startOffset;
  while (offset + 8 <= endOffset) {
    const box = await readMp4BoxHeader(fileHandle, offset, endOffset);
    if (!box || offset + box.boxSize > endOffset) break;
    if (box.type === targetType) {
      return {
        start: offset + box.headerSize,
        end: offset + box.boxSize,
      };
    }
    offset += box.boxSize;
  }
  return null;
}

async function readMp4DataText(
  fileHandle: FileHandle,
  atomStart: number,
  atomEnd: number,
): Promise<{ typeIndicator: number; payload: Buffer } | null> {
  const dataBox = await findMp4ChildBox(fileHandle, atomStart, atomEnd, 'data');
  if (!dataBox) return null;
  const payloadStart = dataBox.start + 8;
  const payloadSize = dataBox.end - payloadStart;
  if (payloadSize <= 0 || payloadSize > MAX_TAG_BYTES) return null;

  const typeHeader = Buffer.alloc(4);
  await fileHandle.read(typeHeader, 0, 4, dataBox.start);
  const typeIndicator = typeHeader.readUInt32BE(0) & 0x00ffffff;

  const payload = Buffer.alloc(payloadSize);
  await fileHandle.read(payload, 0, payloadSize, payloadStart);
  return { typeIndicator, payload };
}

function decodeMp4TextPayload(typeIndicator: number, payload: Buffer): string | undefined {
  if (typeIndicator === 2) {
    return cleanTagString(decodeUtf16Be(payload));
  }
  return cleanTagString(payload.toString('utf8'));
}

async function extractMp4Metadata(
  fileHandle: FileHandle,
  fileSize: number,
): Promise<ExtractedAudioMetadata> {
  const result: ExtractedAudioMetadata = {};
  const moov = await findMp4ChildBox(fileHandle, 0, fileSize, 'moov');
  if (!moov) return result;

  const udta = await findMp4ChildBox(fileHandle, moov.start, moov.end, 'udta');
  if (!udta) return result;

  const meta = await findMp4ChildBox(fileHandle, udta.start, udta.end, 'meta');
  if (!meta || meta.start + 4 > meta.end) return result;

  const ilst = await findMp4ChildBox(fileHandle, meta.start + 4, meta.end, 'ilst');
  if (!ilst) return result;

  let offset = ilst.start;
  while (offset + 8 <= ilst.end) {
    const box = await readMp4BoxHeader(fileHandle, offset, ilst.end);
    if (!box || offset + box.boxSize > ilst.end) break;

    const childStart = offset + box.headerSize;
    const childEnd = offset + box.boxSize;

    if (box.type === '\xa9nam' || box.type === '\xa9ART' || box.type === '\xa9alb' || box.type === '\xa9gen') {
      const data = await readMp4DataText(fileHandle, childStart, childEnd);
      if (data) {
        const text = decodeMp4TextPayload(data.typeIndicator, data.payload);
        if (text) {
          if (box.type === '\xa9nam' && !result.title) result.title = text;
          else if (box.type === '\xa9ART' && !result.artist) result.artist = text;
          else if (box.type === '\xa9alb' && !result.album) result.album = text;
          else if (box.type === '\xa9gen' && !result.genre) result.genre = text;
        }
      }
    } else if (box.type === 'gnre' && !result.genre) {
      const data = await readMp4DataText(fileHandle, childStart, childEnd);
      if (data && data.payload.length >= 2) {
        const genreCode = data.payload.readUInt16BE(0);
        // MP4 'gnre' stores 1-based ID3v1 genre index
        const idx = genreCode - 1;
        if (idx >= 0 && idx < ID3V1_GENRES.length) {
          result.genre = ID3V1_GENRES[idx];
        }
      }
    }

    offset += box.boxSize;
  }

  return result;
}
