/* BathSafe Service Worker for real-time OS / Mobile Lock-Screen Push Notifications */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'BathSafe Safety Alert',
    body: "Bath timer completed — tap I'm done if you are safe.",
    url: '/',
    tag: 'bathsafe-alert',
    urgent: true,
  };
  try {
    if (event.data) {
      const data = event.data.json();
      payload = { ...payload, ...data };
    }
  } catch {
    if (event.data) {
      payload.body = event.data.text();
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/bathsafe-logo.jpg',
      badge: '/bathsafe-logo.jpg',
      tag: payload.tag || 'bathsafe-alert',
      renotify: true,
      requireInteraction: Boolean(payload.urgent),
      vibrate: [300, 150, 300, 150, 450],
      data: { url: payload.url || '/' },
      actions: [{ action: 'open', title: 'Open BathSafe' }],
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          if ('navigate' in client && targetUrl !== '/') {
            return client.navigate(targetUrl);
          }
          return client;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
