// Fuel and places to stay for the map layers, from OpenStreetMap (© OpenStreetMap contributors, ODbL).
//
// One Overpass query covers Alberta and BC. It runs from the ingest service at most once a week
// (never from phones), and the result is kept small: one short row per place, only the details a
// crew needs (name, kind, diesel / truck access / 24 h for fuel, phone). Phones get it by area
// (/api/places/<layer>/<lat>/<lon>, one square of 1° latitude × 2° longitude, ~110 × 125 km), only
// for the squares on screen and only once that layer is ticked: a few KB each.
//
// Row: [lat, lon, kind, name, flags, phone, osm]
//   kind  fuel: 'fuel'   stay: 'hotel' | 'motel' | 'guest' (B&B / guest house) | 'hostel' | 'rv' (RV park) | 'camp' (campground)
//   flags fuel: 'd' diesel, 't' trucks welcome (hgv / large vehicles), 'n' open 24 h
//   osm   'n123' / 'w456' / 'r789', for a "fix it on OpenStreetMap" link

export const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
export const PLACES_QUERY = `[out:json][timeout:240];
(area["ISO3166-2"="CA-AB"];area["ISO3166-2"="CA-BC"];)->.p;
(
  nwr["amenity"="fuel"](area.p);
  nwr["tourism"~"^(hotel|motel|guest_house|hostel|camp_site|caravan_site)$"](area.p);
);
out tags center;`;
export const PLACES_MAX_AGE = 7 * 864e5;   // refresh weekly
export const ATTRIBUTION = '© OpenStreetMap contributors (ODbL)';

const STAY = { hotel: 'hotel', motel: 'motel', guest_house: 'guest', hostel: 'hostel', caravan_site: 'rv', camp_site: 'camp' };
const yes = (v) => /^(yes|designated|only)$/i.test(v || '');
const tidy = (s, n = 80) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const phoneOf = (t) => tidy(t.phone || t['contact:phone'], 24).split(/[;,]/)[0].trim();
const round = (x) => Math.round(x * 1e4) / 1e4;   // ~10 m

/** A campsite a crew can use: named, drive-in (not backcountry, not tents-only). */
function usableCamp(t) {
  if (!t.name) return false;
  if (yes(t.backcountry) || t.access === 'private' || t.access === 'no') return false;
  if (t.caravans === 'no' && t.motorhome !== 'yes') return false;
  if (/^(basic|primitive)$/.test(t.camp_site || '') && t.caravans !== 'yes') return false;
  return true;
}

/** Overpass elements → { fuel, stay } lists of compact rows, deduped and sorted (stable output). */
export function compactPlaces(elements, generated = new Date().toISOString()) {
  const fuel = [], stay = [], seen = new Set();
  for (const e of elements || []) {
    const t = e.tags || {};
    const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (t.disused === 'yes' || t['disused:amenity'] || t.abandoned === 'yes') continue;
    const osm = (e.type?.[0] || 'n') + e.id;
    if (t.amenity === 'fuel') {
      const flags = (yes(t['fuel:diesel']) ? 'd' : '') + (yes(t.hgv) || yes(t.large_vehicles) || yes(t['fuel:HGV_diesel']) ? 't' : '')
        + (/^24\/7$/.test(t.opening_hours || '') ? 'n' : '');
      const name = tidy(t.name || t.brand || t.operator);
      const key = `f|${name.toLowerCase()}|${lat.toFixed(3)}|${lon.toFixed(3)}`;   // a station mapped as node and building
      if (seen.has(key)) continue;
      seen.add(key);
      fuel.push([round(lat), round(lon), 'fuel', name, flags, phoneOf(t), osm]);
    } else if (STAY[t.tourism]) {
      if (t.tourism === 'camp_site' && !usableCamp(t)) continue;
      if (t.tourism === 'caravan_site' && t.access === 'private') continue;
      const name = tidy(t.name || t.brand || t.operator);
      if (!name && t.tourism !== 'motel' && t.tourism !== 'hotel') continue;
      const key = `s|${name.toLowerCase()}|${lat.toFixed(3)}|${lon.toFixed(3)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      stay.push([round(lat), round(lon), STAY[t.tourism], name, '', phoneOf(t), osm]);
    }
  }
  const order = (a, b) => a[0] - b[0] || a[1] - b[1] || a[6].localeCompare(b[6]);
  fuel.sort(order); stay.sort(order);
  const wrap = (items) => ({ v: 1, generated, source: ATTRIBUTION, items });
  return { fuel: wrap(fuel), stay: wrap(stay) };
}

/** Ask Overpass (mirrors in turn). Never called from phones. */
export async function fetchPlaces({ fetchImpl = fetch, log = () => {}, timeoutMs = 280_000 } = {}) {
  let last;
  for (const url of OVERPASS) {
    try {
      const r = await fetchImpl(url, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'GoToRig/1 (https://gotorig.ca; weekly fuel and lodging extract)' },
        body: 'data=' + encodeURIComponent(PLACES_QUERY), signal: AbortSignal.timeout(timeoutMs),
      });
      if (!r.ok) throw new Error(`${url} said ${r.status}`);
      const j = await r.json();
      if (!Array.isArray(j.elements) || j.elements.length < 1000) throw new Error(`${url}: only ${j.elements?.length ?? 0} places, looks incomplete`);
      return compactPlaces(j.elements);
    } catch (e) { last = e; log(`places: ${e.message}`); }
  }
  throw last || new Error('no Overpass server answered');
}

/** Weekly refresh into the kv table (keys places:fuel, places:stay). Returns what it did. */
export async function refreshPlaces(store, { now = Date.now(), force = false, log = () => {}, fetchImpl } = {}) {
  const have = await store.get('places:fuel');
  if (!force && have?.generated && now - new Date(have.generated).getTime() < PLACES_MAX_AGE) return { skipped: true };
  const p = await fetchPlaces({ fetchImpl, log });
  // Don't let a bad answer wipe out a good list.
  if (have?.items?.length && p.fuel.items.length < have.items.length * 0.7) throw new Error(`places: only ${p.fuel.items.length} fuel stations (had ${have.items.length}); kept the old list`);
  await store.set('places:fuel', p.fuel);
  await store.set('places:stay', p.stay);
  log(`places: ${p.fuel.items.length} fuel, ${p.stay.items.length} places to stay`);
  return { fuel: p.fuel.items.length, stay: p.stay.items.length };
}

// ------------------------------------------------------------------ by area, for phones
export const CELL_LAT = 1, CELL_LON = 2;
export const cellOf = (lat, lon) => [Math.floor(lat / CELL_LAT) * CELL_LAT, Math.floor(lon / CELL_LON) * CELL_LON];
/** Alberta and BC (with a margin): the only squares worth answering. */
export const cellInRange = (lat, lon) => lat >= 48 && lat <= 60 && lon >= -140 && lon <= -108 && lon % CELL_LON === 0;

/** A whole list → Map "lat/lon" → that square's response body (a JSON string). */
export function splitByCell(list) {
  const by = new Map();
  for (const r of list?.items || []) {
    const k = cellOf(r[0], r[1]).join('/');
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  const out = new Map();
  for (const [k, items] of by) out.set(k, JSON.stringify({ v: 1, generated: list.generated, source: list.source, items }));
  out.empty = JSON.stringify({ v: 1, generated: list?.generated || null, source: ATTRIBUTION, items: [] });
  return out;
}
