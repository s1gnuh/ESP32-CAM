/* =====================================================================
 *  Service worker - CHI cache "vo" tinh cua app (shell), KHONG dung lai
 *  gi lien quan toi du lieu song:
 *    - WebSocket (/ws/cam, /ws/view) khong bao gio di qua 'fetch' event,
 *      nen khong can xu ly rieng.
 *    - /api/events, /events/:file mang token trong query va noi dung doi
 *      lien tuc -> luon di thang ra mang, khong cache.
 *    - /healthz, /api/stats la du lieu song -> khong cache.
 *  Doi ten CACHE_NAME moi khi doi file trong SHELL_FILES de buoc trinh
 *  duyet tai lai ban moi; cache cu bi don trong 'activate'.
 * ===================================================================== */
'use strict';

const CACHE_NAME = 'esp32cam-shell-v1';

const SHELL_FILES = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

// Duong dan KHONG duoc cache du co cung-origin GET, vi du du lieu chay
// hoac anh co token trong query.
const NEVER_CACHE_PREFIXES = ['/api/', '/events/', '/healthz'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (NEVER_CACHE_PREFIXES.some((p) => url.pathname.startsWith(p))) return;

  // Chi can thiep neu duong dan nam trong danh sach shell tinh.
  const isShellPath = SHELL_FILES.includes(url.pathname) || url.pathname === '/';
  if (!isShellPath) return;

  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (res.ok) caches.open(CACHE_NAME).then((c) => c.put(req, res.clone()));
          return res;
        })
        .catch(() => cached);
      // Cache-first: tra cache ngay neu co, lam moi ngam o nen.
      return cached || network;
    })
  );
});
