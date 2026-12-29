// Auto-pins: drive typed directions along OpenStreetMap roads and drop a pin at each turn.
//
// Directions name roads by local nicknames ("BA road", "Cabin rd") that no map knows, so we
// do not look roads up by name. We follow the steps the way a driver would: stay on the road,
// count the km, and take a turn on the stated side near the stated reading. Names that a map
// does know (Hwy 49, RR 115) only add confidence. Every plausible way of reading the steps is
// kept (beam search) and the winner is the one that also ends at the saved site.
//
// Pure functions (buildGraph, followDirections) run in Node for tests; fetchRoads and
// geocode are the browser side. Road data: © OpenStreetMap contributors (ODbL).

import { stepIntent } from './sites.js';

const R = 6371.0088, rad = Math.PI / 180;
/** Great-circle distance in km between [lat, lon] pairs. */
export function haversine(a, b) {
  const dl = (b[0] - a[0]) * rad, dn = (b[1] - a[1]) * rad;
  const h = Math.sin(dl / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dn / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
function bearing(a, b) {
  const y = Math.sin((b[1] - a[1]) * rad) * Math.cos(b[0] * rad);
  const x = Math.cos(a[0] * rad) * Math.sin(b[0] * rad) - Math.sin(a[0] * rad) * Math.cos(b[0] * rad) * Math.cos((b[1] - a[1]) * rad);
  return (Math.atan2(y, x) / rad + 360) % 360;
}
/** Signed turn from heading a to heading b: + is right, - is left. */
const turnOf = (a, b) => ((b - a + 540) % 360) - 180;
const COMPASS = { north: 0, east: 90, south: 180, west: 270 };

// ------------------------------------------------------------------ graph
const SKIP_SERVICE = /^(parking_aisle|driveway|drive-through|emergency_access)$/;

/**
 * Overpass JSON (ways with `out geom`) -> routable graph. Shared nodes have identical
 * coordinates, so the coordinate is the node key.
 * A small roundabout becomes one node at its centre: a driver goes "straight through" it, and
 * as a ring of one-way pieces it would look like the end of the road.
 */
export function buildGraph(osm) {
  const lat = [], lon = [], adj = [], ways = [], ids = new Map();
  const key = (p) => p.lat.toFixed(7) + ',' + p.lon.toFixed(7);
  const usable = (w) => w.type === 'way' && w.tags?.highway && Array.isArray(w.geometry) && w.geometry.length >= 2
    && !SKIP_SERVICE.test(w.tags.service || '') && w.tags.area !== 'yes';
  const isRing = (w) => /^(roundabout|circular)$/.test(w.tags?.junction || '');
  const els = (osm?.elements || []).filter(usable);
  // ---- roundabouts: join ring pieces that share a node, then map all their nodes to one centre
  const rings = els.filter(isRing), parent = rings.map((_, i) => i), owner = new Map();
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  rings.forEach((w, i) => w.geometry.forEach((p) => {
    const k = key(p), o = owner.get(k);
    if (o == null) owner.set(k, i); else parent[find(i)] = find(o);
  }));
  const groups = new Map();
  rings.forEach((w, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(...w.geometry); });
  const centre = new Map();   // node key -> index of the roundabout's centre node
  for (const pts of groups.values()) {
    const la = pts.reduce((a, p) => a + p.lat, 0) / pts.length, lo = pts.reduce((a, p) => a + p.lon, 0) / pts.length;
    if (pts.some((p) => haversine([la, lo], [p.lat, p.lon]) > 0.15)) continue;   // a big traffic circle stays a road
    const i = lat.length; lat.push(la); lon.push(lo); adj.push([]);
    for (const p of pts) centre.set(key(p), i);
  }
  const node = (p) => {
    const k = key(p);
    const c = centre.get(k);
    if (c != null) return c;
    let i = ids.get(k);
    if (i == null) { i = lat.length; ids.set(k, i); lat.push(p.lat); lon.push(p.lon); adj.push([]); }
    return i;
  };
  for (const w of els) {
    const t = w.tags;
    if (isRing(w) && centre.has(key(w.geometry[0]))) continue;
    const wi = ways.length;
    ways.push({ name: t.name || '', alt: [t.alt_name, t.official_name, t.old_name, t.local_name].filter(Boolean).join(';'), ref: t.ref || '', cls: t.highway.replace('_link', '') });
    let prev = node(w.geometry[0]);
    for (let k = 1; k < w.geometry.length; k++) {
      const cur = node(w.geometry[k]);
      if (cur === prev) continue;
      const km = haversine([lat[prev], lon[prev]], [lat[cur], lon[cur]]);
      adj[prev].push({ to: cur, km, way: wi });
      adj[cur].push({ to: prev, km, way: wi });
      prev = cur;
    }
  }
  return { lat, lon, adj, ways };
}

const P = (g, i) => [g.lat[i], g.lon[i]];
const edge = (g, a, b) => g.adj[a].find((e) => e.to === b);
const wayLabel = (w) => w.name || (w.ref ? `Hwy ${w.ref}` : '');

/** Heading from node a toward b, measured ~60 m out so short kinks at junctions don't count. */
function headingOut(g, a, b, reach = 0.06) {
  let pv = a, cur = b, d = edge(g, a, b)?.km || 0;
  while (d < reach && g.adj[cur].length === 2) {
    const nx = g.adj[cur][0].to === pv ? g.adj[cur][1] : g.adj[cur][0];
    d += nx.km; pv = cur; cur = nx.to;
  }
  return bearing(P(g, a), P(g, cur));
}

/** Point `dist` km along the road from a toward b (used to place a pin just past a turn). */
function pointAlong(g, a, b, dist) {
  let pv = a, cur = b, d = 0;
  for (let guard = 0; guard < 400; guard++) {
    const e = edge(g, pv, cur);
    if (d + e.km >= dist) { const f = (dist - d) / e.km; return [g.lat[pv] + (g.lat[cur] - g.lat[pv]) * f, g.lon[pv] + (g.lon[cur] - g.lon[pv]) * f]; }
    d += e.km;
    const next = continuation(g, pv, cur);
    if (!next) return P(g, cur);
    pv = cur; cur = next.to;
  }
  return P(g, cur);
}

/**
 * Which way "staying on this road" goes at node cur when arriving from pv, or null at a road end / T.
 * prefer: the road being followed, when a short stretch has another name ("Road 219" through a
 * piece named "Road 212"): a branch back onto it wins.
 */
function continuation(g, pv, cur, prefer = '') {
  const opts = g.adj[cur].filter((e) => e.to !== pv);
  if (!opts.length) return null;
  if (opts.length === 1 && g.adj[cur].length <= 2) return opts[0];
  const inB = bearing(P(g, pv), P(g, cur));
  const inWay = g.ways[edge(g, pv, cur)?.way];
  const inName = inWay ? wayLabel(inWay) : '';
  let best = null, bestScore = Infinity, gentle = null, ga = Infinity, ga2 = Infinity;
  for (const e of opts) {
    const a = Math.abs(turnOf(inB, headingOut(g, cur, e.to)));
    if (a < ga) { ga2 = ga; ga = a; gentle = e; } else if (a < ga2) ga2 = a;
    const w = g.ways[e.way];
    const back = !!prefer && prefer !== inName && sameRoad(prefer, w);
    const same = inName && wayLabel(w) === inName;
    if (a > (back ? 80 : same ? 75 : 50)) continue;
    const s = a - (back ? 90 : same ? 40 : 0);
    if (s < bestScore) { bestScore = s; best = e; }
  }
  // A Y on an unnamed lease road (one branch 53° left, the other 67° right): no branch is
  // straight, but the road goes on. Keep to the clearly gentler branch.
  if (!best && !inName && ga <= 70 && ga2 - ga >= 10) return gentle;
  return best;
}

/**
 * Drive along the road starting on edge from->to, calling onJunction at every junction passed
 * with the km driven so far. Stops past maxKm or at the end of the road.
 * Returns the trail of nodes (shared, append-only).
 */
function drive(g, from, to, maxKm, onJunction, everyNode = false, stay = null) {
  const trail = [from, to];
  let pv = from, cur = to, km = edge(g, from, to).km;
  // "Hwy 49 ... to BA road": the next turn is off Hwy 49, so look for it only while on Hwy 49.
  if (stay && !sameRoad(stay, g.ways[edge(g, from, to).way])) stay = null;
  let offStay = 0;
  // The road being followed, and how far we've been off it (a short piece under another name).
  let follow = wayLabel(g.ways[edge(g, from, to).way]), offKm = 0;
  for (let guard = 0; guard < 20000 && km <= maxKm; guard++) {
    if (everyNode || g.adj[cur].length > 2) onJunction(cur, pv, km, trail.length);
    const next = continuation(g, pv, cur, follow);
    // Road 219 meets Road 212 at a T and carries on 250 m along it: drive the jog, the way a
    // driver following "Road 219" would, instead of stopping at the T.
    if (g.adj[cur].length > 2) {
      const label = follow || wayLabel(g.ways[edge(g, pv, cur).way]);
      if (label && (!next || !sameRoad(label, g.ways[next.way]))) {
        const jog = jogPath(g, pv, cur, label);
        if (jog) {
          let a = cur;
          for (const b of jog.path) { km += edge(g, a, b).km; trail.push(b); pv = a; a = b; }
          cur = a;
          continue;
        }
      }
    }
    if (!next || trail.length > 2 && next.to === trail[trail.length - 3]) break;
    km += next.km; pv = cur; cur = next.to; trail.push(cur);
    // A new name for more than a jog's length: that is the road now ("17 Street" becomes "Road 219").
    const w = g.ways[next.way], label = wayLabel(w);
    if (!follow) { follow = label; offKm = 0; } else if (sameRoad(follow, w)) offKm = 0;
    else if ((offKm += next.km) > (label ? JOG_KM : 2)) { follow = label; offKm = 0; }
    if (stay) { if (sameRoad(stay, w)) offStay = 0; else if ((offStay += next.km) > JOG_KM) break; }
  }
  return { trail, km, end: cur, pv };
}

const DETOUR_COST = 1;   // a reading that carried on past the end of the road
/**
 * drive(), but when the road ends (a T, or a dead end) before the km run out, carry on along the
 * shortest roads from there: "south on Benbow Road for 7.8km. Follow detour around plant and
 * travel 7.1km" is one leg on the sheet, and Benbow Road ends at a T by the plant. Every junction
 * the km could still reach that way is a place the next turn could be.
 * onJunction(j, pv, km, tlen, run, extra): run.trail is the trail to j (once drive() returns, for
 * the plain run), extra what carrying on cost.
 */
function driveOn(g, from, to, maxKm, lo, onJunction, stay = null) {
  const run = { trail: null };
  const r = drive(g, from, to, maxKm, (j, pv, km, tlen) => onJunction(j, pv, km, tlen, run, 0), false, stay);
  run.trail = r.trail;
  if (r.km >= lo || r.km >= maxKm) return run;
  // Where it ended. A dead end is often a track that went straight on where the road bent: back
  // up to the last junction. Anything else (it stopped at a U-turn) isn't a road running out.
  let k = r.trail.length - 1, kmAt = r.km;
  if (g.adj[r.end].length === 1) {
    while (k > 1 && g.adj[r.trail[k]].length <= 2) { kmAt -= edge(g, r.trail[k - 1], r.trail[k]).km; k--; }
    if (k <= 1 || g.adj[r.trail[k]].length <= 2) return run;
  } else if (continuation(g, r.pv, r.end)) return run;
  const at = r.trail[k], back = r.trail[k - 1], deadEnd = r.trail[k + 1] ?? -1;
  // Shortest roads out from there (not back the way it came), as far as the km left reach.
  const dist = new Map([[at, 0]]), via = new Map(), done = new Set();
  const hk = [0], hv = [at];
  const push = (d, v) => { let i = hk.length; hk.push(d); hv.push(v); while (i > 0) { const p = (i - 1) >> 1; if (hk[p] <= d) break; hk[i] = hk[p]; hv[i] = hv[p]; i = p; } hk[i] = d; hv[i] = v; };
  const pop = () => { const d = hk[0], v = hv[0], ld = hk.pop(), lv = hv.pop(); if (hk.length) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= hk.length) break; if (c + 1 < hk.length && hk[c + 1] < hk[c]) c++; if (hk[c] >= ld) break; hk[i] = hk[c]; hv[i] = hv[c]; i = c; } hk[i] = ld; hv[i] = lv; } return [d, v]; };
  const left = maxKm - kmAt, prefix = r.trail.slice(0, k + 1);
  while (hk.length) {
    const [d, j] = pop();
    if (done.has(j) || d > left) continue;
    done.add(j);
    if (j !== at && g.adj[j].length > 2 && kmAt + d >= lo) {
      const path = [];
      for (let x = j; x !== at; x = via.get(x)) path.push(x);
      const trail = prefix.concat(path.reverse());
      onJunction(j, via.get(j), kmAt + d, trail.length, { trail }, DETOUR_COST);
    }
    for (const e of g.adj[j]) {
      if (j === at && (e.to === back || e.to === deadEnd)) continue;
      const nd = d + e.km;
      if (nd <= left && nd < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, nd); via.set(e.to, j); push(nd, e.to); }
    }
  }
  return run;
}

/** Is this way the road called label ("Road 219", "Spirit River Highway")? */
function sameRoad(label, w) { return wayLabel(w) === label || nameCost(label, w) < 0; }

const JOG_KM = 0.3;
/**
 * At a T (or where the straight road changes name), does the same road carry on within 300 m to
 * one side, in the same direction? Returns { path: [nodes after cur ...], km } or null.
 */
function jogPath(g, pv, cur, label) {
  const inB = bearing(P(g, pv), P(g, cur));
  let best = null;
  for (const e0 of g.adj[cur]) {
    if (e0.to === pv || sameRoad(label, g.ways[e0.way])) continue;
    const a0 = Math.abs(turnOf(inB, headingOut(g, cur, e0.to)));
    if (a0 < 50 || a0 > 130) continue;   // a jog goes off sideways, then back
    let p = cur, c = e0.to, d = e0.km;
    const path = [c];
    for (let guard = 0; guard < 60 && d <= JOG_KM; guard++) {
      for (const e of g.adj[c]) {
        if (e.to === p || !sameRoad(label, g.ways[e.way])) continue;
        if (Math.abs(turnOf(inB, headingOut(g, c, e.to))) > 35) continue;
        if (!best || d + e.km < best.km) best = { path: [...path, e.to], km: d + e.km };
      }
      const nx = continuation(g, p, c);
      if (!nx) break;
      d += nx.km; p = c; c = nx.to; path.push(c);
    }
  }
  return best;
}

// ------------------------------------------------------------------ road names
/** "Hwy 49" / "highway 49" -> {kind:'hwy', num:'49'}; "BA road" -> {words:['ba']} */
export function roadKey(s) {
  const t = String(s || '').toLowerCase();
  const m = t.match(/\b(hwy|highway|rr|range\s*r(?:oa)?d|twp|twp\s*rd|township\s*r(?:oa)?d|road|rd)\s*#?\s*(\d+[a-z]?)\b/);
  if (m) {
    const k = m[1].replace(/\s+/g, '');
    const kind = /^(hwy|highway)$/.test(k) ? 'hwy' : /^(rr|range)/.test(k) ? 'rr' : /^(twp|township)/.test(k) ? 'twp' : 'road';
    return { kind, num: m[2], words: [] };
  }
  const words = t.replace(/\bcreek\b/g, 'ck').replace(/'s\b/g, 's')
    .replace(/\b(road|rd|hwy|highway|trail|lane|ln|ave|avenue|street|st|drive|dr|fsr|lease|access|the|gravel|paved|pavement|dirt|main|haul|hauling)\b/g, ' ').match(/[a-z0-9]+/g) || [];
  return { kind: null, num: null, words };
}

// What crews call a road -> what the map (or the sign) calls it. Field notes, Grande Prairie area.
// Each entry: [pattern for the crew's name, the name to look for].
export const ROAD_ALIASES = [
  [/\bpaul'?s\s+cut[\s-]*across\b/i, 'Two Lakes Cut Across'],
  [/^(?:the\s+)?pincher(?:\s+(?:road|rd))?$/i, 'Penny Pincher'],
  [/^canfor(?:\s+(?:road|rd))?$/i, 'Canfor 2000 Rd'],
  [/^gold\s+(?:road|rd)$/i, 'Gold Ck Rd'],
];
/** Every name a road might go by: as typed, plus its alias. */
export function roadNames(onto) {
  const t = String(onto || '').trim();
  const out = [t];
  for (const [re, to] of ROAD_ALIASES) if (re.test(t)) out.push(to);
  return out;
}

// "Highway 97 Frontage Road", "Highway 43 Service Road": beside the highway, not the highway.
const SIDE_ROAD = /\b(?:frontage|service)\s+(?:road|rd)\b/i;

/** -2 the map names this road the same, +1 the map has a clearly different name, 0 can't tell. */
function nameCost(onto, w) {
  if (!onto) return 0;
  const names = roadNames(onto);
  return names.length === 1 ? nameCost1(onto, w) : Math.min(...names.map((n) => nameCost1(n, w)));
}
function nameCost1(onto, w) {
  const want = roadKey(onto);
  const names = [w.name, ...w.alt.split(';')].filter(Boolean);
  if (want.num) {
    if (!SIDE_ROAD.test(onto) && names.some((nm) => SIDE_ROAD.test(nm))) return 1;
    // ref is "49", "BC 49", "AB 49", "2;49"; names are "Range Road 115", "Township Road 790"
    const nums = new Set(w.ref.split(';').map((r) => r.match(/(\d+[a-z]?)\s*$/i)?.[1]?.toLowerCase()).filter(Boolean));
    for (const nm of names) { const k = roadKey(nm); if (k.num && (k.kind === want.kind || k.kind === 'road' || want.kind === 'road')) nums.add(k.num.toLowerCase()); }
    if (nums.has(want.num.toLowerCase())) return -2;
    return nums.size ? 1 : 0;
  }
  if (!want.words.length || !names.length) return 0;
  // "Jack Fish Lake Road" is the map's "Jackfish Lake Road": the same letters, spaced differently.
  const joined = want.words.join('');
  return names.some((nm) => { const k = roadKey(nm).words; return want.words.every((x) => k.includes(x)) || k.join('') === joined; })
    ? -1.5 : 0.3;   // nicknames are common: small penalty
}

// ------------------------------------------------------------------ the search
const BEAM = 600;
const WIDE_BEAM = 8000;   // after a step with no distance, many readings tie: keep them for the next step to sort out
const UNKNOWN_KM = 90;   // how far to look for a turn when the step gives no distance

const sigma = (L) => 0.08 * L + 0.12;   // odometer error we accept: ~8% plus 120 m
const LEASE_UNMAPPED = 1.5;   // what a lease road missing from the map costs (a mapped turn ~1.2 sigma off costs the same)

/**
 * Follow route steps from a start point and return a pin for each step.
 * @param g      graph from buildGraph
 * @param steps  [{ text, km }] as stored on a site (stepIntent reads the turn from text)
 * @param start  [lat, lon] where step 1 begins (a town centre is fine)
 * @param dest   [lat, lon] of the site, or null to find it: then the site is where the last step's km run out
 * @returns {{ ok: boolean, pins: ({lat:number, lon:number, km:number, road:string}|null)[],
 *   line: [number, number][], endKm: number, endGap: number, failedStep: number|null,
 *   notes: string[], alternatives: number }}
 */
export function followDirections(g, steps, start, dest, { debug } = {}) {
  const intents = steps.map((s) => ({ ...stepIntent(s.text), km: s.km ?? stepIntent(s.text).km }));
  const n = intents.length;
  if (!n) return fail('There are no steps to follow.');
  // Remaining known km after step i (null if some step on the way has no distance) - used to
  // drop readings that can no longer reach the site.
  const restKm = intents.map((_, i) => intents.slice(i).every((x, j) => x.km != null || i + j === n - 1)
    ? intents.slice(i).reduce((a, x) => a + (x.km || 0), 0) : null);

  // ---- step 1: get on the road near the start
  const first = intents[0];
  let seeds = [];
  const near = [];
  for (let i = 0; i < g.lat.length; i++) {
    if (!g.adj[i].length) continue;
    const d = haversine(start, P(g, i));
    if (d < 12) near.push([d, i]);
  }
  near.sort((a, b) => a[0] - b[0]);
  // "From GP take Hwy 43 west 20 km": the km count from where you turn onto Hwy 43, and that is
  // where the shortest drive from town meets it (west on 100 Ave), not the point of Hwy 43 that is
  // nearest town as the crow flies (the bypass, 7 km north). So: road distances from the start,
  // and every place the named road is first reached from another road is a possible turn onto it.
  let fromStart = null;
  if (first.onto && near.length) {
    const reach = fromStart = roadDistances(g, near);
    const onNamed = (i) => g.adj[i].some((e) => nameCost(first.onto, g.ways[e.way]) < 0);
    const entries = [];
    for (let i = 0; i < g.lat.length; i++) {
      if (!(reach.dist[i] < 40) || !onNamed(i)) continue;
      const via = reach.via[i];
      if (via < 0 || nameCost(first.onto, g.ways[via]) >= 0) entries.push([reach.dist[i], i]);
    }
    entries.sort((a, b) => a[0] - b[0]);
    seeds = entries.slice(0, 40);
    if (seeds.length) seeds.named = true;
  }
  if (!seeds.length) {
    // "From Dawson Creek ..." with no road named: crews leave town on a main road, so start
    // on any main road within a few km, plus the streets right at the start point.
    const MAIN = /^(motorway|trunk|primary|secondary|tertiary)$/;
    // A few points per main road (not just the nearest junctions, which are all downtown).
    const perRoad = new Map(), main = [];
    for (const [d, i] of near) {
      if (d > 6 || g.adj[i].length < 2) continue;
      const w = g.adj[i].map((e) => g.ways[e.way]).find((x) => MAIN.test(x.cls));
      if (!w) continue;
      const k = wayLabel(w) || w.cls;
      const c = perRoad.get(k) || 0;
      if (c < 3) { perRoad.set(k, c + 1); main.push([d, i]); }
    }
    seeds = [...near.filter(([d]) => d < 1).slice(0, 15), ...main.slice(0, 90)];
  }
  if (!seeds.length && near.length) seeds = near.slice(0, 5);
  let states = [];
  const d0 = seeds.named ? seeds[0][0] : 0;
  for (const [d, i] of seeds) {
    for (const e of g.adj[i]) {
      if (seeds.named && nameCost(first.onto, g.ways[e.way]) >= 0) continue;   // along the named road only
      // A named road's heading is read over its first km: Benbow Road leaves Fox Creek north-west
      // for about 600 m, through a junction, before it bends round to the south.
      // ("Head south on Benbow Road": it runs west-south-west for its first 3 km. On a named road the
      // heading only has to pick which way along it, so it gets more room.)
      const out = seeds.named ? bearing(P(g, i), pointAlong(g, i, e.to, 3)) : headingOut(g, i, e.to);
      if (first.heading && Math.abs(turnOf(COMPASS[first.heading], out)) > (seeds.named ? 100 : 60)) continue;
      states.push({ node: i, to: e.to, cost: seeds.named ? 0.3 * (d - d0) : d * 0.3, odo: 0, parent: null, pin: pinFor(g, i, e.to, first.km),
        road: wayLabel(g.ways[e.way]), trail: null, step: 0, d0: seeds.named ? d : null,
        nameMiss: !!(first.onto && roadKey(first.onto).num && !seeds.named) });
    }
  }
  if (!states.length) return fail('No mapped road near the start. Set the start point on the map.', 0);

  // ---- each later step: drive the previous step's km, then turn
  let failedStep = null, last = n - 1;
  for (let s = 1; s < n; s++) {
    const L = intents[s - 1].km, want = intents[s];
    const lo = L != null ? Math.max(0, L - 2.5 * sigma(L)) : 0;
    const hi = L != null ? L + 2.5 * sigma(L) : UNKNOWN_KM;
    // "Right on RR 92": range roads, township roads and highways are signed. Turn at the road with
    // that number wherever it is; the km only choose between roads that have it. Look further
    // than the km say, so an odometer (or a count from town) that is well off still finds it.
    // A road named by its name ("Jackfish Lake Road") counts the same, when the map has a road called that.
    const signed = !!(want.onto && (roadKey(want.onto).num || g.ways.some((w) => nameCost(want.onto, w) < 0)));
    // Km count along the road this step is on, from its turn: a numbered road the last step named.
    const prevOnto = s === 1 ? first.onto : intents[s - 1].onto;
    const stayOn = prevOnto && roadKey(prevOnto).num && !intents[s - 1].straight ? prevOnto : null;
    const far = signed ? (L != null ? Math.max(hi, 1.6 * L + 8) : UNKNOWN_KM) : hi;
    const next = new Map();
    // A km count that started too early: the shortest way from town reaches this point without
    // driving the first road from where this reading joined it, so it isn't the crew's route.
    const detour = (st, j, km) => st.d0 != null && fromStart && fromStart.dist[j] < Infinity && st.d0 + km - fromStart.dist[j] > Math.max(0.8, 0.08 * km);
    for (const st of states) {
      let seen = 0;
      const made = [];
      const keep = (v) => {
        const key = v.node + '>' + v.to;
        const prev = next.get(key);
        if (!prev || v.cost < prev.cost) { next.set(key, v); made.push(v); }
      };
      if (want.straight) {
        // "Continue straight on 11-15 access for 3 km": no turn. The step starts where the last
        // one's km run out, on the same road, whatever the map calls it from there.
        const run = drive(g, st.node, st.to, hi, (j, pv, km, tlen) => {
          if (km < lo || detour(st, j, km)) return;
          const e = continuation(g, pv, j);
          if (!e) return;
          if (dest && restKm[s] != null && haversine(P(g, j), dest) > restKm[s] * 1.3 + 1.5) return;
          const cost = st.cost + (L != null ? ((km - L) / sigma(L)) ** 2 : 0) + Math.min(0, nameCost(want.onto, g.ways[e.way]));
          keep({ node: j, to: e.to, cost, odo: st.odo + km, parent: st, trail: { run: null, len: tlen }, step: s,
            pin: pinFor(g, j, e.to, want.km), road: wayLabel(g.ways[e.way]), legKm: km });
        }, true);
        for (const v of made) v.trail.run = run.trail;
        continue;
      }
      const run = driveOn(g, st.node, st.to, far, lo, (j, pv, km, tlen, run, extra) => {
        // (Once past the end of the named road, the shortest way from town can be another one.)
        if (!extra && detour(st, j, km)) return;
        const inB = bearing(P(g, pv), P(g, j));
        const cont = continuation(g, pv, j);
        // "Stay right": where the road splits, the right-hand way on (or the left), however gentle.
        const ahead = want.fork ? g.adj[j].filter((e) => e.to !== pv).map((e) => [e, turnOf(inB, headingOut(g, j, e.to))]).filter(([, a]) => Math.abs(a) <= 100) : null;
        const forkTo = ahead && ahead.length >= 2 ? ahead.reduce((b, x) => (want.side === 'left' ? x[1] < b[1] : x[1] > b[1]) ? x : b)[0].to : null;
        for (const e of g.adj[j]) {
          if (e.to === pv) continue;
          const a = turnOf(inB, headingOut(g, j, e.to));
          if (want.fork) { if (e.to !== forkTo) continue; }
          else {
            const isTurn = Math.abs(a) >= 25 || (cont && e.to !== cont.to && Math.abs(a) >= 12);
            if (!isTurn || Math.abs(a) > 165) continue;
            const side = a > 0 ? 'right' : 'left';
            if (want.side && side !== want.side) continue;
          }
          if (want.heading && Math.abs(turnOf(COMPASS[want.heading], headingOut(g, j, e.to))) > 60) continue;
          const nc = nameCost(want.onto, g.ways[e.way]);
          const named = signed && nc < 0;
          if (!named && km < lo) { seen++; continue; }
          if (!named && km > hi) continue;
          let cost = st.cost + extra;
          if (named) cost += L != null ? Math.min(((km - L) / (2 * sigma(L))) ** 2, 16) : km * 0.01;
          else {
            cost += L != null ? ((km - L) / sigma(L)) ** 2 : 0;
            cost += seen * (want.side ? (L != null ? 0.15 : 0.6) : 0.01);   // prefer the first such turn
          }
          cost += nc;
          cost += Math.abs(a) < 40 && !want.fork ? 0.4 : 0;
          seen++;
          const odo = st.odo + km;
          if (dest && restKm[s] != null && haversine(P(g, j), dest) > restKm[s] * 1.3 + 1.5) continue;   // can't reach the site any more
          keep({ node: j, to: e.to, cost, odo, parent: st, trail: { run: null, len: tlen, from: run }, step: s,
            pin: pinFor(g, j, e.to, want.km), road: wayLabel(g.ways[e.way]), legKm: km, named, nameMiss: signed && !named });
        }
      }, stayOn);
      // Finding the site, last step "left into the lease" with no km: the lease road is often not
      // on the map. Where the km run out is a reading of its own, so a mapped turn wins only when
      // it is near that point, not just any left turn 1.5 km early.
      if (!dest && s === n - 1 && want.into && want.km == null && L != null) {
        let acc = 0;
        for (let k = 1; k < run.trail.length - 1; k++) {
          acc += edge(g, run.trail[k - 1], run.trail[k])?.km || 0;
          if (acc < L) continue;
          const j = run.trail[k], to = run.trail[k + 1];
          keep({ node: j, to, cost: st.cost + ((acc - L) / sigma(L)) ** 2 + LEASE_UNMAPPED, odo: st.odo + acc, parent: st,
            trail: { run: run.trail, len: k + 1 }, step: s, pin: pinFor(g, j, to, null), road: '', legKm: acc, unmapped: true });
          break;
        }
      }
      for (const v of made) v.trail.run = v.trail.from ? v.trail.from.trail : run.trail;
    }
    // A road with the number they gave is on the map: only those turns count. None is: keep the
    // turns the km point to, and say the name didn't match.
    if (signed && [...next.values()].some((v) => v.named)) for (const [k, v] of next) if (!v.named) next.delete(k);
    // Nothing fits: that road is probably missing from the map (lease roads often are).
    // Keep the pins found so far and finish from here.
    debug?.(s, next, states);
    if (!next.size) { failedStep = s; last = s - 1; break; }
    states = [...next.values()].sort((a, b) => a.cost - b.cost).slice(0, L == null && intents[s].km != null ? WIDE_BEAM : BEAM);
  }

  // ---- last step: drive its km (if any) and see how close we end to the site
  const Ln = intents[last].km;
  const reach = Ln != null ? Ln + 2.5 * sigma(Ln) : 1.5;
  for (const st of states) {
    if (!dest) {
      // No site given: it's where the last step's km run out (just past the turn when it gives none).
      const want = Ln ?? 0.2;
      const run = drive(g, st.node, st.to, want, () => {});
      const at = pointAtKm(g, run.trail, want);
      st.endGap = 0; st.endRun = run.trail; st.endNode = run.trail.at(-1); st.endPoint = at.point;
      st.endKm = st.odo + at.km;
      st.short = Ln != null && at.km < Ln - Math.max(0.5, 2 * sigma(Ln)) ? Ln - at.km : 0;   // the road ran out early
      // A road with the name they gave that runs out is a road the map is missing, not a wrong
      // reading ("Gold rd for 19 km", 1.5 km of it mapped): that costs less than an unnamed one.
      const named = intents[last].onto && nameCost(intents[last].onto, g.ways[edge(g, st.node, st.to).way]) < 0;
      st.final = st.cost + (st.short ? Math.min(((Ln - at.km) / sigma(Ln)) ** 2, named ? 6 : Infinity) : 0);
      continue;
    }
    let bestGap = haversine(P(g, st.node), dest), atKm = 0, endNode = st.node;
    const run = drive(g, st.node, st.to, reach, () => {});
    let km = 0;
    for (let k = 1; k < run.trail.length; k++) {
      km += edge(g, run.trail[k - 1], run.trail[k])?.km || 0;
      const gap = haversine(P(g, run.trail[k]), dest);
      if (gap < bestGap) { bestGap = gap; atKm = km; endNode = run.trail[k]; }
    }
    st.endGap = bestGap; st.endKm = st.odo + atKm; st.endRun = run.trail; st.endNode = endNode;
    st.final = st.cost + (bestGap / 0.35) ** 2 + (Ln != null ? 0.5 * ((atKm - Ln) / sigma(Ln)) ** 2 : 0);
  }
  states.sort((a, b) => a.final - b.final);
  const best = states[0];
  const res = result(g, best, dest, intents, { failedStep, start });
  // Another reading that also reaches the site but turns somewhere else = worth a warning.
  const differs = (a, b) => { for (let x = a, y = b; x && y; x = x.parent, y = y.parent) if (x.node !== y.node) return true; return false; };
  res.alternatives = states.filter((st) => st !== best && st.final < best.final + 2 && st.endGap < 1 && differs(st, best)
    && (dest || haversine(st.endPoint, best.endPoint) > 0.5)).length;   // finding the site: only readings that end somewhere else
  return res;
}

function pinFor(g, j, to, nextKm) {
  // Just past the turn, on the new road: Google then has to take that road, in that direction.
  const d = Math.min(0.15, nextKm != null ? nextKm / 3 : 0.15);
  const [la, lo] = pointAlong(g, j, to, Math.max(0.02, d));
  return { lat: Math.round(la * 1e6) / 1e6, lon: Math.round(lo * 1e6) / 1e6 };
}

function result(g, best, dest, intents, { failedStep = null, start = null }) {
  const chain = [];
  for (let x = best; x; x = x.parent) chain.unshift(x);
  const pins = intents.map(() => null);
  const line = [];
  const notes = [];
  const lineTo = [];   // lineTo[k]: line length once it reaches step k's turn
  chain.forEach((st, k) => {
    lineTo[st.step] = line.length;
    pins[st.step] = st.unmapped ? null : { ...st.pin, km: Math.round(st.odo * 10) / 10, road: st.road };
    if (st.unmapped) notes.push(`The last turn (step ${st.step + 1}) isn't on the map, probably the lease road. The ★ is where the km before it run out.`);
    const nx = chain[k + 1];
    const tr = nx ? nx.trail.run?.slice(0, nx.trail.len) : st.endRun && st.endRun.slice(0, st.endRun.indexOf(st.endNode) + 1 || undefined);
    if (tr) for (const i of tr) line.push(P(g, i));
    if (nx && intents[k].km != null) {
      const off = nx.legKm - intents[k].km;
      if (Math.abs(off) >= Math.max(0.3, intents[k].km * 0.05)) notes.push(`Step ${k + 2}: the map puts this turn at ${round(nx.legKm)} km, not ${round(intents[k].km)} km.`);
    }
    // They named a numbered road and the map has no road by that number here: say which road it took.
    if (st.nameMiss) notes.push(`Step ${st.step + 1}: the map has no “${intents[st.step].onto}” here. ${st.step ? `The turn at ${round(st.legKm)} km` : 'The start'} is on ${st.road ? `“${st.road}”` : 'a road with no name on the map'}, so check it.`);
  });
  let endGap = best.endGap ?? (dest ? haversine(P(g, best.node), dest) : 0);
  const end = best.endPoint || P(g, best.endNode ?? best.node);
  // The best reading misses the site: keep the pins that can still reach it in the km left, and
  // drop the rest. "Left onto Gold rd for 19km" where the map has only 1.5 km of Gold rd would
  // otherwise wander off on whatever road comes next.
  if (failedStep == null && endGap >= 1.5) {
    const rest = (i) => intents.slice(i).reduce((a, x) => a + (x.km ?? NaN), 0);
    const cut = pins.findIndex((p, i) => i > 0 && p && Number.isFinite(rest(i)) && haversine([p.lat, p.lon], dest) > rest(i) * 1.15 + 1.5);
    if (cut > 0) {
      for (let i = cut; i < pins.length; i++) pins[i] = null;
      const keep = chain.find((st) => st.step === cut - 1);
      line.length = lineTo[cut - 1] ?? 0;
      failedStep = cut;
      notes.length = 0;
      notes.push(`Pins 1–${cut} fit the map. After step ${cut}, the mapped roads don't reach the site in the km you gave, so that road is probably missing from the map. Check these pins on satellite and set the rest yourself.`);
      return { ok: false, pins, line, endKm: round(keep?.odo ?? 0), endGap: round(endGap), failedStep, notes, alternatives: 0, partial: true, end };
    }
  }
  // The last turn missing is fine when it's only the turn into the lease (no km to drive after
  // it): the site is right there. A last step with km to drive can't be skipped.
  const lastKm = intents.at(-1).km;
  const lastOnly = failedStep === intents.length - 1 && endGap < 1 && (dest || lastKm == null || lastKm <= 0.5);
  const lastDone = failedStep == null ? intents.length - 1 : failedStep - 1;
  if (!dest && best.short) {
    notes.unshift(`The road in step ${lastDone + 1} ends on the map ${round(best.short)} km short of the ${round(intents[lastDone].km)} km in the directions, so it is probably missing from the map${failedStep != null ? ` (and so is step ${failedStep + 1})` : ''}. The site isn't placed.`);
    if (failedStep == null) failedStep = intents.length - 1;
  }
  let ok = (failedStep == null || lastOnly) && endGap < 1.5 && !(!dest && best.short);
  // Finding the site, a reading can fit every step and still be nonsense: with distances missing
  // it can wander anywhere ("Fox Creek", Dec 28: 23 km of turns that ended back in town). Not a ★.
  let unsure = false;
  if (ok && !dest) {
    const driven = best.endKm ?? best.odo, home = start ? haversine(start, end) : Infinity;
    const guessed = chainSteps(best).filter((st) => st.step < intents.length - 1 && intents[st.step].km == null && !st.named).length;
    if (driven >= 8 && home < Math.max(1.5, 0.2 * driven)) {
      unsure = true;
      notes.unshift(`These steps drive ${round(driven)} km and end ${round(home)} km from where they start, so the map's best fit is probably wrong. Check the distances, or place the site yourself.`);
    } else if (guessed >= 2) {
      unsure = true;
      notes.unshift(`${guessed} steps have no distance, so the map can't tell which turns they mean. Add the km to those steps, or place the site yourself.`);
    }
    if (unsure) ok = false;
  }
  if (lastOnly) notes.unshift(`The last turn (step ${failedStep + 1}) isn't on the map, probably the lease road. The site pin covers it.`);
  else if (failedStep != null && !(!dest && best.short)) notes.unshift(`Couldn't find step ${failedStep + 1} on the map${intents[failedStep].side ? ` (a ${intents[failedStep].side} turn)` : ''}. That road may be missing from the map: set the remaining pins yourself.`);
  else if (endGap >= 1.5) notes.unshift(`The best match ends ${round(endGap)} km from the site, so these pins are probably wrong. Check the distances, or set the start point on the map.`);
  return { ok, pins, line, endKm: round(best.endKm ?? best.odo), endGap: round(endGap), failedStep, notes, alternatives: 0, end, short: dest ? 0 : round(best.short || 0), unsure };
}
/** The states of a reading, step by step. */
function chainSteps(best) { const out = []; for (let x = best; x; x = x.parent) out.unshift(x); return out; }

const round = (x) => Math.round(x * 10) / 10;

/**
 * Shortest road distance (km) from the start to every node, from the nodes nearest the start
 * (`near`: [straightKm, node] sorted). via[i] is the way the shortest drive arrives on (-1 at the start).
 */
function roadDistances(g, near) {
  const n = g.lat.length, dist = new Float64Array(n).fill(Infinity), via = new Int32Array(n).fill(-1);
  const hk = [], hv = [];   // binary heap of (km, node)
  const push = (k, v) => {
    let i = hk.length; hk.push(k); hv.push(v);
    while (i > 0) { const p = (i - 1) >> 1; if (hk[p] <= k) break; hk[i] = hk[p]; hv[i] = hv[p]; i = p; }
    hk[i] = k; hv[i] = v;
  };
  const pop = () => {
    const k = hk[0], v = hv[0], lk = hk.pop(), lv = hv.pop();
    if (hk.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= hk.length) break;
        if (c + 1 < hk.length && hk[c + 1] < hk[c]) c++;
        if (hk[c] >= lk) break;
        hk[i] = hk[c]; hv[i] = hv[c]; i = c;
      }
      hk[i] = lk; hv[i] = lv;
    }
    return [k, v];
  };
  const close = near.filter(([d]) => d <= Math.max(0.5, near[0][0] + 0.2)).slice(0, 12);
  for (const [d, i] of close) if (d < dist[i]) { dist[i] = d; push(d, i); }
  while (hk.length) {
    const [d, i] = pop();
    if (d > dist[i]) continue;
    for (const e of g.adj[i]) {
      const nd = d + e.km;
      if (nd < dist[e.to]) { dist[e.to] = nd; via[e.to] = e.way; push(nd, e.to); }
    }
  }
  return { dist, via };
}
/** The point km along a trail of nodes (or its end, if shorter): { point: [lat, lon], km }. */
function pointAtKm(g, trail, km) {
  let done = 0;
  for (let k = 1; k < trail.length; k++) {
    const a = P(g, trail[k - 1]), b = P(g, trail[k]), len = haversine(a, b);
    if (done + len >= km && len > 0) {
      const f = (km - done) / len;
      return { point: [Math.round((a[0] + (b[0] - a[0]) * f) * 1e6) / 1e6, Math.round((a[1] + (b[1] - a[1]) * f) * 1e6) / 1e6], km };
    }
    done += len;
  }
  return { point: P(g, trail.at(-1)), km: done };
}
function fail(msg, failedStep = null) {
  return { ok: false, pins: [], line: [], endKm: 0, endGap: Infinity, failedStep, notes: [msg], alternatives: 0 };
}

// ------------------------------------------------------------------ browser side
// Overpass is free and run by volunteers: it can take a minute when busy, so roads for an area
// are kept on the phone (Cache Storage) and a second try, or a re-run after fixing a typo, is instant.
// Four public mirrors, tried in turn: any one of them is often busy or down.
export const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
const ROAD_CACHE = 'rigs-roads', ROAD_CACHE_MAX = 8;

/**
 * Box around the start and the site, padded so a detour still fits. [s, w, n, e]
 * A route of totalKm between two points D km apart can stray at most (totalKm - D) / 2 past
 * either end, so that (plus 2 km for the odometer being off) is the pad. With no total, a guess.
 */
export function routeBox(start, dest, totalKm = 0) {
  const D = haversine(start, dest);
  const pad = totalKm > 0 ? Math.max(0, (totalKm - D) / 2) + 2 : Math.max(8, 0.3 * D);
  const dLat = pad / 111, dLon = pad / (111 * Math.cos(((start[0] + dest[0]) / 2) * rad));
  return [Math.min(start[0], dest[0]) - dLat, Math.min(start[1], dest[1]) - dLon, Math.max(start[0], dest[0]) + dLat, Math.max(start[1], dest[1]) + dLon];
}

/** The Overpass query: rural roads in the whole box; town streets and service roads only near the two ends. */
export function roadQuery(box, start, dest) {
  const b = box.map((v) => v.toFixed(4)).join(',');
  const big = (box[2] - box[0]) * (box[3] - box[1]) > 1.2;   // roughly > 100 x 100 km: drop tracks too
  const rural = big ? 'motorway|trunk|primary|secondary|tertiary|unclassified|road' : 'motorway|trunk|primary|secondary|tertiary|unclassified|track|road';
  const local = (p, m) => `way["highway"~"^(residential|service|living_street|track)$"]["service"!~"^(parking_aisle|driveway|drive-through)$"]["access"!~"^no$"](around:${m},${p[0].toFixed(5)},${p[1].toFixed(5)});`;
  // Named service roads are resource roads ("Gold Ck Rd", "Canfor Hauling Road"), not parking lots: keep them everywhere.
  const named = `way["highway"="service"]["name"]["access"!~"^no$"](${b});`;
  return `[out:json][timeout:90];(way["highway"~"^(${rural})(_link)?$"]["access"!~"^no$"](${b});${named}${local(start, 4000)}${local(dest, 6000)});out tags geom qt;`;
}

/**
 * The area to ask for, snapped outward to a 0.02° grid, and the two ends to ~500 m: the same
 * search from the same town asks the same question, so a cached answer (on the phone or on
 * GoToRig's server) can be used again.
 */
export function roadAsk(box, start, dest) {
  const out = (v, up) => (up ? Math.ceil(v / 0.02) : Math.floor(v / 0.02)) * 0.02;
  const pt = (p) => p.map((v) => Math.round(v * 200) / 200);
  return { box: [out(box[0]), out(box[1]), out(box[2], true), out(box[3], true)].map((v) => Math.round(v * 100) / 100), start: pt(start), dest: pt(dest) };
}

/** Drivable roads for a route, from the phone's cache, GoToRig's road cache, or the OpenStreetMap Overpass API. */
export async function fetchRoads(start, dest, totalKm = 0, opts = {}) {
  return fetchRoadsIn(routeBox(start, dest, totalKm), start, dest, opts);
}
/** Drivable roads in a box [s, w, n, e] (with town streets around start and dest). */
export async function fetchRoadsIn(box0, start, dest, { signal, onBusy } = {}) {
  const ask = roadAsk(box0, start, dest);
  const q = roadQuery(ask.box, ask.start, ask.dest);
  const key = new URL(`./__roads/v3/${encodeURIComponent([...ask.box, ...ask.start, ...ask.dest].join(','))}`, globalThis.location?.href || 'http://localhost/').href;
  const cache = await globalThis.caches?.open(ROAD_CACHE).catch(() => null);
  const hit = await cache?.match(key);
  if (hit) return { osm: await hit.json(), cached: true };
  const { osm, text } = await fromServer(ask, { signal }).catch((err) => {
    if (err.name === 'AbortError') throw err;
    return overpass(q, { signal, onBusy });
  });
  if (cache) {
    await cache.put(key, new Response(text, { headers: { 'content-type': 'application/json' } })).catch(() => {});
    const keys = await cache.keys();
    for (const k of keys.slice(0, Math.max(0, keys.length - ROAD_CACHE_MAX))) await cache.delete(k);
  }
  return { osm, cached: false };
}

/** GoToRig's server keeps the roads it has fetched (server/roads.mjs), so the next search nearby is quick. */
async function fromServer(ask, { signal } = {}) {
  if (!globalThis.location || !/^https?:$/.test(globalThis.location.protocol)) throw new Error('no server');
  const r = await fetch('api/roads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ask), signal });
  if (!r.ok) throw new Error(`road cache said ${r.status}`);
  const text = await r.text();
  const osm = JSON.parse(text);
  if (!Array.isArray(osm.elements)) throw new Error('road cache sent nothing');
  return { osm, text };
}

export const ROADS_BUSY = 'The free road map server is busy right now';
const wait = (ms, signal) => new Promise((ok, no) => {
  const t = setTimeout(ok, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); no(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
});
/**
 * Run an Overpass query on the first mirror that answers properly. All four busy: wait and go
 * round again (twice), telling the screen through onBusy(round). Then a plain-words error.
 */
export async function overpass(q, { signal, onBusy, rounds = 3, fetchFn = fetch, pauses = [5000, 15000] } = {}) {
  let lastErr;
  for (let round = 0; round < rounds; round++) {
    if (round) { onBusy?.(round); await wait(pauses[round - 1] ?? pauses.at(-1), signal); }
    for (const url of OVERPASS) {
      try {
        const r = await fetchFn(url, { method: 'POST', body: new URLSearchParams({ data: q }), signal });
        const text = await r.text();
        // Some mirrors answer 200 with an HTML error page when their database is down.
        if (!r.ok || text[0] !== '{') throw new Error(r.ok ? 'busy' : `said ${r.status}`);
        const osm = JSON.parse(text);
        if (!Array.isArray(osm.elements) || (osm.remark && /error|timed out|out of memory/i.test(osm.remark))) throw new Error('busy');
        return { osm, text };
      } catch (err) { if (err.name === 'AbortError') throw err; lastErr = err; }
    }
  }
  throw Object.assign(new Error(ROADS_BUSY), { busy: true, cause: lastErr });
}

// ------------------------------------------------------------------ landmark starts
// "From the hwy 40 traffic circle", "From Hwy 97 & Hwy 2": a place search doesn't know these,
// but the road map does: a roundabout touching Hwy 40, or where Hwy 97 meets Hwy 2. Of all of
// them, the one nearest the site is the one the crew means.
const refNums = (ref) => String(ref || '').split(';').map((r) => r.match(/(\d+[a-z]?)\s*$/i)?.[1]?.toLowerCase()).filter(Boolean);
const hasRef = (w, num) => refNums(w.tags?.ref).includes(num);
const keyOf = (p) => p.lat.toFixed(7) + ',' + p.lon.toFixed(7);

/** Overpass query for a landmark from parseLandmark(), within radiusKm of the site. */
export function landmarkQuery(lm, near, radiusKm = 150) {
  const around = `(around:${Math.round(radiusKm * 1000)},${near[0].toFixed(5)},${near[1].toFixed(5)})`;
  const ref = (n) => `way["highway"]["ref"~"(^|[^0-9])${n}([^0-9]|$)",i]${around};`;
  const parts = lm.refs.map(ref).join('') + (lm.kind === 'roundabout' ? `way["junction"~"^(roundabout|circular)$"]${around};` : '');
  return `[out:json][timeout:60];(${parts});out tags geom qt;`;
}

/** The landmark's [lat, lon] in Overpass JSON (from landmarkQuery), nearest the site, or null. */
export function findLandmark(osm, lm, near) {
  const ways = (osm?.elements || []).filter((w) => w.type === 'way' && Array.isArray(w.geometry) && w.geometry.length);
  const onRef = (num) => ways.filter((w) => hasRef(w, num));
  const candidates = [];
  if (lm.kind === 'roundabout') {
    const hwyNodes = new Set(onRef(lm.refs[0]).flatMap((w) => w.geometry.map(keyOf)));
    const rings = ways.filter((w) => /^(roundabout|circular)$/.test(w.tags?.junction || ''));
    for (const w of rings) {
      if (!hasRef(w, lm.refs[0]) && !w.geometry.some((p) => hwyNodes.has(keyOf(p)))) continue;
      // A roundabout is often several ways: take the centre of every ring piece within 120 m.
      const c0 = [w.geometry[0].lat, w.geometry[0].lon];
      const pts = rings.filter((x) => haversine(c0, [x.geometry[0].lat, x.geometry[0].lon]) < 0.12).flatMap((x) => x.geometry);
      candidates.push([pts.reduce((a, p) => a + p.lat, 0) / pts.length, pts.reduce((a, p) => a + p.lon, 0) / pts.length]);
    }
  } else if (lm.kind === 'junction') {
    const a = onRef(lm.refs[0]).flatMap((w) => w.geometry), b = onRef(lm.refs[1]).flatMap((w) => w.geometry);
    const bKeys = new Set(b.map(keyOf));
    for (const p of a) if (bKeys.has(keyOf(p))) candidates.push([p.lat, p.lon]);
    if (!candidates.length) {   // an interchange: the roads pass near each other without sharing a node
      let best = null;
      for (const p of a) for (const q of b) {
        const d = haversine([p.lat, p.lon], [q.lat, q.lon]);
        if (d < 0.5 && (!best || d < best.d)) best = { d, at: [(p.lat + q.lat) / 2, (p.lon + q.lon) / 2] };
      }
      if (best) candidates.push(best.at);
    }
  }
  if (!candidates.length) return null;
  candidates.sort((x, y) => haversine(x, near) - haversine(y, near));
  return candidates[0].map((v) => Math.round(v * 1e5) / 1e5);
}

// Shorthand for towns: the place search doesn't know them.
const PLACE_ALIASES = { gp: 'Grande Prairie', dc: 'Dawson Creek', fsj: 'Fort St. John', 'fort st john': 'Fort St. John' };

/**
 * Where a route starts, from what the crew wrote: a highway landmark from the road map, else a
 * town or place from the place search. Returns [lat, lon] or null; throws only on no signal.
 */
export async function findStart(text, near, lm, { signal } = {}) {
  if (lm) {
    try {
      const { osm } = await overpass(landmarkQuery(lm, near), { signal });
      const at = findLandmark(osm, lm, near);
      if (at) return at;
    } catch (err) { if (err.name === 'AbortError') throw err; /* fall back to the place search */ }
  }
  return geocode(text, near, { signal });
}

// Oilpatch towns in Alberta and northeast BC, centres from OpenStreetMap (ODbL): the common starts
// need no place search at all, so they work with a weak signal or when the place search is down.
const TOWN_LIST =
  'Grande Prairie|55.1711|-118.795;Dawson Creek|55.7605|-120.2364;Fort St. John|56.2528|-120.8472;' +
  'Chetwynd|55.6957|-121.6394;Hudson\'s Hope|56.026|-121.914;Tumbler Ridge|55.1262|-120.9981;' +
  'Fort Nelson|58.8048|-122.7015;Taylor|56.1591|-120.6876;Pouce Coupe|55.7147|-120.1322;' +
  'Pink Mountain|57.041|-122.5094;Wonowon|56.7294|-121.8122;Mackenzie|55.3244|-123.0926;' +
  'Prince George|53.9129|-122.7454;Moberly Lake|55.8348|-121.7309;Farmington|55.9042|-120.5027;' +
  'Rolla|55.8982|-120.1409;Charlie Lake|56.2762|-120.9574;Beaverlodge|55.2106|-119.4287;Hythe|55.3302|-119.5577;' +
  'Sexsmith|55.3497|-118.7839;Wembley|55.1531|-119.143;Spirit River|55.7811|-118.8384;Rycroft|55.7554|-118.701;' +
  'Fairview|49.6956|-112.7758;Hines Creek|56.2479|-118.5985;Worsley|56.5077|-119.1331;Grimshaw|56.1879|-117.6083;' +
  'Peace River|56.2337|-117.2911;Manning|56.9235|-117.6273;High Level|58.5115|-117.1439;' +
  'Rainbow Lake|58.5025|-119.4003;Zama City|59.1549|-118.6886;Valleyview|55.0667|-117.2833;' +
  'Fox Creek|54.4062|-116.8005;Whitecourt|54.1425|-115.6847;Swan Hills|54.7181|-115.4008;' +
  'Slave Lake|55.2811|-114.7718;High Prairie|55.4325|-116.4836;McLennan|55.7108|-116.9011;' +
  'Falher|55.7347|-117.2013;Grande Cache|53.8888|-119.1186;Hinton|53.3991|-117.5887;Edson|53.5859|-116.4428;' +
  'Drayton Valley|53.2206|-114.9832;Rocky Mountain House|52.3769|-114.9184;Sundre|51.7943|-114.6539;' +
  'Olds|51.7924|-114.113;Red Deer|52.2691|-113.8141;Lloydminster|53.28|-110.0088;Bonnyville|54.2679|-110.7415;' +
  'Cold Lake|54.4605|-110.1929;Fort McMurray|56.7292|-111.3885;Athabasca|54.7215|-113.2858;' +
  'Barrhead|54.1262|-114.4044;Mayerthorpe|53.9524|-115.1384;Stony Plain|53.529|-114.0049;Leduc|53.2608|-113.5512;' +
  'Nisku|53.3333|-113.5333;Edmonton|53.5462|-113.4912;Calgary|51.0456|-114.0575;Brooks|50.571|-111.893;' +
  'Medicine Hat|50.043|-110.679;Three Hills|51.7024|-113.2685;Lacombe|52.4728|-113.7332;' +
  'Wetaskiwin|52.9685|-113.3679;Camrose|53.0131|-112.8406;Consort|52.0094|-110.7753;Hanna|51.6446|-111.9275;' +
  'Oyen|51.3489|-110.4872;Vermilion|53.3527|-110.8542;Wainwright|52.8403|-110.8514;Elk Point|53.8999|-110.9;' +
  'St. Paul|53.9876|-111.2911;Westlock|54.1525|-113.852;Wandering River|55.1956|-112.4747;' +
  'Conklin|55.6325|-111.0828;Redwater|53.9528|-113.1125;Fort Saskatchewan|53.7129|-113.2149;' +
  'Evansburg|53.6022|-115.0139;Grovedale|55.0259|-118.8637;DeBolt|55.2177|-118.0199;Clairmont|55.2623|-118.7907;' +
  'La Glace|55.403|-119.1544;Woking|55.5924|-118.771;Eaglesham|55.7823|-117.8823;Nampa|56.0389|-117.1339;' +
  'Red Earth Creek|56.547|-115.2566;Wabasca|55.9687|-113.8356;Kinuso|55.329|-115.4314;Caroline|52.0943|-114.7392;' +
  'Innisfail|52.0275|-113.9502;Didsbury|51.6568|-114.1376;Strathmore|51.0442|-113.3926;' +
  'Lethbridge|49.6946|-112.8331;Pincher Creek|49.4857|-113.9503;Coaldale|49.7257|-112.6167;' +
  'Bow Island|49.8697|-111.3794;Fort Vermilion|58.3894|-116.0137;La Crete|58.1872|-116.4045;' +
  'Paddle Prairie|57.9491|-117.4696;Cadotte Lake|56.4672|-116.3742;Hardisty|52.6696|-111.3094;' +
  'Killam|52.7877|-111.8569;Stettler|52.3229|-112.713;Castor|52.2167|-111.9;Coronation|52.093|-111.449';
const townKey = (t) => String(t || '').toLowerCase().replace(/[’']/g, '').replace(/\bsaint\b/g, 'st').replace(/[.]/g, '')
  .replace(/,?\s*(?:ab|alta|alberta|bc|british columbia)$/, '').replace(/\s+/g, ' ').trim();
const TOWNS = new Map(TOWN_LIST.split(';').map((r) => { const [n, a, b] = r.split('|'); return [townKey(n), [+a, +b]]; }));
/** A town in the built-in list -> [lat, lon], or null. "Fort St John", "fort st. john", "FSJ" all work. */
export function knownTown(text) {
  const k = townKey(PLACE_ALIASES[townKey(text)] || text);
  return TOWNS.get(k) || null;
}

/** Town or place name -> [lat, lon], picking the match closest to the site. */
export async function geocode(text, near, { signal } = {}) {
  const town = knownTown(text);
  if (town) return town;
  const q = PLACE_ALIASES[String(text).trim().toLowerCase().replace(/\.$/, '')] || text;
  const u = new URL('https://nominatim.openstreetmap.org/search');
  u.search = new URLSearchParams({ q, format: 'jsonv2', limit: '8', countrycodes: 'ca',
    viewbox: `${near[1] - 3},${near[0] + 2},${near[1] + 3},${near[0] - 2}` }).toString();
  let r;
  try { r = await fetch(u, { signal, headers: { Accept: 'application/json' } }); } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new Error(`Couldn't find “${text}”: the place search can't be reached`);
  }
  if (!r.ok) throw new Error(`Couldn't find “${text}”: the place search said ${r.status}`);
  const hits = (await r.json()).map((h) => [Number(h.lat), Number(h.lon)]).filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
  hits.sort((a, b) => haversine(a, near) - haversine(b, near));
  return hits[0] && haversine(hits[0], near) < 400 ? hits[0] : null;
}
