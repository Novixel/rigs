// Road bans from the provinces' own public lists, refreshed by the ingest job (4x a day) into the kv
// table as 'bans', and served by the web server at GET /api/bans.
//   Alberta: the Road Ban List PDF (alberta.ca/road-bans), read with server/pdftext.mjs. Each
//     highway row is placed on the map by cutting that highway (Alberta's access and facility roads
//     service, HWY_NUMBER) at the junctions or roads its description names. Rows it can't place
//     (km posts, town limits) are still listed, without a line.
//   BC: the 28 service areas' seasonal load restriction notices (th.gov.bc.ca). Listed by area;
//     contacts in them are dropped (public/bans.js).
// Every ban keeps its source and the date on the list; the app shows both.
import { readFileSync } from 'node:fs';
import { pdfLines } from './pdftext.mjs';
import { loadTownships, townshipsLoaded, gridRoadLines } from '../public/geo.js';
import { AB_ROADS } from '../public/abroads.js';
import { AB_SOURCE, AB_PDF, BC_SOURCE, BC_AREA, BC_AREAS, parseAbList, parseBcNotice, splitDesc, parseEnd, dirVector,
  AB_SUMMARY_API, AB_SUMMARY_DATASET, parseAbSummary, banKey, banDates } from '../public/bans.js';

const UA = { 'User-Agent': 'GoToRig road bans (gotorig.ca)' };
const R = 6371008.8, rad = Math.PI / 180;
export const metres = (a, b) => {
  const dLat = (b[0] - a[0]) * rad, dLon = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

async function get(url, fetchImpl, as = 'text') {
  const r = await fetchImpl(url, { headers: UA, signal: AbortSignal.timeout(45_000) });
  if (!r.ok) throw new Error(`${new URL(url).host} said ${r.status}`);
  return as === 'buf' ? Buffer.from(await r.arrayBuffer()) : as === 'json' ? r.json() : r.text();
}

// ---------------------------------------------------------------- placing Alberta rows on the map
/** Road lines matching a where clause (in a box [s, w, n, e], if given), as [[lat, lon], …] polylines. */
async function roadLines(where, box, fetchImpl) {
  const out = [];
  for (let page = 0; page < 6; page++) {
    const p = new URLSearchParams({ where, outFields: 'HWY_NUMBER', outSR: '4326', geometryPrecision: '5', returnGeometry: 'true',
      orderByFields: 'OBJECTID', resultOffset: String(page * 2000), resultRecordCount: '2000', f: 'geojson' });
    if (box) {
      p.set('geometry', [box[1], box[0], box[3], box[2]].map((v) => v.toFixed(4)).join(','));
      p.set('geometryType', 'esriGeometryEnvelope'); p.set('inSR', '4326'); p.set('spatialRel', 'esriSpatialRelIntersects');
    }
    const j = await get(`${AB_ROADS}/0/query?${p}`, fetchImpl, 'json');
    if (!Array.isArray(j.features)) throw new Error('Alberta road map is busy');
    for (const f of j.features) {
      const g = f.geometry;
      const parts = g?.type === 'LineString' ? [g.coordinates] : g?.type === 'MultiLineString' ? g.coordinates : [];
      for (const part of parts) if (part.length >= 2) out.push(part.map(([lon, lat]) => [lat, lon]));
    }
    if (j.features.length < 2000 && !j.exceededTransferLimit && !j.properties?.exceededTransferLimit) break;
  }
  return out;
}

const key = (p) => `${p[0].toFixed(4)},${p[1].toFixed(4)}`;
/** A road network from polylines: nodes keyed to ~10 m, so pieces that meet join up. */
export function graphOf(lines, others = []) {
  const nodes = new Map();
  const node = (p) => { const k = key(p); let n = nodes.get(k); if (!n) nodes.set(k, n = { k, p, edges: new Map() }); return n; };
  const add = (l, cost) => {
    for (let i = 1; i < l.length; i++) {
      const a = node(l[i - 1]), b = node(l[i]);
      if (a === b) continue;
      const d = metres(a.p, b.p) * cost;
      if (!(a.edges.get(b.k) <= d)) { a.edges.set(b.k, d); b.edges.set(a.k, d); }
    }
  };
  for (const l of lines) add(l, 1);
  joinGaps(nodes);
  // other highways (where this one shares the pavement with another number), at a cost so the path keeps to its own
  for (const l of others) add(l, 3);
  return nodes;
}
const link = (a, b) => { const d = metres(a.p, b.p); a.edges.set(b.k, d); b.edges.set(a.k, d); };
/**
 * Pieces of one highway that don't quite touch: a dead end within 30 m of another piece joins it;
 * then separate pieces join at their closest dead ends, up to 1.5 km apart (a stretch through a
 * town that isn't numbered on the map).
 */
function joinGaps(nodes) {
  const all = [...nodes.values()], leaves = all.filter((n) => n.edges.size === 1);
  const cell = (p) => `${Math.floor(p[0] / 0.001)}:${Math.floor(p[1] / 0.0015)}`, grid = new Map();
  for (const n of all) { const c = cell(n.p); if (!grid.has(c)) grid.set(c, []); grid.get(c).push(n); }
  for (const n of leaves) {
    const [y, x] = cell(n.p).split(':').map(Number);
    let best = null, bestD = 30;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      for (const m of grid.get(`${y + dy}:${x + dx}`) || []) {
        if (m === n || n.edges.has(m.k)) continue;
        const d = metres(n.p, m.p);
        if (d < bestD) { bestD = d; best = m; }
      }
    }
    if (best) link(n, best);
  }
  for (let round = 0; round < 50; round++) {
    const comp = new Map();
    let c = 0;
    for (const n of all) {
      if (comp.has(n.k)) continue;
      const st = [n.k];
      while (st.length) { const k = st.pop(); if (comp.has(k)) continue; comp.set(k, c); for (const [k2] of nodes.get(k).edges) st.push(k2); }
      c++;
    }
    if (c <= 1) return;
    const ends = all.filter((n) => n.edges.size <= 1);
    let best = null, bestD = 1500;
    for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) {
      if (comp.get(ends[i].k) === comp.get(ends[j].k)) continue;
      const d = metres(ends[i].p, ends[j].p);
      if (d < bestD) { bestD = d; best = [ends[i], ends[j]]; }
    }
    if (!best) return;
    link(...best);
  }
}
/** Shortest distances (and the way back) from one node. */
export function walk(nodes, from) {
  const dist = new Map([[from, 0]]), prev = new Map(), heap = [[0, from]], done = new Set();
  const push = (x) => { heap.push(x); let i = heap.length - 1; while (i > 0) { const j = (i - 1) >> 1; if (heap[j][0] <= heap[i][0]) break; [heap[i], heap[j]] = [heap[j], heap[i]]; i = j; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[i], heap[m]] = [heap[m], heap[i]]; i = m; } } return top; };
  while (heap.length) {
    const [d, k] = pop();
    if (done.has(k)) continue;
    done.add(k);
    for (const [k2, w] of nodes.get(k).edges) {
      const nd = d + w;
      if (nd < (dist.get(k2) ?? Infinity)) { dist.set(k2, nd); prev.set(k2, k); push([nd, k2]); }
    }
  }
  return { dist, prev };
}
const boxOf = (nodes, pad = 0.02) => {
  let s = 90, w = 180, n = -90, e = -180;
  for (const { p } of nodes.values()) { s = Math.min(s, p[0]); n = Math.max(n, p[0]); w = Math.min(w, p[1]); e = Math.max(e, p[1]); }
  return [s - pad, w - pad, n + pad, e + pad];
};
/**
 * Where the highway meets other lines: the point where they cross (the highway's piece is split
 * there, so the cut is exact), else the highway point closest to them (a road ending at it), within
 * maxM. → node key or null.
 */
export function meeting(nodes, lines, maxM = 150) {
  const CELL = 0.01, grid = new Map();
  const cells = (a, b) => {
    const out = [];
    for (let y = Math.floor(Math.min(a[0], b[0]) / CELL); y <= Math.floor(Math.max(a[0], b[0]) / CELL); y++) {
      for (let x = Math.floor(Math.min(a[1], b[1]) / CELL); x <= Math.floor(Math.max(a[1], b[1]) / CELL); x++) out.push(y + ':' + x);
    }
    return out;
  };
  for (const l of lines) for (let i = 1; i < l.length; i++) for (const c of cells(l[i - 1], l[i])) { if (!grid.has(c)) grid.set(c, []); grid.get(c).push([l[i - 1], l[i]]); }
  if (!grid.size) return null;
  // 1. a true crossing
  for (const n of [...nodes.values()]) {
    for (const [k2] of n.edges) {
      if (n.k > k2) continue;
      const a = n.p, b = nodes.get(k2).p;
      for (const c of cells(a, b)) {
        for (const [p, q] of grid.get(c) || []) {
          const x = cross(a, b, p, q);
          if (x) return splitAt(nodes, n.k, k2, x);
        }
      }
    }
  }
  // 2. the closest approach (a T junction that stops just short, or a shared end point)
  let best = null, bestD = maxM;
  for (const n of nodes.values()) {
    for (const c of cells(n.p, n.p)) {
      for (const [p, q] of grid.get(c) || []) {
        const d = toSegment(n.p, p, q);
        if (d < bestD) { bestD = d; best = n.k; }
      }
    }
  }
  return best;
}
/** Where segments ab and pq cross ([lat, lon]), or null. */
function cross(a, b, p, q) {
  const d = (b[1] - a[1]) * (q[0] - p[0]) - (b[0] - a[0]) * (q[1] - p[1]);
  if (Math.abs(d) < 1e-14) return null;
  const t = ((p[1] - a[1]) * (q[0] - p[0]) - (p[0] - a[0]) * (q[1] - p[1])) / d;
  const u = ((p[1] - a[1]) * (b[0] - a[0]) - (p[0] - a[0]) * (b[1] - a[1])) / d;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])] : null;
}
/** Metres from point o to segment pq (flat, fine at these distances). */
function toSegment(o, p, q) {
  const k = Math.cos(o[0] * rad);
  const px = (p[1] - o[1]) * k, py = p[0] - o[0], qx = (q[1] - o[1]) * k, qy = q[0] - o[0];
  const dx = qx - px, dy = qy - py, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, -(px * dx + py * dy) / len)) : 0;
  return Math.hypot(px + t * dx, py + t * dy) * rad * R;
}
/** Put a node at x on the edge k1–k2 (or use an end if x is on it). */
function splitAt(nodes, k1, k2, x) {
  const kx = key(x);
  if (kx === k1 || kx === k2) return kx;
  const a = nodes.get(k1), b = nodes.get(k2);
  let n = nodes.get(kx);
  if (!n) nodes.set(kx, n = { k: kx, p: x, edges: new Map() });
  a.edges.delete(k2); b.edges.delete(k1);
  const da = metres(a.p, x), db = metres(x, b.p);
  a.edges.set(kx, da); n.edges.set(k1, da); b.edges.set(kx, db); n.edges.set(k2, db);
  return kx;
}

/** Find one end of a ban on the highway's network → node key, or null. */
async function findEnd(end, nodes, ctx) {
  if (!end) return null;
  const box = ctx.box;
  if (end.jct) {
    const other = await ctx.lines(`HWY_NUMBER = '${end.jct}'`, box);
    return meeting(nodes, other);
  }
  if (end.road) {
    // the survey grid's line for it (most range and township roads aren't on the resource road map), plus any mapped road of that name
    const [, kind, num] = /^(Range|Township) Road (\w+)$/.exec(end.road) || [];
    const grid = kind ? gridRoadLines(kind, num).filter((l) => l.some((p) => p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3])) : [];
    return meeting(nodes, grid.concat(await ctx.lines(`NAME = '${end.road.replace(/'/g, "''")}'`, box)));
  }
  if (end.name) return meeting(nodes, await ctx.lines(`UPPER(NAME) LIKE '${end.name.toUpperCase().replace(/'/g, "''")}%'`, box));
  if (end.km != null) {
    const from = await findEnd(end.of, nodes, ctx);
    if (!from) return null;
    const want = end.km * 1000, [vy, vx] = dirVector(end.dir), p0 = nodes.get(from).p;
    const { dist } = walk(nodes, from);
    let best = null, bestScore = -Infinity;
    for (const [k, d] of dist) {
      if (Math.abs(d - want) > Math.max(150, want * 0.08)) continue;
      const p = nodes.get(k).p, score = (p[0] - p0[0]) * vy + (p[1] - p0[1]) * Math.cos(p0[0] * rad) * vx;
      if (score > bestScore) { bestScore = score; best = k; }
    }
    return bestScore > 0 ? best : null;
  }
  return null;
}

/** Fewer points: one every ~120 m (and every bend's ends), rounded to ~1 m. */
export function thin(path, stepM = 120) {
  if (path.length <= 2) return path.map((p) => [+p[0].toFixed(5), +p[1].toFixed(5)]);
  const out = [path[0]];
  for (let i = 1; i < path.length - 1; i++) if (metres(out.at(-1), path[i]) >= stepM) out.push(path[i]);
  out.push(path.at(-1));
  return out.map((p) => [+p[0].toFixed(5), +p[1].toFixed(5)]);
}

/** Lines for the Alberta rows that can be placed: rows get `line` ([[lat, lon], …]) and `km`. */
export async function placeAbRows(rows, { fetchImpl = fetch, log = () => {} } = {}) {
  if (!townshipsLoaded()) loadTownships(JSON.parse(readFileSync(new URL('../public/data/dls-townships.json', import.meta.url), 'utf8')));
  const cache = new Map();
  const lines = (where, box) => {
    const k = where + '|' + (box || []).map((v) => v.toFixed(2)).join(',');
    if (!cache.has(k)) cache.set(k, roadLines(where, box, fetchImpl).catch(() => []));
    return cache.get(k);
  };
  let placed = 0;
  for (const row of rows) {
    if (row.section !== 'highway' || !/^\d{1,3}[A-Z]?$/.test(row.road)) continue;
    try {
      const hw = await lines(`HWY_NUMBER = '${row.road}'`);
      if (!hw.length) { row.why = 'highway not on the road map'; continue; }
      const nodes = graphOf(hw);
      const ctx = { box: boxOf(nodes), lines };
      const ends = splitDesc(row.desc).map(parseEnd);
      if (ends.length !== 2) { row.why = 'description not two ends'; continue; }
      const a = await findEnd(ends[0], nodes, ctx), b = await findEnd(ends[1], nodes, ctx);
      if (!a || !b || a === b) { row.why = `ends not found: ${a ? 'ok' : JSON.stringify(ends[0])} / ${b ? 'ok' : JSON.stringify(ends[1])}`; continue; }
      let { dist, prev } = walk(nodes, a);
      let len = dist.get(b), net = nodes, ea = a, eb = b;
      if (len == null) {
        // the highway's pieces don't join between the ends: let it run along other numbered highways there
        const pa = nodes.get(a).p, pb = nodes.get(b).p;
        const box = [Math.min(pa[0], pb[0]) - 0.05, Math.min(pa[1], pb[1]) - 0.05, Math.max(pa[0], pb[0]) + 0.05, Math.max(pa[1], pb[1]) + 0.05];
        const others = await lines(`HWY_NUMBER <> '' AND HWY_NUMBER <> '${row.road}'`, box);
        net = graphOf(hw, others);
        const c2 = { box: ctx.box, lines };
        ea = await findEnd(ends[0], net, c2); eb = await findEnd(ends[1], net, c2);
        if (ea && eb && ea !== eb) ({ dist, prev } = walk(net, ea)), len = dist.get(eb);
      }
      if (!ea || !eb || len == null) { row.why = 'highway pieces don’t join between the ends'; continue; }
      const path = [];
      for (let k = eb; k; k = prev.get(k)) { path.push(net.get(k).p); if (k === ea) break; }
      path.reverse();
      let real = 0;
      for (let i = 1; i < path.length; i++) real += metres(path[i - 1], path[i]);
      const straight = metres(path[0], path.at(-1));
      if (real > 250_000 || real > Math.max(straight * 3, straight + 5000)) { row.why = `path ${Math.round(real / 1000)} km for ${Math.round(straight / 1000)} km apart`; continue; }
      row.line = thin(path);
      row.km = Math.round(real / 100) / 10;
      delete row.why;
      placed++;
    } catch (e) { log(`road bans: ${row.road} ${row.desc}: ${e.message}`); }
  }
  return placed;
}

// ---------------------------------------------------------------- the lists
export async function fetchAbBans({ fetchImpl = fetch } = {}) {
  const ab = parseAbList(pdfLines(await get(AB_PDF, fetchImpl, 'buf')));
  if (!ab.list || !ab.created) throw new Error('Alberta road ban list: couldn’t read it (the PDF may have changed)');
  return ab;
}
/**
 * Alberta's newest yearly road ban summary (open.alberta.ca, Open Government Licence – Alberta):
 * { year, url, segs }. Downloaded again only when a newer year is posted.
 */
export async function fetchAbSummary({ fetchImpl = fetch, have = null } = {}) {
  const j = await get(AB_SUMMARY_API, fetchImpl, 'json');
  const res = (j?.result?.resources || [])
    .map((r) => ({ url: r.url, year: +(/(20\d\d)/.exec(`${r.name} ${r.url}`)?.[1] || 0), pdf: /pdf/i.test(`${r.format} ${r.url}`) }))
    .filter((r) => r.pdf && r.year && /^https:\/\/open\.alberta\.ca\//.test(r.url)).sort((a, b) => b.year - a.year)[0];
  if (!res) throw new Error('Alberta road ban summary: no yearly list on open.alberta.ca');
  if (have?.url === res.url && have.segs?.length) return have;
  const segs = parseAbSummary(pdfLines(await get(res.url, fetchImpl, 'buf')));
  if (!segs.length) throw new Error(`Alberta road ban summary ${res.year}: couldn’t read it (the PDF may have changed)`);
  return { year: res.year, url: res.url, segs };
}
export async function fetchBcBans({ fetchImpl = fetch } = {}) {
  const areas = [];
  for (let n = 1; n <= BC_AREAS.length; n++) {
    try { areas.push({ ...parseBcNotice(await get(BC_AREA(n), fetchImpl), n), source: BC_AREA(n) }); } catch (e) { areas.push({ area: BC_AREAS[n - 1], n, error: e.message, source: BC_AREA(n), lines: [] }); }
  }
  if (areas.every((a) => a.error)) throw new Error('BC load restrictions: no service area answered');
  return areas;
}

/** Refresh both into the store as 'bans'. A province that fails keeps its last good list. */
export async function refreshRoadBans(store, { fetchImpl = fetch, log = () => {}, now = Date.now() } = {}) {
  const have = (await store.get('bans')) || {};
  const out = { ab: have.ab || null, bc: have.bc || null };
  const at = new Date(now).toISOString();
  try {
    const ab = await fetchAbBans({ fetchImpl });
    const same = have.ab && have.ab.list === ab.list && have.ab.created === ab.created;
    if (same) {
      // same list: keep the lines already found
      const old = new Map(have.ab.rows.map((r) => [r.road + '|' + r.desc, r]));
      for (const r of ab.rows) { const o = old.get(r.road + '|' + r.desc); if (o?.line) { r.line = o.line; r.km = o.km; } }
    } else {
      const placed = await placeAbRows(ab.rows, { fetchImpl, log });
      log(`road bans: Alberta list ${ab.list} (${ab.created}): ${ab.rows.length} roads, ${placed} placed on the map`);
    }
    // When each ban started. The live list only has its own date, so: Alberta's yearly summary, and
    // what GoToRig sees change from one list to the next (kept as 'bans-history', not sent to phones).
    const hist = (await store.get('bans-history')) || {};
    try { hist.summary = await fetchAbSummary({ fetchImpl, have: hist.summary }); } catch (e) { log('road bans: ' + e.message); }
    const key = (r) => `${banKey(r.road, r.desc)}|${r.pct}`;
    const before = have.ab && have.ab.list !== ab.list ? new Set(have.ab.rows.map(key)) : null;
    const seen = {};
    for (const r of ab.rows) {
      const k = key(r);
      if (hist.seen?.[k]) seen[k] = hist.seen[k];
      else if (before && !before.has(k)) seen[k] = ab.effective || ab.created;   // new on this list
    }
    for (const c of ab.lifted) if (c.action === 'imposed' && c.on && c.pct) seen[`${banKey(c.road, c.desc)}|${c.pct}`] ??= c.on;
    hist.seen = seen;
    await store.set('bans-history', hist);
    for (const r of ab.rows) {
      const d = banDates(r, hist.summary?.segs, seen, { year: hist.summary?.year });
      for (const f of ['since', 'sinceFrom', 'after', 'lastLifted']) if (d[f]) r[f] = d[f]; else delete r[f];
    }
    if (hist.summary) ab.summary = { year: hist.summary.year, url: hist.summary.url, source: AB_SUMMARY_DATASET };
    const why = ab.rows.filter((r) => r.why).length;
    if (why) log(`road bans: ${why} Alberta rows listed without a map line`);
    for (const r of ab.rows) delete r.why;
    out.ab = { ...ab, source: AB_SOURCE, pdf: AB_PDF, fetchedAt: at };
  } catch (e) { log('road bans: Alberta not refreshed: ' + e.message); if (out.ab) out.ab.stale = true; }
  try {
    const areas = await fetchBcBans({ fetchImpl });
    out.bc = { areas, source: BC_SOURCE, fetchedAt: at };
    log(`road bans: BC ${areas.filter((a) => a.status === 'restricted').length} of ${areas.length} service areas with seasonal restrictions`);
  } catch (e) { log('road bans: BC not refreshed: ' + e.message); if (out.bc) out.bc.stale = true; }
  if (out.ab || out.bc) await store.set('bans', out);
  return out;
}
