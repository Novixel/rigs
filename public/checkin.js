// Site check-ins: a crew stopped on or near a likely site (a rig on the list, a saved site, a well
// drilled but not completed) is asked, once, "Is this an active site?" and answers with one tap.
// Reports are "potential" until 3 different phones agree; the newest report wins as long as it is
// for the same spot; a report that nobody confirms within 10 days shows greyed out as unsure.
//
// Pure functions, shared by the app (public/app.js) and the server (server/checkins.mjs).

export const STATUSES = { drilling: 'Drilling now', completion: 'Completion', unknown: 'Unknown' };
export const CONFIRM = 3;          // different phones that must agree
export const HOLD_DAYS = 10;       // how long a report waits for others to agree
export const OLD_DAYS = 30;        // a confirmed status older than this shows greyed out too
export const MATCH_M = 250;        // reports this close together are the same site
export const NEAR_M = 3000;        // the phone must be this close to the site it reports on
export const STOP_MS = 2 * 60e3;   // still this long = stopped
export const STOP_M = 60;          // moving less than this = still

const R = 6371008.8, rad = Math.PI / 180;
/** Metres between two { lat, lon }. */
export function metresApart(a, b) {
  const dl = (b.lat - a.lat) * rad, dn = (b.lon - a.lon) * rad;
  const h = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dn / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Where a site stands, from its reports (newest first: { status, phone, at } with at in ms).
 * Reports in a row with the same status are one run; the newest run is the site's status.
 * @returns {null | { status: string, state: 'confirmed'|'potential'|'unsure'|'old', phones: number,
 *   at: number, last: { status: string, at: number } | null }}
 *   phones: different phones in the newest run within HOLD_DAYS of its newest report (at most CONFIRM)
 *   last: the latest earlier status that was confirmed, when the newest one isn't
 */
export function siteStatus(reports, now = Date.now()) {
  if (!reports?.length) return null;
  const runs = [];
  for (const r of reports) {
    const run = runs.at(-1);
    if (run && run.status === r.status) run.list.push(r); else runs.push({ status: r.status, list: [r] });
  }
  const phones = (run) => new Set(run.list.filter((r) => run.list[0].at - r.at <= HOLD_DAYS * 864e5).map((r) => r.phone)).size;
  const cur = runs[0], n = phones(cur), at = cur.list[0].at, age = (now - at) / 864e5;
  const state = n >= CONFIRM ? (age > OLD_DAYS ? 'old' : 'confirmed') : age > HOLD_DAYS ? 'unsure' : 'potential';
  const prev = n >= CONFIRM ? null : runs.slice(1).find((r) => phones(r) >= CONFIRM);
  return { status: cur.status, state, phones: Math.min(n, CONFIRM), at, last: prev ? { status: prev.status, at: prev.list[0].at } : null };
}

/**
 * Has the phone stopped? Keeps the spot where it came to rest: a fix more than STOP_M from it
 * starts a new rest. Returns the updated rest ({ lat, lon, t }).
 */
export function restAt(rest, fix) {
  if (!rest || metresApart(rest, fix) > STOP_M + Math.min(fix.accuracy || 0, 40)) return { lat: fix.lat, lon: fix.lon, t: fix.t };
  return rest;
}
export const stoppedFor = (rest, now) => (rest ? now - rest.t : 0);

/**
 * The likely site the phone is on: the nearest candidate within its own reach.
 * Candidates: { lat, lon, reach (m), ... }. Returns the candidate with .m (metres away), or null.
 */
export function likelySite(me, candidates) {
  let best = null, bestScore = 1;
  for (const c of candidates) {
    const m = metresApart(me, c), score = m / c.reach;
    if (score < bestScore) { bestScore = score; best = { ...c, m: Math.round(m) }; }
  }
  return best;
}

/** How far from a rig's reported spot its crew can be (the lease can be off the bottom-hole LSD). */
export const rigReach = (acc) => (acc === 'bottomhole' ? 2000 : acc === 'pad' ? 900 : 600);

/** A site's key for "already asked here": ~100 m squares. */
export const askKey = (p) => `${Math.round(p.lat * 1000)},${Math.round(p.lon * 1000 / 1.6)}`;

// Notes are shown to everyone who opens the site: links, email addresses and phone numbers are
// taken out (no spam, nobody's number posted for them).
export function cleanNote(v, max = 300) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, '[link removed]')
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, '[email removed]')
    .replace(/(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g, '[number removed]')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}
