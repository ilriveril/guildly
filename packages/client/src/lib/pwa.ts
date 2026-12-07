'use client';

import { useEffect, useState } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
const promptListeners = new Set<(prompt: BeforeInstallPromptEvent | null) => void>();
const PUSH_DISABLED_KEY = 'guildly:push:disabled';
const pushSubListeners = new Set<(subscribed: boolean) => void>();

export function isPushOptedOut(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(PUSH_DISABLED_KEY) === 'true';
  } catch {
    return false;
  }
}

function setPushOptedOut(disabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (disabled) {
      localStorage.setItem(PUSH_DISABLED_KEY, 'true');
    } else {
      localStorage.removeItem(PUSH_DISABLED_KEY);
    }
  } catch {}
}

function notifyPushSubListeners(subscribed: boolean): void {
  for (const listener of pushSubListeners) {
    listener(subscribed);
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    // Prevent the mini-infobar from appearing automatically on mobile
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    for (const listener of promptListeners) {
      listener(deferredPrompt);
    }
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    for (const listener of promptListeners) {
      listener(null);
    }
  });
}

/**
 * Registers the Guildly Sovereign Service Worker.
 */
export function registerServiceWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        void reg.update().catch(() => {});
        // Check for updates periodically
        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (installing) {
            installing.addEventListener('statechange', () => {
              if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                console.log('[Guildly PWA] New version available; will activate on next reload.');
              }
            });
          }
        });
      })
      .catch((err) => {
        console.warn('[Guildly PWA] Service worker registration failed:', err);
      });
  });
}

/**
 * Synchronizes the unread notification / mention count with the OS native app badge.
 * Supported on Chrome/Edge (Windows/macOS/ChromeOS) and Android/iOS PWAs.
 */
export function updateAppBadge(count: number): void {
  if (typeof window !== 'undefined' && window.guildlyDesktop?.isDesktop) {
    try {
      window.guildlyDesktop.setUnreadBadge(count);
    } catch {}
  }

  if (typeof navigator === 'undefined') return;

  try {
    if ('setAppBadge' in navigator && typeof navigator.setAppBadge === 'function') {
      if (count > 0) {
        void navigator.setAppBadge(count);
      } else if ('clearAppBadge' in navigator && typeof navigator.clearAppBadge === 'function') {
        void navigator.clearAppBadge();
      }
    }
  } catch {}
}

function urlB64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function getPushSubscription(): Promise<PushSubscription | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

export async function subscribeToPush(): Promise<boolean> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return false;

  setPushOptedOut(false);

  try {
    // 1. Ensure notification permission is requested if not already granted
    if (typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') return false;
    }

    const res = await fetch('/api/notifications/vapid-key', {
      credentials: 'same-origin',
    });
    if (!res.ok) return false;
    const { publicKey } = (await res.json()) as { publicKey: string | null };
    if (!publicKey) return false;

    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlB64ToUint8Array(publicKey) as unknown as BufferSource,
    });

    const json = sub.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return false;

    const subRes = await fetch('/api/notifications/subscribe', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        endpoint: json.endpoint,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
      }),
    });

    if (subRes.ok) {
      notifyPushSubListeners(true);
    }
    return subRes.ok;
  } catch (err) {
    console.warn('[Guildly PWA] Failed to subscribe to Web Push:', err);
    return false;
  }
}

/**
 * Automatically ensures the current device has an active push subscription
 * registered with the server if notification permission has already been granted
 * and the user has not explicitly opted out.
 */
export async function ensurePushSubscription(): Promise<boolean> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || typeof Notification === 'undefined') {
    return false;
  }
  if (isPushOptedOut()) {
    return false;
  }
  if (Notification.permission !== 'granted') {
    return false;
  }
  return subscribeToPush();
}

export async function unsubscribeFromPush(): Promise<boolean> {
  setPushOptedOut(true);
  if (typeof window === 'undefined') {
    notifyPushSubListeners(false);
    return false;
  }

  try {
    let endpoint: string | undefined;
    if ('serviceWorker' in navigator) {
      const reg =
        (await navigator.serviceWorker.getRegistration()) ??
        (await Promise.race([
          navigator.serviceWorker.ready,
          new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1000)),
        ]));
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        endpoint = sub.endpoint;
        await sub.unsubscribe();
      }
    }

    const unsubRes = await fetch('/api/notifications/unsubscribe', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(endpoint ? { endpoint } : {}),
    });

    notifyPushSubListeners(false);
    return unsubRes.ok;
  } catch (err) {
    console.warn('[Guildly PWA] Failed to unsubscribe from Web Push:', err);
    notifyPushSubListeners(false);
    return false;
  }
}

/**
 * Purges user-authenticated cached media from the active Service Worker on logout.
 */
export async function clearServiceWorkerCaches(): Promise<void> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const controller =
      navigator.serviceWorker.controller ??
      (await navigator.serviceWorker.getRegistration())?.active;
    controller?.postMessage({ type: 'CLEAR_USER_CACHES' });
  } catch (err) {
    console.warn('[Guildly PWA] Failed to clear Service Worker user caches:', err);
  }
}

/**
 * React hook exposing PWA installation state, standalone mode, and install prompt trigger.
 */
export function usePwa() {
  const [isStandalone, setIsStandalone] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(deferredPrompt);
  const [swActive, setSwActive] = useState(false);
  const [pushSubscribed, setPushSubscribed] = useState(false);

  useEffect(() => {
    // 1. Detect standalone PWA display mode
    const checkStandalone = () => {
      const isDisplayStandalone = window.matchMedia('(display-mode: standalone)').matches;
      const isIosStandalone = (navigator as unknown as { standalone?: boolean }).standalone === true;
      setIsStandalone(Boolean(isDisplayStandalone || isIosStandalone));
    };

    checkStandalone();
    const mediaQuery = window.matchMedia('(display-mode: standalone)');
    mediaQuery.addEventListener('change', checkStandalone);

    // 2. Listen to install prompt availability
    const handlePrompt = (prompt: BeforeInstallPromptEvent | null) => {
      setInstallPrompt(prompt);
    };
    promptListeners.add(handlePrompt);

    // 3. Check service worker status & push subscription
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker.getRegistration().then((reg) => {
        setSwActive(Boolean(reg?.active));
      });
      void getPushSubscription().then((sub) => {
        setPushSubscribed(Boolean(sub) && !isPushOptedOut());
      });
    }

    const handlePushSubChange = (subscribed: boolean) => {
      setPushSubscribed(subscribed);
    };
    pushSubListeners.add(handlePushSubChange);

    return () => {
      mediaQuery.removeEventListener('change', checkStandalone);
      promptListeners.delete(handlePrompt);
      pushSubListeners.delete(handlePushSubChange);
    };
  }, []);

  const triggerInstall = async (): Promise<boolean> => {
    if (!installPrompt) return false;
    try {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        setInstallPrompt(null);
        deferredPrompt = null;
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  const togglePushSubscription = async (): Promise<boolean> => {
    if (pushSubscribed) {
      const ok = await unsubscribeFromPush();
      if (ok) setPushSubscribed(false);
      return !ok;
    } else {
      const ok = await subscribeToPush();
      if (ok) setPushSubscribed(true);
      return ok;
    }
  };

  return {
    isStandalone,
    canInstall: Boolean(installPrompt) && !isStandalone,
    swActive,
    pushSubscribed,
    triggerInstall,
    togglePushSubscription,
  };
}
