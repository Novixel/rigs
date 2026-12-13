// Parsers for the public regulator reports.

const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const p2 = (n) => String(n).padStart(2, '0');

// ------------------------------------------------------------------ AER ST49
// Daily Drilling Activity List: fixed-width columns whose widths change from day to
// day, so the column spans are read from the dashed ruler line under the header.
// https://www.aer.ca/data-and-performance-reports/statistical-reports/st49
const ST49_FIELDS = ['uwi', 'wellName', 'licence', 'contractorBaId', 'contractor', 'rig', 'activityDate',
  'fieldCentre', 'licenseeBaId', 'licensee', 'projectedDepth', 'activity'];

export function parseST49(text) {
  const lines = text.split(/\r?\n/);
  const run = text.match(/Run Date:\s*(\d{1,2}) (\w{3}) (\d{4})/);
  const runDate = run ? `${run[3]}-${p2(MONTHS[run[2].toUpperCase()])}-${p2(run[1])}` : null;
  let spans = null;
  const rows = [];
  for (const line of lines) {
    if (/^-{5,}( -+)+\s*$/.test(line)) {
      spans = [];
      const re = /-+/g; let m;
      while ((m = re.exec(line))) spans.push([m.index, m.index + m[0].length]);
      continue;
    }
    if (!spans || !/^[0-9A-Z]{2}\/\d{2}-\d{2}-\d{3}-\d{2}W\d\/\d/.test(line)) continue;
    const r = {};
    spans.forEach(([a, b], i) => {
      // allow a value to spill one char into the gutter on the right
      const end = i < spans.length - 1 ? spans[i + 1][0] : line.length;
      r[ST49_FIELDS[i] ?? `f${i}`] = line.slice(a, Math.max(b, end)).trim();
    });
    r.activityDate = parseAerDateTime(r.activityDate);
    rows.push(r);
  }
  return { runDate, rows };
}

// "12 Dec 2026 09:45:00 AM" -> "2026-12-12T09:45"
function parseAerDateTime(s) {
  const m = s && s.match(/(\d{1,2}) (\w{3}) (\d{4})(?: (\d{1,2}):(\d{2})(?::\d{2})? ?([AP]M))?/i);
  if (!m) return s || null;
  let h = m[4] ? +m[4] % 12 : 0;
  if (m[6] && m[6].toUpperCase() === 'PM') h += 12;
  return `${m[3]}-${p2(MONTHS[m[2].toUpperCase()])}-${p2(m[1])}T${p2(h)}:${m[5] ?? '00'}`;
}

// ------------------------------------------------------------------ AER ST1
// Well Licences Issued daily list: 5-line records. We only need licence → surface LSD.
// https://www.aer.ca/data-and-performance-reports/statistical-reports/st1
export function parseST1(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let i = 1; i + 3 < lines.length; i++) {
    const uwi = lines[i].match(/^\s{2,}([0-9A-Z]{3}\/\d{2}-\d{2}-\d{3}-\d{2}W\d\/\d{2})\s+[NS]\s/);
    if (!uwi) continue;
    const lic = lines[i - 1].match(/^\s{2,}(.+?)\s+(\d{7})\s/);
    const surf = lines[i + 3].match(/^\s{2,}(.*?)\s{2,}(\d{2}-\d{2}-\d{3}-\d{2}W\d)\s*$/);
    if (!lic || !surf) continue;
    out.push({ licence: lic[2], wellName: lic[1].trim(), uwi: uwi[1], licensee: surf[1].trim(), surface: surf[2] });
  }
  return out;
}

// ------------------------------------------------------------------ BCER rig activity list
// Oracle Reports HTML: every cell is an absolutely positioned <div>. Rows share a "top",
// columns are recognised by their "left" offset.
// https://iris.bcogc.ca/rig_list/rig_activity_list.html
export function parseBCRigList(html) {
  const cells = new Map();
  const re = /<div style="top:([\d.]+)pt;left:([\d.]+)pt[^"]*"><span class=\w+>(.*?)<\/span><\/div>/g;
  let m;
  while ((m = re.exec(html))) {
    const top = Math.round(+m[1]), left = +m[2];
    const val = m[3].replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!cells.has(top)) cells.set(top, []);
    cells.get(top).push([left, val]);
  }
  const col = (left) => left < 50 ? 'wa' : left < 260 ? 'wellName' : left < 300 ? 'projectedDepth'
    : left < 330 ? 'reEntry' : left < 420 ? 'rigName' : left < 520 ? 'activity' : 'date';
  const rd = html.match(/>(\d{4})([A-Z]{3})(\d{2})</);
  const reportDate = rd ? `${rd[1]}-${p2(MONTHS[rd[2]])}-${rd[3]}` : null;
  const rows = [];
  for (const [, cs] of [...cells.entries()].sort((a, b) => a[0] - b[0])) {
    const r = {};
    for (const [left, v] of cs) r[col(left)] = v;
    if (!/^\d{3,6}$/.test(r.wa || '') || !r.activity) continue;
    const d = (r.date || '').match(/^(\d{4})([A-Z]{3})(\d{2})$/);
    r.date = d ? `${d[1]}-${p2(MONTHS[d[2]])}-${d[3]}` : null;
    r.wa = r.wa.padStart(5, '0');
    rows.push(r);
  }
  return { reportDate, rows };
}

// ------------------------------------------------------------------ rig identity
// Contractor names are typed free-form by operators ("ENSIGN", "0Z41 - Ensign Drilling",
// "Savanna Drill Corps"…), so collapse them onto the brand painted on the rig.
const BRANDS = [
  ['Precision', /precision/i], ['Ensign', /ensign/i], ['Akita', /akita/i],
  ['Savanna', /savann?ah?\b|savana\b/i], ['Horizon', /horizon|western energy serv/i],
  ['Bonanza', /bonanza/i], ['Stampede', /stampede/i], ['Predator', /predator/i], ['Nabors', /nabors/i],
  ['Excalibur', /excalibur/i], ['Komat', /komat/i], ['Intrepid', /intrepid/i], ['Bear', /\bbear\b/i],
  ['DC Drilling', /\bdc drilling/i], ['Edge', /\bedge drilling/i], ['Jomax', /jomax/i], ['Tempco', /tempco/i],
  ['Trailblazer', /trailblazer/i], ['Twilight', /twilight/i], ['Star Valley', /star valley/i],
  ['Hertz & Paluck', /hertz/i], ['Silverpoint', /silverpoint/i], ['Cathedral', /cathedral/i],
  ['Trinidad', /trinidad/i], ['Badger', /badger/i], ['Champion', /champion/i], ['Ironhand', /ironhand/i],
  ['Wolverine', /wolverine/i], ['Chinook', /chinook/i], ['Quintana', /quintana/i], ['Phoenix', /phoenix/i],
  ['Xtreme', /xtreme/i], ['Big Sky', /big sky/i], ['Duza', /duza/i], ['Banjo', /banjo/i],
];
const NOISE = /\b(drilling|drill|energy|services?|technology|group|corporation|corps?|incorporated|inc|ltd|limited|lp|ulc|partnership|canada|canadian|company|co|rigs?|the|division|div|of)\b\.?/gi;
const CODE = /\b(?=[0-9A-Z]*\d)[0-9A-Z]{4}\b/g;            // AER business-associate codes, e.g. 0Z41, A1TW

/** Known brand for a contractor string, or null. */
export const brandOf = (name) => BRANDS.find(([, re]) => re.test(name || ''))?.[0] ?? null;

/** BA codes mentioned in a contractor string. */
export const codesIn = (name) => (name || '').match(CODE) || [];

/** Readable fallback for contractors not in the brand list. */
export function cleanContractor(name) {
  const s = (name || '').replace(CODE, ' ').replace(NOISE, ' ').replace(/[.,()-]/g, ' ').replace(/\s+/g, ' ').trim();
  return (s || (name || '').trim()).toLowerCase().replace(/(^|[\s-])\S/g, (c) => c.toUpperCase());
}

/** BC "ENSIGN 449" / "PRECISION #154" -> { contractor, rig } */
export function splitRigName(s) {
  const m = (s || '').trim().match(/^(.*?)[\s#-]*(\d+[A-Z]?)$/i);
  return m ? { contractor: m[1].trim(), rig: m[2] } : { contractor: (s || '').trim(), rig: '' };
}

export const rigKey = (brand, rig) =>
  `${brand.toUpperCase().replace(/[^A-Z0-9]/g, '')}-${String(rig).replace(/^0+/, '')}`;
