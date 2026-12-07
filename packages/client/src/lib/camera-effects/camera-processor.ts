'use client';

import type { ImageSegmenter } from '@mediapipe/tasks-vision';
import {
  resolveBackgroundSource,
  useCameraEffectsStore,
  type CameraEffect,
} from '@/stores/camera-effects-store';
import { CameraFrameCompositor } from './compositor';
import { getSharedSegmenter } from './segmenter';
import { createTickTimer, type TickTimerHandle } from './tick-worker';

export class CameraEffectProcessor {
  private sourceTrack: MediaStreamTrack;
  private videoEl: HTMLVideoElement;
  private videoStream: MediaStream;
  private canvas: HTMLCanvasElement;
  private compositor: CameraFrameCompositor;
  private segmenter: ImageSegmenter | null = null;
  private tickTimer: TickTimerHandle | null = null;
  private outputTrack: MediaStreamTrack | null = null;
  private currentEffect: CameraEffect = { kind: 'none' };
  private currentFps = 30;
  private lastTimestampMs = 0;
  private lastMask: Float32Array | null = null;
  private lastMaskW = 0;
  private lastMaskH = 0;
  private avgFrameMs = 16;
  private frameCounter = 0;
  private stopped = false;

  constructor(sourceTrack: MediaStreamTrack) {
    this.sourceTrack = sourceTrack;

    this.videoEl = document.createElement('video');
    this.videoEl.muted = true;
    this.videoEl.playsInline = true;
    this.videoEl.autoplay = true;

    this.videoStream = new MediaStream([sourceTrack]);
    this.videoEl.srcObject = this.videoStream;

    const settings = sourceTrack.getSettings();
    const initialW = settings.width && settings.width > 0 ? settings.width : 1280;
    const initialH = settings.height && settings.height > 0 ? settings.height : 720;

    this.canvas = document.createElement('canvas');
    this.canvas.width = initialW;
    this.canvas.height = initialH;

    this.compositor = new CameraFrameCompositor(this.canvas);
  }

  async start(effect: CameraEffect, fps = 30): Promise<MediaStreamTrack> {
    if (this.stopped) {
      throw new Error('CameraEffectProcessor was stopped before starting.');
    }

    this.currentFps = Math.max(1, fps);
    this.currentEffect = effect;

    // Wait for video metadata & playback so videoWidth/videoHeight are valid
    await this.ensureVideoPlaying();

    // Load MediaPipe segmenter & background texture if an effect is requested
    if (effect.kind !== 'none') {
      this.segmenter = await getSharedSegmenter();
      if (effect.kind === 'image') {
        await this.loadBackgroundForEffect(effect.id);
      }
    }

    if (this.stopped) {
      throw new Error('CameraEffectProcessor stopped during initialization.');
    }

    // Render an initial frame immediately so captureStream emits frames right away
    this.processTick();

    const stream = this.canvas.captureStream(this.currentFps);
    const outTrack = stream.getVideoTracks()[0];
    if (!outTrack) {
      throw new Error('Failed to capture processed video track from canvas.');
    }
    this.outputTrack = outTrack;

    this.tickTimer = createTickTimer(this.currentFps, () => {
      this.processTick();
    });

    return outTrack;
  }

  async updateEffect(effect: CameraEffect): Promise<void> {
    if (this.stopped) return;
    this.currentEffect = effect;

    if (effect.kind !== 'none' && !this.segmenter) {
      this.segmenter = await getSharedSegmenter();
    }
    if (effect.kind === 'image') {
      await this.loadBackgroundForEffect(effect.id);
    }
  }

  setFps(fps: number): void {
    const nextFps = Math.max(1, fps);
    if (nextFps === this.currentFps) return;
    this.currentFps = nextFps;
    this.tickTimer?.setFps(nextFps);
  }

  getOutputTrack(): MediaStreamTrack | null {
    return this.outputTrack;
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;

    this.tickTimer?.stop();
    this.tickTimer = null;

    if (this.outputTrack) {
      try {
        this.outputTrack.stop();
      } catch {
        // ignore
      }
      this.outputTrack = null;
    }

    this.videoEl.pause();
    this.videoEl.srcObject = null;
    this.lastMask = null;
    this.compositor.dispose();
  }

  private async ensureVideoPlaying(): Promise<void> {
    if (this.videoEl.readyState >= 2 && this.videoEl.videoWidth > 0) {
      await this.videoEl.play().catch(() => undefined);
      this.syncCanvasDimensions();
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        this.videoEl.removeEventListener('loadeddata', done);
        this.videoEl.removeEventListener('loadedmetadata', done);
        resolve();
      };
      this.videoEl.addEventListener('loadeddata', done);
      this.videoEl.addEventListener('loadedmetadata', done);
      setTimeout(done, 1500);
    });

    await this.videoEl.play().catch(() => undefined);
    this.syncCanvasDimensions();
  }

  private syncCanvasDimensions(): void {
    const vw = this.videoEl.videoWidth;
    const vh = this.videoEl.videoHeight;
    if (vw > 0 && vh > 0 && (this.canvas.width !== vw || this.canvas.height !== vh)) {
      this.canvas.width = vw;
      this.canvas.height = vh;
    }
  }

  private async loadBackgroundForEffect(id: string): Promise<void> {
    const customBackgrounds = useCameraEffectsStore.getState().customBackgrounds;
    const src = await resolveBackgroundSource(id, customBackgrounds);
    if (!this.stopped) {
      this.compositor.setBackgroundSource(src);
    }
  }

  private processTick(): void {
    if (this.stopped) return;
    if (this.sourceTrack.readyState !== 'live') return;
    if (this.videoEl.readyState < 2 || this.videoEl.videoWidth <= 0 || this.videoEl.videoHeight <= 0) {
      return;
    }

    this.syncCanvasDimensions();

    const effect = this.currentEffect;
    if (effect.kind === 'none' || !this.segmenter) {
      this.compositor.renderFrame(this.videoEl, null, 0, 0, { kind: 'none' });
      return;
    }

    this.frameCounter++;
    const t0 = performance.now();

    // Adaptive frame-skipping: if segmentation + composite averages > 42ms,
    // run segmentation on odd frames and reuse the previous mask on even frames.
    const shouldSegment = this.lastMask === null || this.avgFrameMs <= 42 || this.frameCounter % 2 === 1;

    if (shouldSegment) {
      const nowMs = Math.max(this.lastTimestampMs + 1, Math.round(performance.now()));
      this.lastTimestampMs = nowMs;

      let result: ReturnType<ImageSegmenter['segmentForVideo']> | null = null;
      try {
        result = this.segmenter.segmentForVideo(this.videoEl, nowMs);
        const maskObj = result.confidenceMasks?.[0];
        if (maskObj) {
          const rawMask = maskObj.getAsFloat32Array();
          // Copy mask into our buffer because MediaPipe reclaims result memory on close()
          if (!this.lastMask || this.lastMask.length !== rawMask.length) {
            this.lastMask = new Float32Array(rawMask.length);
          }
          this.lastMask.set(rawMask);
          this.lastMaskW = maskObj.width;
          this.lastMaskH = maskObj.height;
        }
      } catch {
        // Keep using previous mask if a single video frame fails
      } finally {
        result?.close();
      }
    }

    this.compositor.renderFrame(
      this.videoEl,
      this.lastMask,
      this.lastMaskW,
      this.lastMaskH,
      effect,
    );

    const elapsed = performance.now() - t0;
    this.avgFrameMs = this.avgFrameMs * 0.85 + elapsed * 0.15;
  }
}
