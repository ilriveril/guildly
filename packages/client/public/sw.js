// Guildly Sovereign Service Worker (v8)
const CACHE_NAME = 'guildly-v8';
const UPLOAD_CACHE_NAME = 'guildly-uploads-v8';
const VALID_CACHES = new Set([CACHE_NAME, UPLOAD_CACHE_NAME]);

// Critical core assets to pre-cache on install
const PRECACHE_URLS = [
  '/offline.html',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/favicon.ico',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((key) => {
            if (!VALID_CACHES.has(key)) {
              return caches.delete(key);
            }
          }),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'CLEAR_USER_CACHES') {
    event.waitUntil(caches.delete(UPLOAD_CACHE_NAME));
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // 1. Never intercept non-GET requests or WebSocket upgrades
  if (request.method !== 'GET') return;
  if (url.pathname.startsWith('/gateway')) return;

  // 2. Never cache dynamic API or authentication routes
  // (Exception: uploaded attachments/avatars can be cached via Stale-While-Revalidate)
  if (url.pathname.startsWith('/api/') && !url.pathname.startsWith('/api/uploads/')) {
    return;
  }

  // 2.5 Never cache unhashed Next.js dev chunks so local edits take effect immediately
  if (
    url.pathname.startsWith('/_next/static/') &&
    (url.pathname.includes('packages_client_') || url.pathname.includes('/development/'))
  ) {
    return;
  }

  // 3. Static Next.js chunks, fonts, and assets: Cache-First with Stale-While-Revalidate
  const isStaticAsset =
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname.startsWith('/mediapipe/') ||
    url.pathname === '/favicon.ico' ||
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com';

  if (isStaticAsset) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(request).then((cachedResponse) => {
          const fetchPromise = fetch(request)
            .then((networkResponse) => {
              if (networkResponse && networkResponse.status === 200) {
                cache.put(request, networkResponse.clone());
              }
              return networkResponse;
            })
            .catch(() => cachedResponse);

          return cachedResponse || fetchPromise;
        }),
      ),
    );
    return;
  }

  // 4. Uploaded media / avatars: isolated user-session cache, purged on logout
  if (url.pathname.startsWith('/api/uploads/')) {
    event.respondWith(
      caches.open(UPLOAD_CACHE_NAME).then((cache) =>
        cache.match(request).then((cached) => {
          const fetchPromise = fetch(request)
            .then((networkRes) => {
              if (networkRes && networkRes.status === 200 && networkRes.type !== 'opaque') {
                cache.put(request, networkRes.clone());
              }
              return networkRes;
            })
            .catch(() => cached);

          return cached || fetchPromise;
        }),
      ),
    );
    return;
  }

  // 5. HTML Navigation / Document requests: Network-First with /offline.html Fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(request);
        if (cached) return cached;
        return cache.match('/offline.html');
      }),
    );
  }
});

// Background Web Push event listener (fires even when browser or PWA is closed)
self.addEventListener('push', (event) => {
  if (!event.data) return;

  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { title: 'Guildly Alert', body: event.data.text() };
  }

  const title = payload.title || 'Guildly Alert';
  const options = {
    body: payload.body || 'You received a new notification.',
    icon: payload.icon || '/icons/icon-192.png',
    badge: payload.badge || '/icons/icon-192.png',
    data: payload.data || { url: '/' },
    tag: payload.tag || 'guildly-alert',
    renotify: true,
  };

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      // If any Guildly window/tab is open on this device, suppress the OS push banner
      // so only the built-in in-app notification is shown.
      if (clientList.length > 0) {
        return;
      }
      return self.registration.showNotification(title, options);
    }),
  );
});

// Focus or open Guildly window when user clicks an OS notification
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const channelId = typeof data.channelId === 'string' && data.channelId ? data.channelId : null;
  const messageId = typeof data.messageId === 'string' && data.messageId ? data.messageId : null;

  let targetUrl = typeof data.url === 'string' && data.url ? data.url : '/';
  if (channelId) {
    try {
      const parsed = new URL(targetUrl, self.location.origin);
      if (!parsed.searchParams.has('channelId')) {
        parsed.searchParams.set('channelId', channelId);
      }
      if (messageId && !parsed.searchParams.has('messageId')) {
        parsed.searchParams.set('messageId', messageId);
      }
      targetUrl = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      const params = new URLSearchParams({ channelId });
      if (messageId) params.set('messageId', messageId);
      targetUrl = `/?${params.toString()}`;
    }
  }

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clientList) => {
      const workspaceClient = clientList.find((client) => {
        try {
          return new URL(client.url).pathname === '/';
        } catch {
          return false;
        }
      });
      const targetClient =
        workspaceClient || clientList.find((client) => client.url && 'focus' in client);

      if (targetClient) {
        if ('focus' in targetClient) {
          await targetClient.focus().catch(() => {});
        }
        if (channelId) {
          let isWorkspace = false;
          try {
            isWorkspace = new URL(targetClient.url).pathname === '/';
          } catch {}

          if (isWorkspace) {
            targetClient.postMessage({
              type: 'NOTIFICATION_CLICK',
              channelId,
              messageId,
              url: targetUrl,
            });
          } else if ('navigate' in targetClient) {
            await targetClient.navigate(targetUrl).catch(() => {});
          }
        }
        return;
      }

      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    }),
  );
});
