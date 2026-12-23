// "Were the directions right?": what crews say about the directions to a site (server/dirfix.mjs
// keeps the reports; the app asks, sometimes, when someone arrives at a site they found from directions).
//
// A fix takes effect when 3 different phones report the same kind of problem at the same spot
// (the check-in rule), or when an admin approves it. Words are shown as the crews said them, with
// phone numbers, emails and links taken out; nobody's directions are rewritten automatically.
import { cleanNote, CONFIRM, MATCH_M, NEAR_M, metresApart } from './checkin.js';
import { looksLikeCode } from './rigcard.js';

export const ISSUES = {
  turn: 'A wrong turn',
  distance: 'A wrong distance',
  spot: 'The site isn’t where they end',
  start: 'The start is wrong',
  road: 'A road changed or closed',
  other: 'Something else',
};
export const DIR_DAYS = 90;          // reports older than this no longer count
export { CONFIRM, MATCH_M };

const coord = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
const point = (p) => { const lat = coord(p?.lat, 48, 61), lon = coord(p?.lon, -140, -109); return lat == null || lon == null ? null : { lat, lon }; };

/**
 * A report from a phone at the site: { x } or { error }.
 * b: { site: { lat, lon, rigId? }, me: { lat, lon }, ok: true|false, issue?, text?, phone }
 */
export function cleanDirReport(b, phoneOk = () => true) {
  const site = point(b?.site), me = point(b?.me);
  if (!site) return { error: 'That spot isn’t in Alberta or BC.' };
  if (!me) return { error: 'Your location is needed for this.' };
  if (metresApart(site, me) > NEAR_M) return { error: 'You need to be at the site to say how the directions went.' };
  if (typeof b.ok !== 'boolean') return { error: 'Yes or no?' };
  if (!phoneOk(b.phone)) return { error: 'Please reload GoToRig and try again.' };
  const issue = b.ok ? '' : Object.hasOwn(ISSUES, b.issue) ? b.issue : 'other';
  if (typeof b.text === 'string' && looksLikeCode(b.text)) return { error: 'No gate codes or lock combos, please. Take the number out and send again.' };
  const text = b.ok ? '' : cleanNote(b.text, 500);
  const rigId = typeof b.site.rigId === 'string' && /^[A-Za-z0-9._-]{1,40}$/.test(b.site.rigId) ? b.site.rigId : null;
  return { x: { site: { ...site, rigId }, ok: b.ok, issue, text } };
}

/**
 * Where the directions to a spot stand, from its reports ({ id, ok, issue, text, phone, status, at }).
 * @returns {{ right: number, issues: { issue, label, phones, state: 'confirmed'|'pending', approved, texts: {id, text, at}[], ids: number[] }[] }}
 *   right: different phones that said the directions were right
 */
export function dirSummary(reports = [], now = Date.now()) {
  const live = reports.filter((r) => r.status !== 'rejected' && now - r.at <= DIR_DAYS * 864e5);
  const right = new Set(live.filter((r) => r.ok).map((r) => r.phone)).size;
  const by = new Map();
  for (const r of live.filter((x) => !x.ok)) {
    let g = by.get(r.issue);
    if (!g) by.set(r.issue, g = { issue: r.issue, label: ISSUES[r.issue] || ISSUES.other, phones: new Set(), approved: false, texts: [], ids: [] });
    g.phones.add(r.phone);
    g.ids.push(r.id);
    if (r.status === 'approved') g.approved = true;
    if (r.text) g.texts.push({ id: r.id, text: r.text, at: r.at });
  }
  const issues = [...by.values()].map((g) => ({ ...g, phones: Math.min(g.phones.size, CONFIRM),
    state: g.approved || g.phones.size >= CONFIRM ? 'confirmed' : 'pending',
    texts: g.texts.sort((a, b) => b.at - a.at).slice(0, 5) }));
  issues.sort((a, b) => (a.state === b.state ? b.phones - a.phones : a.state === 'confirmed' ? -1 : 1));
  return { right, issues };
}

/** Ask at this saved site? Once per site, only when it was found from directions, and only sometimes. */
export function shouldAskDirections(site, { lastAskedAny = 0, now = Date.now(), roll = Math.random() } = {}) {
  if (!site || site.src !== 'dirs' || site.dirAsked) return false;
  if (now - lastAskedAny < 864e5) return false;   // one directions question a day at most
  return roll < 0.5;                              // and about every other arrival
}
