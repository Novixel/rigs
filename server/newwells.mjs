// Wells drilled but not completed yet: work coming for completion crews. Drawn as green dots over the
// wells layer. Kept as a short list on GoToRig's server, refreshed daily by the ingest service and
// sent to phones by map square like the fuel layer (/api/places/new/<lat>/<lon>), because asking the
// provinces' map pictures to pick these out makes Alberta's pictures 3-4 times slower to draw.
//
// Alberta: GeoView well layer, type "Drilled and Cased", drilled in the last 12 months (Government of
// Alberta). BC: the regulator's well life-cycle service, rig released in the last 12 months with no
// completion on record (BC Energy Regulator, BCER Open Data Licence).
//
// Row: [lat, lon, prov ('ab' | 'bc'), wells at this spot (one pad), latest drill / rig release date]

import { lastMonths, AB_WELLS, BC_WELL_LIFE } from '../public/layers.js';

export const NEW_MAX_AGE = 20 * 3600e3;   // daily (ingest runs four times a day)
export const NEW_ATTRIBUTION = 'Government of Alberta (GeoView); BC Energy Regulator (BCER Open Data Licence)';
const UA = { 'user-agent': 'GoToRig/1 (https://gotorig.ca; daily drilled-not-completed list)' };

/** Alberta's query (LIKE only, as the drawing filters; Domestic water wells left out). */
export function abNewWellsUrl(now = new Date(), offset = 0) {
  const recent = lastMonths(now).map((m) => `FINAL_DRILL_DATE LIKE '${m}%'`).join(' OR ');
  const p = new URLSearchParams({
    where: `WELLTYPE LIKE 'Drilled and Cased%' AND OPERATOR_NAME NOT LIKE 'Domestic%' AND (${recent})`,
    outFields: 'FMT_UWI,FINAL_DRILL_DATE,SURFACE_LATITUDE,SURFACE_LONGITUDE', returnGeometry: 'false',
    orderByFields: 'OBJECTID', resultOffset: String(offset), resultRecordCount: '2000', f: 'json',
  });
  return `${AB_WELLS}/3/query?${p}`;
}
/** BC's query: rig released since the first of the month 11 months back, no completion yet. */
export function bcNewWellsUrl(now = new Date(), offset = 0) {
  const p = new URLSearchParams({
    where: `LAST_RIG_RELS_DATE >= DATE '${lastMonths(now).at(-1)}-01' AND LAST_COMPLTN_DATE IS NULL`,
    outFields: 'WELL_AUTHORIZATION,LAST_RIG_RELS_DATE', returnGeometry: 'true', outSR: '4326',
    orderByFields: 'OBJECTID', resultOffset: String(offset), resultRecordCount: '2000', f: 'json',
  });
  return `${BC_WELL_LIFE}/0/query?${p}`;
}

const round = (x) => Math.round(x * 1e4) / 1e4;
const day = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : '');

/** Both answers → one row per surface spot (a pad of 6 wells is one dot), sorted. */
export function compactNewWells(abFeatures, bcFeatures, generated = new Date().toISOString()) {
  const spots = new Map();
  const add = (lat, lon, prov, date) => {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < 48 || lat > 61) return;
    const k = `${Math.round(lat * 4000)},${Math.round(lon * 2500)}`, have = spots.get(k);   // ~25 m: one pad, one dot
    if (have) { have[3]++; if (date > have[4]) have[4] = date; } else spots.set(k, [round(lat), round(lon), prov, 1, date]);
  };
  for (const f of abFeatures || []) {
    const a = f.attributes || {};
    // Alberta lists longitude as a positive number (degrees west).
    add(Number(a.SURFACE_LATITUDE), -Math.abs(Number(a.SURFACE_LONGITUDE)), 'ab', String(a.FINAL_DRILL_DATE || '').slice(0, 10));
  }
  for (const f of bcFeatures || []) add(f.geometry?.y, f.geometry?.x, 'bc', day(f.attributes?.LAST_RIG_RELS_DATE));
  const items = [...spots.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return { v: 1, generated, source: NEW_ATTRIBUTION, items };
}

async function pages(urlFor, fetchImpl) {
  const out = [];
  for (let page = 0; page < 10; page++) {
    const r = await fetchImpl(urlFor(page * 2000), { headers: UA, signal: AbortSignal.timeout(90_000) });
    if (!r.ok) throw new Error(`said ${r.status}`);
    const j = await r.json();
    if (!Array.isArray(j.features)) throw new Error(j.error?.message || 'no features');
    out.push(...j.features);
    if (j.features.length < 2000 && !j.exceededTransferLimit) break;
  }
  return out;
}

/** Ask both provinces. Never called from phones. */
export async function fetchNewWells({ fetchImpl = fetch, now = new Date() } = {}) {
  const [ab, bc] = await Promise.all([pages((o) => abNewWellsUrl(now, o), fetchImpl), pages((o) => bcNewWellsUrl(now, o), fetchImpl)]);
  return compactNewWells(ab, bc, now.toISOString());
}

/** Daily refresh into the kv table (key places:new). Keeps the old list if either province fails or answers thin. */
export async function refreshNewWells(store, { now = Date.now(), force = false, log = () => {}, fetchImpl } = {}) {
  const have = await store.get('places:new');
  if (!force && have?.generated && now - new Date(have.generated).getTime() < NEW_MAX_AGE) return { skipped: true };
  const list = await fetchNewWells({ fetchImpl, now: new Date(now) });
  const count = (l, prov) => (l?.items || []).filter((r) => r[2] === prov).length;
  for (const prov of ['ab', 'bc']) {
    if (count(have, prov) >= 20 && count(list, prov) < count(have, prov) * 0.5) throw new Error(`new wells: only ${count(list, prov)} ${prov} spots (had ${count(have, prov)}); kept the old list`);
  }
  await store.set('places:new', list);
  log(`new wells: ${count(list, 'ab')} Alberta and ${count(list, 'bc')} BC spots drilled, not completed`);
  return { ab: count(list, 'ab'), bc: count(list, 'bc') };
}
