// Offline support: the app shell and LSD grid work with no signal; rig data (the live API or the
// published file) and the alias list are network-first, so they're fresh when possible and the
// last copy works with no signal; visited map tiles are kept for the field. Saved sites and
// routes live in localStorage and never need the network.
const VERSION = 'v5';
const SHELL = `rigs-shell-${VERSION}`, DATA = 'rigs-data', TILES = 'rigs-tiles'; // prefixed: novixel.ca is shared with other apps
const SHELL_FILES = ['./', 'index.html', 'style.css', 'app.js', 'geo.js', 'search.js', 'sites.js', 'follow.js', 'fresh.js', 'aliases.js', 'manifest.webmanifest',
  'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css', 'icons/icon.svg', 'icons/icon-192.png',
  'data/dls-townships.json'];
const MAX_TILES = 1500;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('rigs-shell-') && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin && (url.pathname.endsWith('/data/rigs.json') || /\/api\/(rigs|aliases)$/.test(url.pathname))) {
    e.respondWith(networkFirst(req, DATA));
  } else if (url.origin === location.origin && url.pathname.includes('/api/')) {
    return;   // anything else from the API: straight to the network
  } else if (url.origin === location.origin) {
    e.respondWith(staleWhileRevalidate(req, SHELL));
  } else if (/tile\.openstreetmap\.org|arcgisonline\.com|geospatial\.alberta\.ca\/.*\/export/.test(req.url)) {
    e.respondWith(tile(req));
  }
});

async function networkFirst(req, name) {
  const c = await caches.open(name);
  try {
    const res = await fetch(req);
    if (res.ok) c.put(req, res.clone());
    return res;
  } catch {
    return (await c.match(req)) || Response.error();
  }
}
async function staleWhileRevalidate(req, name) {
  const c = await caches.open(name);
  const hit = await c.match(req, { ignoreSearch: true });
  const net = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => null);
  return hit || (await net) || Response.error();
}
async function tile(req) {
  const c = await caches.open(TILES);
  const hit = await c.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res.ok || res.type === 'opaque') {
      await c.put(req, res.clone());
      trim(c);
    }
    return res;
  } catch {
    return Response.error();
  }
}
let trimming = false;
async function trim(c) {
  if (trimming) return;
  trimming = true;
  const keys = await c.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await c.delete(keys[i]);
  trimming = false;
}
