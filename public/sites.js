// "My sites": saved locations with notes and a custom route, stored on this device.
//
// Storage: localStorage key `rigs-sites-v1` (namespaced: novixel.ca is shared with other
// apps). Data never leaves the phone unless the user shares a link or backs up to a file.
// Everything read from storage, a backup file or a share link goes through cleanSite().

import { cleanTrack } from './drive.js';

export const STORE_KEY = 'rigs-sites-v1';
const LIMITS = { name: 120, loc: 120, notes: 5000, start: 200, step: 300, steps: 40 };
export const MAX_WAYPOINTS = 9;   // Google Maps URL limit (3 if it opens in a phone browser, not the app)

/**
 * @typedef {{ text: string, km: number|null, lat: number|null, lon: number|null, auto?: boolean }} Step
 *   auto: the point was placed by "Place pins for me" (follow.js), not tapped by the user
 *   kmAuto: the distance was measured on the road map, not typed
 * @typedef {{ id: string, name: string, lat: number, lon: number, loc: string, notes: string,
 *   rigId: string|null, route: { start: string, steps: Step[] }, track: Track|null, updated: number }} Site
 * @typedef {{ line: string, km: number, at: number }} Track  a drive recorded in the Lease road view (drive.js)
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
    rigWell: str(s.rigWell, 60),
    rigDate: str(s.rigDate, 30),
    movedSeen: str(s.movedSeen, 30),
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
    track: cleanTrack(s.track),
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
  enc: (s) => {   // in pieces: a long site (notes, 40 steps, a recorded drive) is too many arguments for one call
    const bytes = new TextEncoder().encode(s);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  dec: (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))),
};
export function encodeShare(site) {
  const { id, name, lat, lon, loc, notes, rigId, route, track, updated } = cleanSite(site);
  return b64url.enc(JSON.stringify({ v: 1, id, name, lat, lon, loc, notes, rigId, route, ...(track ? { track } : {}), updated }));
}
export function decodeShare(code) {
  try { return cleanSite(JSON.parse(b64url.dec(code))); } catch { return null; }
}

// Moving house: the old novixel.ca/rigs page sends its saved sites to gotorig.ca in the link's
// #import= part (never sent to a server), since each website keeps its own browser storage.
export function encodeMove(sites) {
  const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, sites }));
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function decodeMove(code) {
  try { const j = JSON.parse(b64url.dec(code)); return Array.isArray(j?.sites) ? j.sites : null; } catch { return null; }
}

// ------------------------------------------------------------------ routes
// Crew shorthand -> the words the rest of this file reads. Run on the whole sheet before it is
// split, so the saved steps read the same way ("rge rd 92" is saved as "range rd 92").
const SHORTHAND = [
  [/\b(?:hiway|hiwy|hgwy|hway|highwy|hwy\.)(?=[\s#]*\d|\s|$)/gi, 'hwy'],
  [/\b(hwy|highway)#?(\d)/gi, '$1 $2'],                                         // "hwy43", "hwy#43"
  [/\b(?:rge|rng|rnge|rang)\.?\s*(rd|road)\b\.?/gi, 'range $1'],                // "rge rd 92", "RNG RD 92"
  [/\b(?:twnshp|twnship|twshp|twsp|tshp)\b\.?/gi, 'twp'],                       // "twnshp rd 710" 
  [/\blft\b/gi, 'left'],
  [/\b(?:rght|rgt|rht)\b/gi, 'right'],
  [/\b(?:aprox|aprx|appx|apx|approx)\b\.?/gi, 'approx'],
  [/\blse\b/gi, 'lease'],
  [/(\d)\s*kms\b/gi, '$1 km'],
];
const MILES = /\b\d+(?:[.,]\d+)?\s*(?:mi|miles?)\b|\bmiles\b/i;
/** Does the sheet give distances in miles? Only when it says so: kilometres are the default. */
export const sheetSaysMiles = (text) => MILES.test(String(text || ''));

/**
 * Crew shorthand to plain words, and "turns into" dropped. With miles, a bare "go 5" is 5 mi.
 *   "lft on rge rd 92 aprox 5 kms" -> "left on range rd 92 approx 5 km"
 */
export function normalizeDirections(text, { miles = sheetSaysMiles(text) } = {}) {
  let t = String(text || '');
  for (const [re, to] of SHORTHAND) t = t.replace(re, to);
  // "Hwy 43 turns into Hwy 2": the same road under a new name, not a turn.
  t = t.replace(new RegExp(String.raw`\b(?:(?:it|the\s+road|road)\s+)?(?:turns|becomes|changes)\s+(?:in)?to\s+(?:the\s+)?(?:${NUMROAD}|[a-z0-9.'&-]+(?:\s+[a-z0-9.'&-]+){0,3}?\s+${ROADWORD}\b|[a-z0-9.'&-]+)?`, 'gi'), ' ');
  if (miles) t = t.replace(BARE_GO, (m, n) => `${m} mi`);
  return t.replace(/[ \t]{2,}/g, ' ');
}

// Distances in typed directions: "60 km", "7.5km", "800 m", "5 miles". A number glued to a letter
// (e.g. the 5 in "W5M") is not a distance.
// ".8km" (no leading zero) is 0.8 km too.
const DIST = /(?:^|[^\w./-])(\d+(?:[.,]\d+)?|\.\d+)\s*(km|kms|kilometers?|kilometres?|k|miles?|mi|m|meters?|metres?)\b/i;
/** A number and its unit -> km. Kilometres unless it says miles; "2 m" is a short "2 km", not 2 metres. */
function toKm(v, unit) {
  if (/^k/i.test(unit)) return v;
  if (/^mi/i.test(unit)) return Math.round(v * 1.609344 * 1000) / 1000;
  if (/^m$/i.test(unit) && v < 10) return v;
  return v / 1000;
}
export function distanceIn(text) {
  const m = String(text || '').match(DIST);
  if (!m) return null;
  return toKm(parseFloat(m[1].replace(',', '.')), m[2]);
}
// "go 0.2", "travel approx 24.5": a bare number after a driving word is a distance.
const BARE_GO = /\b(?:go|drive|travel|continue|follow\w*)(?:\s+(?:for|about|approx\.?|another|down|up|along|it))*\s+~?(\d{1,3}(?:[.,]\d+)?|\.\d+)(?![\d.,]|\s*(?:th|st|nd|rd|ave|street|road|hwy|km|kms|k|mi|miles?|m|kilomet\w*|met(?:er|re)s?)\b)/gi;

/** Every distance in a piece of text, in km ("go 0.2" after go/drive/travel counts as km). */
function distancesIn(text) {
  const out = [];
  const re = new RegExp(DIST.source, 'gi');
  for (const m of String(text).matchAll(re)) out.push(toKm(parseFloat(m[1].replace(',', '.')), m[2]));
  if (!out.length) {
    const bare = String(text).match(/\b(?:go|drive|travel|continue|follow\w*)(?:\s+(?:for|about|approx\.?|another|down|up|along|it))*\s+~?(\d{1,3}(?:[.,]\d+)?|\.\d+)(?![\d.,]|\s*(?:th|st|nd|rd|ave|street|road|hwy)\b)/i);
    if (bare) out.push(parseFloat(bare[1].replace(',', '.')));
  }
  return out;
}

// Where a new step starts inside a run-on sentence:
//   explicit turns   "turn right", "hang a left", "right on RR 64"
//   "to <road>"      "hwy 49 to BA road", "24.5 km to Cabin rd" (turn onto that road, side unknown)
const ROADWORD = String.raw`(?:road|rd|hwy|highway|trail|lane|ln|ave|avenue|street|st|drive|dr|fsr|lease road|access road)`;
const NUMROAD = String.raw`(?:hwy|highway|rr|range\s*road|range\s*rd|twp|twp\s*rd|township\s*road|township\s*rd|road|rd)\s*#?\s*\d+[a-z]?(?![.,]?\d|\s*(?:km|kms|k|m|kilomet\w*|met(?:er|re)s?)\b)`;
const TURN_AT = new RegExp(String.raw`\b(?:(?:turn|hang\s+a|take\s+a|make\s+a|hook\s+a|go|bear|veer|stay|keep)\s+)?(?:(?:sharp|hard|slight|quick)\s+)?(?:right|left|rt|lt)\b(?!\s+(?:side|hand|of)\b)`, 'gi');
const TO_ROAD = new RegExp(String.raw`\b(?:to|onto|until|till|up\s+to)\s+(?:the\s+)?(?:${NUMROAD}|[a-z0-9.'&-]+(?:\s+[a-z0-9.'&-]+){0,3}?\s+${ROADWORD})\b`, 'gi');
//   "continue straight on 11-15 access for 3 km" (no turn, but its own step and its own pin)
const STRAIGHT = /\b(?:(?:continue|keep(?:\s+going)?|carry\s+on|go|stay)\s+straight|straight\s+(?:on|onto|through|thru|across|past))\b/i;
const STRAIGHT_AT = new RegExp(String.raw`\b(?:continue|keep(?:\s+going)?|carry\s+on|go|stay)\s+straight\b`, 'gi');
// A road named right after on/onto needs no "road" word: "left onto Canfor for 11.6km", "right on Cut Across 7.5 km".
const BARE_ONTO = new RegExp(String.raw`\b(?:right|left|rt|lt|straight)\s+(?:on|onto)\s+(?:the\s+)?([a-z0-9.'&-]+(?:\s+[a-z0-9.'&-]+){0,3}?)(?=\s+(?:for|travel|go|drive|about|approx|around|roughly|until|till|then|to|past|and|~|\d)\b|\s*~|\s*[.,;!]|\s*$)`, 'i');
const FILLER = /^(?:the|a|an|this|that|there|here)$/i;
// "south on the Benbow Road", "head west along Gold Creek Road": the road a step drives, with no turn onto it.
const ALONG = new RegExp(String.raw`\b(?:north|south|east|west)(?:bound)?\s+(?:on|along|down|up)\s+(?:the\s+)?([a-z0-9.'&-]+(?:\s+[a-z0-9.'&-]+){0,3}?\s+${ROADWORD})\b`, 'i');
const FORK = /\b(?:stay|keep)\s+(?:to\s+the\s+)?(?:right|left|rt|lt)\b/i;
// "Stay right at 2.5km and travel 4.5km": the fork is 2.5 km along the road before it, and 4.5 km
// is the whole of that road (2 km more after the fork). The Fox Creek sheet (Dec 28) reads that way.
const FORK_AT = new RegExp(String.raw`\b(?:stay|keep)\s+(?:to\s+the\s+)?(?:right|left|rt|lt)\s+at\s+(?:km\s*)?~?(\d+(?:[.,]\d+)?|\.\d+)\s*(?:km|kms|k)?\b(?:.*?\b(?:and\s+)?(?:travel|go|drive|continue|for)\b\D*?(\d+(?:[.,]\d+)?|\.\d+)\s*(?:km|kms|k)\b)?`, 'i');
// "From the hwy 40 traffic circle", "From Hwy 97 & Hwy 2": a place on the highway network, not a town.
const HWY = String.raw`(?:hwy|highway)\s*#?\s*\d+[a-z]?`;
const LANDMARK_WORD = String.raw`(?:traffic\s+circle|roundabout|circle|junction|jct|intersection|interchange|overpass|cloverleaf)`;
const LANDMARK_START = new RegExp(String.raw`^(${HWY}(?:\s*(?:&|and|\/|x|at)\s*${HWY})?(?:\s+${LANDMARK_WORD})?)\b`, 'i');

/**
 * "hwy 40 traffic circle" -> { kind: 'roundabout', refs: ['40'] }
 * "Hwy 97 & Hwy 2"        -> { kind: 'junction', refs: ['97', '2'] }
 * Anything else (a town name, a bare "hwy 40") -> null.
 */
export function parseLandmark(text) {
  const t = String(text || '').trim().replace(/^(?:the|a)\s+/i, '');
  const m = t.match(LANDMARK_START);
  if (!m) return null;
  const refs = [...m[1].matchAll(/(?:hwy|highway)\s*#?\s*(\d+[a-z]?)/gi)].map((x) => x[1].toLowerCase());
  if (/traffic\s+circle|roundabout|circle/i.test(m[1])) return { kind: 'roundabout', refs: refs.slice(0, 1) };
  if (refs.length === 2) return { kind: 'junction', refs };
  return null;
}

/**
 * What one step asks for: which way to turn at its start, the road to turn onto, a compass
 * heading, the km to drive after the turn, and whether it ends the trip ("into the lease").
 * @returns {{ side: 'right'|'left'|null, onto: string|null, heading: string|null, km: number|null, into: boolean, straight: boolean, start: string|null }}
 */
export function stepIntent(text) {
  const t = normalizeDirections(text);
  const side = (t.match(/\b(right|left|rt|lt)\b(?!\s+(?:side|hand|of)\b)/i)?.[1] || '').toLowerCase();
  const onto = t.match(new RegExp(String.raw`\b(?:right|left|rt|lt)\s+(?:on|onto|at|to|into)\s+(?:the\s+)?(${NUMROAD}|[a-z0-9.'&-]+(?:\s+[a-z0-9.'&-]+){0,3}?\s+${ROADWORD})\b`, 'i'))?.[1]
    || t.match(new RegExp(String.raw`\b(?:to|onto|until|till|up\s+to)\s+(?:the\s+)?(${NUMROAD}|[a-z0-9.'&-]+(?:\s+[a-z0-9.'&-]+){0,3}?\s+${ROADWORD})\b`, 'i'))?.[1]
    || t.match(BARE_ONTO)?.[1]?.replace(/^(?:the)\s+/i, '')
    || t.match(new RegExp(String.raw`\b(${NUMROAD})\b`, 'i'))?.[1]   // "hwy 49", "north on RR 64"
    || t.match(ALONG)?.[1]   // "head south on the Benbow Road"
    || null;
  const heading = (t.match(/\b(north|south|east|west)(?:bound)?\b/i)?.[1] || '').toLowerCase() || null;
  const ks = distancesIn(t);
  const start = startOf(t);
  return {
    side: side ? (side[0] === 'r' ? 'right' : 'left') : null,
    onto: onto ? onto.replace(/\s+/g, ' ').trim() : null,
    heading,
    km: ks.length ? Math.round(ks.reduce((a, b) => a + b, 0) * 1000) / 1000 : null,
    into: /\binto\b/i.test(t) && !/\binto\s+(?:town|the\s+city)\b/i.test(t),
    straight: !side && STRAIGHT.test(t),
    // "Stay right at the Y", "keep left": a fork, where the road splits and neither way is a real turn.
    fork: !!side && FORK.test(t),
    start,
  };
}

/** "From the hwy 40 traffic circle travel 22.5km" -> "hwy 40 traffic circle"; "From Dawson Creek take hwy 49" -> "Dawson Creek". */
function startOf(t) {
  const m = t.match(/^\W*(?:from|form|frm|start(?:ing)?(?:\s+(?:at|from|in))?|leave|leaving|(?:head(?:ing)?\s+)?out\s+of|outta)\s+(.+)$/i);
  if (!m) return null;
  const rest = m[1].replace(/^(?:(?:the|a|an)\s+)+/i, '');
  const lm = rest.match(LANDMARK_START);
  if (lm && parseLandmark(lm[1])) return lm[1].replace(/\s+/g, ' ').trim();   // highway landmarks win
  if (lm) return null;   // "from hwy 49 east": a road, not a place (step 1 joins that road)
  const place = rest.match(/^(.+?)(?=\s*(?:\.|,|;|$)|\s+(?:take|go|head|drive|travel|on|north|south|east|west|hwy|highway)\b)/i)?.[1]?.trim();
  return place && !FILLER.test(place) && /[a-z]{2}/i.test(place) ? place : null;
}

/**
 * Typed or pasted directions -> steps. A new step starts at each line, "then", ";", turn
 * ("turn right", "left on RR 64") and "to <road>". Pieces with no turn (e.g. "go past the
 * plant", "down that road 5 km") stay with the step before them.
 *   "From Dawson Creek go 5 km then right 60 km then left 7 km" -> 3 steps (5, 60, 7 km)
 *   "hwy 49 to BA road travel for 24.5km to Cabin rd. Turn right go past the plant ..." -> one step per turn
 */
export function parseDirections(text) {
  const steps = splitDirections(text).slice(0, LIMITS.steps).map(({ text: t }) => ({ text: t.slice(0, LIMITS.step), km: stepIntent(t).km, lat: null, lon: null }));
  // "Turn right onto McCorkles Road. Stay right at 2.5km and travel 4.5km": the 2.5 km belong to
  // McCorkles Road (where the fork is), and the fork step drives what is left of the 4.5.
  steps.forEach((st, i) => {
    const m = i > 0 && normalizeDirections(st.text).match(FORK_AT);
    if (!m) return;
    const at = parseFloat(m[1].replace(',', '.')), total = m[2] != null ? parseFloat(m[2].replace(',', '.')) : null;
    const prev = steps[i - 1];
    if (prev.km == null) prev.km = at;
    if (total != null) st.km = total > at ? Math.round((total - at) * 1000) / 1000 : total;
  });
  return steps;
}

function splitDirections(text) {
  const pieces = [];
  for (const line of normalizeDirections(text).split(/\r?\n|;|,?\s+\bthen\b\s+/i)) {
    const l = line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '');           // drop list markers: "1.", "2)", "-"
    const cuts = new Set([0]);
    const turnEnds = [];
    for (const m of l.matchAll(TURN_AT)) {
      if (/\bon\s+(?:the\s+|your\s+)?$/i.test(l.slice(0, m.index))) continue;   // "lease on the right": where it is, not a turn
      cuts.add(m.index); turnEnds.push(m.index + m[0].length);
    }
    for (const m of l.matchAll(STRAIGHT_AT)) cuts.add(m.index);
    // "Left onto Gold rd for 19km" is one step: the "onto" belongs to the turn just before it.
    // So is "left at km 41 onto the B road" (a km marker between the turn and the road).
    for (const m of l.matchAll(TO_ROAD)) if (!turnEnds.some((e) => e <= m.index && !l.slice(e, m.index).replace(/^\s*at\s+km\s*#?\s*\d+(?:[.,]\d+)?\b/i, '').trim())) cuts.add(m.index);
    const at = [...cuts].sort((a, b) => a - b);
    at.forEach((c, i) => pieces.push({ text: l.slice(c, at[i + 1] ?? l.length).trim(), line: i === 0 }));
  }
  const steps = [];
  for (const p of pieces) {
    if (!p.text.replace(/[\s.,]+/g, '')) continue;
    const it = stepIntent(p.text), prev = steps.at(-1);
    const turns = it.side || it.onto || it.heading || it.straight;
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
    // ("north on Hwy 88 to km 226" is a whole step: it says which way, and how far by the km posts.)
    steps.push({ text: p.text, bare: !!it.onto && !it.side && !it.straight && it.km == null && !it.heading && !/\bkm\s*#?\s*\d/i.test(p.text)
      && !/\b(?:go|drive|travel|past|continue|follow)\b/i.test(p.text) });
  }
  return steps;
}

// Words a sentence can't end on: pasted text that stops on one was cut off (a text-message
// preview, a copy that missed the last line). Crews do end on "into" ("left into"), so it only warns.
const DANGLING = /\b(?:to|onto|on|into|the|a|an|and|for|at|then|turn|take|go|travel|drive|head|past|of|with|until|till|toward|towards|via|from|by|about|approx|another)$/i;

/**
 * Problems with pasted directions the user should know about: the text looks cut off, or some of
 * it won't fit (more than 40 steps, a step over 300 characters). [] when it's fine.
 */
export function directionsWarnings(text, room = LIMITS.steps) {
  const t = String(text || '').trim();
  if (!t) return [];
  const notes = [];
  const end = t.replace(/[\s"')\]]+$/, '');
  const tail = end.split(/\s+/).slice(-4).join(' ');
  if (/(?:\.\.\.|…)$/.test(end) || (!/[.!?]$/.test(end) && DANGLING.test(end)))
    notes.push(`The directions stop at “…${tail.replace(/(?:\.\.\.|…)$/, '')}”, so they look cut off. Check that you copied the whole message.`);
  const all = splitDirections(t);
  if (all.length > room) notes.push(`Only the first ${room} step${room === 1 ? '' : 's'} fit. The last ${all.length - room} were left out.`);
  const long = all.slice(0, room).findIndex((p) => p.text.length > LIMITS.step);
  if (long >= 0) notes.push(`Step ${long + 1} is longer than ${LIMITS.step} characters, so its end was cut. Split it into two steps.`);
  return notes;
}

// "km 20", "at km 35 bridge": a marker on the road or an odometer reading, not a distance driven.
const READING = /\bkm\s*#?\s*(\d{1,3}(?:[.,]\d+)?)(?![\d.,]|\s*(?:km|kms|k)\b)/gi;
const HWY_IN = /\b(?:hwy|highway)\s*#?\s*\d/i;

/**
 * Directions that count lease-road km markers ("right onto the lease road, km 20, km 35 bridge,
 * left at km 41") instead of distances: give each step without a distance the km its readings
 * tell. Readings on a lease road start at 0 where you turn onto it, so a step goes as far as its
 * last reading, or to the "at km N" where the next turn is. Readings on the first step, when it is
 * on a highway, are highway km posts (not from the start), so they are left alone.
 */
export function readingsToKm(steps) {
  const out = steps.map((s) => ({ ...s }));
  const own = out.map(() => []), turnAt = out.map(() => null);
  out.forEach((s, i) => {
    for (const m of String(s.text).matchAll(READING)) {
      const v = parseFloat(m[1].replace(',', '.'));
      // "right at km 41 ...": where this step's turn is, a reading on the road before it.
      if (i > 0 && m.index < 24 && /\bat\s*$/i.test(s.text.slice(0, m.index))) turnAt[i] = v;
      else own[i].push(v);
    }
  });
  out.forEach((s, i) => {
    if (s.km != null) return;
    if (i === 0 && HWY_IN.test(s.text)) return;
    const end = turnAt[i + 1] ?? (own[i].length ? Math.max(...own[i]) : null);
    if (end != null && end > 0) { s.km = end; s.kmReading = true; }
  });
  return out;
}

/** Does this (typed or pasted into the search bar) read like driving directions? */
export function looksLikeDirections(text) {
  const t = String(text || '').trim();
  if (t.length < 24) return false;
  const steps = splitDirections(t);
  const turns = steps.filter((s) => { const it = stepIntent(s.text); return it.side || it.straight || (it.heading && it.onto); }).length;
  const kms = (t.match(new RegExp(DIST.source, 'gi')) || []).length + (t.match(READING) || []).length;
  return steps.length >= 2 && turns >= 1 && (kms >= 1 || turns >= 2);
}

// ------------------------------------------------------------------ sheets written backwards
// Some sheets start at the lease and drive out to the highway ("From the lease go 2 km, right on
// RR 92 for 6 km, left on Hwy 43 to GP"). Read that way round, the search would start in the wrong
// place, so the app spots it and offers to flip it.
const SITE_WORD = String.raw`(?:lease|site|location|loc|rig|pad|well\s*site|camp|battery|plant)`;
const FROM_SITE = new RegExp(String.raw`^\W*(?:from|leaving|leave|exit(?:ing)?|out\s+of|coming\s+out\s+of|head(?:ing)?\s+out\s+of)\s+(?:the\s+|your\s+)?${SITE_WORD}\b`, 'i');
const TOWN_ALIAS = { gp: 'Grande Prairie', dc: 'Dawson Creek', fsj: 'Fort St. John' };
const TO_TOWN = /\b(?:to|into|back\s+to|towards?)\s+(?:the\s+)?(?:town|city|pavement|highway|hwy|blacktop)\b/i;
const TO_PLACE = /\b(?:to|into|back\s+to)\s+((?:gp|dc|fsj)\b|[A-Z][A-Za-z.']+(?:\s+[A-Z][A-Za-z.']+){0,2})\W*$/;

/**
 * Is this sheet written from the site out to town? { start } names the town to start from when
 * the last step says ("... to GP"), else null. Returns null when it reads the normal way.
 */
export function reversedSheet(steps) {
  if (steps.length < 2) return null;
  const first = String(steps[0].text || ''), last = String(steps.at(-1).text || '');
  if (/^\W*(?:from|form|frm|start|leave|leaving)\b/i.test(first) && !FROM_SITE.test(first)) return null;   // "From GP ..."
  const out = FROM_SITE.test(first);
  const town = last.match(TO_PLACE)?.[1];
  const home = TO_TOWN.test(last) || (town && !/^(?:the|lease|site|rig|location)$/i.test(town));
  if (!out && !home) return null;
  if (!out && /\binto\b/i.test(last) && !TO_TOWN.test(last) && !town) return null;
  const start = town ? (TOWN_ALIAS[town.toLowerCase()] || town) : null;
  return { start };
}

const OPP_SIDE = { right: 'left', left: 'right' };
const OPP_HEADING = { north: 'south', south: 'north', east: 'west', west: 'east' };
const km1 = (k) => `${Math.round(k * 10) / 10} km`;
/**
 * A sheet written from the site out, flipped to drive in: the roads in the other order, every
 * left a right. Returns the new text (one step per line) for parseDirections.
 *   "From the lease left on lease road 2 km / right on RR 92 6 km / left on Hwy 43 to GP"
 *   -> "From Grande Prairie take Hwy 43 / Turn right onto RR 92 for 6 km / Turn left onto lease road for 2 km / Turn right into the lease"
 */
export function flipDirections(steps, start = reversedSheet(steps)?.start || null) {
  let its = steps.map((s) => ({ ...stepIntent(s.text), km: s.km ?? stepIntent(s.text).km }));
  // "From the lease" on its own (the turn comes in the next piece): nothing to drive yet.
  if (its.length > 1 && !its[0].side && !its[0].onto && its[0].km == null) its = its.slice(1);
  const n = its.length, lines = [];
  for (let j = 0; j < n; j++) {
    const leg = its[n - 1 - j];
    const road = leg.onto && !new RegExp(String.raw`^${SITE_WORD}$`, 'i').test(leg.onto) ? leg.onto : null;
    const head = leg.heading ? ` ${OPP_HEADING[leg.heading]}` : '';
    const dist = leg.km != null ? ` for ${km1(leg.km)}` : '';
    if (j === 0) {
      lines.push(`${start ? `From ${start} take` : 'Take'} ${road || 'the road'}${head}${dist}`);
      continue;
    }
    const side = OPP_SIDE[its[n - j].side];
    const turn = side ? `Turn ${side}` : 'Turn';
    lines.push(`${turn}${road ? ` onto ${road}` : ''}${head}${dist}`);
  }
  const into = OPP_SIDE[its[0].side];
  lines.push(into ? `Turn ${into} into the lease` : 'Into the lease');
  return lines.join('\n');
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
