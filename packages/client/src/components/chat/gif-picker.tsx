'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { KlipyGifDTO, KlipyStatusDTO } from '@guildly/shared';
import { api, ApiError } from '@/lib/api';
import { GifPlayer } from './media';

export interface GifPickerProps {
  open: boolean;
  canManageGuild: boolean;
  onClose: () => void;
  onSelectGif: (gif: KlipyGifDTO) => void;
}

export function GifPicker({ open, canManageGuild, onClose, onSelectGif }: GifPickerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [status, setStatus] = useState<KlipyStatusDTO | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [showKeyForm, setShowKeyForm] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [items, setItems] = useState<KlipyGifDTO[]>([]);
  const [page, setPage] = useState(1);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Close on Escape or outside click
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    }
    function handlePointerDown(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [open, onClose]);

  // Debounce search query
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 280);
    return () => clearTimeout(timer);
  }, [query]);

  // Load Klipy status when opened
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setStatusLoading(true);
    setKeyError(null);
    api
      .get<{ status: KlipyStatusDTO }>('/api/gifs/status')
      .then((res) => {
        if (cancelled) return;
        setStatus(res.status);
        setShowKeyForm(!res.status.configured);
      })
      .catch(() => {
        if (cancelled) return;
        setStatus({ configured: false, source: 'none' });
      })
      .finally(() => {
        if (!cancelled) setStatusLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Focus search input when configured and open
  useEffect(() => {
    if (open && status?.configured && !showKeyForm) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }, [open, status?.configured, showKeyForm]);

  const fetchGifs = useCallback(
    async (searchTerm: string, nextPage: number, append: boolean) => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);

      try {
        const endpoint = searchTerm
          ? `/api/gifs/search?q=${encodeURIComponent(searchTerm)}&page=${nextPage}&perPage=24`
          : `/api/gifs/trending?page=${nextPage}&perPage=24`;
        const res = await api.get<{ items: KlipyGifDTO[]; hasNext: boolean }>(endpoint);
        setItems((prev) => (append ? [...prev, ...res.items] : res.items));
        setHasNext(res.hasNext);
        setPage(nextPage);
      } catch (err) {
        if (err instanceof ApiError) {
          setError(err.message);
        } else {
          setError('Could not load GIFs from Klipy.');
        }
        if (!append) setItems([]);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [],
  );

  // Fetch GIFs whenever open + configured + query changes
  useEffect(() => {
    if (!open || !status?.configured || showKeyForm) return;
    void fetchGifs(debouncedQuery, 1, false);
  }, [open, status?.configured, showKeyForm, debouncedQuery, fetchGifs]);

  async function handleSaveApiKey(e: React.FormEvent) {
    e.preventDefault();
    if (!canManageGuild || savingKey) return;
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setKeyError('Enter your Klipy API key.');
      return;
    }

    setSavingKey(true);
    setKeyError(null);
    try {
      const res = await api.patch<{ status: KlipyStatusDTO }>('/api/gifs/config', {
        apiKey: trimmed,
      });
      setStatus(res.status);
      setApiKeyInput('');
      setShowKeyForm(false);
    } catch (err) {
      setKeyError(err instanceof ApiError ? err.message : 'Failed to save Klipy API key.');
    } finally {
      setSavingKey(false);
    }
  }

  async function handleClearApiKey() {
    if (!canManageGuild || savingKey) return;
    setSavingKey(true);
    setKeyError(null);
    try {
      const res = await api.patch<{ status: KlipyStatusDTO }>('/api/gifs/config', {
        apiKey: null,
      });
      setStatus(res.status);
      setItems([]);
      setShowKeyForm(!res.status.configured);
    } catch (err) {
      setKeyError(err instanceof ApiError ? err.message : 'Failed to clear Klipy API key.');
    } finally {
      setSavingKey(false);
    }
  }

  if (!open) return null;

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-label="Klipy GIF Picker"
      className="absolute bottom-full right-0 mb-2 z-40 flex w-[360px] sm:w-[420px] h-[440px] max-h-[70dvh] flex-col overflow-hidden rounded-2xl border border-cyan-400/40 bg-[#0b1322]/98 shadow-2xl backdrop-blur-md"
    >
      {/* Header */}
      <div className="flex items-center gap-2 border-b border-[#1c283d] px-3 py-2.5 shrink-0">
        {status?.configured && !showKeyForm ? (
          <div className="relative flex-1 min-w-0">
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search Klipy GIFs…"
              className="w-full rounded-lg border border-[#23324d] bg-[#070d18] pl-3 pr-7 py-1.5 text-xs text-white placeholder-[#6d839e] focus:border-cyan-400/70 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  searchInputRef.current?.focus();
                }}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-[#6d839e] hover:text-white cursor-pointer"
              >
                ×
              </button>
            )}
          </div>
        ) : (
          <div className="flex-1 text-xs font-semibold text-white">
            Klipy GIF Integration
          </div>
        )}

        {canManageGuild && status?.configured && (
          <button
            type="button"
            onClick={() => {
              setKeyError(null);
              setShowKeyForm((v) => !v);
            }}
            title={showKeyForm ? 'Back to GIFs' : 'Configure Klipy API key'}
            className="h-7 w-7 rounded-lg border border-[#23324d] bg-[#0e1b2d] hover:border-cyan-400/50 text-xs text-[#9ab0c7] hover:text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            {showKeyForm ? '←' : '⚙'}
          </button>
        )}

        <button
          type="button"
          onClick={onClose}
          title="Close (Esc)"
          className="h-7 w-7 rounded-lg border border-[#23324d] bg-[#0e1b2d] hover:border-rose-400/50 text-xs text-[#9ab0c7] hover:text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
        >
          ×
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3">
        {statusLoading ? (
          <div className="flex h-full items-center justify-center text-xs text-[#7c92ad]">
            Loading Klipy…
          </div>
        ) : !status?.configured || showKeyForm ? (
          <div className="flex h-full flex-col justify-center gap-3 px-2">
            <div className="space-y-1.5">
              <div className="text-sm font-semibold text-white">
                {status?.configured ? 'Update Klipy API Key' : 'Connect Klipy GIFs'}
              </div>
              <p className="text-xs leading-relaxed text-[#9ab0c7]">
                Add a free Klipy developer API key to enable in-chat GIF search and automatic{' '}
                <span className="font-mono text-cyan-300">klipy.com</span> link embeds.
              </p>
              <a
                href="https://klipy.com/developers"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-cyan-300 hover:text-cyan-200 hover:underline"
              >
                Get a free API key at klipy.com/developers ↗
              </a>
            </div>

            {canManageGuild ? (
              <form onSubmit={handleSaveApiKey} className="space-y-2.5">
                <input
                  type="password"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder="Paste your Klipy API key…"
                  autoComplete="off"
                  className="w-full rounded-lg border border-[#23324d] bg-[#070d18] px-3 py-2 text-xs text-white placeholder-[#6d839e] focus:border-cyan-400/70 focus:outline-none"
                />
                {keyError && (
                  <div className="text-[11px] text-rose-400">{keyError}</div>
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={savingKey || !apiKeyInput.trim()}
                    className="rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors cursor-pointer"
                  >
                    {savingKey ? 'Saving…' : 'Save Key'}
                  </button>
                  {status?.source === 'guild' && (
                    <button
                      type="button"
                      disabled={savingKey}
                      onClick={handleClearApiKey}
                      className="rounded-lg border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-300 transition-colors cursor-pointer"
                    >
                      Remove Saved Key
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-[#6d839e]">
                  Stored encrypted on your server. You can also set{' '}
                  <code className="text-[#9ab0c7]">KLIPY_API_KEY</code> in <code className="text-[#9ab0c7]">.env</code>.
                </p>
              </form>
            ) : (
              <div className="rounded-xl border border-[#1e2a3d] bg-[#08101d] p-3 text-xs text-[#8ba1bd]">
                Ask a guild admin to configure the Klipy API key to enable GIF search.
              </div>
            )}
          </div>
        ) : error ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center px-4">
            <div className="text-xs text-rose-300">{error}</div>
            <button
              type="button"
              onClick={() => void fetchGifs(debouncedQuery, 1, false)}
              className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 px-3 py-1 text-xs text-cyan-200 cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : loading ? (
          <div className="grid grid-cols-2 gap-2">
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                className="h-28 rounded-lg bg-[#121c2e] animate-pulse border border-[#1c283d]"
              />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="flex h-full items-center justify-center text-xs text-[#7c92ad]">
            {debouncedQuery ? `No GIFs found for "${debouncedQuery}".` : 'No trending GIFs available.'}
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#6d839e]">
              {debouncedQuery ? `Results for "${debouncedQuery}"` : 'Trending on Klipy'}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {items.map((gif) => (
                <button
                  key={`${gif.id}-${gif.slug}`}
                  type="button"
                  onClick={() => {
                    onSelectGif(gif);
                    onClose();
                  }}
                  title={gif.title}
                  className="group relative overflow-hidden rounded-lg border border-[#1c283d] bg-[#070d18] hover:border-cyan-400/70 focus:outline-none focus:border-cyan-400 transition-colors cursor-pointer"
                >
                  <GifPlayer
                    src={gif.previewUrl}
                    posterUrl={gif.posterUrl}
                    alt={gif.title}
                    hidePausedBadge
                    fillContainer
                    className="h-28 w-full"
                    mediaClassName="h-28 w-full object-cover transition-transform duration-200 group-hover:scale-105"
                  />
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent px-1.5 py-1 text-left text-[10px] text-white/90 truncate opacity-0 group-hover:opacity-100 transition-opacity">
                    {gif.title}
                  </div>
                </button>
              ))}
            </div>
            {hasNext && (
              <div className="pt-1 flex justify-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void fetchGifs(debouncedQuery, page + 1, true)}
                  className="rounded-lg border border-[#23324d] bg-[#0e1b2d] hover:border-cyan-400/50 disabled:opacity-40 px-3 py-1 text-xs text-cyan-200 hover:text-white transition-colors cursor-pointer"
                >
                  {loadingMore ? 'Loading…' : 'Load more'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between border-t border-[#1c283d] bg-[#080f1c] px-3 py-1.5 text-[10px] text-[#6d839e] shrink-0">
        <span>Powered by KLIPY</span>
        <span>Esc to close</span>
      </div>
    </div>
  );
}
