'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useDesktopBridge } from '@/lib/desktop-bridge';
import type { ConnectionState, GatewayClient } from '@/lib/gateway';

const IDLE_THRESHOLD_MS = 5 * 60 * 1000;
const POLL_INTERVAL_MS = 15_000;
const ACTIVITY_THROTTLE_MS = 5_000;

interface UseAutoIdleOptions {
  gateway: GatewayClient | null;
  connectionState: ConnectionState;
  isVoiceSpeaking: boolean;
}

/**
 * Automatically reports connection idle/active state to the gateway after 5 minutes
 * of inactivity. Uses OS-wide idle time and lock/sleep events when running inside
 * the Guildly Desktop shell, and falls back to DOM input events in the browser.
 */
export function useAutoIdle({ gateway, connectionState, isVoiceSpeaking }: UseAutoIdleOptions) {
  const bridge = useDesktopBridge();
  const idleRef = useRef(false);
  const lastActivityRef = useRef(0);
  const powerLockedRef = useRef(false);
  const voiceSpeakingRef = useRef(isVoiceSpeaking);

  useEffect(() => {
    voiceSpeakingRef.current = isVoiceSpeaking;
    if (isVoiceSpeaking) {
      lastActivityRef.current = Date.now();
      powerLockedRef.current = false;
      if (idleRef.current) {
        idleRef.current = false;
        gateway?.send({ op: 'PRESENCE_ACTIVITY', d: { idle: false } });
      }
    }
  }, [gateway, isVoiceSpeaking]);

  const resetActivity = useCallback(() => {
    lastActivityRef.current = Date.now();
    powerLockedRef.current = false;
    if (idleRef.current) {
      idleRef.current = false;
      gateway?.send({ op: 'PRESENCE_ACTIVITY', d: { idle: false } });
    }
  }, [gateway]);

  useEffect(() => {
    if (!gateway || connectionState !== 'ready') return;

    if (lastActivityRef.current === 0) {
      lastActivityRef.current = Date.now();
    }

    const reportIdle = (nextIdle: boolean) => {
      if (idleRef.current === nextIdle) return;
      idleRef.current = nextIdle;
      gateway.send({ op: 'PRESENCE_ACTIVITY', d: { idle: nextIdle } });
    };

    // Re-sync idle state on fresh gateway ready (e.g. after reconnect).
    if (idleRef.current) {
      gateway.send({ op: 'PRESENCE_ACTIVITY', d: { idle: true } });
    }

    if (bridge?.getSystemIdleSeconds) {
      const getSystemIdleSeconds = bridge.getSystemIdleSeconds;
      const unsubPower = bridge.onPowerStateChange?.((state) => {
        if (state === 'idle') {
          powerLockedRef.current = true;
          reportIdle(true);
        } else {
          powerLockedRef.current = false;
          reportIdle(false);
        }
      });

      const checkDesktopIdle = async () => {
        const seconds = await getSystemIdleSeconds().catch(() => null);
        if (seconds === null) return;
        if (powerLockedRef.current) {
          if (seconds < 5) {
            powerLockedRef.current = false;
            reportIdle(false);
          }
          return;
        }
        const isIdle = !voiceSpeakingRef.current && seconds * 1000 >= IDLE_THRESHOLD_MS;
        reportIdle(isIdle);
      };

      const timer = setInterval(() => {
        void checkDesktopIdle();
      }, POLL_INTERVAL_MS);

      return () => {
        clearInterval(timer);
        unsubPower?.();
      };
    }

    let lastThrottle = 0;
    const markActive = () => {
      const now = Date.now();
      if (!idleRef.current && now - lastThrottle < ACTIVITY_THROTTLE_MS) return;
      lastThrottle = now;
      lastActivityRef.current = now;
      reportIdle(false);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        markActive();
      }
    };

    const events: (keyof WindowEventMap)[] = [
      'pointerdown',
      'pointermove',
      'keydown',
      'wheel',
      'touchstart',
      'focus',
    ];
    for (const ev of events) {
      window.addEventListener(ev, markActive, { passive: true });
    }
    document.addEventListener('visibilitychange', onVisibilityChange);

    const timer = setInterval(() => {
      if (!voiceSpeakingRef.current && Date.now() - lastActivityRef.current >= IDLE_THRESHOLD_MS) {
        reportIdle(true);
      }
    }, POLL_INTERVAL_MS);

    return () => {
      clearInterval(timer);
      for (const ev of events) {
        window.removeEventListener(ev, markActive);
      }
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [bridge, connectionState, gateway]);

  return { resetActivity };
}
