import { open, type FileHandle } from 'node:fs/promises';

const MPEG1_L3_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MPEG2_L3_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const MPEG1_SAMPLERATES = [44100, 48000, 32000, 0];
const MPEG2_SAMPLERATES = [22050, 24000, 16000, 0];
const MPEG25_SAMPLERATES = [11025, 12000, 8000, 0];

/**
 * Parses the audio duration in seconds from local audio file headers (WAV, FLAC, MP3, OGG).
 * Returns undefined if the format is unsupported or parsing fails.
 */
export async function getAudioFileDuration(
  filePath: string,
  fileSize: number,
): Promise<number | undefined> {
  let fileHandle;
  try {
    fileHandle = await open(filePath, 'r');

    // Read first 4096 bytes for header inspection
    const headerBuf = Buffer.alloc(Math.min(4096, fileSize));
    await fileHandle.read(headerBuf, 0, headerBuf.length, 0);

    // 1. WAV / RIFF
    if (headerBuf.subarray(0, 4).toString('ascii') === 'RIFF') {
      const duration = parseWavDuration(headerBuf, fileSize);
      if (duration !== undefined) return duration;
    }

    // 2. FLAC
    if (headerBuf.subarray(0, 4).toString('ascii') === 'fLaC') {
      const duration = parseFlacDuration(headerBuf);
      if (duration !== undefined) return duration;
    }

    // 3. MP3
    const mp3Duration = await parseMp3Duration(fileHandle, headerBuf, fileSize);
    if (mp3Duration !== undefined) return mp3Duration;

    // 4. Ogg Vorbis / Opus
    if (headerBuf.subarray(0, 4).toString('ascii') === 'OggS') {
      const duration = await parseOggDuration(fileHandle, fileSize);
      if (duration !== undefined) return duration;
    }
  } catch {
    // If opening or parsing fails, return undefined so caller falls back
  } finally {
    if (fileHandle) {
      await fileHandle.close().catch(() => undefined);
    }
  }

  return undefined;
}

function parseWavDuration(buf: Buffer, fileSize: number): number | undefined {
  if (buf.length < 36) return undefined;
  if (buf.subarray(8, 12).toString('ascii') !== 'WAVE') return undefined;

  let byteRate = 0;
  let dataSize = 0;
  let offset = 12;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = buf.readUInt32LE(offset + 4);

    if (chunkId === 'fmt ' && chunkSize >= 16 && offset + 8 + 16 <= buf.length) {
      byteRate = buf.readUInt32LE(offset + 16);
    } else if (chunkId === 'data') {
      dataSize = chunkSize > 0 ? chunkSize : Math.max(0, fileSize - offset - 8);
      break;
    }

    offset += 8 + chunkSize;
  }

  if (byteRate > 0 && dataSize > 0) {
    return Math.max(1, Math.round(dataSize / byteRate));
  }
  return undefined;
}

function parseFlacDuration(buf: Buffer): number | undefined {
  if (buf.length < 42) return undefined;
  // STREAMINFO is first block after 'fLaC' (offset 4)
  const blockType = buf[4]! & 0x7f;
  if (blockType !== 0) return undefined; // 0 = STREAMINFO

  // Offset 18 has sample rate (20 bits), channels (3 bits), bits per sample (5 bits), total samples (36 bits)
  const b18 = buf[18]!;
  const b19 = buf[19]!;
  const b20 = buf[20]!;
  const b21 = buf[21]!;
  const sampleRate = (b18 << 12) | (b19 << 4) | (b20 >> 4);
  if (sampleRate <= 0) return undefined;

  const totalSamples =
    ((b21 & 0x0f) * 0x100000000) +
    buf.readUInt32BE(22);

  if (totalSamples > 0) {
    return Math.max(1, Math.round(totalSamples / sampleRate));
  }
  return undefined;
}

async function parseMp3Duration(
  fileHandle: FileHandle,
  headerBuf: Buffer,
  fileSize: number,
): Promise<number | undefined> {
  let id3Size = 0;
  if (headerBuf.subarray(0, 3).toString('ascii') === 'ID3' && headerBuf.length >= 10) {
    const b6 = headerBuf[6]! & 0x7f;
    const b7 = headerBuf[7]! & 0x7f;
    const b8 = headerBuf[8]! & 0x7f;
    const b9 = headerBuf[9]! & 0x7f;
    id3Size = 10 + ((b6 << 21) | (b7 << 14) | (b8 << 7) | b9);
  }

  // Read a buffer starting right after ID3 tag
  const readLen = Math.min(8192, fileSize - id3Size);
  if (readLen <= 4) return undefined;

  const frameBuf = Buffer.alloc(readLen);
  await fileHandle.read(frameBuf, 0, readLen, id3Size);

  // Find MPEG sync word (11 bits set: 0xFF followed by top 3 bits set in next byte)
  let syncOffset = -1;
  for (let i = 0; i < frameBuf.length - 4; i++) {
    if (frameBuf[i] === 0xff && (frameBuf[i + 1]! & 0xe0) === 0xe0) {
      syncOffset = i;
      break;
    }
  }

  if (syncOffset === -1) return undefined;

  const b1 = frameBuf[syncOffset + 1]!;
  const b2 = frameBuf[syncOffset + 2]!;
  const b3 = frameBuf[syncOffset + 3]!;

  const versionBits = (b1 >> 3) & 0x03; // 00=MPEG2.5, 01=reserved, 10=MPEG2, 11=MPEG1
  const layerBits = (b1 >> 1) & 0x03; // 01=Layer III
  if (layerBits !== 0x01) return undefined; // only Layer III (MP3)

  const isMpeg1 = versionBits === 0x03;
  const isMpeg2 = versionBits === 0x02;
  const isMpeg25 = versionBits === 0x00;

  const bitrateIdx = (b2 >> 4) & 0x0f;
  const sampleRateIdx = (b2 >> 2) & 0x03;
  const channelMode = (b3 >> 6) & 0x03; // 3 = single channel (mono)

  const sampleRate = isMpeg1
    ? MPEG1_SAMPLERATES[sampleRateIdx]
    : isMpeg2
      ? MPEG2_SAMPLERATES[sampleRateIdx]
      : MPEG25_SAMPLERATES[sampleRateIdx];

  const bitrate = isMpeg1
    ? MPEG1_L3_BITRATES[bitrateIdx]
    : MPEG2_L3_BITRATES[bitrateIdx];

  if (!sampleRate || !bitrate) return undefined;

  // Check for Xing / Info header inside frame
  // Offset of Xing header relative to syncOffset:
  // MPEG 1: mono = +21, stereo/joint = +36
  // MPEG 2: mono = +13, stereo/joint = +21
  const xingOffset =
    syncOffset +
    (isMpeg1 ? (channelMode === 3 ? 21 : 36) : channelMode === 3 ? 13 : 21);

  if (xingOffset + 12 <= frameBuf.length) {
    const xingTag = frameBuf.subarray(xingOffset, xingOffset + 4).toString('ascii');
    if (xingTag === 'Xing' || xingTag === 'Info') {
      const flags = frameBuf.readUInt32BE(xingOffset + 4);
      const hasFrames = (flags & 0x0001) !== 0;
      if (hasFrames && xingOffset + 12 <= frameBuf.length) {
        const frames = frameBuf.readUInt32BE(xingOffset + 8);
        const samplesPerFrame = isMpeg1 ? 1152 : 576;
        if (frames > 0 && sampleRate > 0) {
          return Math.max(1, Math.round((frames * samplesPerFrame) / sampleRate));
        }
      }
    }
  }

  // Fallback to CBR bitrate estimation: (audioBytes * 8) / (bitrateKbps * 1000)
  const audioBytes = Math.max(0, fileSize - id3Size);
  const duration = Math.round((audioBytes * 8) / (bitrate * 1000));
  return Math.max(1, duration);
}

async function parseOggDuration(fileHandle: FileHandle, fileSize: number): Promise<number | undefined> {
  // Read last 14KB of the file to locate the final OggS page granule position
  const readSize = Math.min(14336, fileSize);
  if (readSize < 64) return undefined;

  const tailBuf = Buffer.alloc(readSize);
  await fileHandle.read(tailBuf, 0, readSize, fileSize - readSize);

  let lastOggPos = -1;
  for (let i = tailBuf.length - 27; i >= 0; i--) {
    if (
      tailBuf[i] === 0x4f && // O
      tailBuf[i + 1] === 0x67 && // g
      tailBuf[i + 2] === 0x67 && // g
      tailBuf[i + 3] === 0x53 // S
    ) {
      lastOggPos = i;
      break;
    }
  }

  if (lastOggPos === -1) return undefined;

  // Granule position is 8 bytes at offset 6..13
  const low = tailBuf.readUInt32LE(lastOggPos + 6);
  const high = tailBuf.readUInt32LE(lastOggPos + 10);
  const granulePos = low + high * 0x100000000;

  // Standard Ogg Vorbis/Opus uses 48000Hz or 44100Hz
  if (granulePos > 0) {
    const sampleRate = 48000;
    return Math.max(1, Math.round(granulePos / sampleRate));
  }

  return undefined;
}
