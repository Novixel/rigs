// Alberta's access and facility roads (Government of Alberta, Open Government Licence – Alberta).
// It maps far more lease and resource roads than OpenStreetMap does around the rigs (Gold Ck Rd:
// ~90 km of road vs 2 km in OSM). Used two ways: as a map overlay, and to fill gaps in the road
// map the route follower drives on. Roads OSM already has are not added twice; when Alberta's
// copy has a name and OSM's doesn't, the name is kept as an alternative name.
import { haversine } from './follow.js';

export const AB_ROADS = 'https://geospatial.alberta.ca/titan/rest/services/transportation/access_facility_roads/MapServer';
export const inAlberta = (lat, lon) => lat >= 49 && lat <= 60 && lon >= -120 && lon <= -110;

// FEATURE_TYPE codes (from the service's legend) -> OSM-like road classes. Ferries, fords and
// ramps are left out: OSM has the ramps, and the other two aren't roads you'd be sent down.
const CLASS = { 6: 'trunk', 9: 'primary', 8: 'secondary', 7: 'tertiary', 5: 'unclassified', 4: 'track', 14: 'track', 12: 'track', 10: 'service' };

// 'main': highways, the numbered grid roads and the lease roads that have a name ("Canfor Haul
// Road", "Gold Ck Rd": the ones directions mention), about 40% of the roads around a town, small
// enough to load for a whole search area. 'all' adds the unnamed lease roads and tracks, so it is
// loaded only around where a route needs them.
const WHERE = {
  all: 'FEATURE_TYPE IN (4,5,6,7,8,9,10,12,14)',
  main: "FEATURE_TYPE IN (5,6,7,8,9) OR (FEATURE_TYPE IN (4,10,12,14) AND NAME <> '')",
};

/** The query URL for one page of roads in a box [s, w, n, e]. */
export function abQueryUrl(box, offset = 0, pageSize = 2000, kind = 'all') {
  const [s, w, n, e] = box;
  const p = new URLSearchParams({
    where: WHERE[kind] || WHERE.all, geometry: [w, s, e, n].map((v) => v.toFixed(5)).join(','),
    geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
    outFields: 'NAME,HWY_NUMBER,FEATURE_TYPE', outSR: '4326', geometryPrecision: '6', returnGeometry: 'true',
    orderByFields: 'OBJECTID', resultOffset: String(offset), resultRecordCount: String(pageSize), f: 'geojson',
  });
  return `${AB_ROADS}/0/query?${p}`;
}

/** All roads in a box (paged; stops at maxPages so a huge box can't run away). Resolves to GeoJSON features. */
export async function fetchAbRoads(box, { signal, maxPages = 10, fetchFn = fetch, kind = 'all' } = {}) {
  const out = [];
  for (let page = 0; page < maxPages; page++) {
    const r = await fetchFn(abQueryUrl(box, page * 2000, 2000, kind), { signal });
    if (!r.ok) throw new Error(`Alberta road map said ${r.status}`);
    const j = await r.json();
    if (!Array.isArray(j.features)) throw new Error('Alberta road map is busy');
    out.push(...j.features);
    if (j.features.length < 2000 && !j.exceededTransferLimit && !j.properties?.exceededTransferLimit) break;
  }
  return out;
}

const clean = (s) => String(s || '').trim();
/** GeoJSON features -> Overpass-like ways ({type, tags, geometry:[{lat, lon}]}). */
export function abToWays(features) {
  const ways = [];
  for (const f of features || []) {
    const t = f?.properties || {}, cls = CLASS[t.FEATURE_TYPE];
    if (!cls || !f.geometry) continue;
    const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [];
    const tags = { highway: cls, source: 'alberta' };
    const name = clean(t.NAME), ref = clean(t.HWY_NUMBER);
    if (name) tags.name = name;
    if (ref) tags.ref = ref;
    for (const line of lines) {
      if (!Array.isArray(line) || line.length < 2) continue;
      ways.push({ type: 'way', tags: { ...tags }, geometry: line.map(([lon, lat]) => ({ lat, lon })) });
    }
  }
  return ways;
}

// ------------------------------------------------------------------ merge
const CELL = 0.001;   // ~110 m x 65 m grid cells for the nearest-point search
const cellKey = (lat, lon) => `${Math.floor(lat / CELL)},${Math.floor(lon / CELL)}`;

/** Points every ~step km along a line (with the line's own vertices), for "is this road already mapped". */
function densify(geom, step = 0.025) {
  const out = [];
  for (let i = 0; i < geom.length; i++) {
    const a = geom[i];
    out.push({ lat: a.lat, lon: a.lon, i });
    const b = geom[i + 1];
    if (!b) break;
    const n = Math.floor(haversine([a.lat, a.lon], [b.lat, b.lon]) / step);
    for (let k = 1; k <= n; k++) out.push({ lat: a.lat + (b.lat - a.lat) * k / (n + 1), lon: a.lon + (b.lon - a.lon) * k / (n + 1), i });
  }
  return out;
}

/**
 * Add Alberta's roads (or BC's, bcroads.js; any Overpass-like ways) to an OSM road set where OSM lacks them.
 * - An Alberta road mostly (>= 60%) within 35 m of OSM roads is already mapped: skipped, but its
 *   name is given to the OSM road as alt_name when the OSM road has no name or a different one.
 * - Otherwise the stretches OSM lacks are added, each with one point on either side, and their
 *   ends are joined to the nearest road within 40 m so the follower can turn onto them.
 * Returns { osm: {elements}, added, named }.
 */
export function mergeRoads(osm, abWays, { near = 0.035, join = 0.04, prefix = 'ab' } = {}) {
  const elements = (osm?.elements || []).map((w) => (w.type === 'way' ? { ...w, tags: { ...w.tags }, geometry: [...(w.geometry || [])] } : w));
  const ways = elements.filter((w) => w.type === 'way' && w.tags?.highway && Array.isArray(w.geometry) && w.geometry.length >= 2);
  // index of points along OSM roads
  const grid = new Map();
  const put = (p, w) => { const k = cellKey(p.lat, p.lon); if (!grid.has(k)) grid.set(k, []); grid.get(k).push({ lat: p.lat, lon: p.lon, w }); };
  ways.forEach((w) => densify(w.geometry).forEach((p) => put(p, w)));
  // Flat-earth distance: at these spans (under 200 m) it is within a millimetre of the great circle, and much quicker.
  const KM_LAT = 111.195;
  const nearest = (p, maxKm, skip) => {
    const ci = Math.floor(p.lat / CELL), cj = Math.floor(p.lon / CELL);
    const kLon = KM_LAT * Math.cos(p.lat * Math.PI / 180);
    let best = null, bd = maxKm * maxKm;
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
      const cell = grid.get(`${ci + di},${cj + dj}`);
      if (!cell) continue;
      for (const q of cell) {
        if (q.w === skip) continue;
        const y = (q.lat - p.lat) * KM_LAT, x = (q.lon - p.lon) * kLon, d = x * x + y * y;
        if (d < bd) { bd = d; best = q; }
      }
    }
    return best;
  };
  let added = 0, named = 0;
  const fresh = [];
  for (const ab of abWays) {
    const pts = densify(ab.geometry);
    const hit = pts.map((p) => nearest(p, near));
    const covered = hit.filter(Boolean).length / pts.length;
    if (covered >= 0.6) {
      // Already on the map. Pass on Alberta's name if it adds one.
      const name = ab.tags.name;
      if (name) {
        const counts = new Map();
        hit.forEach((h) => h && counts.set(h.w, (counts.get(h.w) || 0) + 1));
        const [w] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] || [];
        if (w && w.tags.name !== name && !String(w.tags.alt_name || '').split(';').includes(name)) {
          w.tags.alt_name = [w.tags.alt_name, name].filter(Boolean).join(';');
          named++;
        }
      }
      continue;
    }
    // Add the uncovered runs (by original vertex index), one vertex of overlap at each end.
    const miss = new Set(pts.filter((_, k) => !hit[k]).map((p) => p.i));
    let run = [];
    const flush = () => {
      if (run.length) {
        const lo = Math.max(0, run[0] - 1), hi = Math.min(ab.geometry.length - 1, run[run.length - 1] + 1);
        if (hi > lo) fresh.push({ type: 'way', tags: { ...ab.tags }, geometry: ab.geometry.slice(lo, hi + 1) });
      }
      run = [];
    };
    for (let i = 0; i < ab.geometry.length; i++) { if (miss.has(i)) run.push(i); else flush(); }
    flush();
  }
  // Join the new pieces' ends to the road network: move the end onto the nearest OSM vertex, or
  // put a new vertex into the OSM road there, so both share a node.
  for (const w of fresh) {
    for (const end of [0, w.geometry.length - 1]) {
      const p = w.geometry[end];
      const q = nearest(p, join, w);
      if (!q) continue;
      const g = q.w.geometry;
      const at = g.findIndex((v) => v.lat === q.lat && v.lon === q.lon);
      if (at < 0) {
        // densified point: insert it into the OSM road between its neighbours
        let k = 0, bd = Infinity;
        for (let i = 0; i < g.length - 1; i++) {
          const d = haversine([q.lat, q.lon], [g[i].lat, g[i].lon]) + haversine([q.lat, q.lon], [g[i + 1].lat, g[i + 1].lon]) - haversine([g[i].lat, g[i].lon], [g[i + 1].lat, g[i + 1].lon]);
          if (d < bd) { bd = d; k = i; }
        }
        g.splice(k + 1, 0, { lat: q.lat, lon: q.lon });
      }
      w.geometry[end] = { lat: q.lat, lon: q.lon };
    }
    // Alberta pieces joined to each other share exact end points already (same source).
    w.id = `${prefix}${added}`;
    elements.push(w);
    added++;
  }
  return { osm: { ...osm, elements }, added, named };
}

/** fetchAbRoads, kept in the phone's road cache (same as OSM roads) so a route can be redone offline. */
export async function fetchAbRoadsCached(box, opts = {}) {
  const key = new URL(`./__roads/ab1/${opts.kind === 'main' ? 'main2/' : ''}${box.map((v) => v.toFixed(3)).join(',')}`, globalThis.location?.href || 'http://localhost/').href;
  const cache = await globalThis.caches?.open('rigs-roads').catch(() => null);
  const hit = await cache?.match(key);
  if (hit) return hit.json();
  const features = await fetchAbRoads(box, opts);
  const slim = features.map((f) => ({ properties: { NAME: f.properties?.NAME, HWY_NUMBER: f.properties?.HWY_NUMBER, FEATURE_TYPE: f.properties?.FEATURE_TYPE }, geometry: f.geometry }));
  await cache?.put(key, new Response(JSON.stringify(slim), { headers: { 'content-type': 'application/json' } })).catch(() => {});
  return slim;
}

/** Which of two follower results to keep: a finished route, else more pins, else ending nearer the site. */
export function betterResult(a, b) {
  if (!b) return a;
  if (a.ok !== b.ok) return a.ok ? a : b;
  const pa = a.pins.filter(Boolean).length, pb = b.pins.filter(Boolean).length;
  if (pa !== pb) return pa > pb ? a : b;
  // Both stop at the same step: the one that drove more of it (a road that ran out less).
  if ((a.short || 0) !== (b.short || 0)) return (b.short || 0) < (a.short || 0) ? b : a;
  return (b.endGap ?? Infinity) < (a.endGap ?? Infinity) - 0.2 ? b : a;
}
