// GoToRig's own copy of the lease roads (server/leaseroads.mjs, public/leaseroads.js): the line format,
// turning the services' answers into rows, a fill taken in steps across ingest runs, and the history.
// (A small in-memory stand-in plays the database here; the real fill was run against Postgres 18.)
import { encodeLine, decodeLine, copyToFeatures, roadStyle } from '../public/leaseroads.js';
import { featureLines, idRanges, refreshLeaseRoads, ROAD_SOURCES, timing } from '../server/leaseroads.mjs';
timing.retryMs = 1;
import { abToWays } from '../public/abroads.js';
import { bcToWays } from '../public/bcroads.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  ' + detail : ''}`); if (!ok) failed++; };

// ---------------------------------------------------------------- the line format
const sample = [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]];
check('line: matches the common encoded-polyline example', encodeLine(sample) === '_p~iF~ps|U_ulLnnqC_mqNvxq`@', encodeLine(sample));
check('line: decodes back', JSON.stringify(decodeLine(encodeLine(sample))) === JSON.stringify(sample));
const north = [[55.12345, -118.98765], [55.12346, -118.98701], [56.5, -117.00001]];
check('line: 5 decimals survive a round trip', JSON.stringify(decodeLine(encodeLine(north))) === JSON.stringify(north), JSON.stringify(decodeLine(encodeLine(north))));
check('line: empty', decodeLine('').length === 0 && encodeLine([]) === '');

// ---------------------------------------------------------------- the services' answers -> rows
const abF = { attributes: { FEATURE_TYPE: 4, NAME: ' Gold  Ck Rd ', HWY_NUMBER: null }, geometry: { paths: [[[-118.9, 55.1], [-118.900001, 55.100001], [-118.89, 55.11]], [[-118.8, 55.2]]] } };
const ab = featureLines(abF, ROAD_SOURCES.ab.row);
check('rows: one row per path with 2+ points (a 1-point path is dropped)', ab.length === 1, JSON.stringify(ab));
check('rows: repeated points after rounding are dropped', decodeLine(ab[0].line).length === 2, ab[0].line);
check('rows: type, name tidied, box', ab[0].cls === '4' && ab[0].name === 'Gold Ck Rd' && ab[0].ref === '' && ab[0].s === 55.1 && ab[0].n === 55.11 && ab[0].w === -118.9 && ab[0].e === -118.89, JSON.stringify(ab[0]));
check('rows: the id is the same for the same line, and changes with it', featureLines(abF, ROAD_SOURCES.ab.row)[0].id === ab[0].id
  && featureLines({ ...abF, attributes: { ...abF.attributes, NAME: 'Other Rd' } }, ROAD_SOURCES.ab.row)[0].id !== ab[0].id);
const bc = featureLines({ attributes: { ROAD_TYPE: 'LTAW', ROAD_NUMBER: '05123' }, geometry: { paths: [[[-121, 56], [-121.01, 56.02]]] } }, ROAD_SOURCES.bc.row);
check('rows: BC road type and permit number', bc[0].cls === 'LTAW' && bc[0].ref === '05123' && bc[0].name === '');
check('rows: no geometry, no rows', featureLines({ attributes: {} }, ROAD_SOURCES.ab.row).length === 0);
check('pages: sparse row numbers split into runs of 2000', JSON.stringify(idRanges([9, 1, 5, 7, 3], 2)) === '[[1,3],[5,7],[9,9]]');

// ---------------------------------------------------------------- the copy -> what the route search reads
const feats = copyToFeatures('ab', [['5', 'Canfor Haul Road', '', encodeLine(north)], ['6', '', '43', encodeLine(sample)]]);
check('route: copy rows read like Alberta\'s service', feats[0].properties.FEATURE_TYPE === 5 && feats[0].properties.NAME === 'Canfor Haul Road' && feats[0].geometry.coordinates[0][0] === -118.98765 && feats[0].geometry.coordinates[0][1] === 55.12345);
const ways = abToWays(feats);
check('route: and become the same roads (abToWays)', ways.length === 2 && ways[0].tags.name === 'Canfor Haul Road' && ways[1].tags.ref === '43' && ways[0].geometry[0].lat === 55.12345, JSON.stringify(ways[0]?.tags));
const bcWays = bcToWays(copyToFeatures('bc', [['LTAW', '', '05123', encodeLine(north)], ['SNIC', '', '', encodeLine(north)], ['', '', '', encodeLine(north)]]));
check('route: BC rows too (winter roads still left out)', bcWays.length === 2 && bcWays[0].tags.highway === 'unclassified' && bcWays[1].tags.highway === 'track');
check('style: paved over gravel over winter roads', roadStyle('ab', '6').z > roadStyle('ab', '5').z && roadStyle('ab', '5').z > roadStyle('ab', '12').z && roadStyle('ab', '12').s[2]);
check('style: BC all-weather grey, winter dashed blue, unknown type grey', roadStyle('bc', 'LTAW').s[0] === '#686868' && roadStyle('bc', 'ETWA').s[2] && roadStyle('bc', 'XYZ').s[0] === '#686868');

// ---------------------------------------------------------------- a fill in steps, with a stand-in database
function fakeDb() {
  const rows = new Map(), seen = new Set(), changes = [], runs = [];
  const key = (p, id) => p + '/' + id;
  const client = {
    async query(sql, a = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (/^(begin|commit|rollback)$/.test(s)) return { rows: [] };
      if (s.startsWith('select id, removed_at is not null as removed from road_lines')) return { rows: a[1].filter((id) => rows.has(key(a[0], id))).map((id) => ({ id, removed: !!rows.get(key(a[0], id)).removed_at })) };
      if (s.startsWith('insert into road_seen')) { a[1].forEach((id) => seen.add(key(a[0], id))); return { rows: [] }; }
      if (s.startsWith('delete from road_seen')) { for (const k of [...seen]) if (k.startsWith(a[0] + '/')) seen.delete(k); return { rows: [] }; }
      if (s.startsWith('insert into road_lines')) {
        a[1].forEach((id, i) => { if (!rows.has(key(a[0], id))) rows.set(key(a[0], id), { prov: a[0], id, cls: a[2][i], removed_at: null }); });
        return { rows: [] };
      }
      if (s.startsWith('update road_lines set removed_at = null')) { a[1].forEach((id) => { rows.get(key(a[0], id)).removed_at = null; }); return { rows: [] }; }
      if (s.startsWith('insert into energy_changes')) {
        const [prov, source, ids, kinds] = s.includes("'removed'") ? [a[0], a[1], a[3], a[3].map(() => 'removed')] : [a[0], a[1], a[3], a[4]];
        ids.forEach((id, i) => changes.push({ prov, id, change: kinds[i], source }));
        return { rows: [] };
      }
      const unseen = () => [...rows.values()].filter((r) => r.prov === a[0] && !r.removed_at && !seen.has(key(r.prov, r.id)));
      if (s.startsWith('select (select count(*) from road_seen')) return { rows: [{ now: [...seen].filter((k) => k.startsWith(a[0] + '/')).length, gone: unseen().length }] };
      if (s.startsWith('update road_lines l set removed_at = now()')) { const out = unseen(); out.forEach((r) => { r.removed_at = 'now'; }); return { rows: out.map((r) => ({ id: r.id })) }; }
      if (s.startsWith('insert into energy_runs')) { runs.push({ source: a[0], kind: a[1], prov: a[2], counts: JSON.parse(a[4]) }); return { rows: [] }; }
      throw new Error('stand-in database does not know: ' + s.slice(0, 80));
    },
    release() {},
  };
  return { rows, seen, changes, runs, pool: { connect: async () => client, query: (s, a) => client.query(s, a) } };
}
function fakeKv() { const m = new Map(); return { get: async (k) => structuredClone(m.get(k)), set: async (k, v) => { m.set(k, structuredClone(v)); } }; }
// A service of N roads, row numbers 10, 20, 30…; road i runs east from 55°N.
function fakeService(roads, version) {
  let asked = 0;
  const fetchImpl = async (url) => {
    asked++;
    const u = new URL(url), p = u.searchParams;
    const body = (j) => ({ ok: true, status: 200, json: async () => j });
    if (p.get('outStatistics')) return body({ features: [{ attributes: { n: roads.length, x: roads.length * 10, m: version } }] });
    if (p.get('returnIdsOnly')) return body({ objectIds: roads.map((_, i) => (i + 1) * 10) });
    const [, a, b] = p.get('where').match(/OBJECTID >= (\d+) AND OBJECTID <= (\d+)/).map(Number);
    return body({ features: roads.map((r, i) => ({ id: (i + 1) * 10, r })).filter((x) => x.id >= a && x.id <= b)
      .map(({ r }) => ({ attributes: { FEATURE_TYPE: 4, NAME: r.name, ROAD_TYPE: 'LTAW' }, geometry: { paths: [[[-118 + r.k * 0.01, 55], [-118 + r.k * 0.01 + 0.005, 55.001]]] } })) });
  };
  return { fetchImpl, asked: () => asked };
}
const roadsList = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ k: i + from, name: `Rd ${i + from}` }));
{
  const db = fakeDb(), kv = fakeKv(), logs = [], log = (m) => logs.push(m);
  // Only the Alberta source here: BC's answers the same way, so leave it out of the counts.
  const only = (svc) => async (url) => (url.includes('bc-er.ca') ? { ok: false, status: 500, json: async () => ({}) } : svc.fetchImpl(url));
  const svc1 = fakeService(roadsList(4500), 1000);
  // Run 1 has no time left after starting: the pages are listed and nothing is fetched yet.
  let st = await refreshLeaseRoads(db.pool, kv, { log, fetchImpl: only(svc1), budgetMs: 0 });
  check('fill: the first run lists the pages and stops when out of time', st.ab.ranges.length === 3 && st.ab.next === 0 && !st.ab.filled && db.rows.size === 0, JSON.stringify(st.ab));
  st = await refreshLeaseRoads(db.pool, kv, { log, fetchImpl: only(svc1), workers: 2 });
  check('fill: the next run carries on and finishes', st.ab.filled && !st.ab.ranges && db.rows.size === 4500 && st.ab.version === '4500:45000:1000', JSON.stringify(st.ab));
  check('fill: the list of lines seen is emptied when a fill ends', ![...db.seen].some((k) => k.startsWith('ab/')), String(db.seen.size));
  check('fill: the first fill isn\'t written as changes', db.changes.length === 0 && db.runs.at(-1).counts.first === true && db.runs.at(-1).counts.total === 4500, JSON.stringify(db.runs));
  const asked = svc1.asked();
  st = await refreshLeaseRoads(db.pool, kv, { log, fetchImpl: only(svc1), now: Date.now() + 2 * 86400e3 });
  check('fill: a day later, the same service is only checked (one small question)', svc1.asked() === asked + 1 && logs.at(-1) === 'goa-roads: same as last time', logs.slice(-3).join(' | '));
  // A month later: 3 roads gone, 2 new, one renamed (= one removed, one added).
  const next = roadsList(4500).filter((r) => r.k > 2);
  next[10] = { ...next[10], name: 'Renamed Rd' };
  next.push(...roadsList(2, 9000));
  const svc2 = fakeService(next, 2000);
  st = await refreshLeaseRoads(db.pool, kv, { log, fetchImpl: only(svc2), now: Date.now() + 30 * 86400e3 });
  const ch = (c) => db.changes.filter((x) => x.change === c).length;
  check('history: additions and removals are kept (a renamed road: one of each)', ch('added') === 3 && ch('removed') === 4 && ch('back') === 0, JSON.stringify(db.changes.slice(0, 8)));
  check('history: the run is logged with its counts', db.runs.at(-1).counts.added === 3 && db.runs.at(-1).counts.removed === 4 && db.runs.at(-1).counts.total === 4499, JSON.stringify(db.runs.at(-1)));
  check('copy: removed lines stay, marked removed', [...db.rows.values()].filter((r) => r.removed_at).length === 4 && db.rows.size === 4503);
  // A service that suddenly lists a fraction of its roads: the copy is kept as it was.
  const svc3 = fakeService(roadsList(1000), 3000);
  st = await refreshLeaseRoads(db.pool, kv, { log, fetchImpl: only(svc3), now: Date.now() + 60 * 86400e3 });
  check('guard: a thin list doesn\'t remove the rest of the copy', [...db.rows.values()].filter((r) => !r.removed_at).length >= 4499 && /kept the old copy/.test(st.ab.error || '') && !st.ab.ranges, st.ab.error);
  check('guard: BC down doesn\'t stop Alberta (and is noted)', /bcer-roads not refreshed/.test(logs.join('\n')));
}

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
