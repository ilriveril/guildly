'use client';

export interface TickTimerHandle {
  setFps: (fps: number) => void;
  stop: () => void;
}

/**
 * Runs frame ticks inside an inline Blob Web Worker so backgrounded tabs
 * are not throttled to 1fps or paused like requestAnimationFrame, preventing
 * outbound camera streams from freezing for remote peers.
 */
export function createTickTimer(initialFps: number, onTick: () => void): TickTimerHandle {
  let currentFps = Math.max(1, initialFps);
  let worker: Worker | null = null;
  let workerUrl: string | null = null;
  let fallbackTimer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  const startFallback = () => {
    if (fallbackTimer !== null) clearInterval(fallbackTimer);
    fallbackTimer = setInterval(() => {
      if (!stopped) onTick();
    }, Math.max(16, Math.round(1000 / currentFps)));
  };

  if (typeof window !== 'undefined' && typeof Worker !== 'undefined' && typeof Blob !== 'undefined') {
    try {
      const code = `
        let timer = null;
        function start(intervalMs) {
          if (timer !== null) clearInterval(timer);
          timer = setInterval(() => self.postMessage('tick'), Math.max(16, intervalMs));
        }
        self.onmessage = (ev) => {
          if (ev.data && ev.data.type === 'start') {
            start(ev.data.intervalMs);
          } else if (ev.data && ev.data.type === 'stop') {
            if (timer !== null) {
              clearInterval(timer);
              timer = null;
            }
          }
        };
      `;
      const blob = new Blob([code], { type: 'application/javascript' });
      workerUrl = URL.createObjectURL(blob);
      worker = new Worker(workerUrl);
      worker.onmessage = () => {
        if (!stopped) onTick();
      };
      worker.onerror = () => {
        if (worker) {
          worker.terminate();
          worker = null;
        }
        startFallback();
      };
      worker.postMessage({ type: 'start', intervalMs: Math.round(1000 / currentFps) });
    } catch {
      startFallback();
    }
  } else {
    startFallback();
  }

  return {
    setFps(nextFps: number) {
      const clamped = Math.max(1, nextFps);
      if (clamped === currentFps || stopped) return;
      currentFps = clamped;
      if (worker) {
        worker.postMessage({ type: 'start', intervalMs: Math.round(1000 / currentFps) });
      } else {
        startFallback();
      }
    },
    stop() {
      stopped = true;
      if (worker) {
        try {
          worker.postMessage({ type: 'stop' });
          worker.terminate();
        } catch {
          // ignore
        }
        worker = null;
      }
      if (workerUrl) {
        URL.revokeObjectURL(workerUrl);
        workerUrl = null;
      }
      if (fallbackTimer !== null) {
        clearInterval(fallbackTimer);
        fallbackTimer = null;
      }
    },
  };
}
