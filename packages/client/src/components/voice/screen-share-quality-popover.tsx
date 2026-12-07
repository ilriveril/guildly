'use client';

import { useEffect, useRef } from 'react';
import {
  DEFAULT_GUILD_LIMITS,
  SCREEN_SHARE_FPS_OPTIONS,
  SCREEN_SHARE_RESOLUTIONS,
  clampScreenShareFps,
  clampScreenShareResolution,
  type ScreenShareFps,
  type ScreenShareResolution,
} from '@guildly/shared';
import { useCameraEffectsStore } from '@/stores/camera-effects-store';
import { useGuildStore } from '@/stores/guild-store';

const RES_META: Record<ScreenShareResolution, { label: string; sub: string }> = {
  '720p': { label: '720p', sub: '1280×720' },
  '1080p': { label: '1080p', sub: '1920×1080' },
  '1440p': { label: '1440p', sub: '2560×1440' },
  source: { label: '4K / Source', sub: 'Native display' },
};

const FPS_HINTS: Record<ScreenShareFps, string> = {
  15: 'Crisp text & slides',
  30: 'Balanced',
  60: 'Ultra smooth',
};

export function ScreenShareQualityPopover({
  open,
  onClose,
  className = '',
}: {
  open: boolean;
  onClose: () => void;
  className?: string;
}) {
  const screenResolution = useCameraEffectsStore((s) => s.screenResolution);
  const screenFps = useCameraEffectsStore((s) => s.screenFps);
  const setScreenResolution = useCameraEffectsStore((s) => s.setScreenResolution);
  const setScreenFps = useCameraEffectsStore((s) => s.setScreenFps);
  const limits = useGuildStore((s) => s.guild?.limits) ?? DEFAULT_GUILD_LIMITS;

  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  const effectiveRes = clampScreenShareResolution(screenResolution, limits.maxScreenShareResolution);
  const effectiveFps = clampScreenShareFps(screenFps, limits.maxScreenShareFps);
  const maxResIdx = SCREEN_SHARE_RESOLUTIONS.indexOf(limits.maxScreenShareResolution);

  return (
    <div
      ref={rootRef}
      onClick={(e) => e.stopPropagation()}
      className={`modal-panel w-76 max-w-[calc(100vw-24px)] rounded-2xl border border-emerald-500/35 bg-[#0f1420]/95 p-3.5 shadow-2xl backdrop-blur-xl text-white z-50 space-y-3 ${className}`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-sm">🖥️</span>
          <span className="text-xs font-semibold truncate">Screen Share Quality</span>
          <span className="rounded-md bg-emerald-500/20 border border-emerald-400/30 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200 shrink-0">
            {RES_META[effectiveRes].label} · {effectiveFps}fps
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="h-5 w-5 rounded-md text-[#8b95a7] hover:text-white hover:bg-white/10 text-xs flex items-center justify-center cursor-pointer"
          aria-label="Close Screen Share Quality"
        >
          ✕
        </button>
      </div>

      {/* Resolution Picker */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[#8b95a7]">
          <span>Resolution</span>
          {limits.maxScreenShareResolution !== 'source' && (
            <span className="text-amber-300/90 normal-case font-medium">
              Guild max: {RES_META[limits.maxScreenShareResolution].label}
            </span>
          )}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {SCREEN_SHARE_RESOLUTIONS.map((res, idx) => {
            const disabled = idx > maxResIdx;
            const active = effectiveRes === res;
            return (
              <button
                key={res}
                type="button"
                disabled={disabled}
                title={disabled ? `Capped at ${RES_META[limits.maxScreenShareResolution].label} by Guild Settings` : RES_META[res].sub}
                onClick={() => setScreenResolution(res)}
                className={`rounded-xl border px-2.5 py-1.5 text-left transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  active
                    ? 'border-emerald-400 bg-emerald-500/25 text-white'
                    : 'border-white/10 bg-[#161b28] text-[#c2c9d6] hover:bg-[#1e2536]'
                }`}
              >
                <div className="text-[11px] font-semibold">{RES_META[res].label}</div>
                <div className="text-[9px] text-[#8b95a7]">{RES_META[res].sub}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Frame Rate Picker */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[#8b95a7]">
          <span>Frame Rate</span>
          {limits.maxScreenShareFps < 60 && (
            <span className="text-amber-300/90 normal-case font-medium">
              Guild max: {limits.maxScreenShareFps} FPS
            </span>
          )}
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {SCREEN_SHARE_FPS_OPTIONS.map((fps) => {
            const disabled = fps > limits.maxScreenShareFps;
            const active = effectiveFps === fps;
            return (
              <button
                key={fps}
                type="button"
                disabled={disabled}
                title={disabled ? `Capped at ${limits.maxScreenShareFps} FPS by Guild Settings` : FPS_HINTS[fps]}
                onClick={() => setScreenFps(fps)}
                className={`rounded-xl border px-2 py-1.5 text-center transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  active
                    ? 'border-emerald-400 bg-emerald-500/25 text-white'
                    : 'border-white/10 bg-[#161b28] text-[#c2c9d6] hover:bg-[#1e2536]'
                }`}
              >
                <div className="text-[11px] font-semibold">{fps} FPS</div>
                <div className="text-[9px] text-[#8b95a7] truncate">{FPS_HINTS[fps].split(' ')[0]}</div>
              </button>
            );
          })}
        </div>
      </div>

      <p className="text-[10px] text-[#8b95a7] leading-relaxed pt-1 border-t border-white/10">
        {effectiveFps === 15
          ? 'Text/Detail encoder hint enabled for sharp code, docs & slides.'
          : 'Smooth Motion encoder hint & adaptive bitrate scaling enabled. Updates apply live.'}
      </p>
    </div>
  );
}
