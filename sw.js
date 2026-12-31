/* رجّعه — service worker للإشعارات */
self.addEventListener('install', (e) => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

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
