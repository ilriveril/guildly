'use client';

import { useEffect, type RefObject } from 'react';
import { audioAutoplayManager } from './audio-autoplay-manager';
import {
  getEffectiveOutputSinkIds,
  subscribeToAudioOutputDeviceChanges,
} from '@/stores/audio-devices-store';

interface SinkSelectableTarget {
  sinkId?: string | { type: string };
  setSinkId?: (sinkId: string) => Promise<void>;
}

export function normalizeSinkId(deviceId: string): string {
  const trimmed = deviceId.trim();
  if (!trimmed || trimmed === 'default') return '';
  return trimmed;
}

export async function applySinkIdSafe(
  target: AudioContext | HTMLMediaElement | null,
  sinkId: string,
): Promise<boolean> {
  if (!target) return false;
  const selectable = target as unknown as SinkSelectableTarget;
  if (typeof selectable.setSinkId !== 'function') {
    return false;
  }

  const normalized = normalizeSinkId(sinkId);
  const current = typeof selectable.sinkId === 'string' ? selectable.sinkId : null;
  if (current !== null && current === normalized) {
    return true;
  }

  try {
    await selectable.setSinkId(normalized);
    return true;
  } catch {
    if (normalized !== '') {
      try {
        await selectable.setSinkId('');
      } catch {
        // Ignore fallback failure
      }
    }
    return false;
  }
}

interface SinkEntry {
  el: HTMLAudioElement;
  unregister: () => void;
}

/**
 * Routes a Web Audio API AudioContext graph (`bus.input`) to one or more
 * selected audio output devices simultaneously.
 *
 * - Single output (System Default or single device when AudioContext.setSinkId is supported):
 *   connects `input -> ctx.destination` directly for lowest latency.
 * - Multiple outputs (or single non-default device without AudioContext.setSinkId):
 *   disconnects `ctx.destination` and fans out via `MediaStreamAudioDestinationNode`
 *   into N synchronized `<audio>` sink elements pinned to each target `sinkId`.
 */
export class MultiSinkAudioBus {
  readonly input: GainNode;
  private readonly ctx: AudioContext;
  private unsubscribe: (() => void) | null = null;
  private syncSeq = 0;
  private connectedDirect = false;
  private connectedStreamDest = false;
  private streamDest: MediaStreamAudioDestinationNode | null = null;
  private sinkElements = new Map<string, SinkEntry>();
  private disposed = false;
  private activeSyncPromise: Promise<void> = Promise.resolve();

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
    this.input = ctx.createGain();
    this.unsubscribe = subscribeToAudioOutputDeviceChanges(() => {
      void this.syncOutputs();
    });
    void this.syncOutputs();
  }

  whenReady(): Promise<void> {
    return this.activeSyncPromise;
  }

  private teardownSinkElements(): void {
    for (const entry of this.sinkElements.values()) {
      entry.unregister();
      entry.el.pause();
      entry.el.srcObject = null;
    }
    this.sinkElements.clear();
  }

  syncOutputs(): Promise<void> {
    const promise = this.performSyncOutputs();
    this.activeSyncPromise = promise;
    return promise;
  }

  private async performSyncOutputs(): Promise<void> {
    if (this.disposed || this.ctx.state === 'closed') return;
    const seq = ++this.syncSeq;
    const sinks = getEffectiveOutputSinkIds();
    const canUseCtxSinkId =
      typeof (this.ctx as unknown as SinkSelectableTarget).setSinkId === 'function';
    const useDirect = sinks.length <= 1 && (sinks[0] === '' || canUseCtxSinkId);

    if (useDirect) {
      this.teardownSinkElements();

      if (this.connectedStreamDest && this.streamDest) {
        try {
          this.input.disconnect(this.streamDest);
        } catch {
          // Ignore disconnect errors
        }
        this.connectedStreamDest = false;
      }

      if (!this.connectedDirect) {
        this.input.connect(this.ctx.destination);
        this.connectedDirect = true;
      }

      await applySinkIdSafe(this.ctx, sinks[0] ?? '');
      return;
    }

    // Multi-output mode (or browser without AudioContext.setSinkId)
    if (this.connectedDirect) {
      try {
        this.input.disconnect(this.ctx.destination);
      } catch {
        // Ignore disconnect errors
      }
      this.connectedDirect = false;
    }

    // Keep the AudioContext render clock anchored to system default
    await applySinkIdSafe(this.ctx, '');
    if (
      this.disposed ||
      seq !== this.syncSeq ||
      (this.ctx.state as AudioContextState) === 'closed'
    ) {
      return;
    }

    if (!this.streamDest) {
      this.streamDest = this.ctx.createMediaStreamDestination();
    }
    if (!this.connectedStreamDest) {
      this.input.connect(this.streamDest);
      this.connectedStreamDest = true;
    }

    const wanted = new Set(sinks);
    for (const [id, entry] of this.sinkElements.entries()) {
      if (!wanted.has(id)) {
        entry.unregister();
        entry.el.pause();
        entry.el.srcObject = null;
        this.sinkElements.delete(id);
      }
    }

    for (const sinkId of sinks) {
      if (this.disposed || seq !== this.syncSeq) return;

      const existing = this.sinkElements.get(sinkId);
      if (existing) {
        if (existing.el.srcObject !== this.streamDest.stream) {
          existing.el.srcObject = this.streamDest.stream;
        }
        if (existing.el.paused) {
          void existing.el.play().catch(() => undefined);
        }
        continue;
      }

      if (typeof document === 'undefined') return;
      const el = document.createElement('audio');
      el.autoplay = true;
      el.setAttribute('playsinline', '');
      el.srcObject = this.streamDest.stream;

      await applySinkIdSafe(el, sinkId);
      if (this.disposed || seq !== this.syncSeq) {
        el.pause();
        el.srcObject = null;
        return;
      }

      const unregister = audioAutoplayManager.registerElement(el);
      this.sinkElements.set(sinkId, { el, unregister });

      void el.play().catch((err: unknown) => {
        const error = err as { name?: string };
        if (error?.name === 'NotAllowedError') {
          audioAutoplayManager.markBlocked();
        }
      });
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.syncSeq += 1;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.teardownSinkElements();
    try {
      this.input.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    this.connectedDirect = false;
    this.connectedStreamDest = false;
    this.streamDest = null;
  }
}

interface MediaElementBridge {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
}

const mediaElementBridges = new WeakMap<HTMLMediaElement, MediaElementBridge>();

function isSameOriginUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof window === 'undefined') return false;
  if (
    rawUrl.startsWith('/') ||
    rawUrl.startsWith('blob:') ||
    rawUrl.startsWith('data:')
  ) {
    return true;
  }
  try {
    return new URL(rawUrl, window.location.origin).origin === window.location.origin;
  } catch {
    return false;
  }
}

/**
 * Binds an `<audio>` or `<video>` element to the user's selected audio output(s).
 * Uses `el.setSinkId()` for single outputs, and lazily bridges same-origin media
 * elements into a `MultiSinkAudioBus` when 2+ output devices are selected.
 */
export function bindMediaElementToAudioOutputs(
  el: HTMLMediaElement,
  options?: { assumeSameOrigin?: boolean },
): () => void {
  if (typeof window === 'undefined') return () => {};

  let activeBus: MultiSinkAudioBus | null = null;
  let unregisterCtx: (() => void) | null = null;
  let onPlayListener: (() => void) | null = null;
  let cleanedUp = false;

  const ensureBridgeAttached = (bridge: MediaElementBridge) => {
    if (activeBus) return;
    const bus = new MultiSinkAudioBus(bridge.ctx);
    bridge.source.connect(bus.input);
    activeBus = bus;
    unregisterCtx = audioAutoplayManager.registerAudioContext(bridge.ctx);

    onPlayListener = () => {
      if (bridge.ctx.state === 'suspended') {
        void bridge.ctx.resume().catch(() => undefined);
      }
    };
    el.addEventListener('play', onPlayListener);

    if (!el.paused && bridge.ctx.state === 'suspended') {
      void bridge.ctx.resume().catch(() => undefined);
    }
  };

  const sync = () => {
    if (cleanedUp) return;
    const sinks = getEffectiveOutputSinkIds();
    const existingBridge = mediaElementBridges.get(el);

    if (existingBridge && existingBridge.ctx.state !== 'closed') {
      ensureBridgeAttached(existingBridge);
      void activeBus?.syncOutputs();
      return;
    }

    if (sinks.length <= 1) {
      void applySinkIdSafe(el, sinks[0] ?? '');
      return;
    }

    const src = el.getAttribute('src') || el.currentSrc || '';
    const sameOrigin = Boolean(options?.assumeSameOrigin) || isSameOriginUrl(src);
    if (!sameOrigin) {
      void applySinkIdSafe(el, sinks[0] ?? '');
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      void applySinkIdSafe(el, sinks[0] ?? '');
      return;
    }

    try {
      const ctx = new AudioCtx();
      const source = ctx.createMediaElementSource(el);
      const bridge: MediaElementBridge = { ctx, source };
      mediaElementBridges.set(el, bridge);
      ensureBridgeAttached(bridge);
    } catch {
      void applySinkIdSafe(el, sinks[0] ?? '');
    }
  };

  sync();
  const unsubscribe = subscribeToAudioOutputDeviceChanges(sync);

  return () => {
    cleanedUp = true;
    unsubscribe();
    if (onPlayListener) {
      el.removeEventListener('play', onPlayListener);
      onPlayListener = null;
    }
    const bridge = mediaElementBridges.get(el);
    if (bridge && activeBus) {
      try {
        bridge.source.disconnect(activeBus.input);
      } catch {
        // Ignore disconnect errors
      }
    }
    if (activeBus) {
      activeBus.dispose();
      activeBus = null;
    }
    if (unregisterCtx) {
      unregisterCtx();
      unregisterCtx = null;
    }
    if (bridge && bridge.ctx.state === 'running') {
      void bridge.ctx.suspend().catch(() => undefined);
    }
  };
}

export function useAudioOutputElement(
  ref: RefObject<HTMLMediaElement | null>,
  options?: { assumeSameOrigin?: boolean },
): void {
  const assumeSameOrigin = Boolean(options?.assumeSameOrigin);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return bindMediaElementToAudioOutputs(el, { assumeSameOrigin });
  }, [ref, assumeSameOrigin]);
}
