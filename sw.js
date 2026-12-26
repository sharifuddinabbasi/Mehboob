const CACHE_NAME = 'kps-cache-v43';
const urlsToCache = [
  'index.html',
  'manifest.json',
  'icon.png',
  'daily_ledger.html',
  'bank_ledger.html',
  'banks_list.html',
  'cash_in_hand.html',
  'customers.html',
  'customers_list.html',
  'payments.html',
  'receipts.html',
  'summary.html',
  'kps.js'
];
// Libraries the pages need; cached so the app also opens fully offline.
const cdnToCache = [
  'https://cdn.jsdelivr.net/npm/bootstrap@5.3.0/dist/css/bootstrap.min.css',
  'https://cdn.jsdelivr.net/npm/bootstrap@5.3.0/dist/js/bootstrap.bundle.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css',
  'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js',
  'https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js',
  'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js',
  'https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(urlsToCache);
      await Promise.allSettled(cdnToCache.map((u) => cache.add(u)));
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  const ownPage = url.origin === self.location.origin &&
    (event.request.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname.endsWith('.js'));
  if (ownPage) {
    // App pages/code: newest first, phone copy when offline.
    event.respondWith(
      fetch(event.request).then((response) => {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        return response;
      }).catch(() => caches.match(event.request, {ignoreSearch: true}))
    );
    return;
  }
  // Libraries, fonts, images: phone copy first, saved after first online use.
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request).then((response) => {
      if (response && (response.ok || response.type === 'opaque')) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
      }
      return response;
    }))
  );
});
