// Offline support: the app shell and LSD grid work with no signal; rig data (the live API or the
// published file) and the alias list are network-first, so they're fresh when possible and the
// last copy works with no signal; visited map tiles are kept for the field, and routes saved
// for offline keep their tiles in their own cache (offline.js). Saved sites and
// routes live in localStorage and never need the network.
const VERSION = 'v35';
const SHELL = `rigs-shell-${VERSION}`, DATA = 'rigs-data', TILES = 'rigs-tiles-2', SAVED = 'rigs-saved-tiles'; // prefixed: novixel.ca is shared with other apps
const SHELL_FILES = ['./', 'index.html', 'style.css', 'app.js', 'geo.js', 'search.js', 'sites.js', 'follow.js', 'dirsearch.js', 'fresh.js', 'aliases.js', 'abroads.js', 'alerts.js', 'offline.js', 'layers.js', 'bcroads.js', 'drive.js', 'checkin.js', 'deals.js', 'tip.js', 'dictate.js', 'flick.js', 'energy.js', 'leaseroads.js', 'landgrid.js', 'restore.js', 'manifest.webmanifest',
  'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css', 'vendor/markercluster/leaflet.markercluster.js', 'vendor/markercluster/MarkerCluster.css', 'icons/icon.svg', 'icons/icon-192.png',
  'data/dls-townships.json'];
const MAX_TILES = 1500;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    // old shells; and the first tile cache, which held no-CORS copies the map can't use any more
    for (const k of await caches.keys()) if ((k.startsWith('rigs-shell-') && k !== SHELL) || k === 'rigs-tiles') await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin && (url.pathname.endsWith('/data/rigs.json') || /\/api\/(rigs|aliases|checkins|places\/\w+\/-?\d+\/-?\d+|energy\/(well|fac)\/-?\d+\/-?\d+|roads\/-?\d+\/-?\d+|grid\/(t\/)?-?\d+\/-?\d+)$/.test(url.pathname))) {
    e.respondWith(networkFirst(req, DATA));
  } else if (url.origin === location.origin && url.pathname.includes('/api/')) {
    return;   // anything else from the API: straight to the network
  } else if (url.origin === location.origin && req.mode === 'navigate' && /^\/r\/[^/]+\/?$/.test(url.pathname)) {
    // a rig's page (gotorig.ca/r/<id>): fresh from the server, or the saved app with no signal
    e.respondWith(fetch(req).catch(async () => (await (await caches.open(SHELL)).match('./')) || Response.error()));
  } else if (url.origin === location.origin) {
    e.respondWith(staleWhileRevalidate(req, SHELL));
  } else if (/tile\.openstreetmap\.org|arcgisonline\.com|geospatial\.alberta\.ca\/.*\/export|bc-er\.ca\/.*\/GRID_EXT\/MapServer\/export/.test(req.url)) {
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
    // (a route saved for offline keeps its grid squares with its map pictures)
    return (await c.match(req)) || (await (await caches.open(SAVED)).match(req.url)) || Response.error();
  }
}
async function staleWhileRevalidate(req, name) {
  const c = await caches.open(name);
  const hit = await c.match(req, { ignoreSearch: true });
  const net = fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => null);
  return hit || (await net) || Response.error();
}
async function tile(req) {
  // routes saved for offline first (never trimmed), then tiles seen while scrolling
  const saved = await (await caches.open(SAVED)).match(req.url);
  if (saved) return saved;
  const c = await caches.open(TILES);
  const hit = await c.match(req.url);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res.ok || res.type === 'opaque') {
      await c.put(req.url, res.clone());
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
