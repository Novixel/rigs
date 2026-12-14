// "My sites": saved locations with notes and a custom route, stored on this device.
//
// Storage: localStorage key `rigs-sites-v1` (namespaced: novixel.ca is shared with other
// apps). Data never leaves the phone unless the user shares a link or backs up to a file.
// Everything read from storage, a backup file or a share link goes through cleanSite().

export const STORE_KEY = 'rigs-sites-v1';
const LIMITS = { name: 120, loc: 120, notes: 5000, start: 200, step: 300, steps: 40 };
export const MAX_WAYPOINTS = 9;   // Google Maps URL limit (3 if it opens in a phone browser, not the app)

/**
 * @typedef {{ text: string, km: number|null, lat: number|null, lon: number|null }} Step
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

/**
 * Typed or pasted directions -> steps. One step per line, and also split on "then" / ";"
 *   "From Dawson Creek go 5 km then right 60 km then left 7 km" -> 3 steps (5, 60, 7 km)
 */
export function parseDirections(text) {
  return String(text || '')
    .split(/\r?\n|;|,?\s+\bthen\b\s+/i)
    .map((s) => s.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())   // drop list markers: "1.", "2)", "-"
    .filter(Boolean)
    .slice(0, LIMITS.steps)
    .map((t) => ({ text: t.slice(0, LIMITS.step), km: distanceIn(t), lat: null, lon: null }));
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
  lines.push('', gmapsRouteUrl(site));
  return lines.join('\n');
}
