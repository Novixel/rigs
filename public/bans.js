// Road bans: the parts that don't need a map or a network, so they can be tested.
// Alberta: the province's Road Ban List (a PDF, read by server/pdftext.mjs) → rows of
//   { section, road, desc, pct }. BC: each service area's seasonal load restriction notice (plain
//   text) → { status, effective, lines }. Contacts in the notices (names, phones, emails) are dropped.
// Each ban keeps where it came from and when, and the app shows both with it.

export const AB_SOURCE = 'https://www.alberta.ca/road-bans';
export const AB_PDF = 'https://transportation.alberta.ca/content/doctype260/production/trans-road-bans-list.PDF';
export const BC_SOURCE = 'https://www.th.gov.bc.ca/BCHighways/loadrestrictions/loadrestrictions.htm';
export const BC_AREA = (n) => `https://www.th.gov.bc.ca/roadreports/lr.asp?filename=dist${String(n).padStart(2, '0')}.txt`;
export const BC_AREAS = ['South Vancouver Island', 'Central Vancouver Island', 'North Vancouver Island', 'Howe Sound', 'Sunshine Coast',
  'Lower Mainland', 'Fraser Valley', 'South Okanagan', 'Kootenay Boundary', 'Central Kootenay', 'East Kootenay', 'Selkirk',
  'Okanagan-Shuswap', 'Nicola', 'Thompson', 'South Cariboo', 'Central Cariboo', 'North Cariboo', 'Fort George', 'Robson',
  'South Peace', 'North Peace', 'Nechako', 'Lakes', 'Bulkley Nass', 'Skeena', 'North Coast', 'Stikine'];

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/** "Monday, December 21, 2026" / "June 15th, 2026" → "2026-12-21" ('' if none). */
export function isoDate(s) {
  const m = /(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/i.exec(String(s || ''));
  if (!m) return '';
  return `${m[3]}-${String(MONTHS.indexOf(m[1].toLowerCase()) + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}

const SECTIONS = [[/^On Provincial Highways/i, 'highway'], [/^On Access Roads/i, 'access'], [/^On Indian Reserves/i, 'reserve'],
  [/^On Metis Settlements/i, 'metis'], [/^On Roads in Improvement Districts/i, 'district']];

/**
 * Alberta's list, from pdfLines(): { list, created, effective, rows, lifted, note }.
 * rows: { section, road, desc, pct } for every road under 100% (the "all other roads: 100" lines are left out).
 */
export function parseAbList(lines) {
  const out = { list: '', created: '', effective: '', rows: [], lifted: [], note: '' };
  let cols = null, section = '', part = 'changes', last = null, pctX = Infinity;
  let change = { pct: null, action: 'lifted' }, changeOn = '';   // "Axle Weight Restrictions of 75% Will Be Lifted On:", its "Effective …"
  for (const l of lines) {
    const text = l.cells.map((c) => c.text).join(' ');
    if (/^Created:/i.test(text)) { out.created ||= isoDate(text); continue; }
    if (/^Classification:|^Page \d|^Percentage$|^Road Ban List$/i.test(text)) continue;
    if (/^New List:/i.test(text)) { part = 'new'; out.list = text.replace(/^New List:\s*/i, '').replace(/[()\s]/g, '').replace(/-+/g, '-'); continue; }
    if (/^Effective\b/i.test(text)) { if (part === 'new') out.effective ||= isoDate(text); else changeOn ||= isoDate(text); continue; }
    const ch = /Restrictions? of (\d{2,3})\s*%\s*will be (lifted|imposed|placed|reduced|increased|changed)/i.exec(text);
    if (ch && part === 'changes') { change = { pct: +ch[1], action: /lifted/i.test(ch[2]) ? 'lifted' : 'imposed' }; last = null; continue; }
    if (/^Municipalities have road bans/i.test(text)) { out.note = 'Municipalities have road bans in effect. Check with the county or municipal district.'; continue; }
    const sec = SECTIONS.find(([re]) => re.test(text));
    if (sec) { section = sec[1]; part = 'new'; last = null; continue; }
    // the column heads tell where each column starts ("Axle Weight" can sit a little off the row)
    const aw = l.cells.find((c) => /^(Percentage )?Axle Weight$/.test(c.text));
    if (aw) pctX = aw.x - 4;
    if (aw && l.cells.length === 1) continue;
    const head = l.cells.find((c) => c.text === 'Road');
    if (head && l.cells.some((c) => /^Description/.test(c.text))) {
      const d = l.cells.find((c) => /^Description/.test(c.text)), p = l.cells.find((c) => /Axle Weight|Percentage/.test(c.text));
      cols = { desc: d.x - 4, pct: p ? p.x - 4 : pctX };
      last = null;
      continue;
    }
    if (!cols) continue;
    const road = [], desc = [], pct = [];
    for (const c of l.cells) (c.x >= cols.pct ? pct : c.x >= cols.desc ? desc : road).push(c.text);
    const r = road.join(' '), d = desc.join(' ').replace(/\s+-\s*|\s*-\s+/g, ' - ').trim(), p = pct.join('');
    if (!r && !p && d && last) { last.desc = `${last.desc} ${d}`.replace(/\s+-\s*|\s*-\s+/g, ' - ').trim(); continue; }   // a wrapped line
    if (part === 'changes') { if (r || d) { last = { road: r, desc: d, pct: change.pct, action: change.action, on: changeOn }; out.lifted.push(last); } continue; }
    if (!/^\d{1,3}$/.test(p)) { last = null; continue; }
    const row = { section: section || 'highway', road: r, desc: d, pct: +p };
    if (row.pct >= 100) { last = null; continue; }                          // "All other … 100"
    out.rows.push(row);
    last = row;
  }
  return out;
}

// County and municipal bans: no one publishes them together (Alberta points to each county), and each county
// posts them its own way, so the list links to the counties' own pages. Checked Dec 2026.
export const COUNTY_BAN_PAGES = [
  ['County of Grande Prairie', 'https://www.countygp.ab.ca/home-property-environment/roads/road-bans/'],
  ['MD of Greenview', 'https://mdgreenview.ab.ca/road-bans-closures/'],
  ['Woodlands County', 'https://www.woodlands.ab.ca/p/road-bans'],
  ['Clearwater County', 'https://clearwatercounty.ca/p/roads'],
  ['Lesser Slave River', 'https://lsac.ca/infrastructure/road-bans'],
  ['Strathcona County', 'https://strathcona.ca/transportation-roads/roads/seasonal-road-bans'],
  ['Lethbridge County', 'https://lethcounty.ca/road-ban'],
];
export const AB_ROAD_AUTHORITIES = 'https://www.alberta.ca/directory-of-road-authorities';

// ---------------------------------------------------------------- when each Alberta ban started
// Alberta's yearly "Road ban list" summary (open.alberta.ca, Open Government Licence – Alberta) has each
// road section's history: the date of every change and the percent (or "Lifted"). The live list has
// only the list's own date, so a ban's start comes from the summary, or from the first list GoToRig saw it on.
export const AB_SUMMARY_DATASET = 'https://open.alberta.ca/dataset/road-ban-list';
export const AB_SUMMARY_API = 'https://open.alberta.ca/api/3/action/package_show?id=road-ban-list';

/** "0.6 km East of Jct 1X -Jamieson Road", "Jct. 1A ±M .D. 8 Boundary" → one spelling, for matching rows across lists. */
export const normDesc = (s) => String(s || '').toLowerCase().replace(/[\u0000-\u001f]/g, '').replace(/[±–—]/g, '-').replace(/[\s.,]/g, '');
export const banKey = (road, desc) => `${String(road || '').toUpperCase().replace(/[\u0000-\u001f\s.]/g, '')}|${normDesc(desc)}`;

const NAME_GOES_ON = /^(?:\(|(?:road|roads|rd|drive|dr|trail|lake|bay|ir|i\.r\.|avenue|ave|street|st|settlement|reserve)\b)/i;
/**
 * The summary PDF's lines → [{ road, desc, km, history: [{ date, pct }] }] (pct null = lifted).
 * Columns: road | description | distance | effective date | percent; each later change is its own line.
 */
export function parseAbSummary(lines) {
  const segs = [];
  let cur = null;
  const open = (d) => (d.match(/\(/g) || []).length > (d.match(/\)/g) || []).length;
  for (const l of lines) {
    const road = [], desc = [], rest = [];
    for (const c of l.cells) (c.x < 118 ? road : c.x < 300 ? desc : rest).push(c);
    const r = road.map((c) => c.text).join(' ').trim(), d = desc.map((c) => c.text).join(' ').trim();
    if (/^(Road|Distance)$/.test(r) && /^Description/.test(d)) continue;                       // the column heads
    if (/^(©|Classification)/.test(r) || /^Page \d/.test(r)) continue;
    const date = rest.find((c) => c.x >= 350 && c.x < 468 && isoDate(c.text)), pc = rest.find((c) => c.x >= 468 && /^(\d{1,3}\s*%|Lifted)$/i.test(c.text));
    const km = rest.find((c) => c.x < 350 && /^[\d.]+\s*km$/i.test(c.text));
    if (r && !(cur && (open(cur.desc) || NAME_GOES_ON.test(r)))) { cur = { road: r, desc: d, km: km ? parseFloat(km.text) : null, history: [] }; segs.push(cur); }
    else if (cur) { if (r) cur.road = `${cur.road} ${r}`; if (d) cur.desc = `${cur.desc} ${d}`.trim(); if (km && cur.km == null) cur.km = parseFloat(km.text); }
    if (cur && date && pc) cur.history.push({ date: isoDate(date.text), pct: /lifted/i.test(pc.text) ? null : parseInt(pc.text, 10) });
  }
  for (const s of segs) { s.desc = s.desc.replace(/\s+-\s*|\s*-\s+/g, ' - ').replace(/\s+/g, ' ').trim(); s.history.sort((a, b) => a.date.localeCompare(b.date)); }
  return segs.filter((s) => s.history.length);
}

/**
 * When a row of the live list started, and when that road was last lifted:
 *   { since, sinceFrom: 'summary'|'lists'|null, after, lastLifted }. since null: not known; after: it started after that date.
 * summary: parseAbSummary() rows; seen: { [banKey + '|' + pct]: iso } from the lists GoToRig has read.
 */
export function banDates(row, summary, seen, { year } = {}) {
  const k = banKey(row.road, row.desc);
  const seg = (summary || []).find((s) => banKey(s.road, s.desc) === k);
  const h = seg?.history || [];
  const lastLifted = [...h].reverse().find((x) => x.pct == null)?.date || null;
  const fromLists = seen?.[`${k}|${row.pct}`];
  if (fromLists) return { since: fromLists, sinceFrom: 'lists', lastLifted };
  const last = h.at(-1);
  if (last && last.pct === row.pct) {
    // back through the changes while the percent stays the same: that's when this ban started
    let i = h.length - 1;
    while (i > 0 && h[i - 1].pct === row.pct) i--;
    return { since: h[i].date, sinceFrom: 'summary', lastLifted };
  }
  // not in the summary as it stands now: it started after the summary's year (Alberta posts it the next January)
  return { since: null, sinceFrom: null, after: year ? `${year}-12-31` : null, lastLifted };
}

/** The text of a BC notice page (HTML or text) as clean lines. */
export function htmlLines(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d|pre)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&rsquo;/g, '’').replace(/&quot;/g, '"')
    .split(/\r?\n/).map((x) => x.replace(/\s+/g, ' ').trim()).filter((x) => x && !/^\*+$/.test(x));
}

const CONTACT = /@|\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b|https?:|www\.|Ministry Contacts|Issued by|^Online at|^Subscribe|Phone:|Email:|For further information/i;
/**
 * One BC service area's notice → { area, notice, status: 'restricted'|'rescinded'|'none', effective, lines: [{ pct, text }] }.
 * Only the restriction lines are kept: from the notice down to "Ministry Contacts", with every line that
 * has a phone number, email, link or name of who issued it left out.
 */
export function parseBcNotice(html, n) {
  const lines = htmlLines(html);
  const out = { area: BC_AREAS[n - 1] || `Area ${n}`, n, notice: '', status: 'none', effective: '', lines: [] };
  const start = lines.findIndex((l) => /^(PUBLIC NOTICE|Province of British Columbia|LOAD RESTRICTIONS)/i.test(l));
  if (start < 0) return out;
  let pct = null, permanent = false, sub = '';
  for (const l of lines.slice(start)) {
    if (/permanent restrictions/i.test(l)) { permanent = true; continue; }
    if (/^Ministry Contacts?\b|^Issued by/i.test(l)) break;
    if (/^PUBLIC NOTICE/i.test(l)) { out.notice ||= l.replace(/\s+/g, ' '); continue; }
    if (/^Effective\b/i.test(l)) { out.effective ||= isoDate(l); continue; }
    if (/RESCINDED/i.test(l)) { out.status = 'rescinded'; continue; }
    if (/^(Province of|MINISTRY OF|[A-Z ]+ DISTRICT$|SERVICE AREA|Pursuant to|The following permanent)/i.test(l)) continue;
    if (CONTACT.test(l)) continue;
    if (/^[-–•*]?\s*none\.?$/i.test(l)) continue;                                                  // "-None" under a heading: nothing at that level
    if (/as conditions warrant|^Restrictions will be imposed|percent of legal axle loading|Commercial Transport|^All overload permits|^Violators|govern themselves/i.test(l)) continue;   // the notice's general wording
    // headings: "50% Legal Axle Loading", "Provincial Side Roads 70% Legal Axle Loading", "… Unrestricted"
    const h = /(\d{2,3})\s*%\s*(?:of\s+)?Legal Axle/i.exec(l) || (/^\d{2,3}\s*%/.test(l) ? [l, parseInt(l, 10)] : null);
    if (h) { pct = +h[1]; sub = ''; continue; }
    if (/^(Provincial .*)?Unrestricted\b|Unrestricted$/i.test(l) && l.length < 60) { pct = 100; continue; }
    if (pct != null && pct < 100 && /^[A-Z][\w .'’-]{1,30}:$/.test(l)) { sub = l.slice(0, -1); continue; }   // "Golden:" heads the lines below
    if (pct != null && pct < 100) out.lines.push({ pct, text: (sub ? `${sub}: ` : '') + l.slice(0, 200), ...(permanent ? { permanent: true } : {}) });
    else if (/unrestricted/i.test(l)) out.lines.push({ pct: null, text: l.slice(0, 200) });
  }
  out.untilFurtherNotice = lines.some((l) => /until further notice/i.test(l));   // BC gives no end date: "in effect until further notice"
  // seasonal restrictions rescinded can still leave year-round ones
  if (out.lines.some((x) => x.pct != null && !x.permanent)) out.status = 'restricted';
  else if (out.lines.some((x) => x.pct != null)) out.status = out.status === 'rescinded' ? 'year-round' : 'restricted';
  return out;
}

/** "Jct. 2 - Jct. 820" → ["Jct. 2", "Jct. 820"] (a hyphen inside brackets doesn't split). */
export function splitDesc(desc) {
  const parts = [];
  let depth = 0, cur = '';
  const s = String(desc || '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(') depth++; else if (c === ')') depth = Math.max(0, depth - 1);
    if (c === '-' && depth === 0 && (s[i - 1] === ' ' || s[i + 1] === ' ')) { parts.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  parts.push(cur.trim());
  return parts.filter(Boolean);
}

const DIRS = { north: [1, 0], south: [-1, 0], east: [0, 1], west: [0, -1] };
/**
 * One end of a ban segment, as something to find on the map:
 *  { jct: '2' } · { road: 'Range Road 153A' } · { km: 3.2, dir: 'east', of: <end> } · { name: 'Jamieson Road' } · null
 */
export function parseEnd(s) {
  const t = String(s || '').replace(/\s+/g, ' ').replace(/(\d)\.\s+(\d)/g, '$1.$2').replace(/(\d)\.\s*(km|m)\b/gi, '$1 $2').trim();
  if (!t) return null;
  const main = parseEndText(t);
  if (main) return main;
  const inner = /\(([^()]+)\)/.exec(t)?.[1];             // "MD8 Boundary (7.8 km North of Jct. 1A)"
  return inner ? parseEndText(inner) : null;
}
function parseEndText(t) {
  let m = /^([\d.]+)\s*(km|metres|m)\s+(north|south|east|west)\s+of\s+(.+)$/i.exec(t.replace(/\(.*\)$/, '').trim());
  if (m) {
    const of = parseEnd(m[4]), km = m[2].toLowerCase() === 'km' ? +m[1] : +m[1] / 1000;
    return of && Number.isFinite(km) && km < 200 ? { km, dir: m[3].toLowerCase(), of } : null;
  }
  if (/^km\s*[\d.]/i.test(t)) return null;                                   // highway km posts: not on any map here
  m = /^Jct\.?\s*(\d{1,3}[A-Z]?)\b/i.exec(t);
  if (m) return { jct: m[1].toUpperCase() };
  m = /\b(Range|Township) Road (\d{1,3}[A-Z]?)\b/i.exec(t);
  if (m) return { road: `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} Road ${m[2].toUpperCase()}` };
  m = /^([A-Za-z][A-Za-z .']{2,40}?) (Road|Rd|Drive|Trail|Avenue)\b/.exec(t);
  if (m && !/^Urban Access/i.test(m[1])) return { name: `${m[1]} ${m[2] === 'Rd' ? 'Road' : m[2]}` };
  return null;
}
export const dirVector = (dir) => DIRS[dir] || [0, 0];

/** "Hwy 501", "Highway 63", "SH 881", "Secondary 686", "Hwy. 2A" in free text → ['501', '63', …] (upper-case, unique). */
export function highwaysIn(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(/\b(?:hwy|highway|hiway|sh|secondary(?:\s+highway)?|route|rte)\.?\s*#?\s*(\d{1,3}[a-z]?)\b/gi)) out.add(m[1].toUpperCase());
  return [...out];
}

/**
 * The bans a route meets, by the highways its directions name and by its points passing a ban's line.
 * bans: { ab: { rows: [{ road, line? }] }, bc: { areas: [{ lines: [{ text }] }] } }; points: [[lat, lon], …].
 */
export function routeBans(text, points, bans, { nearM = 120 } = {}) {
  const hw = new Set(highwaysIn(text));
  const ab = (bans?.ab?.rows || []).filter((r) => hw.has(String(r.road).toUpperCase()) || (r.line && points?.length && passes(points, r.line, nearM)));
  const bc = [];
  for (const a of bans?.bc?.areas || []) {
    for (const l of a.lines || []) if (l.pct != null && highwaysIn(l.text).some((h) => hw.has(h))) bc.push({ area: a.area, ...l });
  }
  return { ab, bc };
}
const R = 6371008.8, rad = Math.PI / 180;
function passes(points, line, nearM) {
  // two route points near the ban line, so a route crossing it doesn't count
  let hits = 0;
  for (const p of points) {
    const k = Math.cos(p[0] * rad);
    for (let i = 1; i < line.length; i++) {
      const ax = (line[i - 1][1] - p[1]) * k, ay = line[i - 1][0] - p[0], bx = (line[i][1] - p[1]) * k, by = line[i][0] - p[0];
      const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
      const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
      if (Math.hypot(ax + t * dx, ay + t * dy) * rad * R <= nearM) { hits++; break; }
    }
    if (hits >= 2) return true;
  }
  return false;
}
