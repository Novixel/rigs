// Lease road view: the drive from the highway turn-off to the site, recorded on this phone.
//
// Nothing here talks to a server. A recording is kept in this browser, saved with the site, and
// only leaves the phone inside the site's share link (sites.js encodeShare) or a backup file.
//
// A track is stored as Google's encoded polyline (5 decimals, about 1 m), one string per
// stretch of road, joined by spaces: where the phone gave no position for a while (GoToRig was
// in the background) the line breaks instead of drawing a straight line through the bush.

export const TRACK_MAX_CHARS = 8000;   // stored and shared limit for the encoded line
export const TRACK_MAX_POINTS = 600;   // after simplifying
export const REC_MAX_POINTS = 20000;   // while recording (about 200 km at 10 m apart)
const FIX = { accuracy: 50, minStep: 10, maxSpeed: 70, gapSec: 30, gapM: 300 };   // metres, m/s, seconds

const R = 6371000, RAD = Math.PI / 180;
/** Metres between two { lat, lon } or [lat, lon] points. */
export function metres(a, b) {
  const [la1, lo1] = Array.isArray(a) ? a : [a.lat, a.lon], [la2, lo2] = Array.isArray(b) ? b : [b.lat, b.lon];
  const dLat = (la2 - la1) * RAD, dLon = (lo2 - lo1) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1 * RAD) * Math.cos(la2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
/** Length of a line of [lat, lon] points, in km. */
export const lineKm = (pts) => pts.reduce((s, p, i) => (i ? s + metres(pts[i - 1], p) : 0), 0) / 1000;

// ------------------------------------------------------------------ encoded polyline
export function encodeLine(pts) {
  let out = '', pl = 0, pn = 0;
  const one = (v) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    while (n >= 0x20) { out += String.fromCharCode((0x20 | (n & 0x1f)) + 63); n >>>= 5; }
    out += String.fromCharCode(n + 63);
  };
  for (const [lat, lon] of pts) {
    const a = Math.round(lat * 1e5), b = Math.round(lon * 1e5);
    one(a - pl); one(b - pn); pl = a; pn = b;
  }
  return out;
}
/** [lat, lon] points, or null if the string isn't a well-formed line. */
export function decodeLine(str) {
  if (typeof str !== 'string' || !/^[?-~]*$/.test(str)) return null;
  const pts = [];
  let i = 0, lat = 0, lon = 0;
  const one = () => {
    let shift = 0, n = 0, c;
    do {
      if (i >= str.length || shift > 30) return null;
      c = str.charCodeAt(i++) - 63;
      n |= (c & 0x1f) << shift; shift += 5;
    } while (c >= 0x20);
    return n & 1 ? ~(n >>> 1) : n >>> 1;
  };
  while (i < str.length) {
    const a = one(), b = a == null ? null : one();
    if (a == null || b == null) return null;
    lat += a; lon += b;
    if (Math.abs(lat) > 9e6 || Math.abs(lon) > 18e6) return null;
    pts.push([lat / 1e5, lon / 1e5]);
  }
  return pts;
}

// ------------------------------------------------------------------ simplify
/** Douglas-Peucker in metres (flat-earth near the line, fine for a road drive). */
export function simplifyLine(pts, tolM) {
  if (pts.length < 3) return pts.slice();
  const lat0 = pts[0][0] * RAD, kx = R * Math.cos(lat0) * RAD, ky = R * RAD;
  const xy = pts.map(([la, lo]) => [lo * kx, la * ky]);
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    const [x1, y1] = xy[s], [x2, y2] = xy[e], dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy;
    let worst = -1, at = -1;
    for (let i = s + 1; i < e; i++) {
      const [x, y] = xy[i];
      let t = len2 ? ((x - x1) * dx + (y - y1) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
      if (d > worst) { worst = d; at = i; }
    }
    if (worst > tolM) { keep[at] = 1; stack.push([s, at], [at, e]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// ------------------------------------------------------------------ recording
/** A new, empty recording for a site. */
export const newRecording = (siteId, now = Date.now()) => ({ siteId, segs: [], last: null, km: 0, gapKm: 0, n: 0, started: now });

/**
 * Add one GPS fix ({ lat, lon, accuracy, t } with t in ms) to a recording.
 * Rough fixes, fixes closer than 10 m to the last one, and impossible jumps are skipped.
 * A long silence (GoToRig was in the background) starts a new stretch of line.
 * keep: false only counts the km (the trip odometer), without keeping the points.
 * @returns {'added'|'skipped'|'full'}
 */
export function addFix(rec, fix, { keep = true } = {}) {
  if (!(fix.accuracy <= FIX.accuracy) || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lon)) return 'skipped';
  if (keep && rec.n >= REC_MAX_POINTS) return 'full';
  const p = [Math.round(fix.lat * 1e6) / 1e6, Math.round(fix.lon * 1e6) / 1e6];
  const last = rec.last;
  if (last) {
    const d = metres([last.lat, last.lon], p), dt = Math.max(0.001, (fix.t - last.t) / 1000);
    if (d < FIX.minStep) return 'skipped';
    if (d / dt > FIX.maxSpeed && dt < FIX.gapSec) return 'skipped';
    if (dt >= FIX.gapSec && d >= FIX.gapM) { rec.segs.push([]); rec.gapKm += d / 1000; }   // a gap: new stretch, nothing drawn across it
    else rec.km += d / 1000;
  }
  if (keep) {
    if (!rec.segs.length) rec.segs.push([]);
    rec.segs.at(-1).push(p);
    rec.n++;
  }
  rec.last = { lat: p[0], lon: p[1], t: fix.t };
  return 'added';
}

/** Recorded km plus the straight-line km across gaps: a trip odometer that doesn't stop. */
export const tripKm = (rec) => rec.km + (rec.gapKm || 0);

/**
 * The recording made small enough to keep with the site: simplified harder until it fits.
 * @returns {{ line: string, km: number, at: number } | null}  null if too short to be worth keeping
 */
export function makeTrack(segs, now = Date.now()) {
  const kept = segs.filter((s) => s.length >= 2);
  const km = kept.reduce((s, seg) => s + lineKm(seg), 0);
  if (!kept.length || km < 0.1) return null;
  const fits = (lines) => {
    const line = lines.map(encodeLine).join(' ');
    return lines.reduce((s, x) => s + x.length, 0) <= TRACK_MAX_POINTS && line.length <= TRACK_MAX_CHARS ? line : null;
  };
  for (let tol = 5; tol <= 640; tol *= 2) {
    const line = fits(kept.map((s) => simplifyLine(s, tol)));
    if (line) return { line, km: Math.round(km * 100) / 100, at: now };
  }
  // Very long and winding: keep evenly spaced points (each stretch keeps its ends).
  const total = kept.reduce((s, x) => s + x.length, 0);
  const thin = kept.map((seg) => {
    const want = Math.max(2, Math.floor((seg.length / total) * (TRACK_MAX_POINTS - 2 * kept.length)));
    return Array.from({ length: want }, (_, i) => seg[Math.round((i * (seg.length - 1)) / (want - 1))]);
  });
  const line = fits(thin);
  return line ? { line, km: Math.round(km * 100) / 100, at: now } : null;
}
/** A stored track's stretches of road as [lat, lon] lines ([] if it has none). */
export const trackLines = (track) => (track?.line ? track.line.split(' ').map(decodeLine).filter((l) => l && l.length >= 2) : []);

/** Validated copy of an untrusted track (from storage, a backup or a share link), or null. */
export function cleanTrack(t) {
  if (!t || typeof t !== 'object' || typeof t.line !== 'string' || t.line.length > TRACK_MAX_CHARS) return null;
  if (!/^[?-~]+( [?-~]+)*$/.test(t.line)) return null;
  const lines = t.line.split(' ').map(decodeLine);
  if (lines.some((l) => !l || l.length < 2) || lines.reduce((s, l) => s + l.length, 0) > TRACK_MAX_POINTS) return null;
  if (lines.some((l) => l.some(([la, lo]) => Math.abs(la) > 90 || Math.abs(lo) > 180))) return null;
  const km = typeof t.km === 'number' && Number.isFinite(t.km) && t.km >= 0 && t.km <= 5000 ? t.km : Math.round(lines.reduce((s, l) => s + lineKm(l), 0) * 100) / 100;
  const at = typeof t.at === 'number' && Number.isFinite(t.at) && t.at > 0 && t.at < 8.64e15 ? t.at : 0;
  return { line: t.line, km, at };
}

// An unfinished recording is kept in this browser while you drive, so a phone that reloads the
// page (or kills it in the background) doesn't lose it.
export const REC_KEY = 'gotorig-drive-v1';
export function saveRecording(rec, storage = globalThis.localStorage) {
  try {
    storage.setItem(REC_KEY, JSON.stringify({ ...rec, segs: rec.segs.map(encodeLine) }));
    return true;
  } catch { return false; }
}
export function loadRecording(storage = globalThis.localStorage) {
  try {
    const j = JSON.parse(storage.getItem(REC_KEY) || 'null');
    if (!j || typeof j.siteId !== 'string' || !Array.isArray(j.segs)) return null;
    const segs = j.segs.map(decodeLine);
    if (segs.some((s) => !s)) return null;
    const n = segs.reduce((s, x) => s + x.length, 0), lastPt = segs.at(-1)?.at(-1);
    return {
      siteId: j.siteId, segs: segs.filter((x) => x.length), n, km: Number.isFinite(j.km) ? j.km : 0, gapKm: Number.isFinite(j.gapKm) ? j.gapKm : 0, started: Number.isFinite(j.started) ? j.started : Date.now(),
      last: lastPt && Number.isFinite(j.last?.t) ? { lat: lastPt[0], lon: lastPt[1], t: j.last.t } : null,
    };
  } catch { return null; }
}
export function clearRecording(storage = globalThis.localStorage) { try { storage.removeItem(REC_KEY); } catch { /* blocked */ } }

// The trip odometer, kept too (for the site it was counting to), so a reload in the middle of a drive doesn't zero it.
export const ODO_KEY = 'gotorig-odo-v1';
export function saveOdometer(odo, storage = globalThis.localStorage) {
  try { storage.setItem(ODO_KEY, JSON.stringify({ siteId: odo.siteId, km: odo.km, gapKm: odo.gapKm, last: odo.last })); } catch { /* blocked */ }
}
/** The kept odometer, or a new one if there's none or it's from an earlier trip (over 12 h old). */
export function loadOdometer(storage = globalThis.localStorage, now = Date.now()) {
  const odo = newRecording('', now);
  try {
    const j = JSON.parse(storage.getItem(ODO_KEY) || 'null'), l = j?.last;
    const ok = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x < 5000;
    if (ok(j?.km) && ok(j?.gapKm) && l && Number.isFinite(l.lat) && Number.isFinite(l.lon) && Number.isFinite(l.t) && now - l.t < 12 * 3600e3) {
      Object.assign(odo, { siteId: typeof j.siteId === 'string' ? j.siteId : '', km: j.km, gapKm: j.gapKm, last: { lat: l.lat, lon: l.lon, t: l.t } });
    }
  } catch { /* fresh one */ }
  return odo;
}

// ------------------------------------------------------------------ the typed route, by odometer
/**
 * Which typed step is next, from the trip km and each step's odometer start (sites.js odometer).
 * Steps with no distance before them share the km of the step before; the first one not yet
 * passed (by more than 50 m) is next.
 * @returns {{ i: number, inKm: number } | null}  null when every step is behind you
 */
export function nextStep(starts, km) {
  for (let i = 0; i < starts.length; i++) if (starts[i] >= km - 0.05) return { i, inKm: Math.max(0, starts[i] - km) };
  return null;
}
