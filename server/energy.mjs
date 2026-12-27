// GoToRig's own copy of every well and facility in Alberta and BC, so a government map server outage
// (AER's GeoView was down for days at Christmas 2026) doesn't blank the map. The ingest service keeps
// it up to date; the app draws the dots from it, with the governments' own map pictures on top when
// they answer.
//
//   Alberta wells       AER ST37 "List of Wells in Alberta", surface holes (monthly spreadsheet)
//   Alberta facilities  AER ST102 "Facility List" shapefile (monthly)
//   BC wells, facilities  BC Energy Regulator map services (daily), BCER Open Data Licence
//
// AER data: free for non-commercial use with the AER named as the source (aer.ca/copyright-and-disclaimer).
// Commercial redistribution needs the AER's written permission: keep these layers free.
//
// Tables (server/db.mjs): energy_sites (one row per well licence / facility, with the stored card
// data), energy_changes (every addition, change and removal after the first fill), energy_runs (each
// refresh: source, file date, counts). Nothing is deleted: a site a source stops listing is marked removed.
import { open, mkdtemp, rm } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createHash } from 'node:crypto';
import { zipEntries, entryBuffer, entryTextStream, findEntry, bufferReader, fileReader } from './zipread.mjs';
import { BC_WELLS, BC_FAC, parseWells, parseFacilities, lastMonths } from '../public/layers.js';
import { energyBounds, energyCellOf } from '../public/energy.js';

export const ST37_URL = 'https://static.aer.ca/prd/documents/sts/st37/ST_37_Excel.zip';
/** kv key of the drilled-not-completed wells taken from ST37 (server/newwells.mjs reads it). */
export const ST37_NEW_KEY = 'newwells:ab-st37';
export const ST102_URL = 'https://www.aer.ca/data/codes/ST102-SHP.zip';
const UA = { 'user-agent': 'GoToRig/1 (https://gotorig.ca; keeps a copy of the well and facility lists for its map)' };
const DAY = 864e5;

// ------------------------------------------------------------------ spreadsheets (.xlsx) without a package
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const unxml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#'
  ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENTITIES[e] ?? m));

/** sharedStrings.xml → the strings, in order (rich text runs joined). */
export function sharedStrings(xml) {
  const out = [];
  for (const m of xml.matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)) {
    let s = '';
    for (const t of (m[1] || '').matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)) s += t[1] || '';
    out.push(unxml(s));
  }
  return out;
}

const colIndex = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
/** The cells of one <row>: [index] → text. */
function rowCells(body, strings) {
  const cells = [];
  for (const c of body.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const ref = /\br="([A-Z]+)\d*"/.exec(c[1]);
    if (!ref || !c[2]) continue;
    const t = /\bt="(\w+)"/.exec(c[1])?.[1];
    let v;
    if (t === 'inlineStr') v = unxml([...c[2].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(''));
    else {
      const raw = /<v>([\s\S]*?)<\/v>/.exec(c[2])?.[1];
      if (raw == null) continue;
      v = t === 's' ? strings[+raw] ?? '' : unxml(raw);
    }
    cells[colIndex(ref[1])] = v;
  }
  return cells;
}

/** A sheet's rows as objects keyed by the header row, from a text stream (a 250 MB sheet never sits whole in memory). */
export async function* sheetRows(textChunks, strings) {
  let buf = '', header = null;
  for await (const chunk of textChunks) {
    buf += chunk;
    const end = buf.lastIndexOf('</row>');
    const cut = end < 0 ? 0 : end + 6;
    for (const m of buf.slice(0, cut).matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const cells = rowCells(m[1] || '', strings);
      if (!header) { header = cells.map((h) => String(h || '').trim()); continue; }
      const o = {};
      header.forEach((h, i) => { if (h) o[h] = cells[i] ?? ''; });
      yield o;
    }
    buf = buf.slice(cut);
  }
}

// ------------------------------------------------------------------ shapefiles (points + dbf)
/** A .dbf table → rows of trimmed text. */
export function dbfRows(buf, encoding = 'utf8') {
  const count = buf.readUInt32LE(4), headLen = buf.readUInt16LE(8), recLen = buf.readUInt16LE(10), fields = [];
  for (let o = 32; o < headLen - 1 && buf[o] !== 0x0d; o += 32) {
    fields.push({ name: buf.toString('latin1', o, o + 11).replace(/\0.*$/s, ''), len: buf[o + 16] });
  }
  const out = [];
  for (let i = 0, at = headLen; i < count; i++, at += recLen) {
    const row = { _deleted: buf[at] === 0x2a };
    let p = at + 1;
    for (const f of fields) { row[f.name] = buf.toString(encoding, p, p + f.len).trim(); p += f.len; }
    out.push(row);
  }
  return out;
}
/** A point .shp → [lon, lat] per record (null for an empty shape), in the dbf's order. */
export function shpPoints(buf) {
  const out = [];
  for (let at = 100; at + 8 <= buf.length;) {
    const words = buf.readInt32BE(at + 4), type = buf.readInt32LE(at + 8);
    out.push(type === 1 || type === 11 || type === 21 ? [buf.readDoubleLE(at + 12), buf.readDoubleLE(at + 20)] : null);
    at += 8 + words * 2;
  }
  return out;
}

// ------------------------------------------------------------------ rows → sites
const usDate = (s) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(s || '').trim()); return m ? `${m[3]}-${m[1]}-${m[2]}` : ''; };
const ymd = (s) => { const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String(s || '').trim()); return m ? `${m[1]}-${m[2]}-${m[3]}` : ''; };
const r5 = (x) => Math.round(x * 1e5) / 1e5;
const inArea = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && lat >= 48 && lat <= 61 && lon >= -140 && lon <= -109;
/** Licence status → drawn small and grey (done with: abandoned, reclaimed, cancelled…). */
export const AB_WELL_GONE = /^(Abandoned|RecCertified|RecExempt|Reclaimed|Cancelled|Cancel|Expired|Rec\w*)$/i;
export const AB_FAC_GONE = /^(Abandoned|Cancelled|Closed|Expired|Rec\w*|Retired|Removed)$/i;

/** One ST37 surface-hole row → a site, or null (no position, or a domestic water well). */
export function abWellFromSt37(o) {
  const lat = Number(o.SH_Actual_Latitude), lon = -Math.abs(Number(o.SH_Actual_Longitude));
  const id = String(o.Well_Licence_Number || '').trim();
  if (!id || !inArea(lat, lon)) return null;
  const licensee = String(o.Licensee || '').trim();
  if (/^domestic/i.test(licensee)) return null;
  const status = String(o.Licence_Status || '').trim();
  return { id, lat: r5(lat), lon: r5(lon), gone: AB_WELL_GONE.test(status), data: {
    prov: 'ab', id: `Licence ${id}`, name: '', operator: licensee, status, detail: String(o.Energy_Devlpmt_Category_Type || '').replace(/^BWL historic wells$/i, '').trim(),
    gone: AB_WELL_GONE.test(status), drilled: ymd(o.Most_Recent_Final_Drill_Date), spud: ymd(o.Spud_Date), since: usDate(o.Licence_Status_Date),
    location: String(o.Licence_Surface_Location_Label || '').trim(),
  } };
}
/** An Excel day number (ST37's production-strings sheet keeps dates so) → 'YYYY-MM-DD', or ''. */
export const excelDay = (n) => { const d = Number(n); return Number.isFinite(d) && d > 0 ? new Date(Date.UTC(1899, 11, 30) + Math.floor(d) * 864e5).toISOString().slice(0, 10) : ''; };
const trimmed = (v) => String(v ?? '').trim();
/**
 * Drilled, not completed, from ST37's production strings: wells whose strings are all "DRILLED AND
 * CASED" (none flowing, pumping, abandoned…), finished drilling on or after since ('YYYY-MM-DD'), not
 * domestic water wells. Fed one row at a time; wells() gives licence -> final drill date.
 */
export function drilledCasedPicker(since) {
  const lic = new Map();   // licence -> { date, ok }
  return {
    add(o) {
      const date = excelDay(o.Final_Drill_Date), id = trimmed(o.Well_Licence_Number);
      if (!id || !date || date < since || /^domestic/i.test(trimmed(o.Licensee))) return;
      const mode = trimmed(o.Status_Mode).toUpperCase(), have = lic.get(id) || { date, ok: true, dc: false };
      if (mode === 'DRILLED AND CASED') have.dc = true;
      else if (mode && mode !== 'NOT APPLICABLE') have.ok = false;
      if (date > have.date) have.date = date;
      lic.set(id, have);
    },
    wells: () => new Map([...lic].filter(([, v]) => v.ok && v.dc).map(([k, v]) => [k, v.date])),
  };
}
/** One ST102 shapefile row + point → a site, or null. */
export function abFacFromSt102(row, pt) {
  if (!pt || row._deleted) return null;
  const [lon, lat] = pt, id = String(row.FAC_ID || '').trim();
  if (!id || !inArea(lat, lon)) return null;
  const status = String(row.FAC_STATUS || '').trim();
  return { id, lat: r5(lat), lon: r5(lon), gone: AB_FAC_GONE.test(status), data: {
    prov: 'ab', id, name: String(row.FAC_NAME || '').trim(), type: String(row.FAC_SUB_TY || '').trim() || 'Facility',
    operator: String(row.OPERATOR || '').trim(), status, sour: false, h2s: null, since: '',
    licence: row.LIC_NUMBER ? `${row.LIC_TYPE || ''} ${row.LIC_NUMBER}`.trim() : '', licensee: String(row.LICENSEE || '').trim(),
  } };
}
/** The BC services' tidy wells / facilities (public/layers.js) → sites. */
export function bcSites(kind, tidy) {
  const out = [];
  for (const t of tidy) {
    if (!t.id || !inArea(t.lat, t.lon)) continue;
    const { lat, lon, ...data } = t;
    const gone = kind === 'well' ? !!t.gone : /^(Removed|COR)$/i.test(t.status || '');
    out.push({ id: t.id, lat: r5(lat), lon: r5(lon), gone, data: { ...data, ...(kind === 'well' ? {} : { gone }) } });
  }
  return out;
}

// ------------------------------------------------------------------ fetching the sources
async function download(url, file, fetchImpl) {
  const r = await fetchImpl(url, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(15 * 60_000) });
  if (!r.ok || !r.body) throw new Error(`${url} said ${r.status}`);
  await pipeline(Readable.fromWeb(r.body), createWriteStream(file));
}
/** What the file is now (to skip a month's file already loaded): Last-Modified + size. */
export async function fileVersion(url, fetchImpl = fetch) {
  const r = await fetchImpl(url, { method: 'HEAD', headers: UA, redirect: 'follow', signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`${url} said ${r.status}`);
  return `${r.headers.get('last-modified') || ''}|${r.headers.get('content-length') || ''}`;
}

/** One spreadsheet (an .xlsx inside the ST37 zip) → its rows as objects, one at a time. */
async function* xlsxRows(outer, entry) {
  const inner = bufferReader(await entryBuffer(outer, entry));
  const entries = await zipEntries(inner);
  const ss = findEntry(entries, 'xl/sharedStrings.xml'), sheet = findEntry(entries, /^xl\/worksheets\/sheet1\.xml$/);
  if (!sheet) throw new Error(`ST37: no sheet in ${entry.name}`);
  const strings = ss ? sharedStrings((await entryBuffer(inner, ss)).toString('utf8')) : [];
  yield* sheetRows(await entryTextStream(inner, sheet), strings);
}
/**
 * Alberta wells from the ST37 spreadsheet zip on disk. With newSince ('YYYY-MM-DD'), also the wells
 * drilled and cased since then and not completed (from the production-strings sheet), placed at their
 * surface holes: newWells [[lat, lon, final drill date]], or null if that sheet isn't in the zip.
 */
export async function readSt37(zipFile, { newSince = '' } = {}) {
  const fh = await open(zipFile);
  try {
    const outer = await fileReader(fh), all = await zipEntries(outer);
    const sh = findEntry(all, /ST37_SH\.xlsx$/i), ps = newSince ? findEntry(all, /Production_Strings\.xlsx$/i) : null;
    if (!sh) throw new Error('ST37: no surface-hole sheet (ST37_SH.xlsx) in the zip');
    let waiting = null;
    if (ps) {
      const pick = drilledCasedPicker(newSince);
      for await (const o of xlsxRows(outer, ps)) pick.add(o);
      waiting = pick.wells();
    }
    const out = [], newWells = waiting ? [] : null;
    let rows = 0;
    for await (const o of xlsxRows(outer, sh)) {
      rows++;
      const s = abWellFromSt37(o);
      if (!s) continue;
      out.push(s);
      if (waiting?.has(s.id)) newWells.push([s.lat, s.lon, waiting.get(s.id)]);
    }
    if (rows && !out.length) throw new Error('ST37: no rows with a position; has the layout changed?');
    return { sites: out, rows, newWells };
  } finally { await fh.close(); }
}
/** Alberta facilities from the ST102 shapefile zip (in memory: 14 MB). */
export async function readSt102(buf) {
  const r = bufferReader(buf), entries = await zipEntries(r);
  const shp = findEntry(entries, /GCS_NAD83\.shp$/i), dbf = findEntry(entries, /GCS_NAD83\.dbf$/i), cpg = findEntry(entries, /GCS_NAD83\.cpg$/i);
  if (!shp || !dbf) throw new Error('ST102: no GCS_NAD83 shapefile in the zip');
  const enc = cpg && /utf-?8/i.test((await entryBuffer(r, cpg)).toString()) ? 'utf8' : 'latin1';
  const rows = dbfRows(await entryBuffer(r, dbf), enc), pts = shpPoints(await entryBuffer(r, shp));
  if (rows.length !== pts.length) throw new Error(`ST102: ${rows.length} records but ${pts.length} shapes`);
  return { sites: rows.map((row, i) => abFacFromSt102(row, pts[i])).filter(Boolean), rows: rows.length };
}

const BC_FIELDS = {
  well: 'WELL_AUTHORITY_NUMBER,WELL_NAME,OPERATOR_ABBREVIATION,WELL_ACTIVITY,BORE_FLUID_TYPE,OPERATION_TYPE,STATUS_EFFECTIVE_DATE,WELL_SURFACE_LOCATION',
  fac: 'FACILITY_ID,FACILITY_NAME,FACILITY_TYPE_DESC,STATUS,MAXIMUM_H2S_PERCENT,PROPONENT,ACTIVITY_APPROVAL_DATE',
};
export const bcQueryUrl = (kind, offset) => `${kind === 'well' ? BC_WELLS : BC_FAC}/0/query?${new URLSearchParams({
  where: '1=1', outFields: BC_FIELDS[kind], returnGeometry: 'true', outSR: '4326', orderByFields: 'OBJECTID',
  resultOffset: String(offset), resultRecordCount: '2000', f: 'json' })}`;
/** Every BC well or facility, 2,000 at a time. */
export async function readBc(kind, fetchImpl = fetch) {
  const features = [];
  for (let page = 0; page < 100; page++) {
    const r = await fetchImpl(bcQueryUrl(kind, page * 2000), { headers: UA, signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new Error(`BCER ${kind} said ${r.status}`);
    const j = await r.json();
    if (!Array.isArray(j.features)) throw new Error(`BCER ${kind}: ${j.error?.message || 'no features'}`);
    features.push(...j.features);
    if (j.features.length < 2000 && !j.exceededTransferLimit) break;
  }
  const tidy = kind === 'well' ? parseWells('bc', { features }) : parseFacilities('bc', { features });
  return { sites: bcSites(kind, tidy), rows: features.length };
}

// ------------------------------------------------------------------ keeping the copy (and its history)
export const siteHash = (s) => createHash('sha1').update(JSON.stringify([s.lat, s.lon, s.gone, s.data])).digest('base64url').slice(0, 16);

/** What changed between the stored copy (id → { hash, removed }) and a fresh full list. */
export function diffSites(stored, fresh) {
  const added = [], changed = [], back = [], seen = new Set();
  for (const s of fresh) {
    if (seen.has(s.id)) continue;   // a source listing an id twice: the first one counts
    seen.add(s.id);
    const have = stored.get(s.id);
    s.hash = siteHash(s);
    if (!have) added.push(s);
    else if (have.removed) back.push(s);
    else if (have.hash !== s.hash) changed.push(s);
  }
  const removed = [];
  for (const [id, have] of stored) if (!have.removed && !seen.has(id)) removed.push(id);
  return { added, changed, back, removed, kept: seen.size - added.length - changed.length - back.length };
}

/** Only the fields that differ, for the history: { field: [before, after] }. */
export function whatChanged(before, after) {
  const out = {};
  const b = { lat: before.lat, lon: before.lon, gone: before.gone, ...before.data }, a = { lat: after.lat, lon: after.lon, gone: after.gone, ...after.data };
  for (const k of new Set([...Object.keys(b), ...Object.keys(a)])) if (JSON.stringify(b[k]) !== JSON.stringify(a[k])) out[k] = [b[k] ?? null, a[k] ?? null];
  return out;
}

const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

/** Bring the stored copy of one source in line with a fresh full list, keeping a record of every change. */
export async function syncSites(pool, { kind, prov, source, version }, fresh, { log = () => {}, minShare = 0.7 } = {}) {
  const c = await pool.connect();
  try {
    const stored = new Map();
    for (const r of (await c.query('select id, hash, removed_at is not null as removed from energy_sites where kind = $1 and prov = $2', [kind, prov])).rows) stored.set(r.id, { hash: r.hash, removed: r.removed });
    const live = [...stored.values()].filter((x) => !x.removed).length;
    if (live && fresh.length < live * minShare) throw new Error(`${source}: only ${fresh.length} sites (had ${live}); kept the old copy`);
    const d = diffSites(stored, fresh);
    const first = stored.size === 0;
    await c.query('begin');
    // before → after for the history, read before the rows are overwritten
    const before = new Map();
    for (const ids of chunks([...d.changed, ...d.back].map((s) => s.id), 5000)) {
      for (const r of (await c.query('select id, lat, lon, gone, data from energy_sites where kind = $1 and prov = $2 and id = any($3)', [kind, prov, ids])).rows) before.set(r.id, r);
    }
    for (const part of chunks([...d.added, ...d.changed, ...d.back], 2000)) {
      await c.query(`insert into energy_sites (kind, prov, id, lat, lon, gone, data, hash, source)
        select $1, $2, x.id, x.lat, x.lon, x.gone, x.data, x.hash, $3
        from unnest($4::text[], $5::float8[], $6::float8[], $7::bool[], $8::jsonb[], $9::text[]) as x(id, lat, lon, gone, data, hash)
        on conflict (kind, prov, id) do update set lat = excluded.lat, lon = excluded.lon, gone = excluded.gone, data = excluded.data,
          hash = excluded.hash, source = excluded.source, updated_at = now(), removed_at = null`,
      [kind, prov, source, part.map((s) => s.id), part.map((s) => s.lat), part.map((s) => s.lon), part.map((s) => s.gone), part.map((s) => JSON.stringify(s.data)), part.map((s) => s.hash)]);
    }
    for (const ids of chunks(d.removed, 5000)) {
      await c.query('update energy_sites set removed_at = now() where kind = $1 and prov = $2 and id = any($3)', [kind, prov, ids]);
    }
    // The history. The first fill isn't a change (its rows carry first_seen); after that every addition,
    // change, removal and return is kept, with the fields that changed.
    const events = [];
    if (!first) {
      for (const s of d.added) events.push([s.id, 'added', null, { lat: s.lat, lon: s.lon, gone: s.gone, ...s.data }]);
      for (const s of d.changed) events.push([s.id, 'changed', whatChanged(before.get(s.id) || { data: {} }, s), null]);
      for (const s of d.back) events.push([s.id, 'back', whatChanged(before.get(s.id) || { data: {} }, s), null]);
      for (const id of d.removed) events.push([id, 'removed', null, null]);
    }
    for (const part of chunks(events, 2000)) {
      await c.query(`insert into energy_changes (kind, prov, site_id, change, diff, site, source, version)
        select $1, $2, x.id, x.change, x.diff, x.site, $3, $4 from unnest($5::text[], $6::text[], $7::jsonb[], $8::jsonb[]) as x(id, change, diff, site)`,
      [kind, prov, source, version || '', part.map((e) => e[0]), part.map((e) => e[1]), part.map((e) => (e[2] ? JSON.stringify(e[2]) : null)), part.map((e) => (e[3] ? JSON.stringify(e[3]) : null))]);
    }
    const counts = { total: fresh.length, added: d.added.length, changed: d.changed.length, back: d.back.length, removed: d.removed.length, kept: d.kept, first };
    await c.query('insert into energy_runs (source, kind, prov, version, ok, counts) values ($1, $2, $3, $4, true, $5)', [source, kind, prov, version || '', JSON.stringify(counts)]);
    await c.query('commit');
    log(`${source}: ${first ? `first fill, ${d.added.length} sites` : `${d.added.length} added, ${d.changed.length} changed, ${d.back.length} back, ${d.removed.length} removed, ${d.kept} the same`}`);
    return counts;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally { c.release(); }
}

/**
 * The ingest step. BC daily; Alberta's monthly files when their date changes (checked daily). Each
 * source on its own: one failing keeps its old copy and doesn't stop the others.
 */
export async function refreshEnergy(pool, store, { log = () => {}, now = Date.now(), fetchImpl = fetch, force = false } = {}) {
  const state = (await store.get('energy:state')) || {};
  const save = () => store.set('energy:state', state);
  const due = (key) => force || !state[key]?.checked || now - new Date(state[key].checked).getTime() > 20 * 3600e3;
  const done = async (key, version) => { state[key] = { version, checked: new Date(now).toISOString(), ok: new Date(now).toISOString() }; await save(); };
  // A failure is kept in the history of runs too (ok false), so the record shows when a source was down.
  const RUN = { 'bcer-well': ['bcer', 'well', 'bc'], 'bcer-fac': ['bcer', 'fac', 'bc'], st102: ['aer-st102', 'fac', 'ab'], st37: ['aer-st37', 'well', 'ab'] };
  const failed = async (key, e) => {
    state[key] = { ...state[key], checked: new Date(now).toISOString(), error: e.message }; await save(); log(`${key} not refreshed: ${e.message}`);
    const [source, kind, prov] = RUN[key];
    await pool.query('insert into energy_runs (source, kind, prov, version, ok, counts) values ($1, $2, $3, $4, false, $5)', [source, kind, prov, state[key].version || '', JSON.stringify({ error: e.message.slice(0, 300) })]).catch(() => {});
  };

  for (const kind of ['well', 'fac']) {
    const key = `bcer-${kind}`;
    if (!due(key)) continue;
    try {
      const { sites } = await readBc(kind, fetchImpl);
      await syncSites(pool, { kind, prov: 'bc', source: 'bcer', version: new Date(now).toISOString().slice(0, 10) }, sites, { log });
      await done(key, new Date(now).toISOString().slice(0, 10));
    } catch (e) { await failed(key, e); }
  }
  if (due('st102')) {
    try {
      const version = await fileVersion(ST102_URL, fetchImpl);
      if (version !== state.st102?.version || force) {
        const r = await fetchImpl(ST102_URL, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(10 * 60_000) });
        if (!r.ok) throw new Error(`ST102 said ${r.status}`);
        const { sites } = await readSt102(Buffer.from(await r.arrayBuffer()));
        await syncSites(pool, { kind: 'fac', prov: 'ab', source: 'aer-st102', version }, sites, { log });
      } else log('aer-st102: same file as last time');
      await done('st102', version);
    } catch (e) { await failed('st102', e); }
  }
  // The same file gives the drilled-not-completed wells (server/newwells.mjs), kept as their own list: read
  // again when the file is new, or that list isn't there yet (the copy may be older than it).
  const newKept = await store.get(ST37_NEW_KEY).catch(() => null);
  if (due('st37') || !newKept) {
    let dir = null;
    try {
      const version = await fileVersion(ST37_URL, fetchImpl);
      if (version !== state.st37?.version || force || newKept?.version !== version) {
        dir = await mkdtemp(join(tmpdir(), 'gotorig-st37-'));
        const file = join(dir, 'st37.zip');
        await download(ST37_URL, file, fetchImpl);
        const newSince = `${lastMonths(new Date(now)).at(-1)}-01`;
        const { sites, newWells } = await readSt37(file, { newSince });
        if (version !== state.st37?.version || force) await syncSites(pool, { kind: 'well', prov: 'ab', source: 'aer-st37', version }, sites, { log });
        // Kept even when the file has no production strings (items empty), so it isn't taken again every run.
        await store.set(ST37_NEW_KEY, { version, since: newSince, at: new Date(now).toISOString(), items: newWells || [] });
        log(newWells ? `aer-st37: ${newWells.length} wells drilled and cased since ${newSince}, not completed` : 'aer-st37: no production-strings sheet, so no drilled-not-completed list');
      } else log('aer-st37: same file as last time');
      await done('st37', version);
    } catch (e) { await failed('st37', e); } finally { if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {}); }
  }
  return state;
}

// ------------------------------------------------------------------ serving it
/** The dots of one map square: [[lat, lon, flags], …] (flags: 1 done with / grey, 2 sour). Facilities: working ones only. */
export async function energyCell(pool, kind, cy, cx) {
  const { s, w, n, e } = energyBounds(cy, cx);
  const rows = (await pool.query(`select lat, lon, gone, coalesce((data->>'sour')::boolean, false) as sour from energy_sites
    where kind = $1 and removed_at is null ${kind === 'fac' ? 'and not gone' : ''} and lat >= $2 and lat < $3 and lon >= $4 and lon < $5`, [kind, s, n, w, e])).rows;
  return rows.map((r) => [r.lat, r.lon, (r.gone ? 1 : 0) | (r.sour ? 2 : 0)]);
}
/** What's under a tap: the stored card data of wells and facilities within r metres (for when a government service is down). */
export async function energyAt(pool, lat, lon, r, { wells = true, fac = true } = {}) {
  const dLat = r / 111320, dLon = r / (111320 * Math.cos(lat * Math.PI / 180));
  const kinds = [wells && 'well', fac && 'fac'].filter(Boolean);
  if (!kinds.length) return { wells: [], facs: [] };
  const rows = (await pool.query(`select kind, lat, lon, data, updated_at, source from energy_sites where kind = any($1) and removed_at is null
    and lat between $2 and $3 and lon between $4 and $5 limit 120`, [kinds, lat - dLat, lat + dLat, lon - dLon, lon + dLon])).rows;
  const tidy = (x) => ({ ...x.data, lat: x.lat, lon: x.lon, copy: x.source });
  return { wells: rows.filter((x) => x.kind === 'well').map(tidy), facs: rows.filter((x) => x.kind === 'fac' && !x.data.gone).map(tidy) };
}
/** When each source was last refreshed (shown on the cards from our copy). */
export async function energyDates(pool) {
  const rows = (await pool.query(`select distinct on (source) source, at from energy_runs where ok order by source, at desc`)).rows;
  return Object.fromEntries(rows.map((r) => [r.source, r.at]));
}
export { energyCellOf };
