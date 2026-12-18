const CACHE_PREFIX = 'c10-routine-';
const CACHE = `${CACHE_PREFIX}v4`;
const APP_SHELL = '/tools/routine/index.html';
const SCOPE_PATH = new URL(self.registration.scope).pathname;
const ASSETS = [
  '/tools/routine/',
  APP_SHELL,
  '/tools/routine/routine.css',
  '/tools/routine/manifest.json',
  '/tools/routine/icon-192.png',
  '/tools/routine/icon-512.png',
];

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS)));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys
        .filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE)
        .map(key => caches.delete(key)))
    ).then(() => clients.claim())
  );
});

function cacheResponse(request, response) {
  if (!response.ok) return Promise.resolve(response);
  return caches.open(CACHE)
    .then(cache => cache.put(request, response.clone()))
    .then(() => response)
    .catch(error => {
      console.warn('[PWA] Could not update app cache:', error);
      return response;
    });
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE_PATH)) return;

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request)
      .then(response => cacheResponse(request, response))
      .catch(() => caches.open(CACHE).then(cache =>
        cache.match(request).then(cached => cached || cache.match(APP_SHELL)))));
    return;
  }

  event.respondWith(caches.open(CACHE).then(cache =>
    cache.match(request).then(cached => cached || fetch(request)
      .then(response => cacheResponse(request, response)))));
});
