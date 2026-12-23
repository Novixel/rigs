// Rig cards: one information sheet per rig, shared by the app (public/app.js) and the server
// (server/rigcards.mjs). A card belongs to the site the rig is on; when the rig moves, the old card
// stays with the old site in the rig's location history.
//
// What a card may hold: the consultant's and toolpush's names, directions in, and site notes.
// Never gate codes, lock combinations, phone numbers, email addresses or links: names keep letters
// only, the text fields go through the check-in note cleaner (phones, emails and links removed),
// and text that looks like a code is refused outright.
import { cleanNote, metresApart } from './checkin.js';

export const SAME_SITE_M = 1000;   // reports this close together are the same site (pads: neighbouring surface LSDs)
export const CARD_FIELDS = {
  consultant: { label: 'Consultant', max: 80, kind: 'names' },
  toolpush: { label: 'Toolpush', max: 80, kind: 'names' },
  directions: { label: 'Directions in', max: 1000, kind: 'text' },
  notes: { label: 'Site notes', max: 500, kind: 'text' },
};

/** Names only: letters, spaces and . ' - , & / ( ). Digits and @ go, so no numbers or addresses get in. */
export function cleanNames(v, max = 80) {
  if (typeof v !== 'string') return '';
  return v.normalize('NFC').replace(/[^\p{L}\p{M} .'’,&/()-]/gu, ' ')
    .replace(/(^|\s)[.'’()-]+(?=\s|$)/g, ' ')   // what's left of a number: lone dashes, dots and brackets
    .replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

// Numbers that are directions, not codes: LSDs, road and highway numbers, distances, times, radio channels.
const NOT_CODES = [
  /\b\d{1,2}-\d{1,2}-\d{2,3}-\d{1,2}(?:\s*-?\s*W\d)?/gi,                                   // DLS
  /\b(?:rr|range\s*road|twp|twp\s*rd|township\s*road|hwy|highway|road|rd|sh|secondary|forestry\s*road|fsr)\s*#?\s*\d{1,4}[a-z]?\b/gi,
  /\b\d{1,4}(?:\.\d+)?\s*(?:km|kms|k|m|metres|meters|mi|miles|ft)\b/gi,                    // distances
  /\b(?:km|kilometre|kilometer|mile)\s*(?:marker|post)?\s*#?\s*\d{1,4}(?:\.\d+)?\b/gi,     // "km 23"
  /\b(?:ch|channel|rd\s*ch|radio)\s*#?\s*\d{1,3}\b/gi,
  /\b\d{1,2}:\d{2}\b/g,
];
// A code word with a number close by, or "gate 4821" / "lock: 1234".
const STRONG = /\b(?:codes?|combo|combination|pin|passcode|password|pass\s*code|keypad|key\s*pad|lock\s*box|lockbox|access\s*number)\b[^0-9\n]{0,25}\d{3,}/i;
const STRONG_REV = /\d{3,}[^0-9\n]{0,12}\b(?:is\s+the\s+)?(?:codes?|combo|combination|pin|passcode)\b/i;
const WEAK = /\b(?:gate|lock|padlock|door|alarm)\s*(?:is|=|:|#|-|code)?\s*#?\s*\d{3,8}\b/i;

/** True when text looks like it holds a gate code, lock combination or password. */
export function looksLikeCode(v) {
  if (typeof v !== 'string' || !/\d{3}/.test(v)) return false;
  let t = v;
  for (const re of NOT_CODES) t = t.replace(re, ' ');
  return STRONG.test(t) || STRONG_REV.test(t) || WEAK.test(t);
}

/** Free text for a card: the check-in cleaner (links, emails, phone numbers taken out), longer limits. */
export const cleanCardText = (v, max) => cleanNote(v, max);

/**
 * A card edit, cleaned: { x } with only the fields that were sent, or { error } for the person editing.
 * An empty string clears a field.
 */
export function cleanCard(b) {
  const x = {};
  for (const [k, f] of Object.entries(CARD_FIELDS)) {
    if (b?.[k] == null) continue;
    if (typeof b[k] !== 'string') return { error: `${f.label}: text only.` };
    if (looksLikeCode(b[k])) return { error: 'No gate codes, lock combos or passwords on cards. Take the number out and save again.' };
    x[k] = f.kind === 'names' ? cleanNames(b[k], f.max) : cleanCardText(b[k], f.max);
  }
  if (!Object.keys(x).length) return { error: 'Nothing to save.' };
  return { x };
}

/**
 * Where a rig has been: its reports (any order) grouped into sites, newest site first.
 * Reports in a row within SAME_SITE_M of the site's first spot are one site.
 * @returns {{ loc, lat, lon, from, to, wells: string[], operator: string, reports: number }[]}
 *   from/to: the first and last report at that site (the regulator's dates, "YYYY-MM-DDTHH:MM")
 */
export function siteHistory(reports = []) {
  const seen = new Set(), list = [];
  for (const r of reports) {
    if (!r?.date || typeof r.lat !== 'number' || typeof r.lon !== 'number') continue;
    const k = `${r.date}|${r.activity || ''}|${r.well || ''}`;
    if (seen.has(k)) continue;
    seen.add(k);
    list.push(r);
  }
  list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const sites = [];
  for (const r of list) {
    let s = sites.at(-1);
    if (!s || metresApart(s, r) > SAME_SITE_M) sites.push(s = { loc: r.loc || '', lat: r.lat, lon: r.lon, from: r.date, to: r.date, wells: [], operator: '', reports: 0 });
    s.to = r.date;
    s.reports++;
    if (r.loc) s.loc = r.loc;
    if (r.operator) s.operator = r.operator;
    const w = String(r.well || '').replace(/\s+/g, ' ').trim();
    if (w && !s.wells.includes(w)) s.wells.push(w);
  }
  return sites.reverse().map((s) => ({ ...s, wells: s.wells.slice(-8).reverse() }));
}

/** The card (of a list of { lat, lon, ... }) that belongs to the site at p, or null. */
export function cardAt(cards, p) {
  let best = null, bd = Infinity;
  for (const c of cards || []) {
    if (typeof c.lat !== 'number') continue;
    const m = metresApart(c, p);
    if (m <= SAME_SITE_M && m < bd) { bd = m; best = c; }
  }
  return best;
}
