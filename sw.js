// =====================================================================
// sw.js – «service worker»
// Et lite program som telefonen kjører i bakgrunnen, også når appen
// er lukket. Det tar imot varsler fra serveren og viser dem.
// =====================================================================

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Et varsel kommer inn
self.addEventListener('push', (e) => {
  const data = e.data ? e.data.json() : {};
  e.waitUntil(self.registration.showNotification(data.tittel || 'Karoline75', {
    body: data.tekst || '',
    icon: 'ikoner/ikon-192.png',
    badge: 'ikoner/ikon-192.png',
  }));
});

// Hun trykker på varselet → åpne appen
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window' }).then((vinduer) =>
      vinduer.length ? vinduer[0].focus() : self.clients.openWindow('./')),
  );
});
