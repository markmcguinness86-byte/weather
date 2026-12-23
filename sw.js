// Keeps a copy of the app on the phone: it opens at once, also with no signal, and fetches a newer version in the background.
const NAME = 'weather-1';
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(NAME).then(c => c.add(new Request('./', { cache: 'reload' })))); });
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate' || new URL(e.request.url).origin !== location.origin) return;
  const id = e.resultingClientId;
  const update = async old => {
    const fresh = await fetch(new Request('./', { cache: 'no-cache' }));
    if (!fresh.ok) return;
    const text = await fresh.clone().text();
    if (old != null && text === old) return;
    await (await caches.open(NAME)).put('./', fresh);
    if (old == null) return;
    await new Promise(r => setTimeout(r, 1500));
    (await self.clients.get(id))?.postMessage('new');
  };
  e.respondWith((async () => {
    const hit = await (await caches.open(NAME)).match('./');
    if (!hit) return fetch(e.request);
    e.waitUntil(hit.clone().text().then(update).catch(() => {}));
    return hit;
  })());
});
