/** Thin fetch wrapper for the Guildly REST API (same-origin, cookie session). */

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });

  const contentType = res.headers.get('content-type')?.toLowerCase() ?? '';
  const text = await res.text();

  if (!res.ok) {
    let errorData: Record<string, unknown> = {};
    let errorMessage = `Request failed (${res.status})`;

    // Parse JSON error payload if present, otherwise extract proxy HTML/text safely
    if (contentType.includes('application/json') || text.trim().startsWith('{')) {
      try {
        errorData = JSON.parse(text) as Record<string, unknown>;
        if (typeof errorData.error === 'string') {
          errorMessage = errorData.error;
        } else if (typeof errorData.message === 'string') {
          errorMessage = errorData.message;
        }
      } catch {
        errorData = { raw: text };
      }
    } else {
      // Upstream reverse proxy HTML/text error (e.g. 502 Bad Gateway / 504 Timeout)
      const cleanSnippet = text
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 200);
      errorMessage = cleanSnippet || res.statusText || `Request failed (${res.status})`;
      errorData = { raw: text, statusText: res.statusText };
    }

    throw new ApiError(res.status, errorMessage, errorData);
  }

  if (!text.trim()) {
    return {} as T;
  }

  if (contentType.includes('application/json') || text.trim().startsWith('{') || text.trim().startsWith('[')) {
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as unknown as T;
    }
  }

  return text as unknown as T;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body: unknown = {}) => request<T>('POST', path, body),
  patch: <T>(path: string, body: unknown = {}) => request<T>('PATCH', path, body),
  put: <T>(path: string, body: unknown = {}) => request<T>('PUT', path, body),
  del: <T>(path: string) => request<T>('DELETE', path),
};
