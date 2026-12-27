// GoToRig's own copy of the lease roads: Alberta's access and facility roads (Government of Alberta,
// Open Government Licence – Alberta) and the BC Energy Regulator's oil and gas road permits. The map
// and the directions search used to ask the governments' servers for every view, so when one was
// down the roads were gone. Now the ingest job keeps a copy in Postgres and the app draws from it;
// the governments' own pictures still load on top when they answer.
//
// A line's id is a hash of what it is (type, name, number, shape), so the copy doesn't depend on the
// services' row numbers, which change when a service is republished. A road that changes shows in the
// history as one line removed and one added. Nothing is deleted: a line that stops being listed gets removed_at.
//
// Alberta has about 1.08 million lines (about 280 MB to download), so a full copy is taken in steps:
// each ingest run works for up to 20 minutes and the next one picks up where it stopped. It is taken
// again only when Alberta's count or newest edit date changes (checked daily; it hadn't changed
// since July 2025 when this was written), and at least every 6 months. BC's 10,000 lines are taken weekly.
import { AB_ROADS } from '../public/abroads.js';
import { BC_ROADS } from '../public/layers.js';
import { decodeLine } from '../public/leaseroads.js';
import { energyBounds } from '../public/energy.js';
import { copyEngine, featureLines, idRanges, timing, serviceVersion, clean } from './copyfill.mjs';
export { featureLines, idRanges, timing, serviceVersion };

// BC first: it's small, so Alberta's long fill never leaves it waiting.
export const ROAD_SOURCES = {
  bc: {
    url: `${BC_ROADS}/0/query`, source: 'bcer-roads', what: 'BC oil and gas roads',
    fields: 'ROAD_TYPE,ROAD_NUMBER', every: 7, check: 7,
    row: (a) => ({ cls: clean(a.ROAD_TYPE), name: '', ref: clean(a.ROAD_NUMBER) }),
  },
  ab: {
    url: `${AB_ROADS}/0/query`, source: 'goa-roads', what: 'Alberta access roads', stamp: 'UPDATE_DATE',
    fields: 'FEATURE_TYPE,NAME,HWY_NUMBER', every: 180, check: 1,
    row: (a) => ({ cls: String(a.FEATURE_TYPE ?? ''), name: clean(a.NAME), ref: clean(a.HWY_NUMBER) }),
  },
};

// The fill itself (server/copyfill.mjs): table road_lines, history kind 'road', state in kv 'roads:state'.
const roads = copyEngine({ table: 'road_lines', seen: 'road_seen', col: 'prov', kind: 'road', stateKey: 'roads:state', sources: ROAD_SOURCES });
export const storeLines = roads.storeLines;
export const finishFill = roads.finishFill;
/** The ingest step: start a fill when a source has changed (or is due), and carry on with one that's part done. */
export const refreshLeaseRoads = (pool, store, opts) => roads.refresh(pool, store, opts);

// ------------------------------------------------------------------ serving it
/** The lines of one map square, for drawing: { ab: [[cls, line], …], bc: [[cls, line], …] }. */
export async function roadCell(pool, cy, cx) {
  const { s, w, n, e } = energyBounds(cy, cx);
  const rows = (await pool.query(`select prov, cls, line from road_lines where removed_at is null and bbox && box(point($1, $2), point($3, $4))`, [w, s, e, n])).rows;
  const out = { ab: [], bc: [] };
  for (const r of rows) out[r.prov]?.push([r.cls, r.line]);
  return out;
}

// The route search's two Alberta lists (abroads.js): 'main' (highways, grid roads and named lease
// roads) and 'all'. BC: the all-weather and low-grade roads (winter roads are left out).
const KINDS = {
  'ab/main': `(cls in ('5','6','7','8','9') or (cls in ('4','10','12','14') and name <> ''))`,
  'ab/all': `cls in ('4','5','6','7','8','9','10','12','14')`,
  'bc/all': `(cls = '' or cls in ('LTAW','STLG'))`,
};
export const ROUTE_MAX_AREA = 3;   // square degrees, as server/roads.mjs
export const ROUTE_MAX_LINES = 40000;
/** Roads in a box for a route search: { ready, items: [[cls, name, ref, line], …] }. ready is false until the first full copy is in. */
export async function roadsIn(pool, store, prov, kind, [s, w, n, e]) {
  const where = KINDS[`${prov}/${kind}`];
  if (!where) throw new Error('unknown kind');
  const state = (await store.get('roads:state')) || {};
  if (!state[prov]?.filled) return { ready: false, items: [] };
  const rows = (await pool.query(`select cls, name, ref, line from road_lines where removed_at is null and ${where}
    and bbox && box(point($1, $2), point($3, $4)) limit ${ROUTE_MAX_LINES}`, [w, s, e, n])).rows;
  return { ready: true, items: rows.map((r) => [r.cls, r.name, r.ref, r.line]) };
}
export { decodeLine };
