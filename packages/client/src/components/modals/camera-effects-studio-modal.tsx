'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CAMERA_FPS_OPTIONS,
  CAMERA_RESOLUTIONS,
  DEFAULT_GUILD_LIMITS,
  clampCameraFps,
  clampCameraResolution,
} from '@guildly/shared';
import { ModalBackdrop } from '@/components/modals/modal-backdrop';
import { CameraDeviceSelector } from '@/components/voice/camera-device-selector';
import { useCameraPreview } from '@/components/voice/use-camera-preview';
import {
  getProceduralBackgroundThumbnail,
  PRESET_BACKGROUNDS,
} from '@/lib/camera-effects/procedural-backgrounds';
import { useVoiceMediaStore, voiceController } from '@/lib/webrtc-manager';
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

export function CameraEffectsStudioModal() {
  const studioOpen = useCameraEffectsStore((s) => s.studioOpen);
  const setStudioOpen = useCameraEffectsStore((s) => s.setStudioOpen);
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
  const addCustomBackground = useCameraEffectsStore((s) => s.addCustomBackground);
  const removeCustomBackground = useCameraEffectsStore((s) => s.removeCustomBackground);
  const limits = useGuildStore((s) => s.guild?.limits) ?? DEFAULT_GUILD_LIMITS;

  const connectedChannelId = useVoiceMediaStore((s) => s.connectedChannelId);
  const videoEnabled = useVoiceMediaStore((s) => s.videoEnabled);

  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const { stream, isTemporaryPreview, previewLoading, permissionError } =
    useCameraPreview(studioOpen);

  const presetThumbs = useMemo(() => {
    if (!studioOpen || typeof window === 'undefined') return {} as Record<string, string>;
    const map: Record<string, string> = {};
    for (const bg of PRESET_BACKGROUNDS) {
      map[bg.id] = getProceduralBackgroundThumbnail(bg.id);
    }
    return map;
  }, [studioOpen]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (stream) {
      el.srcObject = stream;
      void el.play().catch(() => undefined);
    } else {
      el.srcObject = null;
    }
  }, [stream, studioOpen]);

  useEffect(() => {
    if (!studioOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setStudioOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [studioOpen, setStudioOpen]);

  if (!studioOpen) return null;

  const isBlurActive = effect.kind === 'blur';
  const activeLabel = getEffectLabel(effect, customBackgrounds);
  const effectiveCamRes = clampCameraResolution(cameraResolution, limits.maxCameraResolution);
  const effectiveCamFps = clampCameraFps(cameraFps, limits.maxCameraFps);
  const maxCamResIdx = CAMERA_RESOLUTIONS.indexOf(limits.maxCameraResolution);

  return (
    <ModalBackdrop
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-2.5 sm:p-4 animate-in fade-in duration-150"
      onClose={() => setStudioOpen(false)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl rounded-2xl border border-indigo-500/35 bg-[#0f1420] shadow-2xl overflow-hidden flex flex-col max-h-[90dvh] md:max-h-[90vh]"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between gap-3 bg-[#121827]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center text-lg">
              🎬
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-white truncate">
                Camera &amp; Effects Studio
              </h2>
              <p className="text-[11px] text-[#8b95a7] truncate">
                Configure background blur, virtual scenes, and preview mirroring before or during a call
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setStudioOpen(false)}
            className="h-8 w-8 rounded-lg border border-white/10 bg-[#182032] hover:bg-[#222d46] text-[#c2c9d6] hover:text-white flex items-center justify-center text-sm cursor-pointer"
            aria-label="Close Camera Studio"
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left Column: Live Interactive Preview */}
          <div className="lg:col-span-7 space-y-3">
            <div className="relative aspect-video w-full rounded-2xl overflow-hidden border border-white/15 bg-[#070a11] shadow-xl">
              {stream ? (
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className={`w-full h-full object-cover ${mirrorPreview ? '-scale-x-100' : ''}`}
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center gap-2 text-xs text-[#8b95a7]">
                  <span className="text-3xl">📹</span>
                  <span>{permissionError ?? 'Initializing live camera preview…'}</span>
                </div>
              )}

              {/* Top Overlay Badges */}
              <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2 pointer-events-none">
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-black/75 backdrop-blur-md border border-white/15 px-2.5 py-1 text-[11px] font-medium text-white">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      videoEnabled ? 'bg-emerald-400 animate-pulse' : 'bg-indigo-400'
                    }`}
                  />
                  <span>{isTemporaryPreview ? 'Pre-Call Local Preview' : 'Live Camera Output'}</span>
                </span>

                <span className="rounded-lg bg-black/75 backdrop-blur-md border border-indigo-400/35 px-2.5 py-1 text-[11px] font-semibold text-indigo-200">
                  {activeLabel}
                </span>
              </div>

              {(previewLoading || processingState === 'loading') && (
                <div className="absolute inset-0 bg-black/60 backdrop-blur-xs flex flex-col items-center justify-center gap-2 text-xs font-medium text-indigo-200">
                  <div className="h-6 w-6 rounded-full border-2 border-indigo-400 border-t-transparent animate-spin" />
                  <span>Loading local AI segmentation model…</span>
                </div>
              )}
            </div>

            {(processingError || uploadError) && (
              <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                ⚠️ {uploadError ?? processingError}
              </div>
            )}

            {/* Camera Device Selector */}
            <CameraDeviceSelector variant="card" />

            {/* Mirror Preview Toggle + Live Camera Action */}
            <div className="rounded-2xl border border-white/10 bg-[#131926] p-3.5 flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-3 cursor-pointer select-none min-w-0">
                <input
                  type="checkbox"
                  checked={mirrorPreview}
                  onChange={(e) => setMirrorPreview(e.target.checked)}
                  className="accent-indigo-500 h-4 w-4 cursor-pointer shrink-0"
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white">🪞 Mirror My Preview</div>
                  <div className="text-[11px] text-[#8b95a7]">
                    Flips only your local self-views. Peers always receive unflipped video.
                  </div>
                </div>
              </label>

              {connectedChannelId && (
                <button
                  type="button"
                  onClick={() => void voiceController.toggleCamera()}
                  className={`rounded-xl border px-3.5 py-2 text-xs font-semibold cursor-pointer transition-colors shrink-0 ${
                    videoEnabled
                      ? 'border-rose-500/40 bg-rose-500/20 hover:bg-rose-500/30 text-rose-200'
                      : 'border-indigo-500/50 bg-indigo-600 hover:bg-indigo-500 text-white'
                  }`}
                >
                  {videoEnabled ? '📹 Stop Sharing Camera' : '📹 Go Live with Camera'}
                </button>
              )}
            </div>

            {/* Camera Video Quality & Adaptive Step-down */}
            <div className="rounded-2xl border border-white/10 bg-[#131926] p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-[#8b95a7]">
                  Camera Video Quality
                </span>
                <span className="rounded-md bg-indigo-500/20 border border-indigo-400/30 px-2 py-0.5 text-[11px] font-mono text-indigo-200">
                  {effectiveCamRes} · {effectiveCamFps} FPS
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <div className="text-[11px] text-[#c2c9d6] font-medium">Resolution</div>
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
                          className={`rounded-xl border px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                            active
                              ? 'border-indigo-400 bg-indigo-500/25 text-white'
                              : 'border-white/10 bg-[#182030] text-[#c2c9d6] hover:bg-[#202a3e]'
                          }`}
                        >
                          {res}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] text-[#c2c9d6] font-medium">Frame Rate</div>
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
                          className={`rounded-xl border px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                            active
                              ? 'border-indigo-400 bg-indigo-500/25 text-white'
                              : 'border-white/10 bg-[#182030] text-[#c2c9d6] hover:bg-[#202a3e]'
                          }`}
                        >
                          {fps} FPS
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <label className="flex items-center gap-3 cursor-pointer select-none pt-1 border-t border-white/10">
                <input
                  type="checkbox"
                  checked={adaptiveCameraStepDown}
                  onChange={(e) => setAdaptiveCameraStepDown(e.target.checked)}
                  className="accent-indigo-500 h-4 w-4 cursor-pointer shrink-0"
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white">
                    📉 Auto step-down camera to 480p / 24fps while screen sharing
                  </div>
                  <div className="text-[11px] text-[#8b95a7]">
                    Preserves upload bandwidth for sharp screen shares in peer-to-peer rooms.
                  </div>
                </div>
              </label>
            </div>
          </div>

          {/* Right Column: Blur & Virtual Background Controls */}
          <div className="lg:col-span-5 space-y-4">
            {/* Blur Controls */}
            <div className="rounded-2xl border border-white/10 bg-[#131926] p-3.5 space-y-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#8b95a7]">
                Background Blur
              </div>

              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setEffect({ kind: 'none' })}
                  className={`rounded-xl border px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
                    effect.kind === 'none'
                      ? 'border-indigo-400 bg-indigo-500/25 text-white'
                      : 'border-white/10 bg-[#182030] text-[#c2c9d6] hover:bg-[#202a3e]'
                  }`}
                >
                  Off
                </button>
                <button
                  type="button"
                  onClick={() => setBlurPreset('light')}
                  className={`rounded-xl border px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
                    isBlurActive && effect.blurRadius === BLUR_LIGHT_RADIUS
                      ? 'border-indigo-400 bg-indigo-500/25 text-white'
                      : 'border-white/10 bg-[#182030] text-[#c2c9d6] hover:bg-[#202a3e]'
                  }`}
                >
                  Light ({BLUR_LIGHT_RADIUS}px)
                </button>
                <button
                  type="button"
                  onClick={() => setBlurPreset('strong')}
                  className={`rounded-xl border px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
                    isBlurActive && effect.blurRadius === BLUR_STRONG_RADIUS
                      ? 'border-indigo-400 bg-indigo-500/25 text-white'
                      : 'border-white/10 bg-[#182030] text-[#c2c9d6] hover:bg-[#202a3e]'
                  }`}
                >
                  Strong ({BLUR_STRONG_RADIUS}px)
                </button>
              </div>

              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#c2c9d6]">Blur Intensity</span>
                  <span className="font-mono font-semibold text-indigo-300">
                    {isBlurActive ? effect.blurRadius : blurRadius}px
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
                <div className="flex justify-between text-[10px] text-[#6d7890]">
                  <span>Subtle ({BLUR_MIN_RADIUS}px)</span>
                  <span>Max Bokeh ({BLUR_MAX_RADIUS}px)</span>
                </div>
              </div>
            </div>

            {/* Procedural Environments */}
            <div className="rounded-2xl border border-white/10 bg-[#131926] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-[#8b95a7]">
                  Virtual Environments
                </span>
                <span className="text-[10px] text-indigo-300">6 Procedural</span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {PRESET_BACKGROUNDS.map((bg) => {
                  const active = effect.kind === 'image' && effect.id === bg.id;
                  const thumb = presetThumbs[bg.id];
                  return (
                    <button
                      key={bg.id}
                      type="button"
                      onClick={() => setEffect({ kind: 'image', id: bg.id })}
                      className={`group relative aspect-video rounded-xl overflow-hidden border text-left transition-all cursor-pointer ${
                        active
                          ? 'border-indigo-400 ring-2 ring-indigo-400/50'
                          : 'border-white/10 hover:border-white/35'
                      }`}
                    >
                      {thumb && (
                        <img src={thumb} alt={bg.name} className="w-full h-full object-cover" />
                      )}
                      <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/15 to-transparent" />
                      <div className="absolute bottom-1.5 left-2 right-2">
                        <div className="text-[11px] font-semibold text-white truncate">
                          {bg.name}
                        </div>
                        <div className="text-[9px] text-[#c2c9d6] truncate">{bg.tag}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Custom Local Backgrounds */}
            <div className="rounded-2xl border border-white/10 bg-[#131926] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold uppercase tracking-wider text-[#8b95a7]">
                    Custom Backgrounds
                  </div>
                  <div className="text-[10px] text-[#6d7890]">
                    Up to {MAX_CUSTOM_BACKGROUNDS} images (max {MAX_CUSTOM_BACKGROUND_MB} MB each, 1080p) · Stored locally in IndexedDB
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="rounded-lg border border-indigo-500/40 bg-indigo-500/15 hover:bg-indigo-500/25 px-2.5 py-1 text-[11px] font-medium text-indigo-200 cursor-pointer"
                >
                  + Upload Image
                </button>
              </div>

              {customBackgrounds.length > 0 ? (
                <div className="grid grid-cols-3 gap-2">
                  {customBackgrounds.map((custom) => {
                    const active = effect.kind === 'image' && effect.id === custom.id;
                    return (
                      <div
                        key={custom.id}
                        className={`group relative aspect-video rounded-xl overflow-hidden border ${
                          active
                            ? 'border-indigo-400 ring-2 ring-indigo-400/50'
                            : 'border-white/10 hover:border-white/35'
                        }`}
                      >
                        <button
                          type="button"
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
                          title="Delete background"
                          onClick={(e) => {
                            e.stopPropagation();
                            void removeCustomBackground(custom.id);
                          }}
                          className="absolute top-1 right-1 h-5 w-5 rounded-full bg-black/80 text-[10px] text-white opacity-0 group-hover:opacity-100 hover:bg-rose-600 flex items-center justify-center cursor-pointer transition-opacity"
                        >
                          ✕
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-white/15 py-3 text-center text-[11px] text-[#6d7890]">
                  No custom backgrounds yet. Upload any PNG, JPG, or WebP.
                </div>
              )}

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
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-white/10 bg-[#121827] flex items-center justify-between gap-3">
          <span className="text-[11px] text-[#8b95a7]">
            All processing runs locally on your GPU/CPU. Nothing is uploaded to the server.
          </span>
          <button
            type="button"
            onClick={() => setStudioOpen(false)}
            className="rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-1.5 text-xs font-semibold text-white cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
}
