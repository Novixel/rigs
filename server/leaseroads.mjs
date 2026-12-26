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
import { createHash } from 'node:crypto';
import { AB_ROADS } from '../public/abroads.js';
import { BC_ROADS } from '../public/layers.js';
import { encodeLine, decodeLine } from '../public/leaseroads.js';
import { energyBounds } from '../public/energy.js';

const UA = { 'user-agent': 'GoToRig (gotorig.ca) map data copy' };
const clean = (s) => String(s ?? '').trim().replace(/\s+/g, ' ');

// BC first: it's small, so Alberta's long fill never leaves it waiting.
export const ROAD_SOURCES = {
  bc: {
    url: `${BC_ROADS}/0/query`, source: 'bcer-roads', what: 'BC oil and gas roads',
    fields: 'ROAD_TYPE,ROAD_NUMBER', every: 7, check: 7,
    row: (a) => ({ cls: clean(a.ROAD_TYPE), name: '', ref: clean(a.ROAD_NUMBER) }),
  },
  ab: {
    url: `${AB_ROADS}/0/query`, source: 'goa-roads', what: 'Alberta access roads',
    fields: 'FEATURE_TYPE,NAME,HWY_NUMBER', every: 180, check: 1,
    row: (a) => ({ cls: String(a.FEATURE_TYPE ?? ''), name: clean(a.NAME), ref: clean(a.HWY_NUMBER) }),
  },
};

/** Lines of one ArcGIS feature (esri JSON, already in lat/lon) -> rows for the copy. */
export function featureLines(f, row) {
  const out = [];
  const t = row(f?.attributes || {});
  for (const path of f?.geometry?.paths || []) {
    const pts = [];
    for (const p of path) {
      if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
      const q = [Math.round(p[1] * 1e5) / 1e5, Math.round(p[0] * 1e5) / 1e5];
      if (!pts.length || q[0] !== pts.at(-1)[0] || q[1] !== pts.at(-1)[1]) pts.push(q);
    }
    if (pts.length < 2) continue;
    const line = encodeLine(pts);
    let s = 90, n = -90, w = 180, e = -180;
    for (const [la, lo] of pts) { if (la < s) s = la; if (la > n) n = la; if (lo < w) w = lo; if (lo > e) e = lo; }
    const id = createHash('sha1').update(JSON.stringify([t.cls, t.name, t.ref, line])).digest('base64url').slice(0, 20);
    out.push({ id, ...t, line, s, w, n, e });
  }
  return out;
}

/** Every row number in a service, split into runs of up to 2000 ([first, last]) that can be fetched in any order. */
export function idRanges(ids, size = 2000) {
  const sorted = [...ids].sort((a, b) => a - b), out = [];
  for (let i = 0; i < sorted.length; i += size) out.push([sorted[i], sorted[Math.min(sorted.length, i + size) - 1]]);
  return out;
}

export const timing = { retryMs: 3000 };   // (the tests shorten it)
async function getJson(url, fetchImpl, ms = 120_000) {
  let last;
  for (let tryNo = 0; tryNo < 3; tryNo++) {
    try {
      const r = await fetchImpl(url, { headers: UA, signal: AbortSignal.timeout(ms) });
      if (!r.ok) throw new Error(`said ${r.status}`);
      const j = await r.json();
      if (j?.error) throw new Error(j.error.message || 'answered with an error');
      return j;
    } catch (e) { last = e; if (tryNo < 2) await new Promise((ok) => setTimeout(ok, timing.retryMs * (tryNo + 1))); }
  }
  throw last;
}
const q = (base, params) => `${base}?${new URLSearchParams({ f: 'json', ...params })}`;

/** What a service holds right now, cheaply: count, newest row number and (Alberta) newest edit. */
export async function serviceVersion(src, fetchImpl = fetch) {
  const stats = [{ statisticType: 'count', onStatisticField: 'OBJECTID', outStatisticFieldName: 'n' }, { statisticType: 'max', onStatisticField: 'OBJECTID', outStatisticFieldName: 'x' }];
  if (src === ROAD_SOURCES.ab) stats.push({ statisticType: 'max', onStatisticField: 'UPDATE_DATE', outStatisticFieldName: 'm' });
  const j = await getJson(q(src.url, { where: '1=1', outStatistics: JSON.stringify(stats) }), fetchImpl);
  const a = j.features?.[0]?.attributes || {};
  const get = (k) => a[k] ?? a[k.toUpperCase()];
  if (!get('n')) throw new Error('no count');
  return [get('n'), get('x'), get('m') ?? ''].join(':');
}
async function serviceIds(src, fetchImpl) {
  const j = await getJson(q(src.url, { where: '1=1', returnIdsOnly: 'true' }), fetchImpl, 5 * 60_000);
  if (!Array.isArray(j.objectIds) || !j.objectIds.length) throw new Error('no row numbers');
  return j.objectIds;
}
async function fetchRange(src, [a, b], fetchImpl) {
  const j = await getJson(q(src.url, {
    where: `OBJECTID >= ${a} AND OBJECTID <= ${b}`, outFields: src.fields, outSR: '4326', geometryPrecision: '5',
    returnGeometry: 'true', orderByFields: 'OBJECTID', resultRecordCount: '2000',
  }), fetchImpl);
  if (!Array.isArray(j.features)) throw new Error('no features');
  return j.features.flatMap((f) => featureLines(f, src.row));
}

const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

/**
 * Store one batch of lines from a fill and note them as seen in it (road_seen); records additions and returns.
 * A line already in the copy isn't written again, so taking a new copy of an unchanged service writes almost nothing.
 */
export async function storeLines(pool, prov, source, lines, { history = true, version = '' } = {}) {
  const uniq = [...new Map(lines.map((l) => [l.id, l])).values()];
  if (!uniq.length) return { added: 0, back: 0, kept: 0 };
  const c = await pool.connect();
  try {
    await c.query('begin');
    const had = new Map((await c.query('select id, removed_at is not null as removed from road_lines where prov = $1 and id = any($2)', [prov, uniq.map((l) => l.id)])).rows.map((r) => [r.id, r.removed]));
    const added = uniq.filter((l) => !had.has(l.id)), back = uniq.filter((l) => had.get(l.id) === true);
    await c.query('insert into road_seen (prov, id) select $1, x from unnest($2::text[]) as x on conflict do nothing', [prov, uniq.map((l) => l.id)]);
    for (const part of chunks(added, 2000)) {
      await c.query(`insert into road_lines (prov, id, cls, name, ref, line, bbox)
        select $1, x.id, x.cls, x.name, x.ref, x.line, box(point(x.w, x.s), point(x.e, x.n))
        from unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::float8[], $8::float8[], $9::float8[], $10::float8[]) as x(id, cls, name, ref, line, s, w, n, e)
        on conflict (prov, id) do nothing`,
      [prov, part.map((l) => l.id), part.map((l) => l.cls), part.map((l) => l.name), part.map((l) => l.ref), part.map((l) => l.line), part.map((l) => l.s), part.map((l) => l.w), part.map((l) => l.n), part.map((l) => l.e)]);
    }
    if (back.length) await c.query('update road_lines set removed_at = null where prov = $1 and id = any($2)', [prov, back.map((l) => l.id)]);
    if (history) {
      const events = [...added.map((l) => [l.id, 'added', { cls: l.cls, name: l.name, ref: l.ref, line: l.line }]), ...back.map((l) => [l.id, 'back', null])];
      for (const part of chunks(events, 2000)) {
        await c.query(`insert into energy_changes (kind, prov, site_id, change, site, source, version)
          select 'road', $1, x.id, x.change, x.site, $2, $3 from unnest($4::text[], $5::text[], $6::jsonb[]) as x(id, change, site)`,
        [prov, source, version, part.map((e) => e[0]), part.map((e) => e[1]), part.map((e) => (e[2] ? JSON.stringify(e[2]) : null))]);
      }
    }
    await c.query('commit');
    return { added: added.length, back: back.length, kept: uniq.length - added.length - back.length };
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally { c.release(); }
}

/** The end of a full fill: lines not seen in it are marked removed (unless the fill looks too thin to trust). */
export async function finishFill(pool, prov, source, { history = true, version = '', minShare = 0.7 } = {}) {
  const { rows: [r] } = await pool.query(`select (select count(*) from road_seen where prov = $1)::int as now,
    (select count(*) from road_lines l where prov = $1 and removed_at is null and not exists (select 1 from road_seen s where s.prov = $1 and s.id = l.id))::int as gone`, [prov]);
  if (r.gone && r.now < (r.now + r.gone) * minShare) throw Object.assign(new Error(`${source}: only ${r.now} lines (had ${r.now + r.gone}); kept the old copy`), { thin: true });
  const c = await pool.connect();
  try {
    await c.query('begin');
    const gone = (await c.query(`update road_lines l set removed_at = now() where prov = $1 and removed_at is null
      and not exists (select 1 from road_seen s where s.prov = $1 and s.id = l.id) returning id`, [prov])).rows.map((x) => x.id);
    if (history) {
      for (const part of chunks(gone, 5000)) {
        await c.query(`insert into energy_changes (kind, prov, site_id, change, source, version) select 'road', $1, x, 'removed', $2, $3 from unnest($4::text[]) as x`, [prov, source, version, part]);
      }
    }
    await c.query('delete from road_seen where prov = $1', [prov]);
    await c.query('commit');
    return { lines: r.now, removed: gone.length };
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally { c.release(); }
}

/**
 * The ingest step: start a fill when a source has changed (or is due), and carry on with one that's
 * part done, for up to budgetMs. State in kv 'roads:state': { ab: { gen, version, ranges, next, filled, … }, bc: … }.
 */
export async function refreshLeaseRoads(pool, store, { log = () => {}, now = Date.now(), fetchImpl = fetch, budgetMs = 20 * 60_000, workers = 3, force = false } = {}) {
  const state = (await store.get('roads:state')) || {};
  const save = () => store.set('roads:state', state);
  const until = Date.now() + budgetMs;
  const day = 86400e3;
  for (const [prov, src] of Object.entries(ROAD_SOURCES)) {
    const st = state[prov] || (state[prov] = {});
    try {
      if (!st.ranges) {
        // No fill under way: is one due?
        if (!force && st.checked && now - new Date(st.checked).getTime() < src.check * day - 4 * 3600e3) continue;
        const version = await serviceVersion(src, fetchImpl);
        st.checked = new Date(now).toISOString();
        const old = st.filledAt && now - new Date(st.filledAt).getTime() > src.every * day;
        if (!force && st.filled && version === st.version && !old) { await save(); log(`${src.source}: same as last time`); continue; }
        const ids = await serviceIds(src, fetchImpl);
        await pool.query('delete from road_seen where prov = $1', [prov]);   // (what an abandoned fill left)
        Object.assign(st, { gen: (st.gen || 0) + 1, newVersion: version, ranges: idRanges(ids), next: 0, started: new Date(now).toISOString(), counts: { added: 0, back: 0 } });
        delete st.error;
        await save();
        log(`${src.source}: taking a full copy (${ids.length} rows, ${st.ranges.length} pages)`);
      }
      // Work through the pages, a few at a time, until done or out of time.
      const history = !!st.filled;   // the first fill isn't a change
      // The next pages download while this batch is written.
      const fetchBatch = (from) => {
        const batch = st.ranges.slice(from, from + workers);
        const p = Promise.all(batch.map((r) => fetchRange(src, r, fetchImpl))).then((x) => x.flat());
        p.catch(() => {});   // (if it's never awaited, its failure isn't an unhandled one)
        return { n: batch.length, p };
      };
      let cur = st.next < st.ranges.length && Date.now() < until ? fetchBatch(st.next) : null;
      while (cur) {
        const lines = await cur.p, from = st.next + cur.n;
        const next = from < st.ranges.length && Date.now() < until ? fetchBatch(from) : null;
        const c = await storeLines(pool, prov, src.source, lines, { history, version: st.newVersion });
        for (const k of ['added', 'back']) st.counts[k] += c[k];
        st.next = from;
        await save();
        cur = next;
      }
      if (st.next < st.ranges.length) { log(`${src.source}: ${st.next} of ${st.ranges.length} pages so far; the next run carries on`); continue; }
      const f = await finishFill(pool, prov, src.source, { history, version: st.newVersion });
      const counts = { ...st.counts, removed: f.removed, total: f.lines, kept: f.lines - st.counts.added - st.counts.back, first: !history };
      await pool.query('insert into energy_runs (source, kind, prov, version, ok, counts) values ($1, $2, $3, $4, true, $5)', [src.source, 'road', prov, st.newVersion, JSON.stringify(counts)]);
      log(`${src.source}: ${history ? `${counts.added} added, ${counts.back} back, ${counts.removed} removed, ${counts.kept} the same` : `first fill, ${f.lines} lines`}`);
      Object.assign(st, { version: st.newVersion, filled: true, filledAt: new Date().toISOString() });
      for (const k of ['ranges', 'next', 'newVersion', 'counts', 'started']) delete st[k];
      await save();
    } catch (e) {
      st.error = e.message;
      if (e.thin) for (const k of ['ranges', 'next', 'newVersion', 'counts', 'started']) delete st[k];   // start over at the next check
      if (e.thin) st.checked = new Date(now).toISOString();
      // A fill that failed part way keeps its place; a failed check is tried again on the next run.
      await save().catch(() => {});
      log(`${src.source} not refreshed: ${e.message}`);
    }
  }
  return state;
}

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
