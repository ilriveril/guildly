/**
 * Extracts unfurlable URLs from message content.
 * URLs enclosed in angle brackets (<https://example.com>) are intentionally
 * suppressed by the user and skipped.
 */
export function extractUnfurlableUrls(content: string, maxUrls = 3): string[] {
  if (!content || !content.includes('http')) return [];

  // Matches either <http(s)://...> (suppressed) or bare http(s)://...
  const pattern = /<(https?:\/\/[^>\s]+)>|(https?:\/\/[^\s<>()]+)/gi;
  const urls: string[] = [];
  const seen = new Set<string>();

  let match: RegExpExecArray | null;
  while ((match = pattern.exec(content)) !== null) {
    const suppressed = match[1];
    const candidate = match[2];

    if (suppressed) {
      // User explicitly opted out of unfurling via angle brackets
      continue;
    }

    if (candidate) {
      // Strip trailing punctuation that often attaches to URLs in prose
      const cleaned = candidate.replace(/[.,!?;:)]+$/, '');
      try {
        const parsed = new URL(cleaned);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          const normalized = parsed.toString();
          if (!seen.has(normalized)) {
            seen.add(normalized);
            urls.push(normalized);
            if (urls.length >= maxUrls) break;
          }
        }
      } catch {
        // Skip invalid URL
      }
    }
  }

  return urls;
}
