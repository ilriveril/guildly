'use client';

import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_GUILD_LIMITS,
  clampCameraFps,
  clampCameraResolution,
  type CameraResolution,
} from '@guildly/shared';
import { CameraEffectProcessor } from '@/lib/camera-effects/camera-processor';
import { useVoiceMediaStore } from '@/lib/webrtc-manager';
import {
  DEFAULT_CAMERA_DEVICE_ID,
  useCameraEffectsStore,
} from '@/stores/camera-effects-store';
import { useGuildStore } from '@/stores/guild-store';

const PREVIEW_DIMENSIONS: Record<CameraResolution, { width: number; height: number }> = {
  '480p': { width: 854, height: 480 },
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
};

export interface CameraPreviewResult {
  stream: MediaStream | null;
  isTemporaryPreview: boolean;
  previewLoading: boolean;
  permissionError: string | null;
}

/**
 * Provides a live camera preview stream for the Popover and Camera Studio modal.
 * If the user's live WebRTC camera is already on, it reuses localVideoStream with zero extra capture.
 * If the camera is off (e.g. pre-call setup), it opens a temporary local-only camera stream
 * and cleans up the hardware device as soon as the UI closes or live camera turns on.
 */
export function useCameraPreview(enabled: boolean): CameraPreviewResult {
  const videoEnabled = useVoiceMediaStore((s) => s.videoEnabled);
  const localVideoStream = useVoiceMediaStore((s) => s.localVideoStream);
  const effect = useCameraEffectsStore((s) => s.effect);
  const cameraDeviceId = useCameraEffectsStore((s) => s.cameraDeviceId);
  const cameraResolution = useCameraEffectsStore((s) => s.cameraResolution);
  const cameraFps = useCameraEffectsStore((s) => s.cameraFps);
  const guildLimits = useGuildStore((s) => s.guild?.limits);

  const limits = guildLimits ?? DEFAULT_GUILD_LIMITS;
  const effRes = clampCameraResolution(cameraResolution, limits.maxCameraResolution);
  const effFps = clampCameraFps(cameraFps, limits.maxCameraFps);

  const [tempStream, setTempStream] = useState<MediaStream | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [permissionError, setPermissionError] = useState<string | null>(null);

  const rawStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<CameraEffectProcessor | null>(null);

  const shouldUseTemp = enabled && (!videoEnabled || !localVideoStream);

  // Manage temporary hardware capture lifecycle
  useEffect(() => {
    if (!shouldUseTemp) {
      return;
    }

    let cancelled = false;

    void (async () => {
      await Promise.resolve();
      if (cancelled) return;

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setPermissionError('Camera access is unavailable in this browser.');
        return;
      }

      setPermissionError(null);
      setPreviewLoading(true);

      try {
        const dims = PREVIEW_DIMENSIONS[effRes];
        const baseVideoConstraints: MediaTrackConstraints = {
          width: { ideal: dims.width },
          height: { ideal: dims.height },
          frameRate: { ideal: effFps },
        };
        const useSpecificDevice =
          Boolean(cameraDeviceId) && cameraDeviceId !== DEFAULT_CAMERA_DEVICE_ID;
        let raw: MediaStream;
        try {
          raw = await navigator.mediaDevices.getUserMedia({
            video: useSpecificDevice
              ? { ...baseVideoConstraints, deviceId: { exact: cameraDeviceId } }
              : baseVideoConstraints,
            audio: false,
          });
        } catch (err) {
          const name = (err as { name?: string })?.name;
          if (
            useSpecificDevice &&
            (name === 'OverconstrainedError' || name === 'NotFoundError')
          ) {
            raw = await navigator.mediaDevices.getUserMedia({
              video: baseVideoConstraints,
              audio: false,
            });
          } else {
            throw err;
          }
        }
        void useCameraEffectsStore.getState().refreshCameraDevices();
        if (cancelled) {
          for (const t of raw.getTracks()) t.stop();
          return;
        }
        rawStreamRef.current = raw;

        const currentEffect = useCameraEffectsStore.getState().effect;
        if (currentEffect.kind === 'none') {
          setTempStream(raw);
          setPreviewLoading(false);
          return;
        }

        const rawTrack = raw.getVideoTracks()[0];
        if (!rawTrack) {
          setTempStream(raw);
          setPreviewLoading(false);
          return;
        }

        const proc = new CameraEffectProcessor(rawTrack);
        processorRef.current = proc;
        try {
          const processedTrack = await proc.start(currentEffect, effFps);
          if (cancelled) {
            proc.stop();
            return;
          }
          setTempStream(new MediaStream([processedTrack]));
        } catch {
          proc.stop();
          processorRef.current = null;
          setTempStream(raw);
        } finally {
          if (!cancelled) setPreviewLoading(false);
        }
      } catch {
        if (!cancelled) {
          setPermissionError('Could not access camera device or permission was denied.');
          setPreviewLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (processorRef.current) {
        processorRef.current.stop();
        processorRef.current = null;
      }
      if (rawStreamRef.current) {
        for (const t of rawStreamRef.current.getTracks()) t.stop();
        rawStreamRef.current = null;
      }
      setTempStream(null);
      setPreviewLoading(false);
      setPermissionError(null);
    };
  }, [shouldUseTemp, effRes, effFps, cameraDeviceId]);

  // Apply effect changes to the temporary preview stream
  useEffect(() => {
    if (!shouldUseTemp || !rawStreamRef.current) return;
    const raw = rawStreamRef.current;
    const rawTrack = raw.getVideoTracks().find((t) => t.readyState === 'live');
    if (!rawTrack) return;

    let cancelled = false;

    void (async () => {
      await Promise.resolve();
      if (cancelled) return;

      if (effect.kind === 'none') {
        if (processorRef.current) {
          processorRef.current.stop();
          processorRef.current = null;
        }
        setTempStream(raw);
        return;
      }

      if (processorRef.current) {
        await processorRef.current.updateEffect(effect);
        return;
      }

      setPreviewLoading(true);
      const proc = new CameraEffectProcessor(rawTrack);
      processorRef.current = proc;
      try {
        const processedTrack = await proc.start(effect, 30);
        if (cancelled) {
          proc.stop();
          return;
        }
        setTempStream(new MediaStream([processedTrack]));
      } catch {
        proc.stop();
        if (processorRef.current === proc) processorRef.current = null;
        if (!cancelled) setTempStream(raw);
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [shouldUseTemp, effect]);

  if (!enabled) {
    return { stream: null, isTemporaryPreview: false, previewLoading: false, permissionError: null };
  }

  if (videoEnabled && localVideoStream) {
    return {
      stream: localVideoStream,
      isTemporaryPreview: false,
      previewLoading: false,
      permissionError: null,
    };
  }

  return {
    stream: tempStream,
    isTemporaryPreview: true,
    previewLoading,
    permissionError,
  };
}
