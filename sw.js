const CACHE_NAME = 'kps-cache-v22';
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

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(urlsToCache))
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
  if (event.request.mode === 'navigate' || event.request.url.endsWith('.html') || event.request.url.endsWith('.js')) {
    event.respondWith(
      fetch(event.request).catch(() => caches.match(event.request))
    );
    return;
  }
  event.respondWith(
    caches.match(event.request).then((response) => response || fetch(event.request))
  );
});
