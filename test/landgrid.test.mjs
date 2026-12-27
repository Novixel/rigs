// GoToRig's own copy of the land grid (server/gridcopy.mjs, public/landgrid.js): splitting sections into
// quarters and LSDs and NTS blocks into units the way the governments' grids do, the big squares, the
// services' answers -> rows, and a fill with its history (failed runs included), on a stand-in database.
import { quadSides, quadPoint, quadLines, quadCentre, gridShape, gridCoarseOf, gridCoarseFor, gridCoarseOk, GRID_FINE_ZOOM, ptsBox, tileProjector } from '../public/landgrid.js';
import { GRID_SOURCES, refreshGrid, gridFilled, simplify } from '../server/gridcopy.mjs';
import { featureLines, timing } from '../server/copyfill.mjs';
import { decodeLine } from '../public/leaseroads.js';
timing.retryMs = 1;

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  ' + detail : ''}`); if (!ok) failed++; };
const near = (a, b, tol = 2e-5) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;

// ---------------------------------------------------------------- a section, as Alberta's ATS has it
// Sec 1 Twp 72 Rge 6 W6M (lat, lon): from its NE corner south along the east side, then west, north, east.
const SEC = [[55.21427, -118.76943], [55.21066, -118.76943], [55.20705, -118.76942], [55.20344, -118.76942], [55.19983, -118.76941],
  [55.19983, -118.77574], [55.19984, -118.78207], [55.19984, -118.7884], [55.19984, -118.79473], [55.20344, -118.79474], [55.20703, -118.79476],
  [55.21064, -118.79477], [55.21425, -118.79478], [55.21426, -118.78844], [55.21426, -118.7821], [55.21426, -118.77576], [55.21427, -118.76943]];
const q = quadSides(SEC, 4);
check('section: four sides of four steps, corners where they belong', q?.n === 4 && near(q.S[0], [55.19983, -118.76941]) && near(q.N[4], [55.21425, -118.79478]) && near(q.E[4], [55.21427, -118.76943]) && near(q.W[0], [55.19984, -118.79473]), JSON.stringify(q && [q.S[0], q.N[4]]));
const rq = quadSides([...SEC].reverse(), 4), sq = quadSides([...SEC.slice(5, -1), ...SEC.slice(0, 6)], 4);
check('section: the same sides read the other way round, or from another start', rq && sq && JSON.stringify([rq.E, rq.S]) === JSON.stringify([q.E, q.S]) && JSON.stringify(sq.W) === JSON.stringify(q.W));
// ATS's own LSD corners: LSD 1's north-west corner (55.20344, -118.77575) and LSD 6/7/10/11's (the section's middle)
check('section: LSD corners land on Alberta\'s own', near(quadPoint(q, 1, 1), [55.20344, -118.77575]) && near(quadPoint(q, 2, 2), [55.20705, -118.78209], 3e-5), JSON.stringify([quadPoint(q, 1, 1), quadPoint(q, 2, 2)]));
// Outlines from the ATS with extra points (a neighbour's road allowance meeting a side): its own LSD points still used.
const extra = [...SEC.slice(0, 2), [55.20900, -118.76943], ...SEC.slice(2)];
const xq = quadSides(extra, 4);
check('section: an outline with an extra point still splits on its own LSD points', xq && JSON.stringify(xq.E) === JSON.stringify(q.E) && JSON.stringify(xq.W) === JSON.stringify(q.W), JSON.stringify(xq?.E));
const missing = quadSides(SEC.filter((_, i) => i !== 2), 4);
check('section: one with a point missing splits on even steps', missing && Math.abs(missing.E[2][0] - 55.20705) < 5e-5, JSON.stringify(missing?.E));
const half = SEC.map(([la, lo]) => [la, lo > -118.782 ? lo : -118.782 + (lo + 118.782) * 0.01]);
check('section: a part section (cut by a meridian, half as wide) isn\'t split', quadSides(half, 4) === null);
check('section: quarter lines 2, LSD lines 6, LSD-only lines 4', quadLines(q, 2).length === 2 && quadLines(q, 4).length === 6 && quadLines(q, 4, 2).length === 4);
const z14 = gridShape('sec', '6-72-6-1', SEC, 15);   // (LSDs from zoom 15, as Alberta's own picture)
const lsdLabels = z14.labels.filter((l) => /^\d+$/.test(l.t));
check('section: LSDs numbered back and forth from the south-east (1-4 east to west, then 8-5)', lsdLabels.map((l) => l.t).join(',') === '1,2,3,4,8,7,6,5,9,10,11,12,16,15,14,13', lsdLabels.map((l) => l.t).join(','));
const lsd1 = lsdLabels.find((l) => l.t === '1').at, lsd13 = lsdLabels.find((l) => l.t === '13').at;
check('section: LSD 1 in the south-east, 13 in the north-west', lsd1[0] < 55.2034 && lsd1[1] > -118.7758 && lsd13[0] > 55.2107 && lsd13[1] < -118.7884, JSON.stringify([lsd1, lsd13]));
const quarters = Object.fromEntries(z14.labels.filter((l) => /^[NS][EW]$/.test(l.t)).map((l) => [l.t, l.at]));
check('section: quarters NE, NW, SW, SE where they are', quarters.NE[0] > quarters.SE[0] && quarters.NW[1] < quarters.NE[1] && quarters.SW[0] < quarters.NW[0], JSON.stringify(quarters));
check('section: its name in full zoomed right in', z14.labels.some((l) => l.t === 'Sec 1 T 72 R6 W6M'));
check('zooms: sections from 13, quarters 14, LSDs 15 (when Alberta\'s own picture shows them)', gridShape('sec', '6-72-6-1', SEC, 12).lines.length === 0 && gridShape('sec', '6-72-6-1', SEC, 13).lines.length === 1
  && gridShape('sec', '6-72-6-1', SEC, 14).lines.length === 3 && z14.lines.length === 7 && gridShape('sec', '6-72-6-1', SEC, 13).labels[0].t === '1' && gridShape('sec', '6-72-6-1', SEC, 14).labels.length === 5);
check('zooms: BC\'s Peace River Block sections from 12, numbered 01 from 13', gridShape('prb-sec', '6-84-19-1', SEC, 11).lines.length === 0 && gridShape('prb-sec', '6-84-19-1', SEC, 12).lines.length === 1 && gridShape('prb-sec', '6-84-19-1', SEC, 12).labels.length === 0 && gridShape('prb-sec', '6-84-19-1', SEC, 13).labels[0].t === '01');
check('townships: Alberta\'s and BC\'s own labels', gridShape('twp', '6-72-6', SEC, 11).labels[0].t === 'T72\nR6\nW6 M' && gridShape('prb-twp', '6-84-19', SEC, 11).labels[0].t === 'T084 - R19' && gridShape('twp', '6-72-6', SEC, 9).labels.length === 0);

// ---------------------------------------------------------------- an NTS block (5' x 7.5', 20 steps a side)
const S0 = 58.75, E0 = -122.5, H = 0.25 / 3, Wd = 0.125;
const side = (a, b) => Array.from({ length: 20 }, (_, i) => [+(a[0] + (b[0] - a[0]) * i / 20).toFixed(5), +(a[1] + (b[1] - a[1]) * i / 20).toFixed(5)]);
const BLK = [...side([S0, E0], [S0 + H, E0]), ...side([S0 + H, E0], [S0 + H, E0 - Wd]), ...side([S0 + H, E0 - Wd], [S0, E0 - Wd]), ...side([S0, E0 - Wd], [S0, E0])];
BLK.push(BLK[0]);
const bq = quadSides(BLK, 20, 1.5 * Math.cos(S0 * Math.PI / 180));
check('NTS: a block splits into 10 x 10 units', bq?.n === 20 && quadLines(bq, 10).length === 18 && quadLines(bq, 20, 10).length === 20);
const b13 = gridShape('blk', '094J16A', BLK, 14), units = b13.labels.filter((l) => /^\d{3}$/.test(l.t));
const u = (t) => units.find((l) => l.t === t).at;
check('NTS: units 001 (south-east) to 100, every row east to west', units.length === 100 && u('001')[1] > u('010')[1] && u('011')[0] > u('001')[0] && u('011')[1] > u('020')[1] && u('100')[1] < u('091')[1] && u('091')[0] > u('081')[0], units.slice(0, 3).map((l) => l.t).join());
check('NTS: unit 001 sits in its cell', Math.abs(u('001')[0] - (S0 + H / 20)) < 1e-4 && Math.abs(u('001')[1] - (E0 - Wd / 20)) < 1e-4, JSON.stringify(u('001')));
const qu = gridShape('blk', '094J16A', BLK, 17).labels.filter((l) => /^[abcd]$/.test(l.t));
const se = qu.reduce((a, l) => (l.at[1] - l.at[0] > a.at[1] - a.at[0] ? l : a));
check('NTS: quarter units a (south-east) b c d, 400 of them', qu.length === 400 && se.t === 'a' && qu.filter((l) => l.t === 'c').length === 100, se.t);
const heavy = (nm) => gridShape('blk', nm, BLK, 11).lines.filter((l) => l.w > 1.5).map((l) => l.c);
check('NTS: block A of sheet 16 is on its sheet\'s south and east edges, and sheet 16 on its map area\'s east edge', JSON.stringify(heavy('094J16A')) === '["#bfbfbf","#000"]' && heavy('094J16F').length === 0 && JSON.stringify(heavy('094J01A')) === '["#000","#000"]', JSON.stringify([heavy('094J16A'), heavy('094J01A')]));
check('NTS: block letter, sheet number on G, map area on sheet 10\'s D', gridShape('blk', '094J16A', BLK, 12).labels[0].t === 'A' && gridShape('blk', '094J16A', BLK, 10).labels.length === 0 && gridShape('blk', '094J16G', BLK, 10).labels.some((l) => l.t === '16')
  && gridShape('blk', '094J10D', BLK, 9).labels.some((l) => l.t === '094J' && near(l.at, [S0, E0 - Wd])));

// ---------------------------------------------------------------- big squares, simplified outlines
check('squares: 1° x 2°, Alberta and BC only', JSON.stringify(gridCoarseOf(55.17, -118.8)) === '[55,-60]' && gridCoarseOk(55, -60) && !gridCoarseOk(47, -60) && !gridCoarseOk(55, -54) && GRID_FINE_ZOOM === 12);
check('squares: a view at zoom 9 is a few (16); a huge one none', gridCoarseFor(53.8, -122, 56.6, -114.5).length === 16 && gridCoarseFor(40, -150, 70, -100).length === 0, String(gridCoarseFor(53.8, -122, 56.6, -114.5).length));
const sb = simplify(BLK, 0.00025);
check('simplify: a block becomes its four corners (and still splits into the same units)', sb.length === 5 && JSON.stringify(quadSides(sb, 20, 1.5 * Math.cos(S0 * Math.PI / 180)).S.map((p) => p.map((v) => +v.toFixed(5)))) === JSON.stringify(bq.S), String(sb.length));
// A correction line jog (110 m) shows zoomed out; one under 30 m (half a pixel at zoom 11) may not.
const jog = [[55, -118], [55, -118.05], [55.001, -118.05], [55.001, -118.1], [55.09, -118.1], [55.09, -118], [55, -118]];
check('simplify: a 110 m jog is kept', simplify(jog, 0.00025).length === 7, JSON.stringify(simplify(jog, 0.00025)));

// ---------------------------------------------------------------- the services' answers -> rows
const row = (key, attributes, rings = [SEC.map(([la, lo]) => [lo, la])]) => featureLines({ attributes, geometry: { rings } }, GRID_SOURCES[key].row);
const abSec = row('ab-sec', { M: 6, TWP: 72, RGE: 6, SEC: 1 });
check('rows: an Alberta section, its outline kept to the metre', abSec.length === 1 && abSec[0].cls === 'sec' && abSec[0].name === '6-72-6-1' && decodeLine(abSec[0].line).length === 17 && abSec[0].s === 55.19983, JSON.stringify(abSec[0]).slice(0, 120));
check('rows: road allowance strips aren\'t asked for', GRID_SOURCES['ab-sec'].where === "RA = ' '");
check('rows: BC townships, sections and NTS blocks', row('bc-twp', { TOWNSHIP_ID: '084', RANGE_ID: '19', WEST_MERIDIAN_ID: '6' })[0].name === '6-84-19' && row('bc-sec', { TOWNSHIP_ID: '084', RANGE_ID: '19', WEST_MERIDIAN_ID: '6', SECTION_ID: '01' })[0].cls === 'prb-sec'
  && row('bc-nts', { GRID_ID: '094j16b' })[0].name === '094J16B');
check('rows: a row with its numbers missing is skipped', row('ab-sec', { M: 6, TWP: null, RGE: 6, SEC: 1 }).length === 0 && row('bc-nts', { GRID_ID: 'junk' }).length === 0);

// ---------------------------------------------------------------- drawing on a tile
{
  // Web Mercator the textbook way (y = ln tan(45° + lat/2)), to check the app's sums against.
  const merc = (lat, lon, z) => { const s = 256 * 2 ** z; return [(lon + 180) / 360 * s, (1 - Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) / Math.PI) / 2 * s]; };
  const [px, py] = merc(55.205, -118.78, 13), tx = Math.floor(px / 256), ty = Math.floor(py / 256), P = tileProjector(13, tx, ty);
  check('tile: a point lands where Web Mercator puts it, on its own tile', Math.abs(P.x(-118.78) - (px - tx * 256)) < 1e-6 && Math.abs(P.y(55.205) - (py - ty * 256)) < 1e-6 && P.x(-118.78) >= 0 && P.x(-118.78) < 256 && P.y(55.205) >= 0 && P.y(55.205) < 256, JSON.stringify([P.x(-118.78), P.y(55.205)]));
  check('tile: 90 px of margin is the right number of degrees', Math.abs(P.deg(256) - 360 / 2 ** 13) < 1e-12);
  check('tile: a box around some points', JSON.stringify(ptsBox(SEC)) === JSON.stringify([55.19983, -118.79478, 55.21427, -118.76941]), JSON.stringify(ptsBox(SEC)));
}

// ---------------------------------------------------------------- a fill, with a stand-in database
function fakeDb() {
  const rows = new Map(), seen = new Set(), changes = [], runs = [];
  const key = (p, id) => p + '/' + id;
  const client = {
    async query(sql, a = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (/^(begin|commit|rollback)$/.test(s)) return { rows: [] };
      if (s.startsWith('select id, removed_at is not null as removed from grid_cells where part')) return { rows: a[1].filter((id) => rows.has(key(a[0], id))).map((id) => ({ id, removed: !!rows.get(key(a[0], id)).removed_at })) };
      if (s.startsWith('insert into grid_seen (part, id)')) { a[1].forEach((id) => seen.add(key(a[0], id))); return { rows: [] }; }
      if (s.startsWith('delete from grid_seen where part')) { for (const k of [...seen]) if (k.startsWith(a[0] + '/')) seen.delete(k); return { rows: [] }; }
      if (s.startsWith('insert into grid_cells (part,')) { a[1].forEach((id, i) => { if (!rows.has(key(a[0], id))) rows.set(key(a[0], id), { part: a[0], id, cls: a[2][i], name: a[3][i], removed_at: null }); }); return { rows: [] }; }
      if (s.startsWith('update grid_cells set removed_at = null')) { a[1].forEach((id) => { rows.get(key(a[0], id)).removed_at = null; }); return { rows: [] }; }
      if (s.startsWith('insert into energy_changes')) {
        const kind = s.match(/select '(\w+)'/)[1];
        const [prov, source, ids, kinds] = s.includes("'removed'") ? [a[0], a[1], a[3], a[3].map(() => 'removed')] : [a[0], a[1], a[3], a[4]];
        ids.forEach((id, i) => changes.push({ kind, prov, id, change: kinds[i], source }));
        return { rows: [] };
      }
      const unseen = () => [...rows.values()].filter((r) => r.part === a[0] && !r.removed_at && !seen.has(key(r.part, r.id)));
      if (s.startsWith('select (select count(*) from grid_seen')) return { rows: [{ now: [...seen].filter((k) => k.startsWith(a[0] + '/')).length, gone: unseen().length }] };
      if (s.startsWith('update grid_cells l set removed_at = now()')) { const out = unseen(); out.forEach((r) => { r.removed_at = 'now'; }); return { rows: out.map((r) => ({ id: r.id })) }; }
      if (s.startsWith('insert into energy_runs')) { runs.push({ source: a[0], kind: a[1], prov: a[2], ok: !/false, \$5\)$/.test(s), counts: JSON.parse(a[4]) }); return { rows: [] }; }
      throw new Error('stand-in database does not know: ' + s.slice(0, 80));
    },
    release() {},
  };
  return { rows, seen, changes, runs, pool: { connect: async () => client, query: (s, a) => client.query(s, a) } };
}
function fakeKv() { const m = new Map(); return { get: async (k) => structuredClone(m.get(k)), set: async (k, v) => { m.set(k, structuredClone(v)); } }; }
// Each layer: n shapes, row numbers 1..n; shape i a small square east of the last. shift moves one of Alberta's sections.
function fakeServices({ n = 30, shift = false, bcDown = false } = {}) {
  let asked = 0;
  const fetchImpl = async (url) => {
    asked++;
    const u = new URL(url), p = u.searchParams, body = (j) => ({ ok: true, status: 200, json: async () => j });
    if (bcDown && u.host.includes('bc-er.ca')) return { ok: false, status: 503, json: async () => ({}) };
    const layer = u.pathname.match(/\/(\d+)\/query$/)[1], ab = u.host.includes('alberta.ca');
    if (p.get('outStatistics')) return body({ features: [{ attributes: { n, x: n + (shift ? 1 : 0) } }] });
    if (p.get('returnIdsOnly')) return body({ objectIds: Array.from({ length: n }, (_, i) => i + 1) });
    if (ab && layer === '18') check('fill: Alberta\'s sections asked for without their road allowances', p.get('where').startsWith("(RA = ' ') AND OBJECTID"));
    const [, a, b] = p.get('where').match(/OBJECTID >= (\d+) AND OBJECTID <= (\d+)/).map(Number);
    const feats = [];
    for (let i = a; i <= Math.min(b, n); i++) {
      const lon = -118 + i * 0.03 + (shift && i === 5 && layer === '18' ? 0.001 : 0), lat = 55;
      const ring = [[lon, lat], [lon, lat + 0.01], [lon - 0.02, lat + 0.01], [lon - 0.02, lat], [lon, lat]];
      const attributes = { 14: { M: 6, TWP: i, RGE: 1 }, 18: { M: 6, TWP: 1, RGE: 1, SEC: i }, 7: { TOWNSHIP_ID: String(i), RANGE_ID: '19', WEST_MERIDIAN_ID: '6' },
        8: { TOWNSHIP_ID: '084', RANGE_ID: '19', WEST_MERIDIAN_ID: '6', SECTION_ID: String(i) }, 4: { GRID_ID: `094J${String((i % 16) + 1).padStart(2, '0')}${'ABCDEFGHIJKL'[i % 12]}` } }[layer];
      feats.push({ attributes, geometry: { rings: [ring] } });
    }
    return body({ features: feats });
  };
  return { fetchImpl, asked: () => asked };
}
{
  const db = fakeDb(), kv = fakeKv(), logs = [], log = (m) => logs.push(m);
  let svc = fakeServices();
  let st = await refreshGrid(db.pool, kv, { log, fetchImpl: svc.fetchImpl });
  check('fill: every layer taken in one run', Object.keys(GRID_SOURCES).every((k) => st[k].filled) && db.rows.size === 150 && await gridFilled(kv), `${db.rows.size} ${JSON.stringify(Object.fromEntries(Object.entries(st).map(([k, v]) => [k, v.error || v.filled])))}`);
  check('fill: the first copy isn\'t written as changes, each run is', db.changes.length === 0 && db.runs.length === 5 && db.runs.every((r) => r.ok && r.kind === 'grid' && r.counts.first), JSON.stringify(db.runs[0]));
  check('fill: logged in plain words', logs.includes('goa-ats-sec: first fill, 30 sections') && logs.includes('bcer-grid-nts: first fill, 30 blocks'), logs.join(' | '));
  const asked = svc.asked();
  st = await refreshGrid(db.pool, kv, { log, fetchImpl: svc.fetchImpl, now: Date.now() + 2 * 86400e3 });
  check('fill: two days later nothing is even asked (checked weekly)', svc.asked() === asked);
  st = await refreshGrid(db.pool, kv, { log, fetchImpl: svc.fetchImpl, now: Date.now() + 8 * 86400e3 });
  check('fill: a week later, an unchanged layer is only checked', svc.asked() === asked + 5 && logs.filter((l) => /same as last time/.test(l)).length === 5);
  // A month later Alberta moved one section a little, and BC's server is down.
  svc = fakeServices({ shift: true, bcDown: true });
  st = await refreshGrid(db.pool, kv, { log, fetchImpl: svc.fetchImpl, now: Date.now() + 40 * 86400e3 });
  const ab = db.changes.filter((c) => c.source === 'goa-ats-sec');
  check('history: a moved section is one removed and one added, kind grid, Alberta', ab.length === 2 && ab.every((c) => c.kind === 'grid' && c.prov === 'ab') && ab.some((c) => c.change === 'added') && ab.some((c) => c.change === 'removed'), JSON.stringify(ab));
  check('history: the old outline is kept, marked removed', [...db.rows.values()].filter((r) => r.removed_at).length === 1 && db.rows.size === 151);
  const down = db.runs.filter((r) => !r.ok);
  check('history: BC down is on record as failed runs, and doesn\'t stop Alberta', down.length === 3 && down.every((r) => r.prov === 'bc' && /503/.test(r.counts.error)) && st['ab-sec'].version === '30:31:', JSON.stringify(down[0]));
  check('history: BC\'s copy is still whole while its server is down', [...db.rows.values()].filter((r) => r.part.startsWith('bc') && !r.removed_at).length === 90);
}

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
