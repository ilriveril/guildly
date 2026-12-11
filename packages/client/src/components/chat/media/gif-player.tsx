'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

interface PlaybackState {
  focused: boolean;
  visible: boolean;
  reducedMotion: boolean;
}

const SERVER_SNAPSHOT: PlaybackState = {
  focused: true,
  visible: true,
  reducedMotion: false,
};

let currentSnapshot: PlaybackState = SERVER_SNAPSHOT;
const listeners = new Set<() => void>();
let teardownGlobalListeners: (() => void) | null = null;

function readBrowserPlaybackState(): PlaybackState {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return SERVER_SNAPSHOT;
  }
  const visible = document.visibilityState === 'visible';
  const focused = visible && document.hasFocus();
  const reducedMotion =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false;
  return { focused, visible, reducedMotion };
}

function emitPlaybackChange(next: PlaybackState) {
  if (
    currentSnapshot.focused === next.focused &&
    currentSnapshot.visible === next.visible &&
    currentSnapshot.reducedMotion === next.reducedMotion
  ) {
    return;
  }
  currentSnapshot = next;
  for (const listener of listeners) {
    listener();
  }
}

function ensureGlobalListeners() {
  if (teardownGlobalListeners || typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }

  currentSnapshot = readBrowserPlaybackState();

  const onFocus = () => {
    emitPlaybackChange({
      ...currentSnapshot,
      focused: true,
      visible: document.visibilityState === 'visible',
    });
  };

  const onBlur = () => {
    // Clicking an embedded iframe (e.g. YouTube) inside the app triggers window blur even though the app is still active.
    if (document.activeElement?.tagName === 'IFRAME') {
      return;
    }
    emitPlaybackChange({
      ...currentSnapshot,
      focused: false,
    });
  };

  const onVisibilityChange = () => {
    const visible = document.visibilityState === 'visible';
    emitPlaybackChange({
      ...currentSnapshot,
      visible,
      focused: visible ? document.hasFocus() : false,
    });
  };

  const mql =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;

  const onMotionChange = (e: MediaQueryListEvent) => {
    emitPlaybackChange({
      ...currentSnapshot,
      reducedMotion: e.matches,
    });
  };

  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onBlur);
  document.addEventListener('visibilitychange', onVisibilityChange);
  mql?.addEventListener('change', onMotionChange);

  teardownGlobalListeners = () => {
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('blur', onBlur);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    mql?.removeEventListener('change', onMotionChange);
    teardownGlobalListeners = null;
  };
}

function subscribePlaybackState(listener: () => void): () => void {
  ensureGlobalListeners();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && teardownGlobalListeners) {
      teardownGlobalListeners();
    }
  };
}

function getPlaybackSnapshot(): PlaybackState {
  return currentSnapshot;
}

function getServerPlaybackSnapshot(): PlaybackState {
  return SERVER_SNAPSHOT;
}

/**
 * Reactively tracks whether animated GIFs should play based on window focus,
 * tab visibility, and prefers-reduced-motion.
 */
export function useAppPlaybackState(): PlaybackState {
  return useSyncExternalStore(
    subscribePlaybackState,
    getPlaybackSnapshot,
    getServerPlaybackSnapshot,
  );
}

// Cache of captured first-frame static posters for <img> GIFs without an explicit posterUrl.
const MAX_POSTER_CACHE = 150;
const capturedPosterCache = new Map<string, string | null>();
const inflightPosterCaptures = new Set<string>();

function storeCapturedPoster(url: string, dataUrl: string | null) {
  if (capturedPosterCache.size >= MAX_POSTER_CACHE) {
    const oldest = capturedPosterCache.keys().next().value;
    if (oldest !== undefined) capturedPosterCache.delete(oldest);
  }
  capturedPosterCache.set(url, dataUrl);
}

function drawFirstFrameToDataUrl(img: HTMLImageElement): string | null {
  const natW = img.naturalWidth;
  const natH = img.naturalHeight;
  if (!natW || !natH) return null;

  const maxDim = 480;
  const scale = Math.min(1, maxDim / Math.max(natW, natH));
  const targetW = Math.max(1, Math.round(natW * scale));
  const targetH = Math.max(1, Math.round(natH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  try {
    ctx.drawImage(img, 0, 0, targetW, targetH);
    return canvas.toDataURL('image/png');
  } catch {
    // Tainted canvas (cross-origin image without CORS headers)
    return null;
  }
}

function isSameOriginUrl(url: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URL(url, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

export interface GifPlayerProps {
  /** Primary animated GIF/WebP URL (used when mp4Url is unavailable or fails). */
  src: string;
  /** Optional muted looping MP4 URL for hardware-accelerated playback & instant pause. */
  mp4Url?: string;
  /** Optional static still-frame URL shown when paused or while loading. */
  posterUrl?: string;
  alt: string;
  width?: number;
  height?: number;
  className?: string;
  mediaClassName?: string;
  /** Hide the small "GIF" paused indicator pill (e.g. inside dense picker thumbnails). */
  hidePausedBadge?: boolean;
  /** Fill parent box dimensions (e.g. fixed-height picker tiles) instead of using intrinsic aspect ratio. */
  fillContainer?: boolean;
}

export function GifPlayer({
  src,
  mp4Url,
  posterUrl,
  alt,
  width,
  height,
  className,
  mediaClassName = 'block max-h-72 w-auto max-w-full object-contain',
  hidePausedBadge = false,
  fillContainer = false,
}: GifPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const playback = useAppPlaybackState();
  const [isInView, setIsInView] = useState(true);
  const [isHovered, setIsHovered] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [capturedPoster, setCapturedPoster] = useState<string | null>(() => {
    const cached = capturedPosterCache.get(src);
    return typeof cached === 'string' ? cached : null;
  });

  // Reset per-source error/poster state when src or mp4Url changes
  useEffect(() => {
    setVideoFailed(false);
    const cached = capturedPosterCache.get(src);
    setCapturedPoster(typeof cached === 'string' ? cached : null);
  }, [src, mp4Url]);

  // Observe viewport intersection so off-screen GIFs pause automatically
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setIsInView(entry.isIntersecting);
        }
      },
      { rootMargin: '120px', threshold: 0.01 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const useVideo = Boolean(mp4Url) && !videoFailed;
  const shouldPlay =
    playback.visible &&
    isInView &&
    (playback.reducedMotion ? playback.focused && isHovered : playback.focused);

  // Drive native HTML5 <video> play/pause state
  useEffect(() => {
    if (!useVideo) return;
    const video = videoRef.current;
    if (!video) return;

    if (shouldPlay) {
      const p = video.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          // Autoplay blocked or aborted; ignore gracefully
        });
      }
    } else {
      video.pause();
    }
  }, [useVideo, shouldPlay]);

  // For cross-origin <img> GIFs without an explicit posterUrl, opportunistically capture frame 0 once via CORS probe
  useEffect(() => {
    if (useVideo || posterUrl || !src || isSameOriginUrl(src)) return;
    if (capturedPosterCache.has(src) || inflightPosterCaptures.has(src)) return;

    let cancelled = false;
    inflightPosterCaptures.add(src);

    const probe = new Image();
    probe.crossOrigin = 'anonymous';
    probe.decoding = 'async';
    probe.onload = () => {
      inflightPosterCaptures.delete(src);
      const dataUrl = drawFirstFrameToDataUrl(probe);
      storeCapturedPoster(src, dataUrl);
      if (!cancelled && dataUrl) {
        setCapturedPoster(dataUrl);
      }
    };
    probe.onerror = () => {
      inflightPosterCaptures.delete(src);
      storeCapturedPoster(src, null);
    };
    probe.src = src;

    return () => {
      cancelled = true;
    };
  }, [useVideo, posterUrl, src]);

  function handleImgLoad(e: React.SyntheticEvent<HTMLImageElement>) {
    const img = e.currentTarget;
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalSize((prev) =>
        prev && prev.w === img.naturalWidth && prev.h === img.naturalHeight
          ? prev
          : { w: img.naturalWidth, h: img.naturalHeight },
      );
    }
    // Same-origin GIFs (e.g. uploaded attachments) can be frozen directly with zero extra request
    if (!posterUrl && !capturedPoster && isSameOriginUrl(src) && !capturedPosterCache.has(src)) {
      const dataUrl = drawFirstFrameToDataUrl(img);
      storeCapturedPoster(src, dataUrl);
      if (dataUrl) {
        setCapturedPoster(dataUrl);
      }
    }
  }

  const effectivePoster = posterUrl || capturedPoster;
  const fallbackWidth = naturalSize?.w ?? width ?? 260;
  const fallbackHeight = naturalSize?.h ?? height ?? 160;

  return (
    <div
      ref={containerRef}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      className={className ? `relative ${className}` : 'relative'}
    >
      {useVideo ? (
        <video
          ref={videoRef}
          src={mp4Url}
          poster={posterUrl}
          aria-label={alt}
          width={width}
          height={height}
          muted
          loop
          playsInline
          preload="metadata"
          onLoadedData={(e) => {
            if (shouldPlay) {
              e.currentTarget.play().catch(() => {});
            }
          }}
          onError={() => setVideoFailed(true)}
          className={mediaClassName}
        />
      ) : shouldPlay ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={alt}
          width={width}
          height={height}
          loading="lazy"
          onLoad={handleImgLoad}
          className={mediaClassName}
        />
      ) : effectivePoster ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={effectivePoster}
          alt={alt}
          width={width}
          height={height}
          className={mediaClassName}
        />
      ) : (
        <div
          aria-label={`${alt} (paused)`}
          style={
            fillContainer
              ? undefined
              : {
                  aspectRatio: `${fallbackWidth} / ${fallbackHeight}`,
                  width: `${Math.min(fallbackWidth, 360)}px`,
                }
          }
          className={
            fillContainer
              ? 'flex h-full w-full items-center justify-center bg-[#0b111d] text-[10px] font-semibold tracking-wider text-[#7c92ad]'
              : 'flex max-h-72 max-w-full items-center justify-center bg-[#0b111d] text-[11px] font-semibold tracking-wider text-[#7c92ad]'
          }
        >
          <span className="rounded-md border border-white/10 bg-black/50 px-2 py-0.5 uppercase">
            GIF Paused
          </span>
        </div>
      )}

      {!shouldPlay && !hidePausedBadge && (useVideo || Boolean(effectivePoster)) && (
        <div className="pointer-events-none absolute bottom-2 left-2 rounded-md border border-white/15 bg-black/75 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white/90 backdrop-blur-xs">
          GIF
        </div>
      )}
    </div>
  );
}
