// The rig finder moved to https://gotorig.ca. Phones that installed the old app keep it in this
// service worker's cache, so this version clears the old app's caches (only the rigs-* ones:
// novixel.ca is shared with other apps), removes itself, and reloads open pages, which then
// get the redirect page from the network.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('rigs-')) await caches.delete(k);
    await self.registration.unregister();
    for (const c of await self.clients.matchAll({ type: 'window' })) c.navigate(c.url).catch(() => {});
  })());
});
