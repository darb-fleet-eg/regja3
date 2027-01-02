/* رجّعه — service worker: إشعارات + إن التطبيق يفتح من غير نت */
const CACHE = 'regja3-v3';
const SHELL = ['/', '/index.html', '/icon-192.png', '/icon.svg', '/manifest.webmanifest', '/g/index.html'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting())
  );
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

/* الصفحة: نحاول النت الأول، ولو مفيش نت نفتح النسخة المتخزنة.
   البيانات (prices.json وغيره) مش بتتخزن هنا — التطبيق بيجيبها طازة. */
self.addEventListener('fetch', function (e) {
  const req = e.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req).then(function (r) {
        const copy = r.clone();
        caches.open(CACHE).then(c => c.put('/index.html', copy)).catch(() => {});
        return r;
      }).catch(function () {
        return caches.match('/index.html').then(r => r || caches.match('/'));
      })
    );
    return;
  }
  if (/\.(png|svg|webmanifest)$/.test(url.pathname)) {
    e.respondWith(
      caches.match(req).then(function (hit) {
        return hit || fetch(req).then(function (r) {
          const copy = r.clone();
          caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
          return r;
        });
      })
    );
  }
});

self.addEventListener('push', function (event) {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { title: 'رجّعه', body: event.data ? event.data.text() : '' }; }
  const title = data.title || 'رجّعه — إعلان جديد';
  const body = data.body || 'فيه إعلان مطابق لموديلك';
  event.waitUntil(self.registration.showNotification(title, {
    body: body,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    dir: 'rtl',
    lang: 'ar',
    tag: data.tag || 'regja3-ad',
    data: { url: data.url || '/' }
  }));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      for (const c of list) { if (c.url.indexOf(self.location.origin) === 0) { c.focus(); c.navigate(url); return; } }
      return self.clients.openWindow(url);
    })
  );
});
