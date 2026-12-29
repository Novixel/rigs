// Finding a site from pasted directions: the Dec 23 fixes.
// Road data: OpenStreetMap fixtures (ODbL, see the note in each file). The true site for each
// sheet is found by walking the named road itself (walk() below), not by the route follower.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildGraph, followDirections, haversine, overpass, ROADS_BUSY, roadAsk, knownTown, geocode } from '../public/follow.js';
import { parseDirections, stepIntent, normalizeDirections, sheetSaysMiles, reversedSheet, flipDirections, readingsToKm } from '../public/sites.js';
import { searchReach, followOnRoads, boxAround } from '../public/dirsearch.js';
import { cleanRoadAsk, roadsFor, unzipRoads } from '../server/roads.mjs';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  ' + detail : ''}`); if (!ok) failed++; };
const gz = (f) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${f}.json.gz`, import.meta.url))).toString());
const near = (a, b, km) => a && b && haversine(a, b) <= km;
const at = (p) => p && [p.lat, p.lon];

// ---------------------------------------------------------------- reading the sheet
{
  const st = parseDirections('frm GP take hiway43 west aprox 22 kms. rt on rge rd 92 north aprox 3 kms. lft into lse');
  const it = st.map((s) => stepIntent(s.text));
  check('shorthand: hiway43, aprox, kms', st.length === 3 && it[0].start === 'GP' && /^hwy 43$/i.test(it[0].onto) && st[0].km === 22, JSON.stringify(st));
  check('shorthand: rt, rge rd', it[1].side === 'right' && /^range rd 92$/i.test(it[1].onto) && st[1].km === 3 && it[1].heading === 'north');
  check('shorthand: lft into lse', it[2].side === 'left' && it[2].into);
  check('shorthand: rng rd, twnshp, hwy#', /range rd 64/i.test(normalizeDirections('RNG RD 64')) && /twp rd 710/i.test(normalizeDirections('twnshp rd 710'))
    && /hwy 43/.test(normalizeDirections('hwy#43')));
  check('spellings already known stay as typed', normalizeDirections('Right on Twp Rd 690 for 2.3 km') === 'Right on Twp Rd 690 for 2.3 km');
}
{
  check('km by default', distanceKm('go 5 then right') === 5 && distanceKm('left 7.5km') === 7.5 && distanceKm('right 800 m') === 0.8);
  check('"2 m" is a short km, not 2 metres', distanceKm('right 2 m to the lease') === 2);
  check('miles only when the sheet says so', !sheetSaysMiles('From GP take Hwy 43 west 22 km') && sheetSaysMiles('west 13.7 miles'));
  const mi = parseDirections('From GP take Hwy 43 west 13.7 miles, right on RR 92, go 2 then left into lease');
  check('miles: converted to km, bare numbers too', Math.abs(mi[0].km - 22.05) < 0.01 && Math.abs(mi[1].km - 3.219) < 0.01, JSON.stringify(mi.map((s) => [s.text, s.km])));
}
function distanceKm(text) { return parseDirections(text)[0]?.km ?? null; }
{
  const st = parseDirections('Hwy 43 turns into Hwy 2 for 30 km then right on RR 92 for 3 km');
  check('"turns into" is not a turn', st.length === 2 && stepIntent(st[0].text).onto === 'Hwy 43' && !stepIntent(st[0].text).into && st[0].km === 30, JSON.stringify(st));
}
{
  const rev = parseDirections('From the lease turn right on RR 92 and go south 3 km. Turn left on Hwy 43, approx 22 km back to GP');
  const r = reversedSheet(rev);
  check('reversed sheet spotted, town found', r && r.start === 'Grande Prairie');
  const flipped = parseDirections(flipDirections(rev, r.start)), fi = flipped.map((s) => stepIntent(s.text));
  check('flipped: from town, roads in the other order, sides swapped', fi[0].start === 'Grande Prairie' && fi[0].onto === 'Hwy 43' && flipped[0].km === 22
    && fi[1].side === 'right' && fi[1].onto === 'RR 92' && fi[1].heading === 'north' && flipped[1].km === 3 && fi[2].side === 'left' && fi[2].into, flipDirections(rev, r.start));
  check('normal sheets are not "reversed"', reversedSheet(parseDirections('From GP take Hwy 43 west 22 km, right on RR 92 north 3 km, left into lease')) === null
    && reversedSheet(parseDirections('Hwy 43 west 20 km, right on RR 64 5 km, left into lease')) === null);
}
check('search area covers the drive out of town', searchReach(parseDirections('From GP take Hwy 43 west 22 km, right on RR 92 north 3 km, left into lease')) >= 38);

// ---------------------------------------------------------------- the true site: walk a named road
function walk(osm, names, from, km, heading) {
  const want = (w) => names.some((n) => (typeof n === 'string' ? w.tags.name === n : n(w)));
  const key = (p) => p.lat.toFixed(7) + ',' + p.lon.toFixed(7);
  const adj = new Map(), pt = new Map();
  for (const w of osm.elements) {
    if (!w.geometry || !want(w)) continue;
    w.geometry.forEach((p, i) => {
      const k = key(p); pt.set(k, [p.lat, p.lon]);
      if (!adj.has(k)) adj.set(k, new Set());
      if (i) { const k0 = key(w.geometry[i - 1]); adj.get(k).add(k0); adj.get(k0).add(k); }
    });
  }
  let cur = [...pt.keys()].sort((a, b) => haversine(pt.get(a), from) - haversine(pt.get(b), from))[0];
  const seen = new Set([cur]), dir = { north: [1, 0], south: [-1, 0] }[heading];
  let done = 0;
  for (;;) {
    const nx = [...adj.get(cur)].filter((k) => !seen.has(k)).sort((a, b) => (pt.get(b)[0] - pt.get(a)[0]) * dir[0] + (pt.get(b)[1] - pt.get(a)[1]) * dir[1]);
    if (!nx.length) return pt.get(cur);
    const d = haversine(pt.get(cur), pt.get(nx[0]));
    if (done + d >= km) { const f = (km - done) / d, a = pt.get(cur), b = pt.get(nx[0]); return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]; }
    done += d; seen.add(nx[0]); cur = nx[0];
  }
}

// ---------------------------------------------------------------- Grande Prairie, west on Hwy 43
const gpOsm = gz('roads-gp-hwy43-west'), gp = buildGraph(gpOsm);
const GP = [55.1705, -118.7947], RR92 = [55.17013, -119.28220];
const site92 = walk(gpOsm, ['Range Road 92'], RR92, 3, 'north');
const find = (g, text, start) => followDirections(g, readingsToKm(parseDirections(text)), start, null);
{
  const r = find(gp, 'From GP take Hwy 43 west 22 km, right on RR 92 north 3 km, left into lease', GP);
  check('Hwy 43 west: km count from the highway turn, not the bypass', r.ok && near(at(r.pins[1]), RR92, 0.3) && Math.abs(r.pins[1].km - 22) < 1.5, JSON.stringify(r.pins) + r.notes);
  check('Hwy 43 west: star on the site', r.ok && near(r.end, site92, 1), JSON.stringify([r.end, site92]));
  check('Hwy 43 west: the start is on Hwy 43 west of town', r.pins[0] && r.pins[0].lon < -118.93 && r.pins[0].lat < 55.18, JSON.stringify(r.pins[0]));
}
{
  const r = find(gp, 'From GP take Hwy 43 west 31 km, right on RR 92 north 3 km, left into lease', GP);
  check('km counted from downtown (9 km too many): still RR 92', r.ok && near(r.end, site92, 1) && r.notes.some((n) => /not 31 km/.test(n)), JSON.stringify(r.pins) + r.notes);
}
{
  const r = find(gp, 'From Grande Prairie, Hwy 43 west approx 20 km, turn right on Range Road 92, go 3 km north, lease on left', GP);
  check('km point at RR 91, sheet says RR 92: RR 92 wins', r.ok && near(r.end, site92, 1), JSON.stringify(r.pins));
}
{
  const r = find(gp, 'From GP take Hwy 43 west 22 km, right on RR 99 north 3 km, left into lease', GP);
  check('no road with that number: warns which road it took', r.notes.some((n) => /no “RR 99” here/.test(n)), r.notes.join(' | '));
}
{
  const r = find(gp, 'From GP take Hwy 43 west 22 km, right on RR 92 north 3 km, left onto the lease road for 40 km', GP);
  check('a step that runs off the map: not ok (no star)', !r.ok && r.failedStep != null && r.notes.length > 0, JSON.stringify({ ok: r.ok, f: r.failedStep, n: r.notes }));
}
{
  // Tristan's own sheet (Dec 23, live site put it north of Dawson Creek). On every map we load, Jackfish
  // Lake Road stops 21 km in, ~23 km short of Del Rio Road: the right answer is the partial route, no star.
  const text = "Out of Chetwynd travel towards Hudson's Hope on Hwy 29 (Don Phillips way. When you get to the Jack Fish Lake Road go for approx. 47 kms and turn right onto the Del Rio go 1.5 km turn into";
  const st = parseDirections(text);
  check('"Out of Chetwynd": the start is Chetwynd', stepIntent(st[0].text).start === 'Chetwynd' && st.length === 3, JSON.stringify(st.map((s) => [s.text, s.km])));
  check('"outta" and "head out of" too', stepIntent(parseDirections('outta DC take hwy 49 east 20 km')[0].text).start === 'DC'
    && stepIntent(parseDirections('Head out of Fort St John on the Alaska Hwy')[0].text).start === 'Fort St John');
  const chet = buildGraph(gz('roads-chetwynd-jackfish'));
  const r = followDirections(chet, readingsToKm(st), [55.6957, -121.6394], null);
  const jl = r.pins[1];
  check('"Jack Fish Lake Road" is the map\'s "Jackfish Lake Road", taken at Hwy 29', jl && jl.road === 'Jackfish Lake Road' && near(at(jl), [55.7188, -121.5888], 0.3), JSON.stringify(r.pins));
  check('oilpatch towns need no place search', near(knownTown('Chetwynd'), [55.6957, -121.6394], 0.5) && near(knownTown('fort st. john'), knownTown('FSJ'), 0.01)
    && near(knownTown("Hudsons Hope, BC"), [56.026, -121.914], 0.5) && knownTown('Nowhere') === null);
  {
    const real = globalThis.fetch; let asked = 0;
    globalThis.fetch = async () => { asked++; throw new TypeError('Failed to fetch'); };
    const got = await geocode('Chetwynd', [55.9, -121.4]);
    let err = null; try { await geocode('Somewhere Unlisted', [55.9, -121.4]); } catch (e) { err = e; }
    globalThis.fetch = real;
    check('place search down: Chetwynd still found, others say so plainly', near(got, [55.6957, -121.6394], 0.5) && asked === 1 && /can.t be reached/.test(err?.message || ''));
  }
  check('Jackfish Lake Road runs out on the map: no star, says why', !r.ok && r.notes.some((n) => /ends on the map/.test(n)), JSON.stringify({ ok: r.ok, notes: r.notes }));
}

// ---------------------------------------------------------------- Dawson Creek
const dcOsm = gz('roads-dawson-creek-east'), dc = buildGraph(dcOsm);
const DC = [55.7596, -120.2353];
{
  const truth = walk(dcOsm, ['Road 221'], [55.7822592, -120.2790959], 4, 'north');
  const r = find(dc, 'From Dawson Creek take Hwy 97 north 3 km, right on Road 221 north 4 km, left into lease', DC);
  check('Hwy 97: not "Highway 97 Frontage Road"', r.pins[0] && !/frontage|service/i.test(r.pins[0].road), JSON.stringify(r.pins[0]));
  check('Hwy 97: star on the site', r.ok && near(r.end, truth, 1), JSON.stringify([r.end, truth, r.notes]));
}
{
  const truth = walk(dcOsm, ['Road 219', (w) => w.tags.name === 'Road 212' && w.tags.highway === 'tertiary'], [55.78126, -120.25054], 8, 'north');
  const r = find(dc, 'From Dawson Creek take Road 219 north 8 km, left into the lease', DC);
  check('Road 219: drives through the jog along Road 212', r.ok && near(r.end, truth, 1), JSON.stringify([r.end, truth, r.notes]));
}

// ---------------------------------------------------------------- loading roads
{
  const calls = [];
  let busy = 0;
  const fake = async (url) => { calls.push(url); return { ok: calls.length > 8, status: 504, text: async () => (calls.length > 8 ? '{"elements":[]}' : 'busy') }; };
  const r = await overpass('q', { fetchFn: fake, onBusy: () => busy++, pauses: [0, 0] });
  check('road server busy: goes round the mirrors again, then works', Array.isArray(r.osm.elements) && busy === 2 && calls.length === 9);
  let err = null;
  try { await overpass('q', { fetchFn: async () => ({ ok: false, status: 504, text: async () => '' }), pauses: [0, 0] }); } catch (e) { err = e; }
  check('road server busy every time: a plain-words error', err?.busy && err.message === ROADS_BUSY);
}
{
  const a = roadAsk([55.0123, -119.5432, 55.3333, -118.1111], [55.1705, -118.7947], [55.1705, -118.7947]);
  check('road areas snap to a grid (same town, same question)', a.box.join() === '55,-119.56,55.34,-118.1' && a.start.join() === '55.17,-118.795');
  check('road cache: asks are checked', cleanRoadAsk(a) && !cleanRoadAsk({ ...a, box: [40, -80, 70, -50] }) && !cleanRoadAsk({ ...a, start: [10, 10] }) && !cleanRoadAsk({ box: 'x' }));
  const rows = new Map(), sql = [];
  const pool = { async query(q, v) {
    sql.push(q);
    if (/^update road_cache/.test(q)) { const b = rows.get(v[0]); return { rows: b ? [{ body: b }] : [] }; }
    if (/^insert into road_cache/.test(q)) rows.set(v[0], v[1]);
    return { rows: [] };
  } };
  let fetched = 0;
  const fetchFn = async () => { fetched++; return { ok: true, text: async () => '{"elements":[{"type":"way"}]}' }; };
  const one = await roadsFor(pool, cleanRoadAsk(a), { fetchFn });
  const two = await roadsFor(pool, cleanRoadAsk(a), { fetchFn });
  check('road cache: fetched once, then from the database', fetched === 1 && !one.cached && two.cached && unzipRoads(two.gz).elements.length === 1);
}
{
  // followOnRoads loads Alberta's numbered roads with OSM from the start, and its lease roads only when needed.
  const asked = [];
  const r = await followOnRoads({ start: GP, dest: null, steps: readingsToKm(parseDirections('From GP take Hwy 43 west 22 km, right on RR 92 north 3 km, left into lease')),
    box: boxAround(GP, 40), osm: async () => gpOsm, ab: async (box, kind) => { asked.push(kind); return []; } });
  check('Alberta roads loaded with OSM, lease roads not needed', r.ok && asked.join() === 'main');
}

// ---------------------------------------------------------------- Fox Creek (Dec 28): a real sheet
// Benbow Road runs out at a T by the Kaybob gas plant, the sheet's "McCorkles Road" has no name on
// either map, the fork is "Stay right at 2.5km", and two distances have no leading zero. The site:
// the end of the lease road at HWN's 05-11-061-20W5 pad (licence 0526800), traced by hand on the map.
{
  const FOX = 'From Fox Creek head south on the Benbow Road  ( smoke lake campground road) for 7.8km. Follow detour around plant and travel 7.1km turn right onto McCorkles Road. Stay right at 2.5km and travel 4.5km. Turn left for .8km. Turn right for 1.6km. Turn left for .3km. Turn left into location for 1 km.';
  const SITE_FOX = [54.2593, -116.8961], FOX_CREEK = [54.4062, -116.8005];
  const st = readingsToKm(parseDirections(FOX)), it = st.map((x) => stepIntent(x.text));
  check('fox: ".8km" and ".3km" are 0.8 and 0.3 km', st[3].km === 0.8 && st[5].km === 0.3, JSON.stringify(st.map((x) => x.km)));
  check('fox: "head south on the Benbow Road" is on Benbow Road', it[0].onto === 'Benbow Road' && it[0].heading === 'south' && st[0].km === 14.9);
  check('fox: "Stay right at 2.5km and travel 4.5km" is a fork 2.5 km along McCorkles, then 2 km more',
    st.length === 7 && it[1].onto === 'McCorkles Road' && st[1].km === 2.5 && it[2].fork && it[2].side === 'right' && st[2].km === 2, JSON.stringify(st.map((x) => [x.text, x.km])));
  check('fox: "turn left" is not a fork', !it[3].fork && !stepIntent('keep straight on Gold rd').fork && stepIntent('keep left at the Y').fork);
  const osm = gz('roads-fox-creek-kaybob'), ab = gz('ab-roads-fox-creek-kaybob').features;
  const r = await followOnRoads({ start: FOX_CREEK, dest: null, steps: st, box: boxAround(FOX_CREEK, 40), osm: async () => osm, ab: async () => ab });
  check('fox: found past the end of Benbow Road, to the lease road at 05-11-061-20W5', r.ok && near(r.end, SITE_FOX, 0.3), JSON.stringify({ ok: r.ok, end: r.end, notes: r.notes }));
  check('fox: the turn onto McCorkles is the one south of the plant', near(at(r.pins[1]), [54.3017, -116.8442], 0.3) && near(at(r.pins[2]), [54.2809, -116.8465], 0.3), JSON.stringify(r.pins));
  // The sheet as the old reader saw it: three steps with no distance, and a reading that wandered
  // back into Fox Creek and called it the site. Not a ★ any more.
  const old = [
    { text: 'From Fox Creek head south on the Benbow Road for 7.8km. Follow detour around plant and travel 7.1km', km: 14.9 },
    { text: 'turn right onto McCorkles Road.', km: null }, { text: 'Stay right', km: 7 }, { text: 'Turn left', km: null },
    { text: 'Turn right for 1.6km.', km: 1.6 }, { text: 'Turn left', km: null }, { text: 'Turn left into location for 1 km.', km: 1 }];
  const bad = await followOnRoads({ start: FOX_CREEK, dest: null, steps: old, box: boxAround(FOX_CREEK, 40), osm: async () => osm, ab: async () => ab });
  check('fox: steps with no distance that only fit by guessing are not a found site', !bad.ok && bad.unsure, JSON.stringify({ ok: bad.ok, end: bad.end, notes: bad.notes }));
  // A reading that drives 20 km and ends back where it started is not the site either.
  const N = (km) => 55 + km / 111.2, E = (km) => -118 + km / (111.32 * Math.cos(55 * Math.PI / 180));
  // Each road runs on a little past its corner, so every turn is a real junction.
  const way = (pts) => ({ type: 'way', tags: { highway: 'unclassified' }, geometry: pts.map(([y, x]) => ({ lat: N(y), lon: E(x) })) });
  const loop = { elements: [
    way([[-1, 0], [0, 0], [2, 0], [4, 0], [6, 0], [8, 0], [10, 0], [11, 0]]),
    way([[10, -1], [10, 0], [10, 1], [10, 2], [10, 3], [10, 4], [10, 5], [10, 6]]),
    way([[11, 5], [10, 5], [8, 5], [6, 5], [4, 5], [2, 5], [0, 5], [-1, 5]]),
    way([[0, 6], [0, 5], [0, 4], [0, 3], [0, 2], [0, 1.5]]),
  ] };
  const round = followDirections(buildGraph(loop), parseDirections('North 10 km, right 5 km, right 10 km, right 4 km'), [N(0), E(0)], null);
  check('a route that ends back at its start is not a found site', !round.ok && round.unsure, JSON.stringify({ ok: round.ok, notes: round.notes }));
}

process.exit(failed ? 1 : 0);
