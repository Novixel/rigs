// Rig search: forgiving about how people actually type a rig in the field.
//   "PD 534", "pd534", "precision #534", "ovintiv 534", "ens 141", "savana 6"
// Every word must match something; results are ranked so an exact rig number and a
// contractor match beat a number that merely appears inside a licence or LSD.

// Shorthand crews use for contractors. Keep this list to unambiguous names only.
export const ALIASES = {
  pd: 'precision', pdc: 'precision',   // Precision Drilling
  esi: 'ensign',                       // Ensign Energy Services
};
// One-letter rig prefixes, only when a number follows: "Ovintiv E860" = Ensign rig 860.
// (A lone letter otherwise stays as typed, and "W5" stays a meridian.)
export const LETTER_PREFIX = { e: 'ensign' };
const STOP = new Set(['rig', 'rigs', 'no', 'num', 'number', 'drilling']);

/** "PD534 #2" -> ["precision", "534", "2"]; "Ovintiv E860" -> ["ovintiv", "ensign", "860"] */
export function queryTokens(text) {
  const raw = String(text || '').toLowerCase().replace(/[#,]/g, ' ').split(/\s+/).filter(Boolean);
  return raw
    .flatMap((t, i) => {
      const one = t.match(/^([a-z])-?(\d+)$/);   // "e860", "e-860"
      if (one && LETTER_PREFIX[one[1]]) return [LETTER_PREFIX[one[1]], one[2]];
      if (LETTER_PREFIX[t] && /^\d+$/.test(raw[i + 1] || '')) return [LETTER_PREFIX[t]];   // "E 860"
      const m = t.match(/^([a-z]{2,})(\d+[a-z]?)$/);
      return m ? [m[1], m[2]] : [t];
    })
    .filter((t) => t && !STOP.has(t))
    .map((t) => ALIASES[t] || t);
}

/** Precomputed search fields for one rig (build once per data load). */
export function indexRig(r) {
  const hay = [r.name, r.contractor, r.contractorFull, r.operator, r.well, r.loc, r.uwi, r.wa, r.licence, r.field,
    r.prov === 'AB' ? 'alberta' : r.prov === 'BC' ? 'bc british columbia' : '']
    .filter(Boolean).join(' ').toLowerCase();
  return {
    num: String(r.rig ?? '').toLowerCase().replace(/^0+/, ''),
    brand: String(r.contractor || '').toLowerCase(),
    hay,
    words: [...new Set(hay.split(/[^a-z0-9]+/).filter((w) => w.length >= 3))],
  };
}

/** Levenshtein distance between a and b, or Infinity once it exceeds max. */
export function editDistance(a, b, max = 2) {
  if (Math.abs(a.length - b.length) > max) return Infinity;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return Infinity;
    prev = cur;
  }
  return prev[b.length] <= max ? prev[b.length] : Infinity;
}

function tokenScore(ix, t) {
  if (/^\d+[a-z]?$/.test(t)) {
    const n = t.replace(/^0+/, '') || '0';
    if (ix.num === n) return 10;                 // exact rig number
    if (ix.num.startsWith(n)) return 4;          // still typing: "53" -> 534
    return ix.hay.includes(t) ? 1 : 0;           // inside a licence / UWI / LSD
  }
  if (ix.brand.startsWith(t)) return 8;          // contractor: "ens", "precision"
  if (ix.words.some((w) => w.startsWith(t))) return 5;
  if (ix.hay.includes(t)) return 3;
  if (t.length >= 4) {                           // one typo (two for long words): "ovintive", "savana"
    const max = t.length >= 7 ? 2 : 1;
    if (ix.words.some((w) => editDistance(t, w, max) <= max)) return 2;
  }
  return 0;
}

/** Score of a rig for the query tokens; 0 = not a match. */
export function scoreRig(ix, toks) {
  let s = 0;
  for (const t of toks) {
    const v = tokenScore(ix, t);
    if (!v) return 0;
    s += v;
  }
  return s;
}

/**
 * Matching entries ({ ix, ... }) best first. When some rig matches the typed number
 * exactly, rigs that only contain those digits inside a licence/LSD are dropped:
 * "PD 534" should not also list Precision 153 because its licence is 0505341.
 * `tiebreak(a, b)` orders equal scores (nearest first, or newest).
 */
export function matchRigs(entries, text, tiebreak = () => 0) {
  const toks = queryTokens(text);
  const hits = [];
  for (const e of entries) {
    const s = scoreRig(e.ix, toks);
    if (s) hits.push({ e, s, weak: toks.some((t) => tokenScore(e.ix, t) === 1) });
  }
  const list = hits.some((h) => !h.weak) ? hits.filter((h) => !h.weak) : hits;
  return list.sort((a, b) => b.s - a.s || tiebreak(a.e, b.e)).map((h) => h.e);
}

/**
 * A rig's earlier reports with repeats removed. The regulator files list the same report once
 * per day it stays in the window, so a rig's history was often the same line two to four times.
 * (Not called `history`: that would shadow the browser's window.history in app.js.)
 */
const eventKey = (h) => [h.date, String(h.activity || '').toLowerCase(), String(h.well || '').replace(/\s+/g, ' ').trim(), h.loc].join('|');
/** Two reports of the same thing (same time, activity, well and location). */
export const sameEvent = (a, b) => !!a && !!b && eventKey(a) === eventKey(b);
export function uniqueEvents(events = []) {
  const seen = new Set();
  return events.filter((h) => {
    const k = eventKey(h);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
