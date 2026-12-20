// BC's oil and gas roads (BC Energy Regulator road permits, BCER Open Data Licence), the BC side of
// abroads.js: about half of the lease roads in northeast BC aren't on OpenStreetMap (a Montney
// sample: 102 of 224 km). Used to fill gaps in the road map the route follower drives on, the same
// way as Alberta's access roads (mergeRoads). Winter roads are left out: the follower can't know
// whether they're frozen.
import { BC_ROADS, borderLon } from './layers.js';

/** BC, roughly: west of 120°W north of 53.8°N, west of the Rockies south of that. */
export const inBC = (lat, lon) => lat >= 48.2 && lat <= 60 && lon >= -139.1 && lon <= borderLon(lat);

/** The query URL for one page of roads in a box [s, w, n, e]. */
export function bcQueryUrl(box, offset = 0, pageSize = 2000) {
  const [s, w, n, e] = box;
  const p = new URLSearchParams({
    where: "ROAD_TYPE IS NULL OR ROAD_TYPE IN ('LTAW','STLG')", geometry: [w, s, e, n].map((v) => v.toFixed(5)).join(','),
    geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
    outFields: 'ROAD_NUMBER,ROAD_TYPE', outSR: '4326', geometryPrecision: '6', returnGeometry: 'true',
    orderByFields: 'OBJECTID', resultOffset: String(offset), resultRecordCount: String(pageSize), f: 'geojson',
  });
  return `${BC_ROADS}/0/query?${p}`;
}

/** All roads in a box (paged; stops at maxPages). Resolves to GeoJSON features. */
export async function fetchBcRoads(box, { signal, maxPages = 5, fetchFn = fetch } = {}) {
  const out = [];
  for (let page = 0; page < maxPages; page++) {
    const r = await fetchFn(bcQueryUrl(box, page * 2000), { signal });
    if (!r.ok) throw new Error(`BC road map said ${r.status}`);
    const j = await r.json();
    if (!Array.isArray(j.features)) throw new Error('BC road map is busy');
    out.push(...j.features);
    if (j.features.length < 2000 && !j.exceededTransferLimit && !j.properties?.exceededTransferLimit) break;
  }
  return out;
}

/** GeoJSON features -> Overpass-like ways. All-weather roads count as unclassified roads, low-grade ones as tracks. */
export function bcToWays(features) {
  const ways = [];
  for (const f of features || []) {
    const t = f?.properties || {};
    if (!f?.geometry || t.ROAD_TYPE === 'ETWA' || t.ROAD_TYPE === 'SNIC') continue;
    const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [];
    const tags = { highway: t.ROAD_TYPE === 'LTAW' ? 'unclassified' : 'track', source: 'bc-er' };
    for (const line of lines) {
      if (!Array.isArray(line) || line.length < 2) continue;
      ways.push({ type: 'way', tags: { ...tags }, geometry: line.map(([lon, lat]) => ({ lat, lon })) });
    }
  }
  return ways;
}

/** fetchBcRoads, kept in the phone's road cache (as Alberta's are) so a route can be redone offline. */
export async function fetchBcRoadsCached(box, opts = {}) {
  const key = new URL(`./__roads/bc1/${box.map((v) => v.toFixed(3)).join(',')}`, globalThis.location?.href || 'http://localhost/').href;
  const cache = await globalThis.caches?.open('rigs-roads').catch(() => null);
  const hit = await cache?.match(key);
  if (hit) return hit.json();
  const features = await fetchBcRoads(box, opts);
  const slim = features.map((f) => ({ properties: { ROAD_TYPE: f.properties?.ROAD_TYPE }, geometry: f.geometry }));
  await cache?.put(key, new Response(JSON.stringify(slim), { headers: { 'content-type': 'application/json' } })).catch(() => {});
  return slim;
}
