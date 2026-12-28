// 有網路就拿最新版；沒訊號時用上次存下來的，測速提醒在山區也能用
const CACHE = 'ride-v5';
const SHELL = [
  '/', '/style.css', '/js/app.js', '/js/geo.js', '/js/radar.js', '/js/codec.js', '/js/voice.js', '/js/speech.js', '/js/inapp.js', '/js/net.js',
  '/js/map.js', '/js/nav.js', '/js/places.js', '/js/via.js', '/roads.json', '/js/worklet.js', '/vendor/leaflet.js', '/vendor/leaflet.css', '/vendor/barlow-600.woff2',
  '/vendor/barlow-700.woff2', '/api/cameras', '/api/config',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname === '/api/link') return;
  const cacheKey = e.request.mode === 'navigate' ? '/' : e.request;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          e.waitUntil(caches.open(CACHE).then((c) => c.put(cacheKey, copy)));
        }
        return res;
      })
      .catch(async () => (await caches.match(cacheKey)) ?? Response.error()),
  );
});
