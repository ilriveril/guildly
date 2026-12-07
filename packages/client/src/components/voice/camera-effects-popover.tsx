'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  CAMERA_FPS_OPTIONS,
  CAMERA_RESOLUTIONS,
  DEFAULT_GUILD_LIMITS,
  clampCameraFps,
  clampCameraResolution,
} from '@guildly/shared';
import {
  getProceduralBackgroundThumbnail,
  PRESET_BACKGROUNDS,
} from '@/lib/camera-effects/procedural-backgrounds';
import {
  BLUR_LIGHT_RADIUS,
  BLUR_MAX_RADIUS,
  BLUR_MIN_RADIUS,
  BLUR_STRONG_RADIUS,
  MAX_CUSTOM_BACKGROUNDS,
  MAX_CUSTOM_BACKGROUND_MB,
  getEffectLabel,
  useCameraEffectsStore,
} from '@/stores/camera-effects-store';
import { useGuildStore } from '@/stores/guild-store';
import { CameraDeviceSelector } from './camera-device-selector';
import { useCameraPreview } from './use-camera-preview';

export function CameraEffectsPopover({
  open,
  onClose,
  className = '',
}: {
  open: boolean;
  onClose: () => void;
  className?: string;
}) {
  const effect = useCameraEffectsStore((s) => s.effect);
  const blurRadius = useCameraEffectsStore((s) => s.blurRadius);
  const mirrorPreview = useCameraEffectsStore((s) => s.mirrorPreview);
  const cameraResolution = useCameraEffectsStore((s) => s.cameraResolution);
  const cameraFps = useCameraEffectsStore((s) => s.cameraFps);
  const adaptiveCameraStepDown = useCameraEffectsStore((s) => s.adaptiveCameraStepDown);
  const customBackgrounds = useCameraEffectsStore((s) => s.customBackgrounds);
  const processingState = useCameraEffectsStore((s) => s.processingState);
  const processingError = useCameraEffectsStore((s) => s.processingError);

  const setEffect = useCameraEffectsStore((s) => s.setEffect);
  const setBlurPreset = useCameraEffectsStore((s) => s.setBlurPreset);
  const setBlurRadius = useCameraEffectsStore((s) => s.setBlurRadius);
  const setMirrorPreview = useCameraEffectsStore((s) => s.setMirrorPreview);
  const setCameraResolution = useCameraEffectsStore((s) => s.setCameraResolution);
  const setCameraFps = useCameraEffectsStore((s) => s.setCameraFps);
  const setAdaptiveCameraStepDown = useCameraEffectsStore((s) => s.setAdaptiveCameraStepDown);
  const setStudioOpen = useCameraEffectsStore((s) => s.setStudioOpen);
  const addCustomBackground = useCameraEffectsStore((s) => s.addCustomBackground);
  const removeCustomBackground = useCameraEffectsStore((s) => s.removeCustomBackground);
  const limits = useGuildStore((s) => s.guild?.limits) ?? DEFAULT_GUILD_LIMITS;

  const [uploadError, setUploadError] = useState<string | null>(null);
  const [maxHeight, setMaxHeight] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const { stream, previewLoading, permissionError } = useCameraPreview(open);

  const presetThumbs = useMemo(() => {
    if (!open || typeof window === 'undefined') return {} as Record<string, string>;
    const map: Record<string, string> = {};
    for (const bg of PRESET_BACKGROUNDS) {
      map[bg.id] = getProceduralBackgroundThumbnail(bg.id);
    }
    return map;
  }, [open]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (stream) {
      el.srcObject = stream;
      void el.play().catch(() => undefined);
    } else {
      el.srcObject = null;
    }
  }, [stream, open]);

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

  useLayoutEffect(() => {
    if (!open) return;

    const updateMaxHeight = () => {
      const anchor = rootRef.current?.parentElement;
      if (!anchor) return;
      let topBoundary = 0;
      let el = anchor.parentElement;
      const clippingOverflow = new Set(['hidden', 'auto', 'scroll', 'clip']);
      while (el) {
        const style = window.getComputedStyle(el);
        if (clippingOverflow.has(style.overflowY) || clippingOverflow.has(style.overflow)) {
          topBoundary = Math.max(topBoundary, el.getBoundingClientRect().top);
        }
        el = el.parentElement;
      }
      const available = Math.floor(anchor.getBoundingClientRect().top - topBoundary - 20);
      setMaxHeight(Math.max(220, available));
    };

    updateMaxHeight();
    window.addEventListener('resize', updateMaxHeight);
    return () => {
      window.removeEventListener('resize', updateMaxHeight);
    };
  }, [open]);

  if (!open) return null;

  const isBlurActive = effect.kind === 'blur';
  const activeLabel = getEffectLabel(effect, customBackgrounds);
  const effectiveCamRes = clampCameraResolution(cameraResolution, limits.maxCameraResolution);
  const effectiveCamFps = clampCameraFps(cameraFps, limits.maxCameraFps);
  const maxCamResIdx = CAMERA_RESOLUTIONS.indexOf(limits.maxCameraResolution);

  return (
    <div
      ref={rootRef}
      onClick={(e) => e.stopPropagation()}
      style={{ maxHeight: maxHeight ? `${maxHeight}px` : 'calc(100vh - 6rem)' }}
      className={`modal-panel w-80 max-w-[calc(100vw-24px)] rounded-2xl border border-indigo-500/35 bg-[#0f1420]/95 shadow-2xl backdrop-blur-xl text-white z-50 flex flex-col overflow-hidden ${className}`}
    >
      {/* Header */}
      <div className="shrink-0 flex items-center justify-between gap-2 px-3.5 pt-3 pb-2 border-b border-white/10">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-sm">✨</span>
          <span className="text-xs font-semibold truncate">Camera Effects</span>
          <span className="rounded-md bg-indigo-500/20 border border-indigo-400/30 px-1.5 py-0.5 text-[10px] font-medium text-indigo-200 truncate">
            {activeLabel}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="h-5 w-5 rounded-md text-[#8b95a7] hover:text-white hover:bg-white/10 text-xs flex items-center justify-center cursor-pointer"
          aria-label="Close Camera Effects"
        >
          ✕
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-2.5 space-y-2.5">
        {/* Live Preview Tile */}
        <div className="relative h-32 w-full shrink-0 rounded-xl overflow-hidden border border-white/10 bg-[#070a11]">
          {stream ? (
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full object-cover ${mirrorPreview ? '-scale-x-100' : ''}`}
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center p-3 text-center gap-1 text-[11px] text-[#8b95a7]">
              <span>📹</span>
              <span>{permissionError ?? 'Starting camera preview…'}</span>
            </div>
          )}

          {(previewLoading || processingState === 'loading') && (
            <div className="absolute inset-0 bg-black/55 backdrop-blur-xs flex items-center justify-center text-[11px] font-medium text-indigo-200">
              Loading AI segmentation…
            </div>
          )}
        </div>

        {/* Camera Device Selector */}
        <CameraDeviceSelector variant="compact" />

        {(processingError || uploadError) && (
          <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
            {uploadError ?? processingError}
          </div>
        )}

        {/* Quick Blur Presets */}
        <div className="space-y-1.5">
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() => setEffect({ kind: 'none' })}
              className={`rounded-xl border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                effect.kind === 'none'
                  ? 'border-indigo-400 bg-indigo-500/25 text-white'
                  : 'border-white/10 bg-[#161b28] text-[#c2c9d6] hover:bg-[#1e2536]'
              }`}
            >
              None
            </button>
            <button
              type="button"
              onClick={() => setBlurPreset('light')}
              className={`rounded-xl border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                isBlurActive && effect.blurRadius === BLUR_LIGHT_RADIUS
                  ? 'border-indigo-400 bg-indigo-500/25 text-white'
                  : 'border-white/10 bg-[#161b28] text-[#c2c9d6] hover:bg-[#1e2536]'
              }`}
            >
              Light ({BLUR_LIGHT_RADIUS}px)
            </button>
            <button
              type="button"
              onClick={() => setBlurPreset('strong')}
              className={`rounded-xl border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                isBlurActive && effect.blurRadius === BLUR_STRONG_RADIUS
                  ? 'border-indigo-400 bg-indigo-500/25 text-white'
                  : 'border-white/10 bg-[#161b28] text-[#c2c9d6] hover:bg-[#1e2536]'
              }`}
            >
              Strong ({BLUR_STRONG_RADIUS}px)
            </button>
          </div>

          {/* Continuous Blur Intensity Slider */}
          <div className="rounded-xl border border-white/10 bg-[#121723] px-2.5 py-1.5 space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[#c2c9d6] font-medium">Blur Intensity</span>
              <span className="font-mono text-indigo-300">
                {isBlurActive ? `${effect.blurRadius}px` : `${blurRadius}px`}
              </span>
            </div>
            <input
              type="range"
              min={BLUR_MIN_RADIUS}
              max={BLUR_MAX_RADIUS}
              step={1}
              value={isBlurActive ? effect.blurRadius : blurRadius}
              onChange={(e) => setBlurRadius(Number(e.target.value))}
              className="w-full accent-indigo-500 cursor-pointer"
            />
          </div>
        </div>

        {/* Procedural + Custom Backgrounds Grid */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[#8b95a7]">
            <span>Virtual Backgrounds</span>
            <span>Local Only</span>
          </div>

          <div className="grid grid-cols-4 gap-1.5">
            {PRESET_BACKGROUNDS.map((bg) => {
              const active = effect.kind === 'image' && effect.id === bg.id;
              const thumb = presetThumbs[bg.id];
              return (
                <button
                  key={bg.id}
                  type="button"
                  title={`${bg.name} (${bg.tag})`}
                  onClick={() => setEffect({ kind: 'image', id: bg.id })}
                  className={`group relative aspect-video rounded-lg overflow-hidden border transition-all cursor-pointer ${
                    active
                      ? 'border-indigo-400 ring-2 ring-indigo-400/50'
                      : 'border-white/15 hover:border-white/40'
                  }`}
                >
                  {thumb && (
                    <img src={thumb} alt={bg.name} className="w-full h-full object-cover" />
                  )}
                  <span className="absolute inset-x-0 bottom-0 bg-black/70 px-1 py-0.5 text-[8px] text-white truncate">
                    {bg.name.split(' ')[0]}
                  </span>
                </button>
              );
            })}

            {customBackgrounds.map((custom) => {
              const active = effect.kind === 'image' && effect.id === custom.id;
              return (
                <div
                  key={custom.id}
                  className={`group relative aspect-video rounded-lg overflow-hidden border ${
                    active
                      ? 'border-indigo-400 ring-2 ring-indigo-400/50'
                      : 'border-white/15 hover:border-white/40'
                  }`}
                >
                  <button
                    type="button"
                    title={custom.name}
                    onClick={() => setEffect({ kind: 'image', id: custom.id })}
                    className="w-full h-full cursor-pointer"
                  >
                    <img
                      src={custom.dataUrl}
                      alt={custom.name}
                      className="w-full h-full object-cover"
                    />
                  </button>
                  <button
                    type="button"
                    title="Delete custom background"
                    onClick={(e) => {
                      e.stopPropagation();
                      void removeCustomBackground(custom.id);
                    }}
                    className="absolute top-0.5 right-0.5 h-4 w-4 rounded-full bg-black/80 text-[9px] text-white opacity-0 group-hover:opacity-100 hover:bg-rose-600 flex items-center justify-center cursor-pointer transition-opacity"
                  >
                    ✕
                  </button>
                </div>
              );
            })}

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title={`Upload custom background image (max ${MAX_CUSTOM_BACKGROUND_MB} MB · up to ${MAX_CUSTOM_BACKGROUNDS} saved)`}
              className="aspect-video rounded-lg border border-dashed border-white/25 bg-[#141926] hover:bg-[#1c2336] hover:border-indigo-400/60 flex flex-col items-center justify-center text-[10px] text-[#c2c9d6] cursor-pointer transition-colors"
            >
              <span className="text-xs leading-none">+</span>
              <span>Upload</span>
            </button>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              setUploadError(null);
              try {
                await addCustomBackground(file);
              } catch (err) {
                setUploadError(err instanceof Error ? err.message : 'Failed to load image.');
              }
            }}
          />
        </div>

        {/* Camera Quality Controls */}
        <div className="pt-1.5 border-t border-white/10 space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[#8b95a7]">
            <span>Camera Quality</span>
            <span className="text-indigo-300 font-mono">
              {effectiveCamRes} · {effectiveCamFps}fps
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            {CAMERA_RESOLUTIONS.map((res, idx) => {
              const disabled = idx > maxCamResIdx;
              const active = effectiveCamRes === res;
              return (
                <button
                  key={res}
                  type="button"
                  disabled={disabled}
                  title={disabled ? `Capped at ${limits.maxCameraResolution} by Guild Settings` : res}
                  onClick={() => setCameraResolution(res)}
                  className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    active
                      ? 'border-indigo-400 bg-indigo-500/25 text-white'
                      : 'border-white/10 bg-[#161b28] text-[#c2c9d6] hover:bg-[#1e2536]'
                  }`}
                >
                  {res}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            {CAMERA_FPS_OPTIONS.map((fps) => {
              const disabled = fps > limits.maxCameraFps;
              const active = effectiveCamFps === fps;
              return (
                <button
                  key={fps}
                  type="button"
                  disabled={disabled}
                  title={disabled ? `Capped at ${limits.maxCameraFps} FPS by Guild Settings` : `${fps} FPS`}
                  onClick={() => setCameraFps(fps)}
                  className={`rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    active
                      ? 'border-indigo-400 bg-indigo-500/25 text-white'
                      : 'border-white/10 bg-[#161b28] text-[#c2c9d6] hover:bg-[#1e2536]'
                  }`}
                >
                  {fps} FPS
                </button>
              );
            })}
          </div>

          <label className="flex items-center justify-between gap-2 text-[11px] text-[#c2c9d6] cursor-pointer select-none">
            <span title="Automatically step camera down to 480p / 24fps while screen sharing to save bandwidth">
              📉 Step-down during screen share
            </span>
            <input
              type="checkbox"
              checked={adaptiveCameraStepDown}
              onChange={(e) => setAdaptiveCameraStepDown(e.target.checked)}
              className="accent-indigo-500 h-3.5 w-3.5 cursor-pointer"
            />
          </label>
        </div>

        {/* Mirror Self-View Toggle & Studio Modal Button */}
        <div className="pt-1.5 border-t border-white/10 space-y-1.5">
          <label className="flex items-center justify-between gap-2 text-[11px] text-[#c2c9d6] cursor-pointer select-none">
            <span title="Applies only to your local preview; peers always see unflipped video">
              🪞 Mirror Self-View
            </span>
            <input
              type="checkbox"
              checked={mirrorPreview}
              onChange={(e) => setMirrorPreview(e.target.checked)}
              className="accent-indigo-500 h-3.5 w-3.5 cursor-pointer"
            />
          </label>

          <button
            type="button"
            onClick={() => {
              onClose();
              setStudioOpen(true);
            }}
            className="w-full rounded-xl border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 px-3 py-1.5 text-xs font-medium text-indigo-200 transition-colors cursor-pointer flex items-center justify-center gap-1.5"
          >
            <span>🎬</span>
            <span>Open Camera &amp; Effects Studio</span>
          </button>
        </div>
      </div>
    </div>
  );
}
