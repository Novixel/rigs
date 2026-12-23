// Load the roads for a route and follow the steps on them (follow.js). Used by "Place pins for me"
// and by finding a site from pasted directions, and by the route tests in Node.
//
// OpenStreetMap and the provinces' own road maps are loaded together from the start: Alberta's
// numbered roads (it names range and township roads OSM sometimes leaves unnamed) and BC's oil and
// gas roads. Alberta's lease roads are too many to load for a whole search area (about two thirds
// of its ~28,000 roads around Grande Prairie), so they are loaded around where the route stalls.
import { buildGraph, followDirections, routeBox } from './follow.js';
import { inAlberta, abToWays, mergeRoads, betterResult } from './abroads.js';
import { inBC, bcToWays } from './bcroads.js';

/** A box km out from a point, [s, w, n, e]. */
export function boxAround([lat, lon], km) {
  const dLat = km / 111, dLon = km / (111 * Math.cos(lat * Math.PI / 180));
  return [lat - dLat, lon - dLon, lat + dLat, lon + dLon];
}

/**
 * How far from the start to load roads when finding a site (km). The steps' km, plus room for
 * steps with none, for odometers that read short, and for the drive out of town to the first
 * highway (the km count from there, and that can be 10 km from where a town search puts the start).
 */
export function searchReach(steps) {
  const known = steps.reduce((a, s) => a + (s.km || 0), 0);
  const unknown = steps.slice(0, -1).filter((s) => s.km == null).length;
  return Math.round(known * 1.15 + unknown * 30 + 10);
}

/**
 * @param {object} o
 * @param {[number, number]} o.start
 * @param {[number, number]|null} o.dest  the site, or null to find it
 * @param {{text: string, km: number|null}[]} o.steps
 * @param {number[]} o.box  the area to load, [s, w, n, e]
 * @param {(box: number[]) => Promise<object>} o.osm  Overpass JSON for a box
 * @param {(box: number[], kind: 'main'|'all') => Promise<object[]|null>} [o.ab]  Alberta's roads (GeoJSON features)
 * @param {(box: number[]) => Promise<object[]|null>} [o.bc]  BC's roads
 * @param {(text: string) => void} [o.say]  progress for the screen
 * @param {() => Promise<void>} [o.pause]  lets the screen paint before a long search
 * @returns the follower's result, plus `sources`: which extra road maps it used
 */
export async function followOnRoads({ start, dest = null, steps, box, osm: getOsm, ab: getAb, bc: getBc, say = () => {}, pause = () => Promise.resolve() }) {
  const ends = dest ? [start, dest] : [start];
  const inAb = !!getAb && ends.some((p) => inAlberta(...p));
  const inBc = !!getBc && ends.some((p) => inBC(...p));
  const quiet = (p) => Promise.resolve(p).catch(() => null);   // a province's map being down never stops the search
  const [osm, abMain, bcAll] = await Promise.all([getOsm(box), inAb ? quiet(getAb(box, 'main')) : null, inBc ? quiet(getBc(box)) : null]);
  let roads = osm;
  const sources = [];
  if (abMain?.length) { const m = mergeRoads(roads, abToWays(abMain)); roads = m.osm; if (m.added || m.named) sources.push('ab'); }
  if (bcAll?.length) { const m = mergeRoads(roads, bcToWays(bcAll), { prefix: 'bc' }); roads = m.osm; if (m.added) sources.push('bc'); }
  say('Following the steps…');
  await pause();
  let r = followDirections(buildGraph(roads), steps, start, dest);
  if (!r.ok && inAb) {
    // Where the route stalls: from the last pin that fits to the site (or as far as the km left reach).
    const pins = r.pins.map((p, i) => p && [i, p]).filter(Boolean);
    const [k, p] = pins.at(-1) || [0, null];
    const at = p ? [p.lat, p.lon] : start;
    const rest = steps.slice(k).reduce((a, s) => a + (s.km ?? 10), 0);
    const near = dest ? routeBox(at, dest, rest) : boxAround(at, Math.min(40, rest + 5));
    say('Checking Alberta’s lease-road map…');
    const all = await quiet(getAb(near, 'all'));
    if (all?.length) {
      await pause();
      const r2 = followDirections(buildGraph(mergeRoads(roads, abToWays(all)).osm), steps, start, dest);
      const best = betterResult(r, r2);
      if (best === r2) { r = r2; sources.push('ab-lease'); }
    }
  }
  r.sources = [...new Set(sources)];
  return r;
}

/** "Some roads came from ..." for the notes, or ''. */
export function sourcesNote(sources = []) {
  const from = [];
  if (sources.some((s) => s.startsWith('ab'))) from.push('Alberta’s access-road map');
  if (sources.includes('bc')) from.push('the BC Energy Regulator’s road permits');
  return from.length ? `Some roads came from ${from.join(' and ')} (not on OpenStreetMap).` : '';
}
