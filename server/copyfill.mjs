// Taking and keeping a copy of an ArcGIS map service's shapes in Postgres, with a history: shared by
// GoToRig's copy of the lease roads (server/leaseroads.mjs) and of the land grid (server/gridcopy.mjs).
//
// A shape's id is a hash of what it is (type, name, number, shape), so the copy doesn't depend on the
// services' row numbers, which change when a service is republished. A shape that changes shows in the
// history as one removed and one added. Nothing is deleted: a shape that stops being listed gets removed_at.
//
// A full copy is taken in steps: each ingest run works for a set time and the next one picks up where it
// stopped. The shapes seen so far are noted in a "seen" table, so the end of a fill knows what's gone.
// A source is taken again only when its count, newest row number or newest edit date changes (checked
// every few days), and at least every few months.
import { createHash } from 'node:crypto';
import { encodeLine } from '../public/leaseroads.js';

const UA = { 'user-agent': 'GoToRig (gotorig.ca) map data copy' };
export const clean = (s) => String(s ?? '').trim().replace(/\s+/g, ' ');

/** The shapes of one ArcGIS feature (esri JSON, already in lat/lon: lines' paths or areas' rings) -> rows for a copy. */
export function featureLines(f, row) {
  const out = [];
  const t = row(f?.attributes || {});
  if (!t) return out;
  for (const path of f?.geometry?.paths || f?.geometry?.rings || []) {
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

/** Every row number in a service, split into runs of up to `size` ([first, last]) that can be fetched in any order. */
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
const whereOf = (src) => src.where || '1=1';

/** What a service holds right now, cheaply: count, newest row number and (where it has one) newest edit. */
export async function serviceVersion(src, fetchImpl = fetch) {
  const stats = [{ statisticType: 'count', onStatisticField: 'OBJECTID', outStatisticFieldName: 'n' }, { statisticType: 'max', onStatisticField: 'OBJECTID', outStatisticFieldName: 'x' }];
  if (src.stamp) stats.push({ statisticType: 'max', onStatisticField: src.stamp, outStatisticFieldName: 'm' });
  const j = await getJson(q(src.url, { where: whereOf(src), outStatistics: JSON.stringify(stats) }), fetchImpl);
  const a = j.features?.[0]?.attributes || {};
  const get = (k) => a[k] ?? a[k.toUpperCase()];
  if (!get('n')) throw new Error('no count');
  return [get('n'), get('x'), get('m') ?? ''].join(':');
}
async function serviceIds(src, fetchImpl) {
  const j = await getJson(q(src.url, { where: whereOf(src), returnIdsOnly: 'true' }), fetchImpl, 5 * 60_000);
  if (!Array.isArray(j.objectIds) || !j.objectIds.length) throw new Error('no row numbers');
  return j.objectIds;
}
async function fetchRange(src, [a, b], fetchImpl) {
  const range = `OBJECTID >= ${a} AND OBJECTID <= ${b}`;
  const j = await getJson(q(src.url, {
    where: src.where ? `(${src.where}) AND ${range}` : range, outFields: src.fields, outSR: '4326', geometryPrecision: '5',
    returnGeometry: 'true', orderByFields: 'OBJECTID', resultRecordCount: String(src.page || 2000),
  }), fetchImpl);
  if (!Array.isArray(j.features)) throw new Error('no features');
  if (j.exceededTransferLimit) throw new Error('a page came back cut short');   // (never store a part page as the whole)
  return j.features.flatMap((f) => featureLines(f, src.row));
}

const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
const SAFE = /^[a-z_]+$/;

/**
 * One copy: its table (columns: <col>, id, cls, name, ref, line, bbox, first_seen, removed_at), the table of
 * shapes seen in a fill under way, its kind in the history (energy_changes, energy_runs) and its sources:
 * { key: { url, where?, fields, row(attributes) -> {cls, name, ref} | null, source, prov, every (days), check (days), page?, stamp? } }.
 * The key is what the table's <col> holds (the province for the roads; a province's layer for the grid).
 */
export function copyEngine({ table, seen, col = 'prov', kind, stateKey, sources }) {
  for (const x of [table, seen, col, kind]) if (!SAFE.test(x)) throw new Error('bad name: ' + x);

  /** Store one batch from a fill and note it as seen; records additions and returns. Shapes already in the copy aren't written again. */
  async function storeLines(pool, key, source, lines, { history = true, version = '', prov = key } = {}) {
    const uniq = [...new Map(lines.map((l) => [l.id, l])).values()];
    if (!uniq.length) return { added: 0, back: 0, kept: 0 };
    const c = await pool.connect();
    try {
      await c.query('begin');
      const had = new Map((await c.query(`select id, removed_at is not null as removed from ${table} where ${col} = $1 and id = any($2)`, [key, uniq.map((l) => l.id)])).rows.map((r) => [r.id, r.removed]));
      const added = uniq.filter((l) => !had.has(l.id)), back = uniq.filter((l) => had.get(l.id) === true);
      await c.query(`insert into ${seen} (${col}, id) select $1, x from unnest($2::text[]) as x on conflict do nothing`, [key, uniq.map((l) => l.id)]);
      for (const part of chunks(added, 2000)) {
        await c.query(`insert into ${table} (${col}, id, cls, name, ref, line, bbox)
          select $1, x.id, x.cls, x.name, x.ref, x.line, box(point(x.w, x.s), point(x.e, x.n))
          from unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::float8[], $8::float8[], $9::float8[], $10::float8[]) as x(id, cls, name, ref, line, s, w, n, e)
          on conflict (${col}, id) do nothing`,
        [key, part.map((l) => l.id), part.map((l) => l.cls), part.map((l) => l.name), part.map((l) => l.ref), part.map((l) => l.line), part.map((l) => l.s), part.map((l) => l.w), part.map((l) => l.n), part.map((l) => l.e)]);
      }
      if (back.length) await c.query(`update ${table} set removed_at = null where ${col} = $1 and id = any($2)`, [key, back.map((l) => l.id)]);
      if (history) {
        const events = [...added.map((l) => [l.id, 'added', { cls: l.cls, name: l.name, ref: l.ref, line: l.line }]), ...back.map((l) => [l.id, 'back', null])];
        for (const part of chunks(events, 2000)) {
          await c.query(`insert into energy_changes (kind, prov, site_id, change, site, source, version)
            select '${kind}', $1, x.id, x.change, x.site, $2, $3 from unnest($4::text[], $5::text[], $6::jsonb[]) as x(id, change, site)`,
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

  /** The end of a full fill: shapes not seen in it are marked removed (unless the fill looks too thin to trust). */
  async function finishFill(pool, key, source, { history = true, version = '', minShare = 0.7, prov = key } = {}) {
    const { rows: [r] } = await pool.query(`select (select count(*) from ${seen} where ${col} = $1)::int as now,
      (select count(*) from ${table} l where ${col} = $1 and removed_at is null and not exists (select 1 from ${seen} s where s.${col} = $1 and s.id = l.id))::int as gone`, [key]);
    if (r.gone && r.now < (r.now + r.gone) * minShare) throw Object.assign(new Error(`${source}: only ${r.now} lines (had ${r.now + r.gone}); kept the old copy`), { thin: true });
    const c = await pool.connect();
    try {
      await c.query('begin');
      const gone = (await c.query(`update ${table} l set removed_at = now() where ${col} = $1 and removed_at is null
        and not exists (select 1 from ${seen} s where s.${col} = $1 and s.id = l.id) returning id`, [key])).rows.map((x) => x.id);
      if (history) {
        for (const part of chunks(gone, 5000)) {
          await c.query(`insert into energy_changes (kind, prov, site_id, change, source, version) select '${kind}', $1, x, 'removed', $2, $3 from unnest($4::text[]) as x`, [prov, source, version, part]);
        }
      }
      await c.query(`delete from ${seen} where ${col} = $1`, [key]);
      await c.query('commit');
      return { lines: r.now, removed: gone.length };
    } catch (e) {
      await c.query('rollback').catch(() => {});
      throw e;
    } finally { c.release(); }
  }

  /**
   * The ingest step: start a fill when a source has changed (or is due), and carry on with one that's part
   * done, for up to budgetMs. State in kv <stateKey>: { <key>: { gen, version, ranges, next, filled, … }, … }.
   * A failed check or fill is also written to energy_runs (ok false), so the history shows the outages too.
   */
  async function refresh(pool, store, { log = () => {}, now = Date.now(), fetchImpl = fetch, budgetMs = 20 * 60_000, workers = 3, force = false } = {}) {
    const state = (await store.get(stateKey)) || {};
    const save = () => store.set(stateKey, state);
    const until = Date.now() + budgetMs;
    const day = 86400e3;
    for (const [key, src] of Object.entries(sources)) {
      const st = state[key] || (state[key] = {});
      const prov = src.prov || key;
      try {
        if (!st.ranges) {
          // No fill under way: is one due?
          if (!force && st.checked && now - new Date(st.checked).getTime() < src.check * day - 4 * 3600e3) continue;
          const version = await serviceVersion(src, fetchImpl);
          st.checked = new Date(now).toISOString();
          const old = st.filledAt && now - new Date(st.filledAt).getTime() > src.every * day;
          if (!force && st.filled && version === st.version && !old) { await save(); log(`${src.source}: same as last time`); continue; }
          const ids = await serviceIds(src, fetchImpl);
          await pool.query(`delete from ${seen} where ${col} = $1`, [key]);   // (what an abandoned fill left)
          Object.assign(st, { gen: (st.gen || 0) + 1, newVersion: version, ranges: idRanges(ids, src.page || 2000), next: 0, started: new Date(now).toISOString(), counts: { added: 0, back: 0 } });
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
          const c = await storeLines(pool, key, src.source, lines, { history, version: st.newVersion, prov });
          for (const k of ['added', 'back']) st.counts[k] += c[k];
          st.next = from;
          await save();
          cur = next;
        }
        if (st.next < st.ranges.length) { log(`${src.source}: ${st.next} of ${st.ranges.length} pages so far; the next run carries on`); continue; }
        const f = await finishFill(pool, key, src.source, { history, version: st.newVersion, prov });
        const counts = { ...st.counts, removed: f.removed, total: f.lines, kept: f.lines - st.counts.added - st.counts.back, first: !history };
        await pool.query('insert into energy_runs (source, kind, prov, version, ok, counts) values ($1, $2, $3, $4, true, $5)', [src.source, kind, prov, st.newVersion, JSON.stringify(counts)]);
        log(`${src.source}: ${history ? `${counts.added} added, ${counts.back} back, ${counts.removed} removed, ${counts.kept} the same` : `first fill, ${f.lines} ${src.unit || 'lines'}`}`);
        Object.assign(st, { version: st.newVersion, filled: true, filledAt: new Date().toISOString() });
        for (const k of ['ranges', 'next', 'newVersion', 'counts', 'started']) delete st[k];
        await save();
      } catch (e) {
        st.error = e.message;
        if (e.thin) for (const k of ['ranges', 'next', 'newVersion', 'counts', 'started']) delete st[k];   // start over at the next check
        if (e.thin) st.checked = new Date(now).toISOString();
        // A fill that failed part way keeps its place; a failed check is tried again on the next run.
        await save().catch(() => {});
        await pool.query('insert into energy_runs (source, kind, prov, version, ok, counts) values ($1, $2, $3, $4, false, $5)',
          [src.source, kind, prov, st.newVersion || st.version || '', JSON.stringify({ error: e.message.slice(0, 300), page: st.next ?? null })]).catch(() => {});
        log(`${src.source} not refreshed: ${e.message}`);
      }
    }
    return state;
  }

  return { storeLines, finishFill, refresh };
}
