// GoToRig's own copy of the land grid: Alberta's townships and sections (Government of Alberta ATS, Open
// Government Licence – Alberta) and BC's Peace River Block townships and sections and NTS blocks (BC Energy
// Regulator, BCER Open Data Licence). The map drew the grid only from the governments' pictures, so when
// one was down the grid was gone. Now the ingest job keeps a copy in Postgres (server/copyfill.mjs, the
// same way as the lease roads) and the app draws from it; their pictures still load on top when they answer.
//
// Only the outlines that carry the rest are kept: a section's has a point at every LSD corner on its sides,
// an NTS block's at every quarter-unit corner (public/landgrid.js splits them). Alberta's road allowance
// strips are left out: the gap between two sections is the road allowance. About 272,000 shapes, ~50 MB.
//
// The grid hardly ever changes, so each layer is checked weekly (count and newest row number) and taken
// again only when that changes, or yearly. Changes go in the history like the wells' and roads'.
import { ATS_SERVICE, BC_GRID_SERVICE, gridCoarseBounds } from '../public/landgrid.js';
import { encodeLine, decodeLine } from '../public/leaseroads.js';
import { energyBounds } from '../public/energy.js';
import { copyEngine, clean } from './copyfill.mjs';

const num = (v) => { const n = Number(clean(v)); return Number.isInteger(n) && n > 0 ? n : null; };
const dls = (...v) => (v.every((x) => x != null) ? v.join('-') : null);

// BC first: small, so Alberta's longer fill never leaves it waiting.
export const GRID_SOURCES = {
  'bc-twp': {
    url: `${BC_GRID_SERVICE}/7/query`, source: 'bcer-grid-twp', prov: 'bc', what: 'BC Peace River Block townships', unit: 'townships',
    fields: 'TOWNSHIP_ID,RANGE_ID,WEST_MERIDIAN_ID', every: 365, check: 7,
    row: (a) => { const name = dls(num(a.WEST_MERIDIAN_ID), num(a.TOWNSHIP_ID), num(a.RANGE_ID)); return name && { cls: 'prb-twp', name, ref: '' }; },
  },
  'bc-sec': {
    url: `${BC_GRID_SERVICE}/8/query`, source: 'bcer-grid-sec', prov: 'bc', what: 'BC Peace River Block sections', unit: 'sections',
    fields: 'TOWNSHIP_ID,RANGE_ID,WEST_MERIDIAN_ID,SECTION_ID', every: 365, check: 7,
    row: (a) => { const name = dls(num(a.WEST_MERIDIAN_ID), num(a.TOWNSHIP_ID), num(a.RANGE_ID), num(a.SECTION_ID)); return name && { cls: 'prb-sec', name, ref: '' }; },
  },
  'bc-nts': {
    url: `${BC_GRID_SERVICE}/4/query`, source: 'bcer-grid-nts', prov: 'bc', what: 'BC NTS blocks', unit: 'blocks',
    fields: 'GRID_ID', every: 365, check: 7,
    row: (a) => { const id = clean(a.GRID_ID).toUpperCase(); return /^\d{3}[A-P]\d{2}[A-L]$/.test(id) ? { cls: 'blk', name: id, ref: '' } : null; },
  },
  'ab-twp': {
    url: `${ATS_SERVICE}/14/query`, source: 'goa-ats-twp', prov: 'ab', what: 'Alberta townships', unit: 'townships', page: 1000,
    fields: 'M,RGE,TWP', every: 365, check: 7,
    row: (a) => { const name = dls(num(a.M), num(a.TWP), num(a.RGE)); return name && { cls: 'twp', name, ref: '' }; },
  },
  'ab-sec': {
    // The section itself (RA blank), not its road allowance strips (RS south, RW west, RI the corner).
    url: `${ATS_SERVICE}/18/query`, where: "RA = ' '", source: 'goa-ats-sec', prov: 'ab', what: 'Alberta sections', unit: 'sections', page: 1000,
    fields: 'M,RGE,TWP,SEC', every: 365, check: 7,
    row: (a) => { const name = dls(num(a.M), num(a.TWP), num(a.RGE), num(a.SEC)); return name && { cls: 'sec', name, ref: '' }; },
  },
};

const grid = copyEngine({ table: 'grid_cells', seen: 'grid_seen', col: 'part', kind: 'grid', stateKey: 'grid:state', sources: GRID_SOURCES });
/** The ingest step: start a fill when a layer has changed (or is due), and carry on with one that's part done. */
export const refreshGrid = (pool, store, { budgetMs = 15 * 60_000, ...opts } = {}) => grid.refresh(pool, store, { budgetMs, ...opts });
export const storeGrid = grid.storeLines;
export const finishGrid = grid.finishFill;

/** True once every layer has a first copy in. */
export async function gridFilled(store) {
  const st = (await store.get('grid:state')) || {};
  return Object.keys(GRID_SOURCES).every((k) => st[k]?.filled);
}

// ------------------------------------------------------------------ serving it
/** Everything in one small map square (energy.js), for drawing zoomed in: { items: [[cls, name, line], …] }. */
export async function gridCell(pool, cy, cx) {
  const { s, w, n, e } = energyBounds(cy, cx);
  const rows = (await pool.query(`select cls, name, line from grid_cells where removed_at is null and bbox && box(point($1, $2), point($3, $4))`, [w, s, e, n])).rows;
  return { items: rows.map((r) => [r.cls, r.name, r.line]) };
}

/** Townships and NTS blocks in one big square (landgrid.js), outlines simplified, for drawing zoomed out. */
export async function gridCoarse(pool, cy, cx) {
  const { s, w, n, e } = gridCoarseBounds(cy, cx);
  const rows = (await pool.query(`select cls, name, line from grid_cells where removed_at is null and cls in ('twp', 'prb-twp', 'blk')
    and bbox && box(point($1, $2), point($3, $4))`, [w, s, e, n])).rows;
  return { items: rows.map((r) => [r.cls, r.name, encodeLine(simplify(decodeLine(r.line), 0.00025))]) };
}

/** Fewer points, the shape kept to within tol degrees (longitude counted at its true width): straight sides become their corners. */
export function simplify(pts, tol) {
  if (pts.length < 4) return pts;
  const k = Math.cos(pts[0][0] * Math.PI / 180);
  const dist = (p, a, b) => {
    const ax = a[1] * k, ay = a[0], bx = b[1] * k, by = b[0], px = p[1] * k, py = p[0];
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
  };
  const keep = new Uint8Array(pts.length);
  const rdp = (i, j) => {
    let best = -1, bi = -1;
    for (let x = i + 1; x < j; x++) { const d = dist(pts[x], pts[i], pts[j]); if (d > best) { best = d; bi = x; } }
    if (best > tol) { keep[bi] = 1; rdp(i, bi); rdp(bi, j); }
  };
  // A closed outline: split it at the point farthest from the start, so both halves have real ends.
  const closed = pts[0][0] === pts.at(-1)[0] && pts[0][1] === pts.at(-1)[1];
  keep[0] = 1; keep[pts.length - 1] = 1;
  if (closed) {
    let far = 1, fd = -1;
    for (let x = 1; x < pts.length - 1; x++) { const d = Math.hypot((pts[x][1] - pts[0][1]) * k, pts[x][0] - pts[0][0]); if (d > fd) { fd = d; far = x; } }
    keep[far] = 1; rdp(0, far); rdp(far, pts.length - 1);
  } else rdp(0, pts.length - 1);
  const out = pts.filter((_, i) => keep[i]);
  // A start part way along a straight side isn't a corner: close the outline at the next point instead.
  if (closed && out.length > 4 && dist(out[0], out.at(-2), out[1]) <= tol) { out.shift(); out[out.length - 1] = out[0]; }
  return out;
}
