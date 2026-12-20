// Map layers people can tick on and off over the rigs: wells, fuel, places to stay (plus the
// township grid and lease roads that were there before). The map drawing is in app.js; this file
// holds the parts that don't need a map, so they can be tested.
//
// Wells: drawn by the governments' own map services as map pictures (nothing to download but the
// pictures), Alberta from the Government of Alberta's energy map service (GeoView), BC from the
// BC Energy Regulator. Tapping one asks that service for the wells under your finger.
// Fuel and places to stay: OpenStreetMap, from GoToRig's server, one map square at a time
// (server/places.mjs).

export const LAYERS = ['grid', 'roads', 'wells', 'fuel', 'stay'];
export const DEFAULT_LAYERS = { grid: true, roads: false, wells: false, fuel: false, stay: false };
export const LAYERS_KEY = 'gotorig-layers';
/** From this zoom in, each layer draws (further out it would be a smear, or the service draws nothing). */
export const MIN_ZOOM = { grid: 9, roads: 10, wells: 11, fuel: 9, stay: 9 };

/** Saved choices; the older "Lease rds" setting (rigs-roads) carries over. */
export function loadLayers(storage) {
  let saved = null;
  try { saved = JSON.parse(storage.getItem(LAYERS_KEY) || 'null'); } catch { /* damaged: defaults */ }
  const out = { ...DEFAULT_LAYERS };
  if (saved && typeof saved === 'object') {
    for (const k of LAYERS) if (typeof saved[k] === 'boolean') out[k] = saved[k];
  } else if (storage.getItem('rigs-roads')) out.roads = true;
  return out;
}
export function saveLayers(storage, on) {
  try { storage.setItem(LAYERS_KEY, JSON.stringify(Object.fromEntries(LAYERS.map((k) => [k, !!on[k]])))); } catch { /* full: not saved */ }
}

// ------------------------------------------------------------------ wells
export const AB_WELLS = 'https://gis.energy.gov.ab.ca/arcgis/rest/services/Geoview/ERCB_Ext_PROD/MapServer';
export const BC_WELLS = 'https://geoweb-ags.bc-er.ca/arcgis/rest/services/PASR/PASR_WELL_SURFACE_STATE_PT/MapServer';
export const WELL_COLOR = '#7c3aed', WELL_GONE_COLOR = '#808696';

// Drawn our way (one style for both provinces): abandoned wells small and grey, the rest violet.
// Domestic water wells (Alberta's layer has them) are left out. Only LIKE in these filters:
// Alberta's service draws nothing when a layer filter uses IN (…) or <>.
const dot = (c, size, ol) => ({ type: 'esriSMS', style: 'esriSMSCircle', color: c, size, outline: { color: ol, width: 1 } });
const GREY = dot([128, 134, 150, 210], 5, [255, 255, 255, 170]), VIOLET = dot([124, 58, 237, 255], 7, [255, 255, 255, 255]);
const twoStyles = (mapLayerId, gone, other) => JSON.stringify([
  { id: 201, source: { type: 'mapLayer', mapLayerId }, definitionExpression: gone, drawingInfo: { renderer: { type: 'simple', symbol: GREY } } },
  { id: 202, source: { type: 'mapLayer', mapLayerId }, definitionExpression: other, drawingInfo: { renderer: { type: 'simple', symbol: VIOLET } } },
]);
const AB_NOT_DOMESTIC = "OPERATOR_NAME NOT LIKE 'Domestic%'";
export const AB_WELL_STYLE = twoStyles(3, `WELLTYPE LIKE '%Abando%' AND ${AB_NOT_DOMESTIC}`, `WELLTYPE NOT LIKE '%Abando%' AND ${AB_NOT_DOMESTIC}`);
const BC_GONE = ['ABAN', 'ABNZ', 'CANC'];
export const BC_WELL_STYLE = twoStyles(0, BC_GONE.map((c) => `WELL_ACTIVITY LIKE '${c}%'`).join(' OR '), BC_GONE.map((c) => `WELL_ACTIVITY NOT LIKE '${c}%'`).join(' AND '));

/** The query URLs for wells within `r` metres of a tapped point. */
export function wellQueries(lat, lon, r) {
  const dLat = r / 111320, dLon = r / (111320 * Math.cos(lat * Math.PI / 180));
  const env = [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map((x) => x.toFixed(6)).join(',');
  const common = `geometry=${env}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&returnGeometry=true&outSR=4326&resultRecordCount=40&f=json`;
  return {
    ab: `${AB_WELLS}/3/query?${common}&where=${encodeURIComponent(AB_NOT_DOMESTIC)}&outFields=FMT_UWI,WELL_NAME,OPERATOR_NAME,WELLTYPE,WELL_STATUS,FINAL_DRILL_DATE`,
    bc: `${BC_WELLS}/0/query?${common}&where=1%3D1&outFields=WELL_AUTHORITY_NUMBER,WELL_NAME,OPERATOR_ABBREVIATION,WELL_ACTIVITY,BORE_FLUID_TYPE,OPERATION_TYPE,STATUS_EFFECTIVE_DATE,WELL_SURFACE_LOCATION`,
  };
}

// BCER activity codes in words, only where the meaning is certain (WAG: "Well Authorization Granted",
// as the regulator's rig activity list spells it). Others (ABNZ, DSUS, …) show as the code.
const BC_ACTIVITY = { ACT: 'Active', ABAN: 'Abandoned', CANC: 'Cancelled', CASE: 'Cased', COMP: 'Completed', DRIL: 'Drilling', SUSP: 'Suspended', WAG: 'Authorized, not drilled yet' };
const BC_FLUID = { GAS: 'gas', OIL: 'oil', WATR: 'water' };
const BC_OPERATION = { PROD: 'production', SRC: 'water source', INJ: 'injection', DISP: 'disposal' };
const titleCase = (s) => String(s || '').toLowerCase().replace(/(^|[\s/-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
const day = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : '');

/** One service answer → tidy wells: { prov, id, name, operator, status, gone, drilled?, since?, lat, lon }. */
export function parseWells(prov, j) {
  const out = [];
  for (const f of j?.features || []) {
    const a = f.attributes || {}, g = f.geometry || {};
    const [lon, lat] = g.points?.[0] || [g.x, g.y];
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (prov === 'ab') {
      const type = a.WELLTYPE || '';
      out.push({ prov, id: a.FMT_UWI || '', name: a.WELL_NAME || '', operator: a.OPERATOR_NAME || '', status: type || a.WELL_STATUS || '',
        detail: a.WELL_STATUS && a.WELL_STATUS !== type ? a.WELL_STATUS : '', gone: /abando/i.test(type), drilled: a.FINAL_DRILL_DATE || '', lat, lon });
    } else {
      const act = String(a.WELL_ACTIVITY || '').trim();
      const what = [BC_FLUID[a.BORE_FLUID_TYPE] || '', BC_OPERATION[a.OPERATION_TYPE] || ''].filter(Boolean).join(' · ');
      out.push({ prov, id: a.WELL_AUTHORITY_NUMBER ? `WA ${String(a.WELL_AUTHORITY_NUMBER).replace(/^0+/, '')}` : '', name: String(a.WELL_NAME || '').replace(/\s+/g, ' ').trim(),
        operator: titleCase(a.OPERATOR_ABBREVIATION), status: BC_ACTIVITY[act] || act, detail: what, gone: BC_GONE.includes(act),
        since: day(a.STATUS_EFFECTIVE_DATE), location: String(a.WELL_SURFACE_LOCATION || '').trim(), lat, lon });
    }
  }
  return out;
}

/** Of all the wells found, the pad nearest the tap: every well at that surface spot (a pad can hold many). */
export function nearestPad(wells, lat, lon) {
  if (!wells.length) return null;
  const k = Math.cos(lat * Math.PI / 180), d2 = (w) => (w.lat - lat) ** 2 + ((w.lon - lon) * k) ** 2;
  const best = wells.reduce((a, b) => (d2(b) < d2(a) ? b : a));
  const pad = wells.filter((w) => Math.abs(w.lat - best.lat) < 2e-5 && Math.abs(w.lon - best.lon) < 3e-5);
  // Working wells first, then by id; the same well listed twice (Alberta lists each event) once.
  const seen = new Set();
  return { lat: best.lat, lon: best.lon, prov: best.prov,
    wells: pad.sort((a, b) => a.gone - b.gone || a.id.localeCompare(b.id)).filter((w) => !seen.has(w.id + w.status) && seen.add(w.id + w.status)) };
}

// ------------------------------------------------------------------ fuel and places to stay (OpenStreetMap)
export const POI_COLOR = { fuel: '#1e88e5', stay: '#e0428a' };
export const CELL_LAT = 1, CELL_LON = 2;   // same squares as server/places.mjs
/** The squares ("lat/lon" keys) that cover a map view, Alberta and BC only. */
export function cellsFor(south, west, north, east) {
  const out = [];
  const s = Math.max(48, Math.floor(south / CELL_LAT) * CELL_LAT), n = Math.min(60, Math.floor(north / CELL_LAT) * CELL_LAT);
  const w = Math.max(-140, Math.floor(west / CELL_LON) * CELL_LON), e = Math.min(-110, Math.floor(east / CELL_LON) * CELL_LON);
  for (let la = s; la <= n; la += CELL_LAT) for (let lo = w; lo <= e; lo += CELL_LON) out.push(`${la}/${lo}`);
  return out.length > 40 ? [] : out;   // a view that big is zoomed out past where these draw
}

const STAY_KIND = { hotel: 'Hotel', motel: 'Motel', guest: 'B&B / guest house', hostel: 'Hostel', rv: 'RV park', camp: 'Campground' };
/** A row from the server → what the panel shows. */
export function describePoi(layer, row) {
  const [lat, lon, kind, name, flags = '', phone = '', osm = ''] = row;
  const bits = [];
  if (layer === 'fuel') {
    if (flags.includes('d')) bits.push('Diesel');
    if (flags.includes('t')) bits.push('Trucks welcome');
    if (flags.includes('n')) bits.push('Open 24 h');
  }
  const type = layer === 'fuel' ? 'Fuel' : STAY_KIND[kind] || 'Place to stay';
  const osmUrl = /^[nwr]\d+$/.test(osm) ? `https://www.openstreetmap.org/${{ n: 'node', w: 'way', r: 'relation' }[osm[0]]}/${osm.slice(1)}` : '';
  return { lat, lon, type, name: name || type, bits, phone: /^[+\d][\d\s().-]{6,}$/.test(phone) ? phone : '', osmUrl };
}
