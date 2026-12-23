// Rigs you follow. Kept on this phone only (and in its email backup, if linked); no account.
// When a followed rig turns up at a new site (a newer report more than SAME_SITE_M from where it
// was when you last looked: the same rule the rig card's "Where it's been" history uses), the app
// says so until you tap "Got it", which moves the mark to the new site.
import { SAME_SITE_M } from './rigcard.js';
import { metresApart } from './checkin.js';

export const WATCH_KEY = 'gotorig-watch-v1';
export const WATCH_MAX = 50;

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);

/** A clean copy of one followed rig, or null. { id, name, lat, lon, loc, date, at } */
export function cleanWatch(w) {
  if (!w || typeof w !== 'object' || typeof w.id !== 'string' || !/^[A-Za-z0-9._-]{1,40}$/.test(w.id)) return null;
  const lat = num(w.lat, -90, 90), lon = num(w.lon, -180, 180);
  if (lat == null || lon == null) return null;
  return { id: w.id, name: str(w.name, 80) || w.id, lat, lon, loc: str(w.loc, 80), date: str(w.date, 30), at: num(w.at, 0, 8.64e15) ?? 0 };
}

/** A clean list: no duplicates, at most WATCH_MAX. */
export function cleanWatchList(a) {
  const seen = new Set(), out = [];
  for (const w of Array.isArray(a) ? a : []) {
    const c = cleanWatch(w);
    if (c && !seen.has(c.id)) { seen.add(c.id); out.push(c); }
    if (out.length >= WATCH_MAX) break;
  }
  return out;
}

/** Where the rig is now, as the mark to compare later reports with. */
export const watchStamp = (rig, now = Date.now()) =>
  cleanWatch({ id: rig.id, name: rig.name, lat: rig.lat, lon: rig.lon, loc: rig.loc || '', date: rig.date || '', at: now });

/** { w, rig, km } when the rig has a newer report at another site, else null. */
export function watchMove(w, rig) {
  if (!w || !rig || typeof rig.lat !== 'number' || typeof rig.lon !== 'number') return null;
  if (w.date && rig.date && rig.date <= w.date) return null;      // not a newer report
  const m = metresApart(w, rig);
  if (m <= SAME_SITE_M) return null;                              // same site (another well on the pad)
  return { w, rig, km: m / 1000 };
}

/** All followed rigs that have moved. */
export const watchMoves = (list, byId) => (list || []).map((w) => watchMove(w, byId.get(w.id))).filter(Boolean);

/** Two phones' lists (email backup): every rig either follows; for one both follow, the newer mark. */
export function mergeWatch(mine, theirs) {
  const by = new Map(cleanWatchList(mine).map((w) => [w.id, w]));
  let added = 0, updated = 0;
  for (const t of cleanWatchList(theirs)) {
    const m = by.get(t.id);
    if (!m) { by.set(t.id, t); added++; } else if (t.date > m.date || (t.date === m.date && t.at > m.at)) { by.set(t.id, t); updated++; }
  }
  return { list: [...by.values()].slice(0, WATCH_MAX), added, updated };
}

export function loadWatch(storage = globalThis.localStorage) {
  try { return cleanWatchList(JSON.parse(storage.getItem(WATCH_KEY) || '[]')); } catch { return []; }
}
/** false if the browser refused. */
export function saveWatch(list, storage = globalThis.localStorage) {
  try { storage.setItem(WATCH_KEY, JSON.stringify(cleanWatchList(list))); return true; } catch { return false; }
}
