// Map layers people can tick on and off over the rigs: lease roads, wells, facilities, fuel,
// pullouts and places to stay (plus the township grid). The map drawing is in app.js; this file
// holds the parts that don't need a map, so they can be tested.
//
// Lease roads, wells and facilities: drawn by the governments' own map services as map pictures
// (nothing to download but the pictures): Alberta from the Government of Alberta (access roads;
// the energy map service, GeoView, for wells and facilities), BC from the BC Energy Regulator.
// Tapping a well or facility asks those services what is under your finger.
// Fuel, pullouts and places to stay: OpenStreetMap (+ BC's rest areas), from GoToRig's server,
// one map square at a time (server/places.mjs).

export const LAYERS = ['grid', 'roads', 'bans', 'wells', 'fac', 'fuel', 'stop', 'stay'];
export const DEFAULT_LAYERS = { grid: true, roads: false, bans: false, wells: false, fac: false, fuel: false, stop: false, stay: false };
export const LAYERS_KEY = 'gotorig-layers';
/** From this zoom in, each layer draws (further out it would be a smear, or the service draws nothing). */
export const MIN_ZOOM = { grid: 9, roads: 10, bans: 5, wells: 11, fac: 12, fuel: 9, stop: 9, stay: 9 };
/** Where each province's services have anything: no map pictures are asked for outside. [[s, w], [n, e]] */
export const AB_BOUNDS = [[48.9, -120.1], [60.1, -109.9]], BC_BOUNDS = [[48.2, -139.1], [60.1, -114.0]];
/** The Alberta / BC border, roughly: 120°W north of 53.8°N, then along the Rockies to 114.06°W at 49°N. */
export const borderLon = (lat) => (lat >= 53.8 ? -120 : -120 + (53.8 - lat) * (5.94 / 4.8));
/** Does a map square [s, w, n, e] reach into Alberta / BC? (0.3° to spare for the Rockies' wiggles.) */
export const touchesAB = (s, w, n, e) => e >= borderLon(n) - 0.3;
export const touchesBC = (s, w, n, e) => w <= borderLon(s) + 0.3;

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
// The same BC wells with their life cycle: spud, rig release and last completion dates.
export const BC_WELL_LIFE = 'https://geoweb-ags.bc-er.ca/arcgis/rest/services/PASR/PASR_WELL_SURFACE_STATE_COMP_PT/MapServer';
export const WELL_COLOR = '#7c3aed', WELL_GONE_COLOR = '#808696', NEW_WELL_COLOR = '#16a34a';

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

// Drilled, not completed: work coming for completion crews. Wells drilled (Alberta: "Drilled and
// Cased") or rig-released (BC) in the last 12 months with no completion on record get a big green dot
// over the violet one. The list comes from GoToRig's server by map square (server/newwells.mjs):
// asking Alberta's map pictures to pick these out made them 3-4 times slower.
/** The last n months as 'YYYY-MM', newest first. */
export function lastMonths(now = new Date(), n = 12) {
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
}

/** The query URLs for wells within `r` metres of a tapped point. */
export function wellQueries(lat, lon, r) {
  const dLat = r / 111320, dLon = r / (111320 * Math.cos(lat * Math.PI / 180));
  const env = [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map((x) => x.toFixed(6)).join(',');
  const common = `geometry=${env}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&returnGeometry=true&outSR=4326&resultRecordCount=40&f=json`;
  return {
    ab: `${AB_WELLS}/3/query?${common}&where=${encodeURIComponent(AB_NOT_DOMESTIC)}&outFields=FMT_UWI,WELL_NAME,OPERATOR_NAME,WELLTYPE,WELL_STATUS,FINAL_DRILL_DATE`,
    bc: `${BC_WELLS}/0/query?${common}&where=1%3D1&outFields=WELL_AUTHORITY_NUMBER,WELL_NAME,OPERATOR_ABBREVIATION,WELL_ACTIVITY,BORE_FLUID_TYPE,OPERATION_TYPE,STATUS_EFFECTIVE_DATE,WELL_SURFACE_LOCATION`,
    bcLife: `${BC_WELL_LIFE}/0/query?${common.replace('returnGeometry=true', 'returnGeometry=false')}&where=1%3D1&outFields=WELL_AUTHORIZATION,LAST_SPUD_DATE,LAST_RIG_RELS_DATE,LAST_COMPLTN_DATE,PROPONENT`,
  };
}

// BCER activity codes in words, only where the meaning is certain (WAG: "Well Authorization Granted",
// as the regulator's rig activity list spells it). Others (ABNZ, DSUS, …) show as the code.
const BC_ACTIVITY = { ACT: 'Active', ABAN: 'Abandoned', CANC: 'Cancelled', CASE: 'Cased', COMP: 'Completed', DRIL: 'Drilling', SUSP: 'Suspended', WAG: 'Authorized, not drilled yet' };
const BC_FLUID = { GAS: 'gas', OIL: 'oil', WATR: 'water' };
const BC_OPERATION = { PROD: 'production', SRC: 'water source', INJ: 'injection', DISP: 'disposal' };
const titleCase = (s) => String(s || '').toLowerCase().replace(/(^|[\s/-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
const day = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : '');

/** One service answer → tidy wells: { prov, id, name, operator, status, gone, drilled?, since?, waiting?, lat, lon }. */
export function parseWells(prov, j, now = new Date()) {
  const recent = lastMonths(now);
  const out = [];
  for (const f of j?.features || []) {
    const a = f.attributes || {}, g = f.geometry || {};
    const [lon, lat] = g.points?.[0] || [g.x, g.y];
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (prov === 'ab') {
      const type = a.WELLTYPE || '';
      out.push({ prov, id: a.FMT_UWI || '', name: a.WELL_NAME || '', operator: a.OPERATOR_NAME || '', status: type || a.WELL_STATUS || '',
        detail: a.WELL_STATUS && a.WELL_STATUS !== type ? a.WELL_STATUS : '', gone: /abando/i.test(type), drilled: a.FINAL_DRILL_DATE || '',
        waiting: /^Drilled and Cased/i.test(type) && recent.includes(String(a.FINAL_DRILL_DATE || '').slice(0, 7)), lat, lon });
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

/** BC: add spud, rig release and completion dates (and the operator's full name) from the life-cycle service. */
export function addBcLife(wells, j, now = new Date()) {
  const by = new Map();
  for (const f of j?.features || []) {
    const a = f.attributes || {};
    if (a.WELL_AUTHORIZATION) by.set(`WA ${String(a.WELL_AUTHORIZATION).replace(/^0+/, '')}`, a);
  }
  const since = lastMonths(now).at(-1) + '-01';
  return wells.map((w) => {
    const a = w.prov === 'bc' && by.get(w.id);
    if (!a) return w;
    const spud = day(a.LAST_SPUD_DATE), released = day(a.LAST_RIG_RELS_DATE), completed = day(a.LAST_COMPLTN_DATE);
    return { ...w, operator: String(a.PROPONENT || '').trim() || w.operator, spud, released, completed, waiting: !!released && !completed && released >= since };
  });
}

/** Of all the wells found, the pad nearest the tap: every well at that surface spot (a pad can hold many). */
export function nearestPad(wells, lat, lon) {
  if (!wells.length) return null;
  const k = Math.cos(lat * Math.PI / 180), d2 = (w) => (w.lat - lat) ** 2 + ((w.lon - lon) * k) ** 2;
  const best = wells.reduce((a, b) => (d2(b) < d2(a) ? b : a));
  // A pad's wells sit a few metres apart (BC lists each at its own spot): ~25 m counts as the same pad.
  const pad = wells.filter((w) => Math.abs(w.lat - best.lat) < 2.3e-4 && Math.abs(w.lon - best.lon) < 4e-4);
  // Drilled-not-completed first (the green dot's reason), then working wells, then by id; the same
  // well listed twice (Alberta lists each event) once.
  const seen = new Set();
  return { lat: best.lat, lon: best.lon, prov: best.prov,
    wells: pad.sort((a, b) => !!b.waiting - !!a.waiting || a.gone - b.gone || a.id.localeCompare(b.id)).filter((w) => !seen.has(w.id + w.status) && seen.add(w.id + w.status)) };
}

// ------------------------------------------------------------------ BC lease roads
// The BC Energy Regulator's oil and gas road permits: the lease roads of northeast BC, about half of
// them missing from OpenStreetMap. Drawn like Alberta's access roads beside them: all-weather roads
// grey, low-grade (dry weather) dashed black, winter roads dashed blue.
export const BC_ROADS = 'https://geoweb-ags.bc-er.ca/arcgis/rest/services/PASR/PASR_ROAD_SEGMENT_LN/MapServer';
const line = (color, width, style = 'esriSLSSolid') => ({ type: 'esriSLS', style, color, width });
const WINTER = line([0, 92, 230, 255], 2.2, 'esriSLSDash');   // (widths in the 512 px picture: about half on screen)
export const BC_ROAD_STYLE = JSON.stringify([{ id: 211, source: { type: 'mapLayer', mapLayerId: 0 }, drawingInfo: { renderer: {
  type: 'uniqueValue', field1: 'ROAD_TYPE', defaultSymbol: line([104, 104, 104, 255], 2.6),
  uniqueValueInfos: [
    { value: 'LTAW', symbol: line([104, 104, 104, 255], 3.2) },
    { value: 'STLG', symbol: line([0, 0, 0, 255], 2.2, 'esriSLSDash') },
    { value: 'ETWA', symbol: WINTER }, { value: 'SNIC', symbol: WINTER },
  ] } } }]);

// ------------------------------------------------------------------ facilities
// Batteries, compressor stations, gas plants, meter stations… Alberta: GeoView's Facility layer.
// BC: the regulator's facility permits, removed and restored ones left out. Teal squares; red
// outline where the record says sour (Alberta) or lists H2S (BC).
export const FAC_COLOR = '#0d9488';
export const BC_FAC = 'https://geoweb-ags.bc-er.ca/arcgis/rest/services/PASR/PASR_FACILITY_PT/MapServer';
const square = (outline, width) => ({ type: 'esriSMS', style: 'esriSMSSquare', color: [13, 148, 136, 255], size: 8, outline: { color: outline, width } });
const PLAIN = square([255, 255, 255, 255], 1), SOUR = square([220, 38, 38, 255], 2.5);
const BC_FAC_LIVE = "STATUS NOT LIKE 'Removed' AND STATUS NOT LIKE 'COR'";
const facStyle = (mapLayerId, all, sour) => JSON.stringify([
  { id: 222, source: { type: 'mapLayer', mapLayerId }, definitionExpression: sour, drawingInfo: { renderer: { type: 'simple', symbol: SOUR } } },
  { id: 221, source: { type: 'mapLayer', mapLayerId }, ...(all ? { definitionExpression: all } : {}), drawingInfo: { renderer: { type: 'simple', symbol: PLAIN } } },
]);
export const AB_FAC_STYLE = facStyle(11, '', "SWT_SR_CD LIKE 'Y'");
export const BC_FAC_STYLE = facStyle(0, BC_FAC_LIVE, `${BC_FAC_LIVE} AND MAXIMUM_H2S_PERCENT > 0`);

/** The query URLs for facilities within `r` metres of a tapped point. */
export function facilityQueries(lat, lon, r) {
  const dLat = r / 111320, dLon = r / (111320 * Math.cos(lat * Math.PI / 180));
  const env = [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map((x) => x.toFixed(6)).join(',');
  const common = `geometry=${env}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&returnGeometry=true&outSR=4326&resultRecordCount=20&f=json`;
  return {
    ab: `${AB_WELLS}/11/query?${common}&where=1%3D1&outFields=FAC_CODE,FAC_NAME,FAC_TYPE_CODE,FAC_TYDESC,OPER_NAME,CD_ISU_DT,SWT_SR_CD`,
    bc: `${BC_FAC}/0/query?${common}&where=${encodeURIComponent(BC_FAC_LIVE)}&outFields=FACILITY_ID,FACILITY_NAME,FACILITY_TYPE_DESC,STATUS,MAXIMUM_H2S_PERCENT,PROPONENT,ACTIVITY_APPROVAL_DATE`,
  };
}
// Alberta's facility type codes in words (the rest: the service's own words, tidied).
const AB_FAC_TYPE = { '02': 'Oil battery (group)', '04': 'Oil battery (single well)', '05': 'Oil battery (proration)', '07': 'Gas test battery',
  '08': 'Gas battery (group)', '11': 'Gas battery (single well)', CS: 'Compressor station', GP: 'Gas plant', GS: 'Gathering system',
  IF: 'Injection facility', MS: 'Meter station', TM: 'Terminal', CT: 'Central treating plant', WP: 'Waste plant', 16: 'Water source' };
/** One service answer → tidy facilities: { prov, id, name, type, operator, status?, sour, h2s?, since, lat, lon }. */
export function parseFacilities(prov, j) {
  const out = [];
  for (const f of j?.features || []) {
    const a = f.attributes || {}, g = f.geometry || {};
    const [lon, lat] = g.points?.[0] || [g.x, g.y];
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (prov === 'ab') {
      out.push({ prov, id: String(a.FAC_CODE || '').trim(), name: String(a.FAC_NAME || '').trim(), type: AB_FAC_TYPE[a.FAC_TYPE_CODE] || titleCase(a.FAC_TYDESC),
        operator: String(a.OPER_NAME || '').trim(), sour: a.SWT_SR_CD === 'Y', h2s: null, since: String(a.CD_ISU_DT || '').slice(0, 10), lat, lon });
    } else {
      const h2s = Number(a.MAXIMUM_H2S_PERCENT);
      out.push({ prov, id: String(a.FACILITY_ID || '').trim(), name: String(a.FACILITY_NAME || '').replace(/\s+/g, ' ').trim(), type: String(a.FACILITY_TYPE_DESC || 'Facility'),
        // Some records hold a figure that can't be a percentage (7500): then just "H2S on record".
        operator: String(a.PROPONENT || '').trim(), status: String(a.STATUS || ''), sour: h2s > 0, h2s: h2s > 0 && h2s <= 100 ? h2s : null, since: day(a.ACTIVITY_APPROVAL_DATE), lat, lon });
    }
  }
  return out;
}
/** The facilities nearest a point: all those at the nearest spot (one site can hold several). */
export function nearestFacilities(list, lat, lon) {
  if (!list.length) return [];
  const k = Math.cos(lat * Math.PI / 180), d2 = (x) => (x.lat - lat) ** 2 + ((x.lon - lon) * k) ** 2;
  const best = list.reduce((a, b) => (d2(b) < d2(a) ? b : a));
  const seen = new Set();
  return list.filter((x) => Math.abs(x.lat - best.lat) < 3e-4 && Math.abs(x.lon - best.lon) < 5e-4)
    .sort((a, b) => b.sour - a.sour || a.id.localeCompare(b.id)).filter((x) => !seen.has(x.id) && seen.add(x.id));
}
/** Squared distance in degrees (lat-scaled), to pick a well pad or a facility, whichever is nearer the tap. */
export const nearness = (x, lat, lon) => (x.lat - lat) ** 2 + ((x.lon - lon) * Math.cos(lat * Math.PI / 180)) ** 2;

// ------------------------------------------------------------------ fuel, pullouts and places to stay (OpenStreetMap)
export const POI_COLOR = { fuel: '#1e88e5', stop: '#b45309', stay: '#e0428a' };
export const BRAND_COLOR = '#0b2f6b';   // UFA, Co-op and cardlocks: a darker, bigger fuel dot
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
const FUEL_KIND = { fuel: 'Fuel', ufa: 'Fuel · UFA', coop: 'Fuel · Co-op' };
const STOP_KIND = { rest: 'Rest area', services: 'Highway services', layby: 'Pullout', brake: 'Brake check', chain: 'Chain-up area', truck: 'Truck parking' };
/** UFA, Co-op and cardlocks get the darker fuel dot. */
export const isBrandFuel = (row) => row[2] === 'ufa' || row[2] === 'coop' || String(row[4] || '').includes('c');
/** A row from the server → what the panel shows. */
export function describePoi(layer, row) {
  const [lat, lon, kind, name, flags = '', phone = '', osm = ''] = row;
  const bits = [];
  if (layer === 'fuel') {
    if (flags.includes('c')) bits.push('Cardlock');
    if (flags.includes('d')) bits.push('Diesel');
    if (flags.includes('x')) bits.push('DEF');
    if (flags.includes('t')) bits.push('Trucks welcome');
    if (flags.includes('n')) bits.push('Open 24 h');
  } else if (layer === 'stop') {
    if (flags.includes('t')) bits.push('Fits big trucks');
    if (flags.includes('w')) bits.push('Toilets');
    if (flags.includes('y')) bits.push('Open all year');
    if (flags.includes('s')) bits.push('Seasonal');
  }
  const type = layer === 'fuel' ? FUEL_KIND[kind] || 'Fuel' : layer === 'stop' ? STOP_KIND[kind] || 'Pullout' : STAY_KIND[kind] || 'Place to stay';
  const osmUrl = /^[nwr]\d+$/.test(osm) ? `https://www.openstreetmap.org/${{ n: 'node', w: 'way', r: 'relation' }[osm[0]]}/${osm.slice(1)}` : '';
  const bcRest = /^bc\d+$/.test(osm);   // from BC's Ministry of Transportation rest area list
  return { lat, lon, type, name: name || STOP_KIND[kind] || type, bits, phone: /^[+\d][\d\s().-]{6,}$/.test(phone) ? phone : '', osmUrl, bcRest };
}
