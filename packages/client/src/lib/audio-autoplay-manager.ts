'use client';

type Listener = (blocked: boolean) => void;

class AudioAutoplayManager {
  private mediaElements = new Map<HTMLMediaElement, (() => boolean) | undefined>();
  private audioContexts = new Set<AudioContext>();
  private listeners = new Set<Listener>();
  private listenersAttached = false;
  private isBlocked = false;

  constructor() {
    if (typeof window !== 'undefined') {
      this.attachGlobalListeners();
    }
  }

  /**
   * Registers an HTMLMediaElement (<audio> or <video>) so it can be un-paused
   * upon user interaction when autoplay restrictions are encountered.
   * An optional `shouldPlay` predicate prevents resuming intentionally paused media.
   */
  registerElement(el: HTMLMediaElement, shouldPlay?: () => boolean): () => void {
    this.mediaElements.set(el, shouldPlay);
    return () => {
      this.mediaElements.delete(el);
    };
  }

  /**
   * Registers an AudioContext so it can be resumed upon user interaction.
   */
  registerAudioContext(ctx: AudioContext): () => void {
    this.audioContexts.add(ctx);
    if (ctx.state === 'suspended' && !this.isBlocked) {
      // AudioContext starts suspended in modern browsers until user gesture
      this.markBlocked();
    }
    return () => {
      this.audioContexts.delete(ctx);
    };
  }

  /**
   * Subscribes to changes in the autoplay blocked state.
   */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.isBlocked);
    return () => {
      this.listeners.delete(listener);
    };
  }

  get blocked(): boolean {
    return this.isBlocked;
  }

  markBlocked(): void {
    if (!this.isBlocked) {
      this.isBlocked = true;
      for (const listener of this.listeners) {
        try {
          listener(true);
        } catch {}
      }
    }
    this.attachGlobalListeners();
  }

  markUnblocked(): void {
    if (this.isBlocked) {
      this.isBlocked = false;
      for (const listener of this.listeners) {
        try {
          listener(false);
        } catch {}
      }
    }
  }

  private hasSuspendedAudioContext(): boolean {
    for (const ctx of this.audioContexts) {
      if (ctx.state === 'suspended') return true;
    }
    return false;
  }

  private attachGlobalListeners(): void {
    if (this.listenersAttached || typeof window === 'undefined') return;
    this.listenersAttached = true;

    const onUserGesture = () => {
      if (!this.isBlocked && !this.hasSuspendedAudioContext()) return;
      void this.unlock();
    };

    window.addEventListener('pointerdown', onUserGesture, { capture: true, passive: true });
    window.addEventListener('keydown', onUserGesture, { capture: true, passive: true });
    window.addEventListener('click', onUserGesture, { capture: true, passive: true });
    window.addEventListener('touchstart', onUserGesture, { capture: true, passive: true });
  }

  /**
   * Resumes all suspended AudioContexts and plays blocked registered media elements.
   * Can be invoked directly from user click handlers or automatically on gesture events.
   */
  async unlock(): Promise<void> {
    const promises: Promise<unknown>[] = [];

    for (const ctx of this.audioContexts) {
      if (ctx.state === 'suspended') {
        promises.push(ctx.resume().catch(() => undefined));
      }
    }

    for (const [el, shouldPlay] of this.mediaElements) {
      if (shouldPlay && !shouldPlay()) continue;
      if (el.paused && (el.srcObject || el.src)) {
        promises.push(el.play().catch(() => undefined));
      }
    }

    await Promise.allSettled(promises);
    this.markUnblocked();
  }
}

export const audioAutoplayManager = new AudioAutoplayManager();
