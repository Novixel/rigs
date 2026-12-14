// "My sites": saved locations with notes and a custom route, stored on this device.
//
// Storage: localStorage key `rigs-sites-v1` (namespaced: novixel.ca is shared with other
// apps). Data never leaves the phone unless the user shares a link or backs up to a file.
// Everything read from storage, a backup file or a share link goes through cleanSite().

export const STORE_KEY = 'rigs-sites-v1';
const LIMITS = { name: 120, loc: 120, notes: 5000, start: 200, step: 300, steps: 40 };
export const MAX_WAYPOINTS = 9;   // Google Maps URL limit (3 if it opens in a phone browser, not the app)

/**
 * @typedef {{ text: string, km: number|null, lat: number|null, lon: number|null, auto?: boolean }} Step
 *   auto: the point was placed by "Place pins for me" (follow.js), not tapped by the user
 *   kmAuto: the distance was measured on the road map, not typed
 * @typedef {{ id: string, name: string, lat: number, lon: number, loc: string, notes: string,
 *   rigId: string|null, route: { start: string, steps: Step[] }, updated: number }} Site
 */

const str = (v, max) => (typeof v === 'string' ? v : '').slice(0, max);
const num = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);

/** Validated copy of an untrusted site object, or null if it has no usable position. */
export function cleanSite(s) {
  if (!s || typeof s !== 'object') return null;
  const lat = num(s.lat, -90, 90), lon = num(s.lon, -180, 180);
  if (lat == null || lon == null) return null;
  const steps = Array.isArray(s.route?.steps) ? s.route.steps.slice(0, LIMITS.steps) : [];
  return {
    id: str(s.id, 40) || newId(),
    name: str(s.name, LIMITS.name).trim() || 'Saved site',
    lat, lon,
    loc: str(s.loc, LIMITS.loc),
    notes: str(s.notes, LIMITS.notes),
    rigId: str(s.rigId, 40) || null,
    route: {
      start: str(s.route?.start, LIMITS.start),
      steps: steps.map((p) => {
        const plat = num(p?.lat, -90, 90), plon = num(p?.lon, -180, 180);
        return {
          text: str(p?.text, LIMITS.step),
          km: num(p?.km, 0, 5000),
          lat: plat != null && plon != null ? plat : null,
          lon: plat != null && plon != null ? plon : null,
          auto: p?.auto === true && plat != null && plon != null,
          kmAuto: p?.kmAuto === true && num(p?.km, 0, 5000) != null,
        };
      }),
    },
    updated: num(s.updated, 0, 8.64e15) ?? Date.now(),
  };
}

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export function loadSites(storage = globalThis.localStorage) {
  try {
    const a = JSON.parse(storage.getItem(STORE_KEY) || '[]');
    return Array.isArray(a) ? a.map(cleanSite).filter(Boolean) : [];
  } catch { return []; }
}

/** Returns false if the browser refused (storage full or blocked). */
export function saveSites(list, storage = globalThis.localStorage) {
  try { storage.setItem(STORE_KEY, JSON.stringify(list)); return true; } catch { return false; }
}

/** Merge imported sites into the current list: same id -> the newer edit wins. */
export function mergeSites(current, incoming) {
  const byId = new Map(current.map((s) => [s.id, s]));
  let added = 0, updated = 0;
  for (const raw of incoming) {
    const s = cleanSite(raw);
    if (!s) continue;
    const have = byId.get(s.id);
    if (!have) { byId.set(s.id, s); added++; } else if (s.updated > have.updated) { byId.set(s.id, s); updated++; }
  }
  return { list: [...byId.values()], added, updated };
}

// ------------------------------------------------------------------ share links
// The whole site travels inside the link (#share=…), so a crew member can open it and
// save it without any server or account.
const b64url = {
  enc: (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))),
};
export function encodeShare(site) {
  const { id, name, lat, lon, loc, notes, rigId, route, updated } = cleanSite(site);
  return b64url.enc(JSON.stringify({ v: 1, id, name, lat, lon, loc, notes, rigId, route, updated }));
}
export function decodeShare(code) {
  try { return cleanSite(JSON.parse(b64url.dec(code))); } catch { return null; }
}

// ------------------------------------------------------------------ routes
// Distances in typed directions: "60 km", "7.5km", "800 m". A number glued to a letter
// (e.g. the 5 in "W5M") is not a distance.
const DIST = /(?:^|[^\w./-])(\d+(?:[.,]\d+)?)\s*(km|kms|kilometers?|kilometres?|k|m|meters?|metres?)\b/i;
export function distanceIn(text) {
  const m = String(text || '').match(DIST);
  if (!m) return null;
  const v = parseFloat(m[1].replace(',', '.'));
  return /^k/i.test(m[2]) ? v : v / 1000;
}

/** Every distance in a piece of text, in km ("go 0.2" after go/drive/travel counts as km). */
function distancesIn(text) {
  const out = [];
  const re = new RegExp(DIST.source, 'gi');
  for (const m of String(text).matchAll(re)) { const v = parseFloat(m[1].replace(',', '.')); out.push(/^k/i.test(m[2]) ? v : v / 1000); }
  if (!out.length) {
    const bare = String(text).match(/\b(?:go|drive|travel|continue|follow\w*)(?:\s+(?:for|about|approx\.?|another|down|up|along|it))*\s+~?(\d{1,3}(?:[.,]\d+)?)(?![\d.,]|\s*(?:th|st|nd|rd|ave|street|road|hwy)\b)/i);
    if (bare) out.push(parseFloat(bare[1].replace(',', '.')));
  }
  return out;
}

// Where a new step starts inside a run-on sentence:
//   explicit turns   "turn right", "hang a left", "right on RR 64"
//   "to <road>"      "hwy 49 to BA road", "24.5 km to Cabin rd" (turn onto that road, side unknown)
const ROADWORD = String.raw`(?:road|rd|hwy|highway|trail|lane|ln|ave|avenue|street|st|drive|dr|fsr|lease road|access road)`;
const NUMROAD = String.raw`(?:hwy|highway|rr|range\s*road|range\s*rd|twp|twp\s*rd|township\s*road|township\s*rd|road|rd)\s*#?\s*\d+[a-z]?(?![.,]?\d|\s*(?:km|kms|k|m|kilomet\w*|met(?:er|re)s?)\b)`;
const TURN_AT = new RegExp(String.raw`\b(?:(?:turn|hang\s+a|take\s+a|make\s+a|hook\s+a|go)\s+)?(?:right|left|rt|lt)\b(?!\s+(?:side|hand|of)\b)`, 'gi');
const TO_ROAD = new RegExp(String.raw`\b(?:to|onto|until|till|up\s+to)\s+(?:the\s+)?(?:${NUMROAD}|[a-z0-9.'&-]+(?:\s+[a-z0-9.'&-]+){0,3}?\s+${ROADWORD})\b`, 'gi');

/**
 * What one step asks for: which way to turn at its start, the road to turn onto, a compass
 * heading, the km to drive after the turn, and whether it ends the trip ("into the lease").
 * @returns {{ side: 'right'|'left'|null, onto: string|null, heading: string|null, km: number|null, into: boolean, start: string|null }}
 */
export function stepIntent(text) {
  const t = String(text || '');
  const side = (t.match(/\b(right|left|rt|lt)\b(?!\s+(?:side|hand|of)\b)/i)?.[1] || '').toLowerCase();
  const onto = t.match(new RegExp(String.raw`\b(?:right|left|rt|lt)\s+(?:on|onto|at|to|into)\s+(?:the\s+)?(${NUMROAD}|[a-z0-9.'&-]+(?:\s+[a-z0-9.'&-]+){0,3}?\s+${ROADWORD})\b`, 'i'))?.[1]
    || t.match(new RegExp(String.raw`\b(?:to|onto|until|till|up\s+to)\s+(?:the\s+)?(${NUMROAD}|[a-z0-9.'&-]+(?:\s+[a-z0-9.'&-]+){0,3}?\s+${ROADWORD})\b`, 'i'))?.[1]
    || t.match(new RegExp(String.raw`\b(${NUMROAD})\b`, 'i'))?.[1]   // "hwy 49", "north on RR 64"
    || null;
  const heading = (t.match(/\b(north|south|east|west)(?:bound)?\b/i)?.[1] || '').toLowerCase() || null;
  const ks = distancesIn(t);
  const start = t.match(/^\W*(?:from|form|frm|start(?:ing)?(?:\s+(?:at|from|in))?|leave|leaving)\s+(.+?)(?=\s*(?:\.|,|;|$)|\s+(?:take|go|head|drive|travel|on|north|south|east|west|hwy|highway)\b)/i)?.[1]?.trim() || null;
  return {
    side: side ? (side[0] === 'r' ? 'right' : 'left') : null,
    onto: onto ? onto.replace(/\s+/g, ' ').trim() : null,
    heading,
    km: ks.length ? Math.round(ks.reduce((a, b) => a + b, 0) * 1000) / 1000 : null,
    into: /\binto\b/i.test(t) && !/\binto\s+(?:town|the\s+city)\b/i.test(t),
    start,
  };
}

/**
 * Typed or pasted directions -> steps. A new step starts at each line, "then", ";", turn
 * ("turn right", "left on RR 64") and "to <road>". Pieces with no turn (e.g. "go past the
 * plant", "down that road 5 km") stay with the step before them.
 *   "From Dawson Creek go 5 km then right 60 km then left 7 km" -> 3 steps (5, 60, 7 km)
 *   "hwy 49 to BA road travel for 24.5km to Cabin rd. Turn right go past the plant ..." -> one step per turn
 */
export function parseDirections(text) {
  const pieces = [];
  for (const line of String(text || '').split(/\r?\n|;|,?\s+\bthen\b\s+/i)) {
    const l = line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '');           // drop list markers: "1.", "2)", "-"
    const cuts = new Set([0]);
    for (const re of [TURN_AT, TO_ROAD]) for (const m of l.matchAll(re)) cuts.add(m.index);
    const at = [...cuts].sort((a, b) => a - b);
    at.forEach((c, i) => pieces.push({ text: l.slice(c, at[i + 1] ?? l.length).trim(), line: i === 0 }));
  }
  const steps = [];
  for (const p of pieces) {
    if (!p.text.replace(/[\s.,]+/g, '')) continue;
    const it = stepIntent(p.text), prev = steps.at(-1);
    const turns = it.side || it.onto || it.heading;
    // "to Cabin rd." followed by "Turn right ..." is one turn: onto Cabin rd, to the right.
    if (prev && prev.bare && it.side) {
      prev.text = `${prev.text} ${p.text}`; prev.bare = false; continue;
    }
    // No turn and not the start of a line: it carries on the step before ("go past the plant").
    if (prev && !turns && !p.line) { prev.text = `${prev.text} ${p.text}`; prev.bare = false; continue; }
    if (prev && !turns && p.line && !/^\W*(?:from|form|start|leave)/i.test(p.text) && it.km != null && !/\b(?:go|drive|travel|head)\b/i.test(p.text)) {
      prev.text = `${prev.text} ${p.text}`; prev.bare = false; continue;   // "down that road 5 km" on its own line
    }
    // A bare "to Cabin rd." (no side, no distance, nothing else to do) waits for its "turn right".
    steps.push({ text: p.text, bare: !!it.onto && !it.side && it.km == null && !/\b(?:go|drive|travel|past|continue|follow)\b/i.test(p.text) });
  }
  return steps.slice(0, LIMITS.steps).map(({ text: t }) => ({ text: t.slice(0, LIMITS.step), km: stepIntent(t).km, lat: null, lon: null }));
}

/** Odometer reading at the start of each step, and the total. */
export function odometer(steps) {
  let at = 0;
  const starts = steps.map((s) => { const here = at; at += s.km || 0; return here; });
  return { starts, total: at };
}

/** Step points in order, thinned to Google's waypoint limit (always keeping the last one). */
export function routeWaypoints(site, max = MAX_WAYPOINTS) {
  const pts = site.route.steps.filter((s) => s.lat != null);
  if (pts.length <= max) return pts;
  return Array.from({ length: max }, (_, i) => pts[Math.round((i * (pts.length - 1)) / (max - 1))]);
}

const ll = (p) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
/** Google Maps driving directions to the site that pass through the route's turn points. */
export function gmapsRouteUrl(site) {
  const wps = routeWaypoints(site);
  let u = `https://www.google.com/maps/dir/?api=1&destination=${ll(site)}&travelmode=driving`;
  if (wps.length) u += `&waypoints=${encodeURIComponent(wps.map(ll).join('|'))}`;
  return u;
}

/**
 * A long route split into Google Maps trips of at most `max` stops each. Each leg ends on a
 * pin (the next leg carries on from there); the last leg ends at the site.
 * @returns {{ from: number, to: number, url: string }[]}  from/to are 1-based pin numbers
 */
export function routeLegs(site, max = MAX_WAYPOINTS) {
  const pts = site.route.steps.filter((s) => s.lat != null);
  if (pts.length <= max) return [{ from: 1, to: pts.length, url: gmapsRouteUrl(site) }];
  // Pins then the site, cut into equal trips; each trip's last point is its destination.
  const all = [...pts, site];
  const n = Math.ceil(all.length / (max + 1)), size = Math.ceil(all.length / n);
  const legs = [];
  for (let i = 0; i < all.length; i += size) {
    const chunk = all.slice(i, i + size), end = chunk.at(-1), wps = chunk.slice(0, -1);
    let u = `https://www.google.com/maps/dir/?api=1&destination=${ll(end)}&travelmode=driving`;
    if (wps.length) u += `&waypoints=${encodeURIComponent(wps.map(ll).join('|'))}`;
    legs.push({ from: i + 1, to: Math.min(i + chunk.length, pts.length), url: u });
  }
  return legs;
}

const kmText = (k) => `${Math.round(k * 10) / 10} km`;
/** Plain-text version for texting to a crew. */
export function directionsText(site) {
  const { starts, total } = odometer(site.route.steps);
  const lines = [site.name, site.loc ? `${site.loc} (${site.lat.toFixed(5)}, ${site.lon.toFixed(5)})` : `${site.lat.toFixed(5)}, ${site.lon.toFixed(5)}`];
  if (site.route.steps.length) {
    lines.push('', `Route${site.route.start ? ' from ' + site.route.start : ''}:`);
    site.route.steps.forEach((s, i) => lines.push(`${i + 1}. ${s.text} (at km ${kmText(starts[i]).replace(' km', '')})`));
    if (total) lines.push(`Arrive at about km ${kmText(total).replace(' km', '')}`);
  }
  if (site.notes.trim()) lines.push('', 'Notes:', site.notes.trim());
  const legs = routeLegs(site);
  if (legs.length === 1) lines.push('', legs[0].url);
  else legs.forEach((l, i) => lines.push('', `Leg ${i + 1} of ${legs.length} (pins ${l.from}-${l.to}${i === legs.length - 1 ? ', then the site' : ''}):`, l.url));
  return lines.join('\n');
}
