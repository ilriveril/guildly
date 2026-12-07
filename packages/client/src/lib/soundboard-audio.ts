'use client';

import { audioAutoplayManager } from './audio-autoplay-manager';
import { applySinkIdSafe, MultiSinkAudioBus } from './audio-output-router';
import { getEffectiveOutputSinkIds } from '@/stores/audio-devices-store';

class SoundboardAudioEngine {
  private audioCtx: AudioContext | null = null;
  private audioBus: MultiSinkAudioBus | null = null;
  private customAudioCache = new Map<string, AudioBuffer>();
  private activeSources: { stop: () => void }[] = [];
  private previewSource: { stop: () => void } | null = null;
  private userUnlocked = false;

  constructor() {
    if (typeof window !== 'undefined') {
      const unlock = () => {
        if (!this.userUnlocked) {
          this.userUnlocked = true;
          this.getAudioContext();
        }
      };
      window.addEventListener('pointerdown', unlock, { once: true, passive: true });
      window.addEventListener('keydown', unlock, { once: true, passive: true });
    }
  }

  private getAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      this.audioBus?.dispose();
      this.audioBus = null;
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.audioCtx = new AudioCtx();
        this.audioBus = new MultiSinkAudioBus(this.audioCtx);
        audioAutoplayManager.registerAudioContext(this.audioCtx);
      }
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().catch(() => undefined);
    }
    return this.audioCtx;
  }

  resumeAudioContext(): void {
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().catch(() => undefined);
    }
  }

  async play(
    sound: { id: string; url?: string },
    volume = 0.2,
    onEnded?: () => void,
  ): Promise<void> {
    if (volume <= 0 || !sound.url) {
      onEnded?.();
      return;
    }
    const ctx = this.getAudioContext();
    if (!ctx) {
      onEnded?.();
      return;
    }

    await this.playCustomUrl(ctx, sound.url, volume, onEnded);
  }

  playPreview(
    sound: { id: string; url?: string },
    volume = 0.2,
    onEnded?: () => void,
  ): void {
    this.stopPreview();
    void this.play(sound, volume, () => {
      this.previewSource = null;
      onEnded?.();
    });
  }

  stopPreview(): void {
    if (this.previewSource) {
      try {
        this.previewSource.stop();
      } catch {}
      this.previewSource = null;
    }
  }

  stopAll(): void {
    for (const s of this.activeSources) {
      try {
        s.stop();
      } catch {}
    }
    this.activeSources = [];
    this.stopPreview();
  }

  private async playCustomUrl(
    ctx: AudioContext,
    url: string,
    volume: number,
    onEnded?: () => void,
  ): Promise<void> {
    try {
      let buffer = this.customAudioCache.get(url);
      if (!buffer) {
        const resp = await fetch(url, { credentials: 'same-origin' });
        if (!resp.ok) {
          onEnded?.();
          return;
        }
        const arrayBuf = await resp.arrayBuffer();
        buffer = await ctx.decodeAudioData(arrayBuf);
        this.customAudioCache.set(url, buffer);
      }

      const source = ctx.createBufferSource();
      source.buffer = buffer;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(Math.max(0, Math.min(1, volume)), ctx.currentTime);

      source.connect(gain);
      gain.connect(this.audioBus?.input ?? ctx.destination);

      let endedCalled = false;
      const callEndedOnce = () => {
        if (!endedCalled) {
          endedCalled = true;
          onEnded?.();
        }
      };

      const item = {
        stop: () => {
          try {
            source.stop();
          } catch {}
          callEndedOnce();
        },
      };

      this.activeSources.push(item);
      this.previewSource = item;

      source.onended = () => {
        this.activeSources = this.activeSources.filter((s) => s !== item);
        if (this.previewSource === item) this.previewSource = null;
        callEndedOnce();
      };

      source.start(0);
    } catch {
      // Audio element fallback if decodeAudioData fails or format is tricky
      this.playHtmlAudioFallback(url, volume, onEnded);
    }
  }

  private playHtmlAudioFallback(url: string, volume: number, onEnded?: () => void): void {
    try {
      const audio = new Audio(url);
      audio.volume = Math.max(0, Math.min(1, volume));
      void applySinkIdSafe(audio, getEffectiveOutputSinkIds()[0] ?? '');

      let endedCalled = false;
      const callEndedOnce = () => {
        if (!endedCalled) {
          endedCalled = true;
          onEnded?.();
        }
      };

      const item = {
        stop: () => {
          audio.pause();
          audio.currentTime = 0;
          callEndedOnce();
        },
      };

      this.activeSources.push(item);
      this.previewSource = item;

      audio.onended = () => {
        this.activeSources = this.activeSources.filter((s) => s !== item);
        if (this.previewSource === item) this.previewSource = null;
        callEndedOnce();
      };

      audio.onerror = () => {
        this.activeSources = this.activeSources.filter((s) => s !== item);
        if (this.previewSource === item) this.previewSource = null;
        callEndedOnce();
      };

      void audio.play().catch(() => {
        callEndedOnce();
      });
    } catch {
      onEnded?.();
    }
  }
}

export const soundboardAudio = new SoundboardAudioEngine();
