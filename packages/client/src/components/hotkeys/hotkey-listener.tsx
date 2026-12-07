'use client';

import { useEffect, useRef } from 'react';
import { getDesktopBridge } from '@/lib/desktop-bridge';
import {
  HOTKEY_DEFINITIONS,
  acceleratorHasModifiers,
  doesKeyUpReleaseAccelerator,
  executeHotkeyAction,
  isEditableTarget,
  isFunctionOrMediaAccelerator,
  matchesKeyboardEvent,
} from '@/lib/hotkeys';
import { voiceController } from '@/lib/webrtc-manager';
import { useHotkeysStore } from '@/stores/hotkeys-store';

export function HotkeyListener() {
  const webPttHeldRef = useRef(false);

  useEffect(() => {
    const releaseWebPtt = () => {
      if (!webPttHeldRef.current) return;
      webPttHeldRef.current = false;
      voiceController.setPushToTalkPressed(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const state = useHotkeysStore.getState();
      if (state.isRecording) return;

      const bridge = getDesktopBridge();
      const { bindings, desktopStatus } = state;

      // Push-to-Talk DOM fallback (Web app, or Desktop if native hook/shortcut disabled)
      const shouldHandlePttInDom = !bridge || desktopStatus?.pushToTalkMode === 'disabled';
      const pttAccel = bindings.pushToTalk;
      if (shouldHandlePttInDom && !e.repeat && pttAccel && matchesKeyboardEvent(e, pttAccel)) {
        const allowInInput =
          acceleratorHasModifiers(pttAccel) || isFunctionOrMediaAccelerator(pttAccel);
        if (allowInInput || !isEditableTarget(e.target)) {
          e.preventDefault();
          webPttHeldRef.current = true;
          voiceController.setPushToTalkPressed(true);
          return;
        }
      }

      // All other hotkeys
      for (const def of HOTKEY_DEFINITIONS) {
        if (def.id === 'pushToTalk') continue;
        if (bridge && desktopStatus?.registered?.[def.id]) continue;

        const accel = bindings[def.id];
        if (!accel) continue;
        if (e.repeat && def.id !== 'musicVolumeUp' && def.id !== 'musicVolumeDown') continue;
        if (!matchesKeyboardEvent(e, accel)) continue;

        const allowInInput =
          acceleratorHasModifiers(accel) || isFunctionOrMediaAccelerator(accel);
        if (!allowInInput && isEditableTarget(e.target)) {
          return;
        }

        e.preventDefault();
        executeHotkeyAction(def.id);
        return;
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (!webPttHeldRef.current) return;
      const { bindings } = useHotkeysStore.getState();
      if (!bindings.pushToTalk || doesKeyUpReleaseAccelerator(e, bindings.pushToTalk)) {
        releaseWebPtt();
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        releaseWebPtt();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', releaseWebPtt);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', releaseWebPtt);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      releaseWebPtt();
    };
  }, []);

  return null;
}
