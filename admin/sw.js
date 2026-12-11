// Ageless admin — service worker for payment alerts.
// It only shows the alerts the store's own server sends (website bill coming up or overdue) and opens the admin when tapped.
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Ageless Admin', {
    body: d.body || '',
    icon: '/api/push-icon/icon-192.png',
    badge: '/api/push-icon/badge-72.png',
    tag: d.tag || 'ageless-bill',
    renotify: true,
    requireInteraction: !!d.sticky,
    lang: d.lang || 'en',
    dir: d.dir || 'auto',
    vibrate: [200, 100, 200],
    data: { url: d.url || '/admin/#/billing' },
  }));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var origin = self.location.origin, want = (e.notification.data && e.notification.data.url) || '/admin/';
  var url = new URL(want, origin);
  if (url.origin !== origin || url.pathname.indexOf('/admin') !== 0) url = new URL('/admin/', origin); // only ever opens this store's admin
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (c.url.indexOf(origin + '/admin') === 0 && 'focus' in c) { if ('navigate' in c) c.navigate(url.href); return c.focus(); }
    }
    return self.clients.openWindow(url.href);
  }));
});
