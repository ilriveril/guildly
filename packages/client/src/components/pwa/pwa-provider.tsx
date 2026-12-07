'use client';

import { useEffect } from 'react';
import { registerServiceWorker, ensurePushSubscription } from '@/lib/pwa';
import { useGuildStore } from '@/stores/guild-store';

export function PwaProvider() {
  const self = useGuildStore((s) => s.self);

  useEffect(() => {
    registerServiceWorker();
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

    const handleServiceWorkerMessage = (event: MessageEvent) => {
      const data = event.data as {
        type?: unknown;
        channelId?: unknown;
        messageId?: unknown;
      } | null;
      if (data?.type !== 'NOTIFICATION_CLICK' || typeof data.channelId !== 'string' || !data.channelId) {
        return;
      }

      const messageId =
        typeof data.messageId === 'string' && data.messageId ? data.messageId : null;
      const store = useGuildStore.getState();

      if (store.ready) {
        if (store.channels.some((c) => c.id === data.channelId)) {
          store.setActiveChannel(data.channelId);
          if (messageId) {
            store.setHighlightedMessage(messageId);
          }
        }
      } else {
        store.setPendingNavigation(data.channelId, messageId);
      }
    };

    navigator.serviceWorker.addEventListener('message', handleServiceWorkerMessage);
    navigator.serviceWorker.startMessages?.();
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleServiceWorkerMessage);
    };
  }, []);

  useEffect(() => {
    if (self) {
      void ensurePushSubscription();
    }
  }, [self]);

  return null;
}
