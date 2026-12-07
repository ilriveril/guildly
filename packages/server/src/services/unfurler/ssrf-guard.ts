import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

function stripBrackets(hostname: string): string {
  const trimmed = hostname.trim();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Checks if an IPv4 address is in private, loopback, link-local, carrier NAT,
 * multicast, or reserved ranges.
 */
export function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => isNaN(p) || p < 0 || p > 255)) {
    return true;
  }
  const a = parts[0];
  const b = parts[1];
  if (a === undefined || b === undefined) return true;
  // 0.0.0.0/8 (Current network)
  if (a === 0) return true;
  // 10.0.0.0/8 (Private network)
  if (a === 10) return true;
  // 100.64.0.0/10 (Shared address space / Carrier Grade NAT)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (Loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (Link-local, including cloud metadata service 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (Private network)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0) return true;
  // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 2) return true;
  // 192.168.0.0/16 (Private network)
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (Network benchmark)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 198.51.100.0/24 (TEST-NET-2)
  if (a === 198 && b === 51) return true;
  // 203.0.113.0/24 (TEST-NET-3)
  if (a === 203 && b === 0) return true;
  // 224.0.0.0/4 (Multicast) and 240.0.0.0/4 (Reserved)
  if (a >= 224) return true;
  return false;
}

function parseIPv6Hextets(rawIp: string): number[] | null {
  const clean = stripBrackets(rawIp).toLowerCase();
  if (!clean || clean.includes('%')) return null;

  let working = clean;
  // Handle embedded IPv4 suffix (e.g. ::ffff:192.168.1.1 or 0:0:0:0:0:ffff:127.0.0.1)
  if (working.includes('.')) {
    const lastColon = working.lastIndexOf(':');
    if (lastColon === -1) return null;
    const v4Part = working.slice(lastColon + 1);
    const octets = v4Part.split('.').map((n) => (/^\d+$/.test(n) ? Number(n) : NaN));
    if (octets.length !== 4 || octets.some((n) => isNaN(n) || n < 0 || n > 255)) {
      return null;
    }
    const h1 = ((octets[0]! << 8) | octets[1]!).toString(16);
    const h2 = ((octets[2]! << 8) | octets[3]!).toString(16);
    working = `${working.slice(0, lastColon + 1)}${h1}:${h2}`;
  }

  const halves = working.split('::');
  if (halves.length > 2) return null;

  const parseGroups = (segment: string): number[] | null => {
    if (!segment) return [];
    const parts = segment.split(':');
    const out: number[] = [];
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
      out.push(parseInt(part, 16));
    }
    return out;
  };

  if (halves.length === 1) {
    const groups = parseGroups(halves[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseGroups(halves[0]!);
  const right = parseGroups(halves[1]!);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function isPrivateIPv4FromHextets(high: number, low: number): boolean {
  const a = (high >> 8) & 0xff;
  const b = high & 0xff;
  const c = (low >> 8) & 0xff;
  const d = low & 0xff;
  return isPrivateIPv4(`${a}.${b}.${c}.${d}`);
}

/**
 * Checks if an IPv6 address is in loopback, unique local, link-local,
 * multicast, or IPv4-mapped/translated/tunneled private ranges.
 */
export function isPrivateIPv6(ip: string): boolean {
  const h = parseIPv6Hextets(ip);
  if (!h) return true;

  const isZeroPrefix5 = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
  // Unspecified (::) and Loopback (::1)
  if (isZeroPrefix5 && h[5] === 0 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) {
    return true;
  }
  // IPv4-compatible IPv6 (::/96)
  if (isZeroPrefix5 && h[5] === 0) {
    return isPrivateIPv4FromHextets(h[6]!, h[7]!);
  }
  // IPv4-mapped IPv6 (::ffff:0:0/96)
  if (isZeroPrefix5 && h[5] === 0xffff) {
    return isPrivateIPv4FromHextets(h[6]!, h[7]!);
  }
  // IPv4-translated (::ffff:0:0:0/96)
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) {
    return isPrivateIPv4FromHextets(h[6]!, h[7]!);
  }
  // NAT64 well-known & local prefixes (64:ff9b::/96, 64:ff9b:1::/48)
  if (h[0] === 0x0064 && h[1] === 0xff9b && (h[2] === 0 || h[2] === 1)) {
    return true;
  }
  // Discard prefix (100::/64)
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) {
    return true;
  }
  // Teredo tunneling (2001:0::/32), Benchmarking (2001:2::/48), Documentation (2001:db8::/32)
  if (h[0] === 0x2001 && (h[1] === 0 || h[1] === 0x0002 || h[1] === 0x0db8)) {
    return true;
  }
  // 6to4 (2002::/16) — inspect embedded IPv4 address
  if (h[0] === 0x2002) {
    return isPrivateIPv4FromHextets(h[1]!, h[2]!);
  }
  // Unique local address: fc00::/7
  if ((h[0]! & 0xfe00) === 0xfc00) return true;
  // Link-local (fe80::/10) and deprecated site-local (fec0::/10)
  if ((h[0]! & 0xffc0) === 0xfe80 || (h[0]! & 0xffc0) === 0xfec0) return true;
  // Multicast: ff00::/8
  if ((h[0]! & 0xff00) === 0xff00) return true;

  return false;
}

export function isPrivateIp(ip: string): boolean {
  const clean = stripBrackets(ip);
  const ver = net.isIP(clean);
  if (ver === 4) return isPrivateIPv4(clean);
  if (ver === 6) return isPrivateIPv6(clean);
  return true;
}

const FORBIDDEN_HOSTNAMES = new Set([
  'localhost',
  '0.0.0.0',
  '127.0.0.1',
  '::1',
]);

const FORBIDDEN_SUFFIXES = [
  '.local',
  '.internal',
  '.localhost',
  '.lan',
  '.home',
  '.home.arpa',
  '.corp',
];

export interface ResolvedSafeAddress {
  address: string;
  family: 4 | 6;
}

/**
 * Resolves a hostname via DNS (or parses an IP literal) and verifies that all
 * resolved IP addresses are public. Returns a pinned address to connect to.
 */
export async function resolveSafeAddress(hostname: string): Promise<ResolvedSafeAddress | null> {
  const clean = stripBrackets(hostname).toLowerCase();
  if (!clean || FORBIDDEN_HOSTNAMES.has(clean)) return null;
  if (FORBIDDEN_SUFFIXES.some((s) => clean.endsWith(s))) return null;

  const literalFamily = net.isIP(clean);
  if (literalFamily === 4 || literalFamily === 6) {
    return isPrivateIp(clean) ? null : { address: clean, family: literalFamily };
  }

  try {
    const records = await dns.lookup(clean, { all: true });
    if (!records || records.length === 0) return null;
    for (const record of records) {
      if (isPrivateIp(record.address)) {
        return null;
      }
    }
    const primary = records[0]!;
    if (primary.family !== 4 && primary.family !== 6) return null;
    return { address: primary.address, family: primary.family };
  } catch {
    return null;
  }
}

/**
 * Resolves a hostname via DNS and verifies that all resolved IP addresses are public.
 */
export async function validateHostSafety(hostname: string): Promise<boolean> {
  return (await resolveSafeAddress(hostname)) !== null;
}

export interface SafeFetchResponse {
  url: string;
  status: number;
  headers: Headers;
  body: string;
  contentType: string;
}

function toWebHeaders(raw: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }
  return headers;
}

async function performPinnedRequest(
  parsed: URL,
  resolved: ResolvedSafeAddress,
  timeoutMs: number,
  maxBytes: number,
): Promise<{ status: number; headers: Headers; body: string }> {
  const client = parsed.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err: Error | null, value?: { status: number; headers: Headers; body: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value!);
    };

    const req = client.request(
      parsed,
      {
        method: 'GET',
        headers: {
          'User-Agent': 'GuildlyBot/1.0 (+https://guildly.app; link unfurling bot)',
          Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        },
        lookup: ((_host: string, opts: unknown, callback: (...args: unknown[]) => void) => {
          const all = typeof opts === 'object' && opts !== null && (opts as { all?: boolean }).all === true;
          if (all) {
            callback(null, [{ address: resolved.address, family: resolved.family }]);
          } else {
            callback(null, resolved.address, resolved.family);
          }
        }) as unknown as http.RequestOptions['lookup'],
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const headers = toWebHeaders(res.headers);

        if (status >= 300 && status < 400) {
          res.resume();
          finish(null, { status, headers, body: '' });
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;

        res.on('data', (chunk: Buffer) => {
          const remaining = maxBytes - totalBytes;
          if (remaining <= 0) {
            res.destroy();
            return;
          }
          if (chunk.byteLength > remaining) {
            chunks.push(chunk.subarray(0, remaining));
            totalBytes = maxBytes;
            res.destroy();
            finish(null, { status, headers, body: Buffer.concat(chunks).toString('utf8') });
            return;
          }
          chunks.push(chunk);
          totalBytes += chunk.byteLength;
        });

        res.on('end', () => {
          finish(null, { status, headers, body: Buffer.concat(chunks).toString('utf8') });
        });
        res.on('close', () => {
          finish(null, { status, headers, body: Buffer.concat(chunks).toString('utf8') });
        });
        res.on('error', (err) => finish(err));
      },
    );

    const timer = setTimeout(() => {
      req.destroy(new Error('Safe fetch request timed out'));
    }, timeoutMs);

    req.on('error', (err) => finish(err));
    req.end();
  });
}

/**
 * SSRF-safe HTTP fetch with:
 * - DNS pre-resolution validation pinned directly into the TCP connection (prevents DNS rebinding)
 * - Manual redirect inspection (max 3 redirects)
 * - Strict timeout (default 4000ms)
 * - Max body size limit (default 2MB)
 */
export async function safeFetch(
  rawUrl: string,
  options: {
    maxRedirects?: number;
    timeoutMs?: number;
    maxBytes?: number;
  } = {},
): Promise<SafeFetchResponse | null> {
  const maxRedirects = options.maxRedirects ?? 3;
  const timeoutMs = options.timeoutMs ?? 4000;
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024; // 2MB

  let currentUrlStr = rawUrl;
  let redirectsCount = 0;

  while (redirectsCount <= maxRedirects) {
    let parsed: URL;
    try {
      parsed = new URL(currentUrlStr);
    } catch {
      return null;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }

    const resolved = await resolveSafeAddress(parsed.hostname);
    if (!resolved) {
      return null;
    }

    try {
      const res = await performPinnedRequest(parsed, resolved, timeoutMs, maxBytes);

      // Handle redirects hop-by-hop with fresh DNS + IP validation
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return null;
        currentUrlStr = new URL(location, parsed).toString();
        redirectsCount++;
        continue;
      }

      if (res.status < 200 || res.status >= 300) {
        return null;
      }

      const contentType = res.headers.get('content-type')?.toLowerCase() ?? '';
      return {
        url: parsed.toString(),
        status: res.status,
        headers: res.headers,
        body: res.body,
        contentType,
      };
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Safely follows HTTP redirects (with the same DNS/IP SSRF guards as safeFetch)
 * and returns the final resolved URL without downloading large response bodies.
 * Useful for resolving short links (e.g. tiktok.com/t/...) even if the target
 * page blocks non-browser HTML fetches.
 */
export async function resolveSafeRedirectUrl(
  rawUrl: string,
  options: {
    maxRedirects?: number;
    timeoutMs?: number;
  } = {},
): Promise<string | null> {
  const maxRedirects = options.maxRedirects ?? 5;
  const timeoutMs = options.timeoutMs ?? 4000;

  let currentUrlStr = rawUrl;
  let redirectsCount = 0;

  while (redirectsCount <= maxRedirects) {
    let parsed: URL;
    try {
      parsed = new URL(currentUrlStr);
    } catch {
      return null;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }

    const resolved = await resolveSafeAddress(parsed.hostname);
    if (!resolved) {
      return null;
    }

    try {
      // Read at most 4KB when just resolving redirects
      const res = await performPinnedRequest(parsed, resolved, timeoutMs, 4096);
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return parsed.toString();
        currentUrlStr = new URL(location, parsed).toString();
        redirectsCount++;
        continue;
      }
      return parsed.toString();
    } catch {
      return null;
    }
  }

  return null;
}
