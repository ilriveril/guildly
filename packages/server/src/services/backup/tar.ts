import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';

export interface TarEntry {
  name: string;
  data: Buffer;
  mtime?: number;
}

const BLOCK_SIZE = 512;
const MAX_UNPACKED_TAR_BYTES = 512 * 1024 * 1024; // 512 MB hard limit against gzip bombs

/**
 * Sanitizes and validates a relative path from a tar entry against Zip Slip / directory traversal.
 * Strips leading slashes, null bytes, and drive letters, normalizes relative segments,
 * and ensures the entry cannot escape the root destination.
 */
export function sanitizeTarPath(rawPath: string): string {
  // Strip null bytes
  const clean = rawPath.replace(/\0/g, '').trim();
  // Strip Windows drive letters (e.g. C:)
  const withoutDrive = clean.replace(/^[a-zA-Z]:[/\\]*/, '');
  // Normalize backslashes to forward slashes
  const posixPath = withoutDrive.replace(/\\/g, '/');
  // Strip leading slashes
  const strippedLeading = posixPath.replace(/^\/+/, '');
  // Normalize path segments
  const normalized = path.posix.normalize(strippedLeading);

  if (
    !normalized ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.includes('/../')
  ) {
    throw new Error(`Path traversal attempt detected in archive entry: ${rawPath}`);
  }

  return normalized;
}

function formatOctal(value: number, length: number): string {
  const str = Math.floor(value).toString(8);
  return str.padStart(length - 1, '0') + '\0';
}

function parseOctal(buf: Buffer, offset: number, length: number): number {
  const str = buf.subarray(offset, offset + length).toString('utf8').replace(/\0/g, '').trim();
  if (!str) return 0;
  if (!/^[0-7]+$/.test(str)) {
    throw new Error('Corrupted archive: invalid octal header field.');
  }
  const value = parseInt(str, 8);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error('Corrupted archive: entry size out of safe bounds.');
  }
  return value;
}

/** Creates a 512-byte POSIX ustar header block for a file entry. */
function createHeader(name: string, size: number, mtime = Math.floor(Date.now() / 1000)): Buffer {
  const header = Buffer.alloc(BLOCK_SIZE, 0);

  // Normalize path with forward slashes and strip leading slashes
  const normalizedPath = name.replace(/\\/g, '/').replace(/^\/+/, '');
  let prefix = '';
  let filename = normalizedPath;

  if (Buffer.byteLength(filename, 'utf8') > 100) {
    const lastSlash = normalizedPath.lastIndexOf('/');
    if (lastSlash > 0 && lastSlash <= 155) {
      prefix = normalizedPath.slice(0, lastSlash);
      filename = normalizedPath.slice(lastSlash + 1);
    }
  }

  // 0: name (100)
  header.write(filename.slice(0, 100), 0, 100, 'utf8');
  // 100: mode (8)
  header.write(formatOctal(0o644, 8), 100, 8, 'ascii');
  // 108: uid (8)
  header.write(formatOctal(0, 8), 108, 8, 'ascii');
  // 116: gid (8)
  header.write(formatOctal(0, 8), 116, 8, 'ascii');
  // 124: size (12)
  header.write(formatOctal(size, 12), 124, 12, 'ascii');
  // 136: mtime (12)
  header.write(formatOctal(mtime, 12), 136, 12, 'ascii');
  // 148: chksum (8) - filled with spaces during checksum computation
  header.fill(0x20, 148, 156);
  // 156: typeflag (1) - '0' for normal file
  header.write('0', 156, 1, 'ascii');
  // 257: magic (6) - "ustar\0"
  header.write('ustar\0', 257, 6, 'ascii');
  // 263: version (2) - "00"
  header.write('00', 263, 2, 'ascii');
  // 345: prefix (155)
  if (prefix) {
    header.write(prefix.slice(0, 155), 345, 155, 'utf8');
  }

  // Compute checksum as sum of unsigned byte values
  let checksum = 0;
  for (let i = 0; i < BLOCK_SIZE; i++) {
    checksum += header[i]!;
  }
  // Write checksum: 6 octal digits + '\0' + ' '
  const chkStr = checksum.toString(8).padStart(6, '0') + '\0 ';
  header.write(chkStr, 148, 8, 'ascii');

  return header;
}

/**
 * Encodes an array of file entries into a gzip-compressed tar archive (`.tar.gz`).
 */
export function packTarGz(entries: TarEntry[]): Buffer {
  const chunks: Buffer[] = [];

  for (const entry of entries) {
    const data = entry.data;
    const header = createHeader(entry.name, data.length, entry.mtime);
    chunks.push(header);
    chunks.push(data);

    // Pad file content to 512-byte block boundary
    const remainder = data.length % BLOCK_SIZE;
    if (remainder > 0) {
      chunks.push(Buffer.alloc(BLOCK_SIZE - remainder, 0));
    }
  }

  // Append two 512-byte zero blocks marking end of archive
  chunks.push(Buffer.alloc(BLOCK_SIZE * 2, 0));

  const tarBuffer = Buffer.concat(chunks);
  return gzipSync(tarBuffer);
}

/**
 * Extracts a gzip-compressed tar archive (`.tar.gz`) into an array of file entries.
 */
export function unpackTarGz(tarGzBuffer: Buffer): TarEntry[] {
  const tarBuffer = gunzipSync(tarGzBuffer, { maxOutputLength: MAX_UNPACKED_TAR_BYTES });
  const entries: TarEntry[] = [];
  let offset = 0;

  while (offset + BLOCK_SIZE <= tarBuffer.length) {
    const header = tarBuffer.subarray(offset, offset + BLOCK_SIZE);
    offset += BLOCK_SIZE;

    // Check for two consecutive empty blocks or end-of-archive
    const isZeroBlock = header.every((b) => b === 0);
    if (isZeroBlock) {
      // Check next block if available
      if (offset + BLOCK_SIZE <= tarBuffer.length) {
        const nextHeader = tarBuffer.subarray(offset, offset + BLOCK_SIZE);
        if (nextHeader.every((b) => b === 0)) {
          break; // Proper EOF
        }
      }
      continue;
    }

    // Read name and prefix
    let filename = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '').trim();
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '').trim();
    if (prefix) {
      filename = `${prefix}/${filename}`;
    }

    filename = sanitizeTarPath(filename);

    const size = parseOctal(header, 124, 12);
    const mtime = parseOctal(header, 136, 12);
    const typeflag = String.fromCharCode(header[156] || 48);

    if (typeflag === '0' || typeflag === '\0') {
      // Regular file
      if (offset + size > tarBuffer.length) {
        throw new Error(`Corrupted archive: entry "${filename}" extends past archive length.`);
      }
      const data = Buffer.from(tarBuffer.subarray(offset, offset + size));
      entries.push({ name: filename, data, mtime });
    }

    // Advance offset by size rounded up to next 512-byte boundary
    const remainder = size % BLOCK_SIZE;
    const padding = remainder === 0 ? 0 : BLOCK_SIZE - remainder;
    offset += size + padding;
  }

  return entries;
}
