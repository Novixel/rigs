// Fuel, pullouts and places to stay for the map layers, from OpenStreetMap (© OpenStreetMap
// contributors, ODbL), plus BC's highway rest areas (BC Ministry of Transportation, Open Government
// Licence – British Columbia).
//
// One Overpass query covers Alberta and BC. It runs from the ingest service at most once a week
// (never from phones), and the result is kept small: one short row per place, only the details a
// crew needs. Phones get it by area (/api/places/<layer>/<lat>/<lon>, one square of 1° latitude ×
// 2° longitude, ~110 × 125 km), only for the squares on screen and only once that layer is ticked:
// a few KB each.
//
// Row: [lat, lon, kind, name, flags, phone, osm]
//   kind  fuel: 'fuel' | 'ufa' | 'coop'
//         stop: 'rest' (rest area) | 'services' | 'layby' (pullout / turnout) | 'brake' (brake check) | 'chain' (chain-up) | 'truck' (truck parking)
//         stay: 'hotel' | 'motel' | 'guest' (B&B / guest house) | 'hostel' | 'rv' (RV park) | 'camp' (campground)
//   flags fuel: 'd' diesel, 't' trucks welcome (hgv / large vehicles), 'n' open 24 h, 'c' cardlock, 'x' DEF
//         stop: 't' fits big trucks, 'w' toilets, 'y' open all year, 's' seasonal
//   osm   'n123' / 'w456' / 'r789', for a "fix it on OpenStreetMap" link; 'bc86543' = a BC rest area

export const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
// Road types a "turnout" / "brake check" name on a road line would come from: those are roads, not stops.
const ROADS = 'motorway|trunk|primary|secondary|tertiary|unclassified|residential|track|service|path|footway|cycleway|road|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link';
export const PLACES_QUERY = `[out:json][timeout:240];
(area["ISO3166-2"="CA-AB"];area["ISO3166-2"="CA-BC"];)->.p;
(
  nwr["amenity"="fuel"](area.p);
  nwr["tourism"~"^(hotel|motel|guest_house|hostel|camp_site|caravan_site)$"](area.p);
  nwr["highway"~"^(rest_area|services|emergency_bay)$"](area.p);
  nwr["amenity"="parking"]["parking"~"^(layby|lay_by)$"](area.p);
  nwr["amenity"="parking"]["hgv"="designated"](area.p);
  nwr["name"~"brake check|chain.?up|pull.?out|turn.?out",i]["highway"!~"^(${ROADS})$"](area.p);
);
out tags center;`;
// BC's highway rest areas (219), with toilets, truck room and season: fetched with the weekly refresh.
export const BC_REST_AREAS = 'https://openmaps.gov.bc.ca/geo/pub/wfs?service=WFS&version=2.0.0&request=GetFeature'
  + '&typeName=pub:WHSE_IMAGERY_AND_BASE_MAPS.MOT_REST_AREAS_SP&outputFormat=application/json&srsName=EPSG:4326&count=2000'
  + '&propertyName=REST_AREA_ID,REST_AREA_NAME,HIGHWAY_NUMBER,NUMBER_OF_TOILETS,ACCOM_COMMERCIAL_TRUCKS_IND,OPEN_YEAR_ROUND_IND,GEOMETRY';
export const PLACES_MAX_AGE = 7 * 864e5;   // refresh weekly
export const ATTRIBUTION = '© OpenStreetMap contributors (ODbL)';
export const STOP_ATTRIBUTION = '© OpenStreetMap contributors (ODbL); BC rest areas: BC Ministry of Transportation (OGL-BC)';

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

const has = (t, re) => re.test([t.brand, t.name, t.operator].filter(Boolean).join(' '));
/** UFA, Co-op (Federated Co-operatives and the local co-ops) or another fuel brand. */
function fuelKind(t) {
  if (has(t, /\bUFA\b/)) return 'ufa';
  if (has(t, /\bco-?op\b|co-operatives/i)) return 'coop';
  return 'fuel';
}
const CARDLOCK = /card ?lock|petro-?pass|commercial cardlock/i;
/** A pullout-type place, or '' if it isn't one. */
function stopKind(t) {
  const name = t.name || '';
  if (t.highway && new RegExp(`^(${ROADS})$`).test(t.highway)) return '';   // a road (named Turnout Rd, say), not a stop
  if (/brake check/i.test(name)) return 'brake';
  if (/chain.?(up|off)/i.test(name)) return 'chain';
  if (t.highway === 'rest_area') return 'rest';
  if (t.highway === 'services') return 'services';
  if (t.highway === 'emergency_bay' || /^(layby|lay_by)$/.test(t.parking || '') || /pull.?out|turn.?out/i.test(name)) return 'layby';
  if (t.amenity === 'parking' && t.hgv === 'designated') return 'truck';
  return '';
}

/** BC rest areas (GeoJSON from BC_REST_AREAS) → stop rows. */
export function bcRestRows(geojson) {
  const out = [];
  for (const f of geojson?.features || []) {
    const a = f.properties || {}, c = f.geometry?.coordinates;
    if (!Array.isArray(c) || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) continue;
    const name = tidy(String(a.REST_AREA_NAME || '').toLowerCase().replace(/(^|[\s/-])([a-z])/g, (m, x, y) => x + y.toUpperCase()));
    const hwy = tidy(a.HIGHWAY_NUMBER, 8);
    const flags = (/^y/i.test(a.ACCOM_COMMERCIAL_TRUCKS_IND || '') ? 't' : '') + (a.NUMBER_OF_TOILETS > 0 ? 'w' : '')
      + (/^y/i.test(a.OPEN_YEAR_ROUND_IND || '') ? 'y' : /^n/i.test(a.OPEN_YEAR_ROUND_IND || '') ? 's' : '');
    out.push([round(c[1]), round(c[0]), 'rest', [name, hwy && `(Hwy ${hwy})`].filter(Boolean).join(' '), flags, '', `bc${a.REST_AREA_ID}`]);
  }
  return out;
}

/** Overpass elements (+ BC rest area rows) → { fuel, stay, stop } lists of compact rows, deduped and sorted (stable output). */
export function compactPlaces(elements, generated = new Date().toISOString(), bcRest = []) {
  const fuel = [], stay = [], stop = [], seen = new Set();
  for (const e of elements || []) {
    const t = e.tags || {};
    const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (t.disused === 'yes' || t['disused:amenity'] || t.abandoned === 'yes') continue;
    const osm = (e.type?.[0] || 'n') + e.id;
    if (t.amenity === 'fuel') {
      const flags = (yes(t['fuel:diesel']) ? 'd' : '') + (yes(t.hgv) || yes(t.large_vehicles) || yes(t['fuel:HGV_diesel']) ? 't' : '')
        + (/^24\/7$/.test(t.opening_hours || '') ? 'n' : '') + (has(t, CARDLOCK) || CARDLOCK.test(t.description || '') ? 'c' : '')
        + (yes(t['fuel:DEF']) || yes(t['fuel:adblue']) ? 'x' : '');
      const name = tidy(t.name || t.brand || t.operator);
      const key = `f|${name.toLowerCase()}|${lat.toFixed(3)}|${lon.toFixed(3)}`;   // a station mapped as node and building
      if (seen.has(key)) continue;
      seen.add(key);
      fuel.push([round(lat), round(lon), fuelKind(t), name, flags, phoneOf(t), osm]);
    } else if (STAY[t.tourism]) {
      if (t.tourism === 'camp_site' && !usableCamp(t)) continue;
      if (t.tourism === 'caravan_site' && t.access === 'private') continue;
      const name = tidy(t.name || t.brand || t.operator);
      if (!name && t.tourism !== 'motel' && t.tourism !== 'hotel') continue;
      const key = `s|${name.toLowerCase()}|${lat.toFixed(3)}|${lon.toFixed(3)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      stay.push([round(lat), round(lon), STAY[t.tourism], name, '', phoneOf(t), osm]);
    } else {
      const kind = stopKind(t);
      if (!kind || t.access === 'private' || t.access === 'no') continue;
      const name = tidy(t.name);
      const key = `p|${kind}|${lat.toFixed(3)}|${lon.toFixed(3)}`;   // a turnout's waste bin and its lay-by: one stop
      if (seen.has(key)) continue;
      seen.add(key);
      const flags = (yes(t.hgv) || kind === 'truck' ? 't' : '') + (t.toilets === 'yes' ? 'w' : '') + (t.seasonal === 'yes' ? 's' : '');
      stop.push([round(lat), round(lon), kind, name, flags, '', osm]);
    }
  }
  // BC's own rest area list wins where OSM has the same rest area (within ~400 m): it knows toilets,
  // truck room and season. OSM's name is kept when it has one; the OSM link goes (the row is BC's).
  for (const r of bcRest) {
    const k = Math.cos(r[0] * Math.PI / 180);
    const twin = stop.find((x) => (x[2] === 'rest' || x[2] === 'services' || x[2] === 'layby') && Math.hypot(x[0] - r[0], (x[1] - r[1]) * k) < 0.0036);
    if (twin) Object.assign(twin, { 2: 'rest', 3: twin[3] || r[3], 4: r[4], 6: r[6] });
    else stop.push(r);
  }
  const order = (a, b) => a[0] - b[0] || a[1] - b[1] || a[6].localeCompare(b[6]);
  fuel.sort(order); stay.sort(order); stop.sort(order);
  const wrap = (items, source = ATTRIBUTION) => ({ v: 1, generated, source, items });
  return { fuel: wrap(fuel), stay: wrap(stay), stop: wrap(stop, STOP_ATTRIBUTION) };
}

/** BC's rest areas; [] if the service doesn't answer (OSM's rest areas still show). */
export async function fetchBcRest({ fetchImpl = fetch, log = () => {} } = {}) {
  try {
    const r = await fetchImpl(BC_REST_AREAS, { headers: { 'user-agent': 'GoToRig/1 (https://gotorig.ca; weekly rest area extract)' }, signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`said ${r.status}`);
    return bcRestRows(await r.json());
  } catch (e) { log(`BC rest areas: ${e.message}`); return []; }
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
      return compactPlaces(j.elements, undefined, await fetchBcRest({ fetchImpl, log }));
    } catch (e) { last = e; log(`places: ${e.message}`); }
  }
  throw last || new Error('no Overpass server answered');
}

/** Weekly refresh into the kv table (keys places:fuel, places:stay). Returns what it did. */
export async function refreshPlaces(store, { now = Date.now(), force = false, log = () => {}, fetchImpl } = {}) {
  const have = await store.get('places:fuel');
  const fresh = have?.generated && now - new Date(have.generated).getTime() < PLACES_MAX_AGE;
  if (!force && fresh && await store.get('places:stop')) return { skipped: true };   // (no pullout list yet: refresh now)
  const p = await fetchPlaces({ fetchImpl, log });
  // Don't let a bad answer wipe out a good list.
  if (have?.items?.length && p.fuel.items.length < have.items.length * 0.7) throw new Error(`places: only ${p.fuel.items.length} fuel stations (had ${have.items.length}); kept the old list`);
  await store.set('places:fuel', p.fuel);
  await store.set('places:stay', p.stay);
  await store.set('places:stop', p.stop);
  log(`places: ${p.fuel.items.length} fuel, ${p.stop.items.length} pullouts and rest stops, ${p.stay.items.length} places to stay`);
  return { fuel: p.fuel.items.length, stay: p.stay.items.length, stop: p.stop.items.length };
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
  out.empty = JSON.stringify({ v: 1, generated: list?.generated || null, source: list?.source || ATTRIBUTION, items: [] });
  return out;
}
