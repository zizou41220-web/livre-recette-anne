const CACHE_NAME = 'recettes-anne-v20';
const CDN_CACHE_NAME = 'recettes-anne-cdn-v1';

const STATIC_ASSETS = [
  './',
  './index.html',
  './style.css?v=20',
  './app.js?v=20',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png'
];

const CDN_HOSTS = [
  'cdnjs.cloudflare.com',
  'cdn.jsdelivr.net',
  'fonts.googleapis.com',
  'fonts.gstatic.com'
];

const DYNAMIC_API_HOSTS = [
  'supabase.co',
  'generativelanguage.googleapis.com',
  'api.allorigins.win',
  'corsproxy.io',
  'api.codetabs.com'
];

function isHostMatch(hostname, list) {
  return list.some((h) => hostname === h || hostname.endsWith('.' + h));
}

function offlineJsonResponse(message) {
  return new Response(
    JSON.stringify({ ok: false, code: 'OFFLINE', error: message || 'Hors ligne : service distant indisponible.' }),
    {
      status: 503,
      statusText: 'Service Unavailable',
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    }
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== CDN_CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  // Ne jamais intercepter ni mettre en cache les requêtes non-GET
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // 1. APIs dynamiques : réseau direct uniquement, réponse JSON 503 propre hors-ligne (jamais undefined)
  if (isHostMatch(url.hostname, DYNAMIC_API_HOSTS) || url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(event.request).catch(() => offlineJsonResponse('Connexion réseau indisponible.'))
    );
    return;
  }

  // 2. Ressources CDN (Font Awesome, Supabase JS, Google Fonts) : Stale-While-Revalidate dans un cache dédié
  if (isHostMatch(url.hostname, CDN_HOSTS)) {
    const revalidatePromise = fetch(event.request)
      .then((networkResponse) => {
        if (
          networkResponse &&
          (networkResponse.ok || networkResponse.type === 'opaque') &&
          (networkResponse.type === 'basic' || networkResponse.type === 'cors' || networkResponse.type === 'opaque')
        ) {
          const responseClone = networkResponse.clone();
          caches.open(CDN_CACHE_NAME)
            .then((cache) => cache.put(event.request, responseClone))
            .catch(() => {});
        }
        return networkResponse;
      })
      .catch(() => null);

    event.waitUntil(revalidatePromise);

    event.respondWith(
      caches.open(CDN_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached) return cached;

        const fresh = await revalidatePromise;
        return fresh || new Response('', { status: 503, statusText: 'Offline' });
      })
    );
    return;
  }

  // 3. Assets locaux même origine : Network-first avec repli cache + fallback navigation vers ./index.html
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(event.request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
            const responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, responseToCache).catch(() => {});
            });
          }
          return networkResponse;
        })
        .catch(async () => {
          const exact = await caches.match(event.request);
          if (exact) return exact;

          const loose = await caches.match(event.request, { ignoreSearch: true });
          if (loose) return loose;

          if (event.request.mode === 'navigate') {
            const indexFallback = await caches.match('./index.html') || await caches.match('./');
            if (indexFallback) return indexFallback;
          }

          return new Response('Ressource indisponible hors ligne.', {
            status: 503,
            statusText: 'Service Unavailable',
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          });
        })
    );
  }
});
