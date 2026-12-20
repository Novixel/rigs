// "Save route for offline": fetch the map tiles along a route ahead of time, so the map still
// draws where there's no cell signal. Tiles go in their own cache (not trimmed like the tiles
// you happen to scroll past); the service worker serves them from there.
//
// Kept modest on purpose: OpenStreetMap's tile servers are run by volunteers and their policy
// forbids bulk downloads, so the street map is saved only to zoom 15 along the road and
// zoom 16 right at the turns and the site, with a hard cap. Esri's satellite tiles aren't
// licensed for offline saving outside ArcGIS, so they're not fetched here: satellite views you
// have already looked at stay on the phone as before.
export const SAVED_TILES = 'rigs-saved-tiles';
export const MAX_ROUTE_TILES = 700;

const lon2x = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
const lat2y = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};

/**
 * Tiles {z, x, y} covering a corridor along `line` ([[lat, lon], ...]) at zooms `zooms`, one tile
 * either side, plus a 3x3 block around each spot in `spots` at `spotZooms`. No duplicates.
 */
export function routeTiles(line, { zooms = [11, 12, 13, 14, 15], spots = [], spotZooms = [16], pad = 1 } = {}) {
  const seen = new Set(), out = [];
  const add = (z, x, y) => {
    const n = 2 ** z;
    if (x < 0 || y < 0 || x >= n || y >= n) return;
    const k = `${z}/${x}/${y}`;
    if (!seen.has(k)) { seen.add(k); out.push({ z, x, y }); }
  };
  const block = (z, x, y, p) => { for (let dx = -p; dx <= p; dx++) for (let dy = -p; dy <= p; dy++) add(z, x + dx, y + dy); };
  for (const z of zooms) {
    for (let i = 0; i < line.length; i++) {
      const a = line[i], b = line[i + 1] || a;
      // walk the segment in steps smaller than a tile, so no tile in between is skipped
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(lon2x(b[1], z) - lon2x(a[1], z)), Math.abs(lat2y(b[0], z) - lat2y(a[0], z))) * 2));
      for (let k = 0; k <= steps; k++) {
        const lat = a[0] + ((b[0] - a[0]) * k) / steps, lon = a[1] + ((b[1] - a[1]) * k) / steps;
        block(z, lon2x(lon, z), lat2y(lat, z), pad);
      }
    }
  }
  for (const z of spotZooms) for (const [lat, lon] of spots) block(z, lon2x(lon, z), lat2y(lat, z), 1);
  return out;
}

/**
 * Download the given tile URLs into the saved-tiles cache, a few at a time.
 * onProgress(done, total). Returns { saved, failed, skipped } (skipped = already saved).
 */
export async function saveRouteOffline(urls, { onProgress, signal, parallel = 4, fetchFn = fetch, cacheStore = globalThis.caches } = {}) {
  const cache = await cacheStore.open(SAVED_TILES);
  let saved = 0, failed = 0, skipped = 0, done = 0, i = 0;
  const work = async () => {
    while (i < urls.length) {
      if (signal?.aborted) return;
      const url = urls[i++];
      try {
        if (await cache.match(url)) skipped++;
        else {
          const r = await fetchFn(url, { mode: 'cors', credentials: 'omit', signal });
          if (r.ok) { await cache.put(url, r); saved++; } else failed++;
        }
      } catch { failed++; }
      onProgress?.(++done, urls.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, urls.length) }, work));
  return { saved, failed, skipped };
}
