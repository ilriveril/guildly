import { open, type FileHandle } from 'node:fs/promises';

export interface ExtractedArtwork {
  data: Buffer;
  mimeType: string;
}

const MAX_TAG_BYTES = 16 * 1024 * 1024; // 16 MB safety cap for embedded cover metadata
const FRONT_COVER_PICTURE_TYPE = 3;

/**
 * Extracts embedded album cover artwork from local audio files
 * (MP3 ID3v2.2/2.3/2.4, FLAC PICTURE, Ogg Vorbis/Opus METADATA_BLOCK_PICTURE, and MP4/M4A covr).
 * Returns null if no valid embedded image is found.
 */
export async function extractAudioArtwork(
  filePath: string,
  fileSize: number,
): Promise<ExtractedArtwork | null> {
  if (fileSize < 12) return null;

  let fileHandle: FileHandle | undefined;
  try {
    fileHandle = await open(filePath, 'r');
    const head = Buffer.alloc(Math.min(16, fileSize));
    await fileHandle.read(head, 0, head.length, 0);

    const magic4 = head.subarray(0, 4).toString('ascii');

    // 1. MP3 with ID3v2 header
    if (head.subarray(0, 3).toString('ascii') === 'ID3') {
      return await extractId3v2Artwork(fileHandle, head, fileSize);
    }

    // 2. FLAC
    if (magic4 === 'fLaC') {
      return await extractFlacArtwork(fileHandle, fileSize);
    }

    // 3. Ogg (Vorbis / Opus)
    if (magic4 === 'OggS') {
      return await extractOggArtwork(fileHandle, fileSize);
    }

    // 4. MP4 / M4A / AAC-in-MP4
    if (head.subarray(4, 8).toString('ascii') === 'ftyp') {
      return await extractMp4Artwork(fileHandle, fileSize);
    }
  } catch {
    // Gracefully fall back to no artwork if file cannot be opened or parsed
  } finally {
    if (fileHandle) {
      await fileHandle.close().catch(() => undefined);
    }
  }

  return null;
}

function detectImageMimeType(buf: Buffer, declaredMime?: string): string | null {
  if (buf.length < 4) return null;

  // Magic-byte sniffing takes precedence over vague or non-standard MIME strings
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (buf.subarray(0, 4).toString('ascii') === 'GIF8') {
    return 'image/gif';
  }
  if (buf[0] === 0x42 && buf[1] === 0x4d) {
    return 'image/bmp';
  }

  const normalized = declaredMime?.trim().toLowerCase();
  if (!normalized || normalized === '-->') return null;
  if (normalized === 'image/jpg' || normalized === 'jpg' || normalized === 'jpeg') {
    return 'image/jpeg';
  }
  if (normalized === 'png') return 'image/png';
  if (normalized.startsWith('image/')) return normalized;

  return null;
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

function findNullTerminatedEnd(buf: Buffer, start: number, encoding: number): number {
  const isUtf16 = encoding === 1 || encoding === 2;
  if (!isUtf16) {
    const idx = buf.indexOf(0x00, start);
    return idx === -1 ? -1 : idx + 1;
  }
  for (let i = start; i + 1 < buf.length; i += 2) {
    if (buf[i] === 0x00 && buf[i + 1] === 0x00) {
      return i + 2;
    }
  }
  return -1;
}

function parseApicFrame(
  payload: Buffer,
  isV22: boolean,
): { pictureType: number; artwork: ExtractedArtwork } | null {
  if (payload.length < 6) return null;

  const encoding = payload[0]!;
  let pos = 1;
  let declaredMime = '';

  if (isV22) {
    declaredMime = payload.subarray(pos, pos + 3).toString('ascii');
    pos += 3;
  } else {
    const mimeEnd = payload.indexOf(0x00, pos);
    if (mimeEnd === -1) return null;
    declaredMime = payload.subarray(pos, mimeEnd).toString('latin1');
    pos = mimeEnd + 1;
  }

  if (pos >= payload.length) return null;
  const pictureType = payload[pos]!;
  pos += 1;

  const descEnd = findNullTerminatedEnd(payload, pos, encoding);
  if (descEnd === -1 || descEnd >= payload.length) return null;

  const imageData = payload.subarray(descEnd);
  const mimeType = detectImageMimeType(imageData, declaredMime);
  if (!mimeType) return null;

  return {
    pictureType,
    artwork: { data: Buffer.from(imageData), mimeType },
  };
}

async function extractId3v2Artwork(
  fileHandle: FileHandle,
  head: Buffer,
  fileSize: number,
): Promise<ExtractedArtwork | null> {
  if (head.length < 10) return null;
  const majorVersion = head[3]!;
  if (majorVersion < 2 || majorVersion > 4) return null;

  const tagFlags = head[5]!;
  const tagSize = readSynchsafe32(head, 6);
  const readSize = Math.min(tagSize, fileSize - 10, MAX_TAG_BYTES);
  if (readSize <= 0) return null;

  const rawTag = Buffer.alloc(readSize);
  await fileHandle.read(rawTag, 0, readSize, 10);

  const isGlobalUnsync = (tagFlags & 0x80) !== 0;
  const tagBuf = isGlobalUnsync && majorVersion < 4 ? removeUnsynchronisation(rawTag) : rawTag;

  let offset = 0;
  // Skip extended header if present (bit 6)
  if ((tagFlags & 0x40) !== 0 && majorVersion >= 3 && tagBuf.length >= 4) {
    if (majorVersion === 3) {
      const extSize = tagBuf.readUInt32BE(0);
      offset += 4 + extSize;
    } else {
      const extSize = readSynchsafe32(tagBuf, 0);
      offset += extSize;
    }
  }

  let fallback: ExtractedArtwork | null = null;
  const isV22 = majorVersion === 2;
  const headerLen = isV22 ? 6 : 10;

  while (offset + headerLen <= tagBuf.length) {
    if (tagBuf[offset] === 0x00) break; // Padding reached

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
      // Some taggers write non-synchsafe sizes in v2.4; prefer synchsafe unless out of bounds
      frameSize = synch <= tagBuf.length - (offset + headerLen) ? synch : raw;
      frameFlags = tagBuf.readUInt16BE(offset + 8);
    } else {
      frameSize = tagBuf.readUInt32BE(offset + 4);
      frameFlags = tagBuf.readUInt16BE(offset + 8);
    }

    offset += headerLen;
    if (frameSize <= 0 || offset + frameSize > tagBuf.length) break;

    if ((isV22 && frameId === 'PIC') || (!isV22 && frameId === 'APIC')) {
      let framePayload = tagBuf.subarray(offset, offset + frameSize);

      if (majorVersion === 4) {
        const hasDataLengthIndicator = (frameFlags & 0x0001) !== 0;
        const hasUnsync = (frameFlags & 0x0002) !== 0;
        if (hasDataLengthIndicator && framePayload.length > 4) {
          framePayload = framePayload.subarray(4);
        }
        if (hasUnsync || isGlobalUnsync) {
          framePayload = removeUnsynchronisation(framePayload);
        }
      }

      const parsed = parseApicFrame(framePayload, isV22);
      if (parsed) {
        if (parsed.pictureType === FRONT_COVER_PICTURE_TYPE) {
          return parsed.artwork;
        }
        if (!fallback) fallback = parsed.artwork;
      }
    }

    offset += frameSize;
  }

  return fallback;
}

function parseFlacPictureBlock(buf: Buffer): { pictureType: number; artwork: ExtractedArtwork } | null {
  if (buf.length < 32) return null;
  let pos = 0;

  const pictureType = buf.readUInt32BE(pos);
  pos += 4;

  const mimeLen = buf.readUInt32BE(pos);
  pos += 4;
  if (pos + mimeLen + 4 > buf.length) return null;
  const declaredMime = buf.subarray(pos, pos + mimeLen).toString('utf8');
  pos += mimeLen;

  const descLen = buf.readUInt32BE(pos);
  pos += 4;
  if (pos + descLen + 20 > buf.length) return null;
  pos += descLen;

  // Skip width, height, color depth, indexed colors (4 x uint32)
  pos += 16;

  const dataLen = buf.readUInt32BE(pos);
  pos += 4;
  if (dataLen <= 0 || pos + dataLen > buf.length) return null;

  const imageData = buf.subarray(pos, pos + dataLen);
  const mimeType = detectImageMimeType(imageData, declaredMime);
  if (!mimeType) return null;

  return {
    pictureType,
    artwork: { data: Buffer.from(imageData), mimeType },
  };
}

async function extractFlacArtwork(
  fileHandle: FileHandle,
  fileSize: number,
): Promise<ExtractedArtwork | null> {
  let offset = 4; // Skip 'fLaC'
  let fallback: ExtractedArtwork | null = null;
  const blockHeader = Buffer.alloc(4);

  while (offset + 4 <= fileSize) {
    await fileHandle.read(blockHeader, 0, 4, offset);
    const isLast = (blockHeader[0]! & 0x80) !== 0;
    const blockType = blockHeader[0]! & 0x7f;
    const blockSize = (blockHeader[1]! << 16) | (blockHeader[2]! << 8) | blockHeader[3]!;
    offset += 4;

    if (blockSize < 0 || offset + blockSize > fileSize) break;

    if (blockType === 6 && blockSize <= MAX_TAG_BYTES) {
      const blockData = Buffer.alloc(blockSize);
      await fileHandle.read(blockData, 0, blockSize, offset);
      const parsed = parseFlacPictureBlock(blockData);
      if (parsed) {
        if (parsed.pictureType === FRONT_COVER_PICTURE_TYPE) {
          return parsed.artwork;
        }
        if (!fallback) fallback = parsed.artwork;
      }
    }

    offset += blockSize;
    if (isLast) break;
  }

  return fallback;
}

async function extractOggArtwork(
  fileHandle: FileHandle,
  fileSize: number,
): Promise<ExtractedArtwork | null> {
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
      if (bodyOffset + segLen > buf.length) {
        return null;
      }
      packetChunks.push(buf.subarray(bodyOffset, bodyOffset + segLen));
      bodyOffset += segLen;

      if (segLen < 255) {
        if (packetIndex === 1) {
          const commentPacket = Buffer.concat(packetChunks);
          return parseOggCommentPacketArtwork(commentPacket);
        }
        packetChunks = [];
        packetIndex++;
        if (packetIndex > 1) return null;
      }
    }

    offset = bodyOffset;
  }

  return null;
}

function parseOggCommentPacketArtwork(packet: Buffer): ExtractedArtwork | null {
  let pos = 0;
  if (packet.length >= 8 && packet.subarray(0, 8).toString('ascii') === 'OpusTags') {
    pos = 8;
  } else if (
    packet.length >= 7 &&
    packet[0] === 0x03 &&
    packet.subarray(1, 7).toString('ascii') === 'vorbis'
  ) {
    pos = 7;
  } else {
    return null;
  }

  if (pos + 4 > packet.length) return null;
  const vendorLen = packet.readUInt32LE(pos);
  pos += 4 + vendorLen;
  if (pos + 4 > packet.length) return null;

  const commentCount = packet.readUInt32LE(pos);
  pos += 4;

  let fallback: ExtractedArtwork | null = null;

  for (let i = 0; i < commentCount && pos + 4 <= packet.length; i++) {
    const commentLen = packet.readUInt32LE(pos);
    pos += 4;
    if (commentLen <= 0 || pos + commentLen > packet.length) break;

    const prefix = 'METADATA_BLOCK_PICTURE=';
    if (commentLen > prefix.length) {
      const maybeKey = packet.subarray(pos, pos + prefix.length).toString('ascii');
      if (maybeKey.toUpperCase() === prefix) {
        const b64 = packet.subarray(pos + prefix.length, pos + commentLen).toString('ascii');
        const decoded = Buffer.from(b64, 'base64');
        const parsed = parseFlacPictureBlock(decoded);
        if (parsed) {
          if (parsed.pictureType === FRONT_COVER_PICTURE_TYPE) {
            return parsed.artwork;
          }
          if (!fallback) fallback = parsed.artwork;
        }
      }
    }

    pos += commentLen;
  }

  return fallback;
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
  const type = hdr.subarray(4, 8).toString('ascii');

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

async function extractMp4Artwork(
  fileHandle: FileHandle,
  fileSize: number,
): Promise<ExtractedArtwork | null> {
  const moov = await findMp4ChildBox(fileHandle, 0, fileSize, 'moov');
  if (!moov) return null;

  const udta = await findMp4ChildBox(fileHandle, moov.start, moov.end, 'udta');
  if (!udta) return null;

  const meta = await findMp4ChildBox(fileHandle, udta.start, udta.end, 'meta');
  if (!meta || meta.start + 4 > meta.end) return null;

  // 'meta' is a FullBox (4 bytes version + flags before child boxes)
  const ilst = await findMp4ChildBox(fileHandle, meta.start + 4, meta.end, 'ilst');
  if (!ilst) return null;

  const covr = await findMp4ChildBox(fileHandle, ilst.start, ilst.end, 'covr');
  if (!covr) return null;

  const dataBox = await findMp4ChildBox(fileHandle, covr.start, covr.end, 'data');
  if (!dataBox) return null;

  // Inside 'data': 4-byte type indicator + 4-byte locale + raw image payload
  const payloadStart = dataBox.start + 8;
  const payloadSize = dataBox.end - payloadStart;
  if (payloadSize <= 4 || payloadSize > MAX_TAG_BYTES) return null;

  const typeHeader = Buffer.alloc(4);
  await fileHandle.read(typeHeader, 0, 4, dataBox.start);
  const typeIndicator = typeHeader.readUInt32BE(0) & 0x00ffffff;
  const declaredMime =
    typeIndicator === 13
      ? 'image/jpeg'
      : typeIndicator === 14
        ? 'image/png'
        : typeIndicator === 27
          ? 'image/bmp'
          : undefined;

  const imageData = Buffer.alloc(payloadSize);
  await fileHandle.read(imageData, 0, payloadSize, payloadStart);

  const mimeType = detectImageMimeType(imageData, declaredMime);
  if (!mimeType) return null;

  return { data: imageData, mimeType };
}
