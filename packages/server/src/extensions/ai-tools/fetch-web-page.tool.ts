import net from 'node:net';
import { decodeHtmlEntities } from '@guildly/shared';
import type { AiToolDefinition } from './registry';
import { isPrivateIp, safeFetch } from '../../services/unfurler/ssrf-guard';

const URL_REGEX = /https?:\/\/[^\s<>()]+/i;

/**
 * SSRF guard: rejects loopback, RFC1918 private networks, link-local,
 * and metadata service addresses before fetching external web pages.
 */
export function isSafePublicUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.localhost') ||
      host.endsWith('.lan') ||
      host.endsWith('.home') ||
      host.endsWith('.corp') ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '[::1]' ||
      (net.isIP(host) !== 0 && isPrivateIp(host))
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function fetchSafeWebPreview(rawUrl: string): Promise<{
  url: string;
  domain: string;
  title: string;
  description?: string;
  snippet?: string;
} | null> {
  const res = await safeFetch(rawUrl, {
    timeoutMs: 4500,
    maxBytes: 64_000,
  });
  if (!res || res.status < 200 || res.status >= 300) {
    return null;
  }

  let finalUrl: URL;
  try {
    finalUrl = new URL(res.url);
  } catch {
    return null;
  }

  const html = res.body;

  const titleMatch =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=(?:"([^"]*)"|'([^']*)')/i) ??
    html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const descMatch =
    html.match(/<meta[^>]+property=["']og:description["'][^>]+content=(?:"([^"]*)"|'([^']*)')/i) ??
    html.match(/<meta[^>]+name=["']description["'][^>]+content=(?:"([^"]*)"|'([^']*)')/i);

  const rawTitle = titleMatch?.[1] ?? titleMatch?.[2];
  const rawDesc = descMatch?.[1] ?? descMatch?.[2];

  const stripped = decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600);

  return {
    url: res.url,
    domain: finalUrl.hostname,
    title: decodeHtmlEntities(rawTitle ?? finalUrl.hostname).replace(/\s+/g, ' ').trim().slice(0, 140),
    description: rawDesc ? decodeHtmlEntities(rawDesc).replace(/\s+/g, ' ').trim().slice(0, 240) : undefined,
    snippet: stripped,
  };
}

export const fetchWebPageTool: AiToolDefinition = {
  name: 'fetch_web_page',
  label: 'Safe Web URL Reader',
  description: 'Fetches title, metadata, and text snippet when a public URL is shared in the prompt (SSRF-protected).',
  async execute({ prompt }) {
    const match = prompt.match(URL_REGEX);
    if (!match) return null;
    const preview = await fetchSafeWebPreview(match[0]);
    if (!preview) return null;
    return [
      `Web Page Preview for ${preview.url}:`,
      `Title: ${preview.title}`,
      preview.description ? `Description: ${preview.description}` : null,
      preview.snippet ? `Snippet: ${preview.snippet}` : null,
    ]
      .filter(Boolean)
      .join('\n');
  },
};
