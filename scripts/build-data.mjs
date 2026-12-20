// Builds rig data from free public regulator data.
//   node scripts/build-data.mjs [--days 60]     writes public/data/rigs.json
//   import { buildRigData } from './build-data.mjs'   (the GoToRig server's ingest uses this)
//
// Alberta  AER ST49  Daily Drilling Activity List  (contractor + rig number per well)
//          AER ST1   Well Licences Issued           (licence -> surface location)
// BC       BCER      Rig Activity List              (rig name per well authorization)
//          BCER      Well Surface Hole (Permitted)  (WA number -> surface coordinates)
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { loadTownships, parseLocation, locate, formatLocation } from '../public/geo.js';
import { uniqueEvents, sameEvent } from '../public/search.js';
import { unzip } from './lib/zip.mjs';
import { parseST49, parseST1, parseBCRigList, brandOf, codesIn, cleanContractor, splitRigName, rigKey } from './lib/parsers.mjs';

const ROOT = new URL('../', import.meta.url);
const CACHE = new URL('.cache/', ROOT);
const OUT = new URL('public/data/rigs.json', ROOT);
const UA = { 'User-Agent': 'GoToRig data builder (open data)' };
let log = console.log;

// Small saved state that must outlive one run (the ST1 daily records). On disk by default;
// the server passes a store backed by Postgres, because a Railway container starts empty.
const fileStore = {
  async get(name) { const f = new URL(name, CACHE); return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null; },
  async set(name, value) { mkdirSync(CACHE, { recursive: true }); writeFileSync(new URL(name, CACHE), JSON.stringify(value)); },
};
let store = fileStore;

let gridLoaded = false;
function loadGrid() {
  if (!gridLoaded) loadTownships(JSON.parse(readFileSync(new URL('public/data/dls-townships.json', ROOT), 'utf8')));
  gridLoaded = true;
}

// ------------------------------------------------------------------ fetch helpers
async function get(url, { binary = false, tries = 3 } = {}) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(60_000) });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return binary ? Buffer.from(await r.arrayBuffer()) : await r.text();
    } catch (e) {
      if (i >= tries) throw new Error(`${url}: ${e.message}`);
      await new Promise((res) => setTimeout(res, 1000 * i));
    }
  }
}
async function cached(name, url) {               // archives never change once published
  const f = new URL(name, CACHE);
  if (existsSync(f)) return readFileSync(f);
  const b = await get(url, { binary: true });
  if (b) { mkdirSync(CACHE, { recursive: true }); writeFileSync(f, b); }
  return b;
}
async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}
const isoDay = (d) => d.toISOString().slice(0, 10);
let DAYS = 60, today = new Date(), cutoff = '';

// ------------------------------------------------------------------ Alberta
async function albertaEvents() {
  // ST49: one file per day, named SPUDMMDD.txt, overwritten yearly → check the run date.
  const days = Array.from({ length: DAYS + 1 }, (_, k) => new Date(today - k * 864e5));
  const files = await pool(days, 8, async (d) => {
    const mmdd = `${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
    const t = await get(`https://static.aer.ca/prd/data/wells/SPUD${mmdd}.txt`);
    return t ? parseST49(t) : null;
  });
  const rows = files.filter((f) => f && f.runDate && f.runDate >= cutoff).flatMap((f) => f.rows);
  log(`AER ST49: ${files.filter((f) => f && f.runDate >= cutoff).length} daily files, ${rows.length} activity rows`);

  // ST1 licence → surface location. Licences expire after a year if not drilled, so the
  // last two calendar years + this year's monthly archives + this week's dailies cover it.
  const page = await get('https://www.aer.ca/data-and-performance-reports/statistical-reports/st1');
  const year = today.getUTCFullYear();
  const zips = [...new Set([...page.matchAll(/href="([^"]*dwll(\d{4})(?:-\d{2})?\.zip)"/g)]
    .filter((m) => +m[2] >= year - 2).map((m) => m[1]))];
  const surface = new Map();
  const addST1 = (text) => { for (const r of parseST1(text)) surface.set(r.licence, r); };
  for (const z of zips) {
    const url = new URL(z.replace(/^\/data\//, '/prd/data/'), 'https://static.aer.ca/').href;
    const buf = await cached(z.split('/').pop(), url);
    if (!buf) { log(`  missing ${url}`); continue; }
    const walk = (b) => {                       // yearly archives hold monthly zips
      for (const f of unzip(b)) {
        if (/\.zip$/i.test(f.name)) walk(f.data);
        else if (/\.txt$/i.test(f.name)) addST1(f.data.toString('latin1'));
      }
    };
    walk(buf);
  }
  // The AER only keeps this week's daily files online and publishes the monthly archive
  // weeks later, so remember every daily file we have seen to bridge that gap.
  const daily = (await store.get('st1-daily.json')) || {};
  for (const d of ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']) {
    const t = await get(`https://static.aer.ca/prd/data/well-lic/WELLS${d}.TXT`);
    if (t) for (const r of parseST1(t)) daily[r.licence] = r;
  }
  for (const [k, r] of Object.entries(daily)) {
    if (!surface.has(k)) surface.set(k, r);
  }
  await store.set('st1-daily.json', daily);
  log(`AER ST1: ${surface.size} licences indexed from ${zips.length} archives + ${Object.keys(daily).length} remembered daily records`);

  let surf = 0, bh = 0;
  const events = [];
  for (const r of rows) {
    if (!r.contractor || !r.rig) continue;
    const lic = surface.get(r.licence);
    let loc = null, acc = null, where = null;
    if (lic) {
      const l = parseLocation(lic.surface);
      loc = l && locate(l);
      if (loc) { acc = 'surface'; where = formatLocation(l); surf++; }
    }
    if (!loc) {                                   // fall back to the UWI (bottom-hole LSD)
      const l = parseLocation(r.uwi);
      loc = l && locate(l);
      if (loc) { acc = 'bottomhole'; where = formatLocation(l); bh++; }
    }
    events.push({
      prov: 'AB', contractor: r.contractor, contractorBaId: r.contractorBaId, rig: r.rig, date: r.activityDate, activity: r.activity,
      well: r.wellName, uwi: r.uwi, licence: r.licence, operator: r.licensee, field: r.fieldCentre,
      loc: where, acc, lat: loc?.lat, lon: loc?.lon,
    });
  }
  log(`  located: ${surf} at surface LSD, ${bh} at bottom-hole LSD (fallback)`);
  return events;
}

// ------------------------------------------------------------------ British Columbia
async function bcEvents() {
  const html = await get('https://iris.bcogc.ca/rig_list/rig_activity_list.html');
  const { reportDate, rows } = parseBCRigList(html);
  const active = rows.filter((r) => r.rigName && r.date && r.date >= cutoff);
  log(`BCER rig list (${reportDate}): ${rows.length} rows, ${active.length} with a rig`);

  const wells = new Map();
  const was = [...new Set(active.map((r) => r.wa))];
  const SVC = 'https://geoweb-ags.bc-er.ca/arcgis/rest/services/PASR/PASR_WELL_SURFACE_STATE_PT/MapServer/0/query';
  for (let i = 0; i < was.length; i += 100) {
    const where = `WELL_AUTHORITY_NUMBER IN (${was.slice(i, i + 100).map((w) => `'${w}'`).join(',')})`;
    const url = `${SVC}?where=${encodeURIComponent(where)}&outFields=WELL_AUTHORITY_NUMBER,WELL_SURFACE_LOCATION,WELL_NAME,OPERATOR_ABBREVIATION&outSR=4326&f=json`;
    const j = JSON.parse(await get(url));
    for (const f of j.features || []) wells.set(f.attributes.WELL_AUTHORITY_NUMBER, { ...f.attributes, ...f.geometry });
  }
  log(`  BCER surface holes found for ${wells.size}/${was.length} WAs`);

  return active.map((r) => {
    const w = wells.get(r.wa);
    const { contractor, rig } = splitRigName(r.rigName);
    let lat = w?.y, lon = w?.x, loc = w?.WELL_SURFACE_LOCATION?.replace(/\s+/g, '') || null, acc = w ? 'surface' : null;
    if (loc && /^\d/.test(loc)) loc = `${loc} W6M`;            // Peace River Block DLS
    if (!w) {                                                   // last resort: location in the well name
      const tail = r.wellName.split(' ').pop();
      const l = parseLocation(/W\d/i.test(tail) || tail.includes('/') ? tail : `${tail} W6`);
      const g = l && locate(l);
      if (g) { lat = g.lat; lon = g.lon; loc = formatLocation(l); acc = 'bottomhole'; }
    }
    return {
      prov: 'BC', contractor, rig, date: r.date, activity: titleCase(r.activity),
      well: w?.WELL_NAME || r.wellName, wa: r.wa, operator: w?.OPERATOR_ABBREVIATION || r.wellName.split(' ')[0],
      loc, acc, lat, lon,
    };
  });
}
const titleCase = (s) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

// ------------------------------------------------------------------ merge
/**
 * Fetch and merge both provinces. Resolves to { generated, windowDays, sources, rigs };
 * throws if neither province could be read.
 */
export async function buildRigData({ days = 60, log: logFn = console.log, store: st = fileStore } = {}) {
log = logFn; store = st; DAYS = days; today = new Date(); cutoff = isoDay(new Date(today - DAYS * 864e5));
loadGrid();
const [ab, bc] = await Promise.all([
  albertaEvents().catch((e) => { log('Alberta failed: ' + e.message); return null; }),
  bcEvents().catch((e) => { log('BC failed: ' + e.message); return null; }),
]);
if (!ab && !bc) throw new Error('No data sources succeeded');

const round = (v) => (v == null ? null : Math.round(v * 1e5) / 1e5);
const kmBetween = (a, b) => {
  const r = Math.PI / 180, dl = (b.lat - a.lat) * r, dn = (b.lon - a.lon) * r;
  const h = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dn / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};
const all = [...(ab || []), ...(bc || [])];
// Learn which BA codes belong to which brand, so "0Z41" alone still resolves to Ensign.
const codeBrand = new Map();
for (const e of all) {
  const b = brandOf(e.contractor);
  if (b) for (const c of [e.contractorBaId, ...codesIn(e.contractor)]) if (c) codeBrand.set(c, b);
}
const brand = (e) => brandOf(e.contractor)
  ?? [e.contractorBaId, ...codesIn(e.contractor)].map((c) => codeBrand.get(c)).find(Boolean)
  ?? cleanContractor(e.contractor);

const byRig = new Map();
for (const e of all) {
  const b = brand(e);
  const key = rigKey(b, e.rig);
  if (!byRig.has(key)) byRig.set(key, []);
  byRig.get(key).push({ ...e, brand: b, lat: round(e.lat), lon: round(e.lon) });
}
const rigs = [...byRig.entries()].map(([key, evs]) => {
  evs.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const { brand: name, contractorBaId, ...cur } = evs[0];
  // Surface location not published yet (bottom-hole LSD only)? A rig drilling a pad reports each
  // well, so if its last well with a known surface LSD was recent and close to this bottom-hole,
  // the rig is on that same pad. Horizontal wells reach 2-4 km from their pad.
  if (cur.acc === 'bottomhole' && cur.lat != null) {
    const pad = evs.slice(1).find((e) => e.acc === 'surface' && e.lat != null);
    if (pad && kmBetween(cur, pad) < 4 && (new Date(cur.date) - new Date(pad.date)) / 864e5 <= 21) {
      Object.assign(cur, { lat: pad.lat, lon: pad.lon, loc: pad.loc, acc: 'pad', padWell: pad.well, bottomHoleLoc: cur.loc });
    }
  }
  return {
    id: key, name: `${name} ${cur.rig}`, ...cur, contractor: name, contractorFull: cur.contractor,
    history: uniqueEvents(evs.slice(1)).filter((h) => !sameEvent(h, evs[0])).slice(0, 9)
      .map(({ date, activity, well, loc, lat, lon, acc }) => ({ date, activity, well, loc, lat, lon, acc })),
  };
}).sort((a, b) => a.contractor.localeCompare(b.contractor) || (parseInt(a.rig) - parseInt(b.rig)));

const data = {
  generated: new Date().toISOString(),
  windowDays: DAYS,
  sources: {
    AB: ab ? 'AER ST49 Daily Drilling Activity List + ST1 Well Licences' : 'unavailable this run',
    BC: bc ? 'BCER Rig Activity List + Well Surface Hole layer' : 'unavailable this run',
  },
  rigs,
};
return data;
}

// ------------------------------------------------------------------ command line
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const days = +(args[args.indexOf('--days') + 1] || 0) || 60;
  try {
    const data = await buildRigData({ days });
    writeFileSync(OUT, JSON.stringify(data));
    const n = (p) => data.rigs.filter((r) => r.prov === p).length;
    console.log(`\nwrote ${data.rigs.length} rigs (${n('AB')} AB / ${n('BC')} BC) → public/data/rigs.json`);
  } catch (e) {
    console.error(e.message + '; leaving existing rigs.json untouched.');
    process.exit(1);
  }
}
