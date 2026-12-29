const CACHE_VERSION = 'v1';
const SHELL_CACHE = `nexus-sync-shell-${CACHE_VERSION}`;
const ASSET_CACHE = `nexus-sync-assets-${CACHE_VERSION}`;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const response = await fetch('/', { cache: 'reload' });
    if (!response.ok) throw new Error(`Could not cache the app shell: HTTP ${response.status}`);
    await cache.put('/', response.clone());

    const html = await response.text();
    await cache.addAll(['/manifest.webmanifest', '/pwa-192.png', '/pwa-512.png']);
    const assets = [...html.matchAll(/(?:src|href)=["']([^"']+)["']/g)]
      .map(([, value]) => new URL(value, self.location.origin))
      .filter(url => url.origin === self.location.origin && url.pathname.startsWith('/assets/'));

    await Promise.all(assets.map(async url => {
      const assetResponse = await fetch(url);
      if (assetResponse.ok) await cache.put(url, assetResponse);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith('nexus-sync-') && key !== SHELL_CACHE && key !== ASSET_CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(SHELL_CACHE);
          await cache.put('/', response.clone());
        }
        return response;
      } catch {
        const cached = await caches.match(request) || await caches.match('/');
        if (cached) return cached;
        return new Response('You are offline. Reconnect to load the portal.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
    })());
    return;
  }

  if (!url.pathname.startsWith('/assets/') && url.pathname !== '/manifest.webmanifest' && !/^\/pwa-\d+\.png$/.test(url.pathname)) return;
  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(ASSET_CACHE);
      await cache.put(request, response.clone());
    }
    return response;
  })());
});
