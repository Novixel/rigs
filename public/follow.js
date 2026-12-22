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

/** Which way "staying on this road" goes at node cur when arriving from pv, or null at a road end / T. */
function continuation(g, pv, cur) {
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
    const same = inName && wayLabel(g.ways[e.way]) === inName;
    if (a > (same ? 75 : 50)) continue;
    const s = a - (same ? 40 : 0);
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
function drive(g, from, to, maxKm, onJunction, everyNode = false) {
  const trail = [from, to];
  let pv = from, cur = to, km = edge(g, from, to).km;
  for (let guard = 0; guard < 20000 && km <= maxKm; guard++) {
    if (everyNode || g.adj[cur].length > 2) onJunction(cur, pv, km, trail.length);
    const next = continuation(g, pv, cur);
    if (!next || trail.length > 2 && next.to === trail[trail.length - 3]) break;
    km += next.km; pv = cur; cur = next.to; trail.push(cur);
  }
  return { trail, km, end: cur, pv };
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
    // ref is "49", "BC 49", "AB 49", "2;49"; names are "Range Road 115", "Township Road 790"
    const nums = new Set(w.ref.split(';').map((r) => r.match(/(\d+[a-z]?)\s*$/i)?.[1]?.toLowerCase()).filter(Boolean));
    for (const nm of names) { const k = roadKey(nm); if (k.num && (k.kind === want.kind || k.kind === 'road' || want.kind === 'road')) nums.add(k.num.toLowerCase()); }
    if (nums.has(want.num.toLowerCase())) return -2;
    return nums.size ? 1 : 0;
  }
  if (!want.words.length || !names.length) return 0;
  return names.some((nm) => want.words.every((x) => roadKey(nm).words.includes(x))) ? -1.5 : 0.3;   // nicknames are common: small penalty
}

// ------------------------------------------------------------------ the search
const BEAM = 600;
const WIDE_BEAM = 8000;   // after a step with no distance, many readings tie: keep them for the next step to sort out
const UNKNOWN_KM = 90;   // how far to look for a turn when the step gives no distance

const sigma = (L) => 0.08 * L + 0.12;   // odometer error we accept: ~8% plus 120 m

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
  if (first.onto) {   // "hwy 49": join that road at its closest point to the start
    const on = near.filter(([, i]) => g.adj[i].some((e) => nameCost(first.onto, g.ways[e.way]) < 0));
    if (on.length) seeds = [on[0]];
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
  for (const [d, i] of seeds) {
    for (const e of g.adj[i]) {
      if (first.onto && seeds.length === 1 && nameCost(first.onto, g.ways[e.way]) >= 0 && g.adj[i].some((x) => nameCost(first.onto, g.ways[x.way]) < 0)) continue;
      const out = headingOut(g, i, e.to);
      if (first.heading && Math.abs(turnOf(COMPASS[first.heading], out)) > 60) continue;
      states.push({ node: i, to: e.to, cost: d * 0.3, odo: 0, parent: null, pin: pinFor(g, i, e.to, first.km), road: wayLabel(g.ways[e.way]), trail: null, step: 0 });
    }
  }
  if (!states.length) return fail('No mapped road near the start. Set the start point on the map.', 0);

  // ---- each later step: drive the previous step's km, then turn
  let failedStep = null, last = n - 1;
  for (let s = 1; s < n; s++) {
    const L = intents[s - 1].km, want = intents[s];
    const lo = L != null ? Math.max(0, L - 2.5 * sigma(L)) : 0;
    const hi = L != null ? L + 2.5 * sigma(L) : UNKNOWN_KM;
    const next = new Map();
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
          if (km < lo) return;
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
      const run = drive(g, st.node, st.to, hi, (j, pv, km, tlen) => {
        const inB = bearing(P(g, pv), P(g, j));
        const cont = continuation(g, pv, j);
        for (const e of g.adj[j]) {
          if (e.to === pv) continue;
          const a = turnOf(inB, headingOut(g, j, e.to));
          const isTurn = Math.abs(a) >= 25 || (cont && e.to !== cont.to && Math.abs(a) >= 12);
          if (!isTurn || Math.abs(a) > 165) continue;
          const side = a > 0 ? 'right' : 'left';
          if (want.side && side !== want.side) continue;
          if (want.heading && Math.abs(turnOf(COMPASS[want.heading], headingOut(g, j, e.to))) > 60) continue;
          if (km < lo) { seen++; continue; }
          let cost = st.cost + (L != null ? ((km - L) / sigma(L)) ** 2 : 0);
          cost += seen * (want.side ? (L != null ? 0.15 : 0.6) : 0.01);   // prefer the first such turn
          cost += nameCost(want.onto, g.ways[e.way]);
          cost += Math.abs(a) < 40 ? 0.4 : 0;
          seen++;
          const odo = st.odo + km;
          if (dest && restKm[s] != null && haversine(P(g, j), dest) > restKm[s] * 1.3 + 1.5) continue;   // can't reach the site any more
          keep({ node: j, to: e.to, cost, odo, parent: st, trail: { run: null, len: tlen }, step: s,
            pin: pinFor(g, j, e.to, want.km), road: wayLabel(g.ways[e.way]), legKm: km });
        }
      });
      for (const v of made) v.trail.run = run.trail;
    }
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
      st.final = st.cost + (Ln != null && at.km < Ln - 2 * sigma(Ln) ? ((Ln - at.km) / sigma(Ln)) ** 2 : 0);   // the road ran out early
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
  const res = result(g, best, dest, intents, { failedStep });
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

function result(g, best, dest, intents, { failedStep = null }) {
  const chain = [];
  for (let x = best; x; x = x.parent) chain.unshift(x);
  const pins = intents.map(() => null);
  const line = [];
  const notes = [];
  const lineTo = [];   // lineTo[k]: line length once it reaches step k's turn
  chain.forEach((st, k) => {
    lineTo[st.step] = line.length;
    pins[st.step] = { ...st.pin, km: Math.round(st.odo * 10) / 10, road: st.road };
    const nx = chain[k + 1];
    const tr = nx ? nx.trail.run?.slice(0, nx.trail.len) : st.endRun && st.endRun.slice(0, st.endRun.indexOf(st.endNode) + 1 || undefined);
    if (tr) for (const i of tr) line.push(P(g, i));
    if (nx && intents[k].km != null) {
      const off = nx.legKm - intents[k].km;
      if (Math.abs(off) >= Math.max(0.3, intents[k].km * 0.05)) notes.push(`Step ${k + 2}: the map puts this turn at ${round(nx.legKm)} km, not ${round(intents[k].km)} km.`);
    }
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
  const lastOnly = failedStep === intents.length - 1 && endGap < 1;
  const ok = (failedStep == null || lastOnly) && endGap < 1.5;
  if (lastOnly) notes.unshift(`The last turn (step ${failedStep + 1}) isn't on the map, probably the lease road. The site pin covers it.`);
  else if (failedStep != null) notes.unshift(`Couldn't find step ${failedStep + 1} on the map${intents[failedStep].side ? ` (a ${intents[failedStep].side} turn)` : ''}. That road may be missing from the map: set the remaining pins yourself.`);
  else if (endGap >= 1.5) notes.unshift(`The best match ends ${round(endGap)} km from the site, so these pins are probably wrong. Check the distances, or set the start point on the map.`);
  return { ok, pins, line, endKm: round(best.endKm ?? best.odo), endGap: round(endGap), failedStep, notes, alternatives: 0, end };
}

const round = (x) => Math.round(x * 10) / 10;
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

/** Drivable roads for a route, from the phone's cache or the OpenStreetMap Overpass API. */
export async function fetchRoads(start, dest, totalKm = 0, { signal } = {}) {
  const box = routeBox(start, dest, totalKm);
  const q = roadQuery(box, start, dest);
  const key = new URL(`./__roads/v2/${encodeURIComponent([...start, ...dest].map((v) => v.toFixed(3)).join(',') + '|' + Math.round(totalKm))}`, globalThis.location?.href || 'http://localhost/').href;
  const cache = await globalThis.caches?.open(ROAD_CACHE).catch(() => null);
  const hit = await cache?.match(key);
  if (hit) return { osm: await hit.json(), cached: true };
  const { osm, text } = await overpass(q, { signal });
  if (cache) {
    await cache.put(key, new Response(text, { headers: { 'content-type': 'application/json' } })).catch(() => {});
    const keys = await cache.keys();
    for (const k of keys.slice(0, Math.max(0, keys.length - ROAD_CACHE_MAX))) await cache.delete(k);
  }
  return { osm, cached: false };
}

/** Run an Overpass query on the first mirror that answers properly. */
async function overpass(q, { signal } = {}) {
  let lastErr;
  for (const url of OVERPASS) {
    try {
      const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: q }), signal });
      const text = await r.text();
      // Some mirrors answer 200 with an HTML error page when their database is down.
      if (!r.ok || text[0] !== '{') throw new Error(r.ok ? 'road map server is busy' : `road map server said ${r.status}`);
      const osm = JSON.parse(text);
      if (!Array.isArray(osm.elements) || (osm.remark && /error/i.test(osm.remark))) throw new Error('road map server is busy');
      return { osm, text };
    } catch (err) { if (err.name === 'AbortError') throw err; lastErr = err; }
  }
  throw lastErr;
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

/** Town or place name -> [lat, lon], picking the match closest to the site. */
export async function geocode(text, near, { signal } = {}) {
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
