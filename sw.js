const VERSION = 'krug-v1.7.0';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/app.js',
  './js/router.js',
  './js/db.js',
  './js/state.js',
  './js/providers.js',
  './js/prompts.js',
  './js/perchance.js',
  './js/relay.js',
  './js/codes.js',
  './js/templates.js',
  './js/chain.js',
  './js/visualizer.js',
  './js/md.js',
  './js/ui.js',
  './js/util.js',
  './js/views/sidebar.js',
  './js/views/chat.js',
  './js/views/settings.js',
  './js/views/library.js',
  './js/views/chains.js',
  './js/views/scriptwriter.js',
  './js/views/imgtest.js',
  './js/views/relay.js',
  './vendor/marked.min.js',
  './vendor/purify.min.js',
  './vendor/highlight.min.js',
  './vendor/mqtt.min.js',
  './icons/favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(VERSION)
      .then((c) => c.addAll(SHELL))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // запросы к ИИ — мимо кэша

  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((r) => {
          const copy = r.clone();
          caches.open(VERSION).then((c) => c.put('./index.html', copy)).catch(() => {});
          return r;
        })
        .catch(() => caches.match('./index.html').then((r) => r || caches.match('./')))
    );
    return;
  }

  e.respondWith(
    caches.match(req).then(
      (hit) =>
        hit ||
        fetch(req).then((r) => {
          if (r.ok && r.type === 'basic') {
            const copy = r.clone();
            caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {});
          }
          return r;
        })
    )
  );
});
