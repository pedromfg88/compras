/* Compras — Service Worker
 * Estratégia: cache-first da "casca" da app (funciona sem rede).
 * Os dados NÃO passam por aqui: vivem em IndexedDB e vão ao Apps Script por POST.
 * Para publicar uma versão nova: muda VERSION. A app mostra "Nova versão disponível".
 */
const VERSION = 'compras-v1.0.4';
const SHELL = ['./', './index.html', './manifest.json', './qrcode.js', './icons/icon-192.png', './icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('message', e => { if (e.data === 'SKIP_WAITING') self.skipWaiting(); });

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;          // Apps Script e outros: rede direta
  if (req.mode === 'navigate') {
    e.respondWith(caches.match('./index.html').then(r => r || fetch(req)));
    return;
  }
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(r => r || fetch(req)));
});
