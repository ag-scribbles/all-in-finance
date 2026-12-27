// Keeps a copy of the app's own files, so that it opens without internet. It never sees a statement or an amount.
const VERSION = '/*VERSION*/', FILES = [/*FILES*/];
addEventListener('install', (e) => e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))));
addEventListener('activate', (e) => e.waitUntil(caches.keys().then((names) => Promise.all(names.filter((n) => n.startsWith('all-in-finance-') && n !== VERSION).map((n) => caches.delete(n)))).then(() => clients.claim())));
addEventListener('message', (e) => { if (e.data === 'start') skipWaiting(); });
addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(VERSION).then((c) => c.match(e.request, { ignoreSearch: true })).then((kept) => kept ?? fetch(e.request)));
});
