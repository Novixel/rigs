// Nicknames crews use for roads, rigs and operators, and what they mean.
//
// The server keeps these in Postgres (table `aliases`, seeded from DEFAULT_ALIASES) and serves
// them at /api/aliases, so new ones can be added without shipping the app. The app applies
// whatever it gets on top of its built-in ones (search.js ALIASES / LETTER_PREFIX, follow.js
// ROAD_ALIASES), and keeps working offline or on a static host with the built-ins alone.
//
// kind   'road'      a road name -> the name on the map or sign
//        'rig'       rig shorthand -> contractor ('pd' -> 'precision')
//        'operator'  operator shorthand -> operator name word ('ovv' -> 'ovintiv')
// match  'name'      whole name, "the", "'s" and a trailing road/rd optional (roads)
//        'token'     one search word (rigs, operators)
//        'letter-prefix'  a letter glued to a rig number: "E860" = Ensign 860
import { ALIASES, LETTER_PREFIX } from './search.js';
import { ROAD_ALIASES } from './follow.js';

export const DEFAULT_ALIASES = [
  { kind: 'road', alias: "Paul's Cut Across", canonical: 'Two Lakes Cut Across', match: 'name', source: 'field notes 2026-12', confidence: 0.9, region: 'Grande Prairie' },
  { kind: 'road', alias: 'Pincher', canonical: 'Penny Pincher', match: 'name', source: 'field notes 2026-12', confidence: 0.9, region: 'Grande Prairie' },
  { kind: 'road', alias: 'Canfor', canonical: 'Canfor 2000 Rd', match: 'name', source: 'field notes 2026-12', confidence: 0.9, region: 'Grande Prairie' },
  { kind: 'road', alias: 'Gold Road', canonical: 'Gold Ck Rd', match: 'name', source: 'field notes 2026-12', confidence: 0.9, region: 'Grande Prairie' },
  { kind: 'rig', alias: 'E', canonical: 'Ensign', match: 'letter-prefix', source: 'field notes 2026-12', confidence: 0.95, region: 'AB/BC' },
  { kind: 'rig', alias: 'PD', canonical: 'Precision', match: 'token', source: 'app default', confidence: 1, region: 'AB/BC' },
  { kind: 'rig', alias: 'PDC', canonical: 'Precision', match: 'token', source: 'app default', confidence: 1, region: 'AB/BC' },
  { kind: 'rig', alias: 'ESI', canonical: 'Ensign', match: 'token', source: 'app default', confidence: 1, region: 'AB/BC' },
];

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** "Paul's Cut Across" -> /^(?:the\s+)?paul'?s[\s-]+cut[\s-]+across(?:\s+(?:road|rd))?$/i */
export function roadAliasPattern(alias) {
  const words = String(alias).trim().replace(/\s+(?:road|rd)$/i, '').split(/\s+/)
    .map((w) => escape(w.toLowerCase()).replace(/'/g, "'?"));
  return new RegExp(String.raw`^(?:the\s+)?${words.join('[\\s-]+')}(?:\s+(?:road|rd))?$`, 'i');
}

/** Apply aliases from the server. Returns how many were new to this app. Bad rows are skipped. */
export function applyAliases(list) {
  let added = 0;
  for (const a of Array.isArray(list) ? list : []) {
    const alias = String(a?.alias || '').trim(), canonical = String(a?.canonical || '').trim();
    if (!alias || !canonical || alias.length > 60 || canonical.length > 80) continue;
    if (a.kind === 'road') {
      if (ROAD_ALIASES.some(([re, to]) => to === canonical && re.test(alias))) continue;
      ROAD_ALIASES.push([roadAliasPattern(alias), canonical]); added++;
    } else if (a.kind === 'rig' || a.kind === 'operator') {
      const k = alias.toLowerCase(), v = canonical.toLowerCase().split(/\s+/)[0];
      if (a.match === 'letter-prefix') {
        if (!/^[a-z]$/.test(k) || LETTER_PREFIX[k] === v) continue;
        LETTER_PREFIX[k] = v; added++;
      } else {
        if (!/^[a-z0-9]{2,}$/.test(k) || ALIASES[k] === v) continue;
        ALIASES[k] = v; added++;
      }
    }
  }
  return added;
}
