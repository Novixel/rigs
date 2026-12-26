// GoToRig's own copy of the wells and facilities (server/energy.mjs, server/zipread.mjs, public/energy.js):
// reading AER's spreadsheet zip and shapefile with no packages, turning rows into sites, spotting changes,
// and the map squares. (The database sync itself was run against Postgres 18 with the real files.)
import { deflateRawSync } from 'node:zlib';
import { zipEntries, entryBuffer, entryTextStream, findEntry, bufferReader } from '../server/zipread.mjs';
import { sharedStrings, sheetRows, unxml, dbfRows, shpPoints, abWellFromSt37, abFacFromSt102, bcSites, diffSites, whatChanged, siteHash, bcQueryUrl } from '../server/energy.mjs';
import { energyCellOf, energyBounds, energyCellOk, energyCellsFor, COPY_SOURCE } from '../public/energy.js';
import { parseWells, parseFacilities } from '../public/layers.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  ' + detail : ''}`); if (!ok) failed++; };

// ---------------------------------------------------------------- a tiny zip, built here
function makeZip(files) {
  const locals = [], dir = [];
  let at = 0;
  for (const [name, text, stored] of files) {
    const data = Buffer.from(text), body = stored ? data : deflateRawSync(data), n = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(stored ? 0 : 8, 8); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(stored ? 0 : 8, 10); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(at, 42);
    locals.push(lh, n, body); dir.push(ch, n);
    at += 30 + n.length + body.length;
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, d, end]);
}

const SS = '<?xml version="1.0"?><sst><si><t>Well_Licence_Number</t></si><si><t>Licensee</t></si><si><t>Licence_Status</t></si><si><t>Most_Recent_Final_Drill_Date</t></si>'
  + '<si><t>Licence_Surface_Location_Label</t></si><si><t>SH_Actual_Latitude</t></si><si><t>SH_Actual_Longitude</t></si><si><t>Licence_Status_Date</t></si>'
  + '<si><t>0412345</t></si><si><r><t>Tourmaline </t></r><r><t>Oil Corp.</t></r></si><si><t>Issued</t></si><si><t>20250114</t></si><si><t>11-26-071-06W6</t></si>'
  + '<si><t>0000006</t></si><si><t>A &amp; B Oils</t></si><si><t>Abandoned</t></si><si><t>03/07/2022</t></si><si><t>0000099</t></si><si><t>Domestic Water Well</t></si><si/></sst>';
const cell = (r, s) => `<c r="${r}" t="s"><v>${s}</v></c>`, num = (r, v) => `<c r="${r}"><v>${v}</v></c>`;
const SHEET = '<worksheet><sheetData>'
  + `<row r="1">${['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map((c, i) => cell(c + 1, i)).join('')}</row>`
  + `<row r="2">${cell('A2', 8)}${cell('B2', 9)}${cell('C2', 10)}${cell('D2', 11)}${cell('E2', 12)}${num('F2', '55.180041')}${num('G2', '-118.809931')}</row>`
  + '<row r="3"/>'
  + `<row r="4">${cell('A4', 13)}${cell('B4', 14)}${cell('C4', 15)}${num('F4', '53.9')}${num('G4', '113.06')}${cell('H4', 16)}</row>`
  + `<row r="5">${cell('A5', 17)}${cell('B5', 18)}${cell('C5', 10)}${num('F5', '54.1')}${num('G5', '-114.2')}</row>`
  + `<row r="6">${cell('A6', 17)}${num('F6', '')}</row>`
  + '</sheetData></worksheet>';

const strings = sharedStrings(SS);
check('xlsx: shared strings, rich text runs joined, entities decoded, empty one kept', strings[9] === 'Tourmaline Oil Corp.' && strings[14] === 'A & B Oils' && strings[19] === '' && strings.length === 20);
check('xlsx: entities', unxml('a &lt;b&gt; &#233; &#x2019;') === 'a <b> é ’');
async function* chunksOf(text, n) { for (let i = 0; i < text.length; i += n) yield text.slice(i, i + n); }
const rowsFrom = async (n) => { const out = []; for await (const o of sheetRows(chunksOf(SHEET, n), strings)) out.push(o); return out; };
const whole = await rowsFrom(1e6), bits = await rowsFrom(7);
check('xlsx: rows keyed by the header row', whole.length === 5 && whole[0].Well_Licence_Number === '0412345' && whole[0].SH_Actual_Latitude === '55.180041');
check('xlsx: the same rows when the sheet arrives in 7-character pieces', JSON.stringify(bits) === JSON.stringify(whole));

const zip = makeZip([['xl/sharedStrings.xml', SS], ['xl/worksheets/sheet1.xml', SHEET], ['readme.txt', 'stored, not squeezed', true]]);
const zr = bufferReader(zip), entries = await zipEntries(zr);
check('zip: the directory', entries.map((e) => e.name).join() === 'xl/sharedStrings.xml,xl/worksheets/sheet1.xml,readme.txt');
check('zip: a stored entry', (await entryBuffer(zr, findEntry(entries, 'readme.txt'))).toString() === 'stored, not squeezed');
const streamed = []; for await (const o of sheetRows(await entryTextStream(zr, findEntry(entries, /sheet1\.xml$/)), sharedStrings((await entryBuffer(zr, findEntry(entries, 'xl/sharedStrings.xml'))).toString()))) streamed.push(o);
check('zip: a deflated sheet, streamed, gives the same rows', JSON.stringify(streamed) === JSON.stringify(whole));
let threw = ''; try { await zipEntries(bufferReader(Buffer.from('not a zip at all, just text'))); } catch (e) { threw = e.message; }
check('zip: not a zip → a clear error', /not a zip/.test(threw), threw);

// ---------------------------------------------------------------- ST37 rows → wells
const sites = whole.map(abWellFromSt37);
const w = sites[0];
check('ST37: a well (licence, licensee, status, drill date, LSD)', w && w.id === '0412345' && w.data.id === 'Licence 0412345' && w.data.operator === 'Tourmaline Oil Corp.'
  && w.data.status === 'Issued' && w.data.drilled === '2025-01-14' && w.data.location === '11-26-071-06W6' && !w.gone, JSON.stringify(w));
check('ST37: position rounded to 5 places (about a metre)', w.lat === 55.18004 && w.lon === -118.80993);
check('ST37: an empty row gives nothing', sites[1] === null);
check('ST37: a longitude written without its minus sign is still west', sites[2]?.lon === -113.06);
check('ST37: abandoned → done with (small grey dot), status date read', sites[2]?.gone && sites[2].data.since === '2022-03-07');
check('ST37: domestic water wells left out', sites[3] === null);
check('ST37: no position → left out', sites[4] === null);
for (const st of ['RecCertified', 'RecExempt', 'Cancelled']) check(`ST37: ${st} counts as done with`, abWellFromSt37({ Well_Licence_Number: '1', SH_Actual_Latitude: '55', SH_Actual_Longitude: '-118', Licence_Status: st }).gone);
for (const st of ['Issued', 'Amended', 'Suspension', 'Re-Entered']) check(`ST37: ${st} is still a working dot`, !abWellFromSt37({ Well_Licence_Number: '1', SH_Actual_Latitude: '55', SH_Actual_Longitude: '-118', Licence_Status: st }).gone);
check('ST37: "BWL historic wells" (no meaning to a crew) isn’t shown', abWellFromSt37({ Well_Licence_Number: '1', SH_Actual_Latitude: '55', SH_Actual_Longitude: '-118', Energy_Devlpmt_Category_Type: 'BWL historic wells' }).data.detail === '');
check('ST37: outside Alberta / BC → left out', abWellFromSt37({ Well_Licence_Number: '1', SH_Actual_Latitude: '45', SH_Actual_Longitude: '-118' }) === null);

// ---------------------------------------------------------------- ST102 shapefile → facilities
function makeDbf(fields, rows) {
  const headLen = 32 + 32 * fields.length + 1, recLen = 1 + fields.reduce((a, f) => a + f[1], 0);
  const b = Buffer.alloc(headLen + recLen * rows.length + 1, 0x20);
  b[0] = 3; b.writeUInt32LE(rows.length, 4); b.writeUInt16LE(headLen, 8); b.writeUInt16LE(recLen, 10);
  fields.forEach(([name, len], i) => { const o = 32 + i * 32; b.fill(0, o, o + 32); b.write(name, o, 'latin1'); b[o + 11] = 67; b[o + 16] = len; });
  b[headLen - 1] = 0x0d;
  rows.forEach((r, i) => { let p = headLen + i * recLen; b[p++] = r.deleted ? 0x2a : 0x20; fields.forEach(([name, len], j) => { b.write(String(r.v[j] ?? '').padEnd(len).slice(0, len), p, 'utf8'); p += len; }); });
  return b;
}
function makeShp(points) {
  const recs = points.map((p, i) => { const r = Buffer.alloc(p ? 28 : 12); r.writeInt32BE(i + 1, 0); r.writeInt32BE(p ? 10 : 2, 4); r.writeInt32LE(p ? 1 : 0, 8); if (p) { r.writeDoubleLE(p[0], 12); r.writeDoubleLE(p[1], 20); } return r; });
  return Buffer.concat([Buffer.alloc(100), ...recs]);
}
const F = [['FAC_ID', 12], ['FAC_NAME', 20], ['OPERATOR', 16], ['FAC_SUB_TY', 22], ['FAC_STATUS', 10], ['LIC_TYPE', 1], ['LIC_NUMBER', 6], ['LICENSEE', 16]];
const dbf = makeDbf(F, [
  { v: ['ABCS0130770', 'Wapiti CS', 'Ovintiv Canada', 'Compressor Station', 'Active', 'F', '12345', 'Ovintiv Canada'] },
  { v: ['ABBT0040162', 'Morgan Provost 14-29', 'Tallgrass', 'Crude Oil Battery', 'Abandoned', 'F', '6422', 'Tallgrass'] },
  { v: ['ABBT9999999', 'gone row', 'x', 'x', 'Active'], deleted: true },
  { v: ['ABGP0000001', 'Retired plant', 'y', 'Gas Plant', 'Retired'] },
]);
const shp = makeShp([[-118.9, 55.1], [-110.5, 52.3], [-114, 53], null]);
const drows = dbfRows(dbf), pts = shpPoints(shp);
check('dbf: fields and text read', drows.length === 4 && drows[0].FAC_NAME === 'Wapiti CS' && drows[0].LIC_NUMBER === '12345' && drows[2]._deleted);
check('shp: points in order, empty shape as null', pts.length === 4 && pts[0][0] === -118.9 && pts[1][1] === 52.3 && pts[3] === null);
const facs = drows.map((r, i) => abFacFromSt102(r, pts[i]));
check('ST102: a working facility (type, operator, licence)', facs[0]?.id === 'ABCS0130770' && facs[0].data.type === 'Compressor Station' && facs[0].data.licence === 'F 12345' && !facs[0].gone, JSON.stringify(facs[0]));
check('ST102: abandoned → done with (not drawn)', facs[1]?.gone === true);
check('ST102: a deleted record is skipped', facs[2] === null);
check('ST102: no point → skipped', facs[3] === null);
check('ST102: retired and reclaimed count as done with', abFacFromSt102({ FAC_ID: 'X', FAC_STATUS: 'Retired' }, [-114, 53]).gone && abFacFromSt102({ FAC_ID: 'X', FAC_STATUS: 'Reccertified' }, [-114, 53]).gone
  && !abFacFromSt102({ FAC_ID: 'X', FAC_STATUS: 'Suspended' }, [-114, 53]).gone);

// ---------------------------------------------------------------- BC (the same tidy rows the map's taps use)
const bcW = bcSites('well', parseWells('bc', { features: [
  { attributes: { WELL_AUTHORITY_NUMBER: '012345', WELL_NAME: 'ARC  DAWSON 1', OPERATOR_ABBREVIATION: 'ARC RESOURCES', WELL_ACTIVITY: 'ACT', BORE_FLUID_TYPE: 'GAS' }, geometry: { x: -120.2, y: 55.8 } },
  { attributes: { WELL_AUTHORITY_NUMBER: '000777', WELL_ACTIVITY: 'ABAN' }, geometry: { x: -121.5, y: 56.2 } },
] }));
check('BC wells: id, tidy name, gone', bcW.length === 2 && bcW[0].id === 'WA 12345' && bcW[0].data.name === 'ARC DAWSON 1' && !bcW[0].gone && bcW[1].gone && !('lat' in bcW[0].data));
const bcF = bcSites('fac', parseFacilities('bc', { features: [
  { attributes: { FACILITY_ID: 'F1', FACILITY_NAME: 'Plant', STATUS: 'Active', MAXIMUM_H2S_PERCENT: 2.5 }, geometry: { x: -120.9, y: 56.3 } },
  { attributes: { FACILITY_ID: 'F2', STATUS: 'Removed' }, geometry: { x: -120.9, y: 56.31 } },
] }));
check('BC facilities: sour kept, removed ones done with', bcF[0].data.sour && bcF[0].data.h2s === 2.5 && !bcF[0].gone && bcF[1].gone);
check('BC query: every well, 2,000 at a time, in lat/lon', /PASR_WELL_SURFACE_STATE_PT\/MapServer\/0\/query\?/.test(bcQueryUrl('well', 4000)) && /resultOffset=4000/.test(bcQueryUrl('well', 4000)) && /outSR=4326/.test(bcQueryUrl('fac', 0)) && /PASR_FACILITY_PT/.test(bcQueryUrl('fac', 0)));

// ---------------------------------------------------------------- changes over time
const base = [w, sites[2]].map((s) => ({ ...s, data: { ...s.data } }));
const stored = new Map(base.map((s) => [s.id, { hash: siteHash(s), removed: false }]));
stored.set('0000777', { hash: 'x', removed: true });   // removed last month
const next = base.map((s) => ({ ...s, data: { ...s.data } }));
next[0].data.status = 'Suspension';
next.splice(1, 1);
next.push({ id: '0000777', lat: 55, lon: -118, gone: false, data: { status: 'Issued' } }, { id: '0500000', lat: 56, lon: -119, gone: false, data: { status: 'Issued' } }, { id: '0500000', lat: 0, lon: 0, gone: false, data: {} });
const d = diffSites(stored, next);
check('history: a status change spotted', d.changed.length === 1 && d.changed[0].id === '0412345');
check('history: a new licence', d.added.length === 1 && d.added[0].id === '0500000' && d.added[0].lat === 56, 'listed twice: the first counts');
check('history: one the source stopped listing → removed (kept, not deleted)', d.removed.join() === '0000006');
check('history: one that comes back', d.back.length === 1 && d.back[0].id === '0000777');
check('history: nothing else', d.kept === 0);
const same = diffSites(new Map(base.map((s) => [s.id, { hash: siteHash(s), removed: false }])), base.map((s) => ({ ...s, data: { ...s.data } })));
check('history: the same file again → no changes', same.added.length + same.changed.length + same.removed.length + same.back.length === 0 && same.kept === 2);
check('history: only what changed is recorded, before and after', JSON.stringify(whatChanged(w, { ...w, lat: 55.181, data: { ...w.data, status: 'Suspension' } })) === JSON.stringify({ lat: [55.18004, 55.181], status: ['Issued', 'Suspension'] }));

// ---------------------------------------------------------------- map squares
const [cy, cx] = energyCellOf(55.17, -118.8);
check('squares: Grande Prairie', cy === 220 && cx === -238);
const b = energyBounds(cy, cx);
check('squares: edges (0.25° by 0.5°)', b.s === 55 && b.n === 55.25 && b.w === -119 && b.e === -118.5);
check('squares: only Alberta and BC', energyCellOk(220, -238) && !energyCellOk(100, -238) && !energyCellOk(220, -200) && !energyCellOk(220.5, -238));
check('squares: a zoomed-in view needs one or two', energyCellsFor(55.14, -118.88, 55.19, -118.71).join() === '220/-238');
check('squares: none for a view of the whole province', energyCellsFor(49, -120, 60, -110).length === 0);
check('squares: a view over the edge of the area is trimmed', energyCellsFor(60.9, -110.2, 61.5, -108).every((k) => energyCellOk(...k.split('/').map(Number))));
check('cards: where the copy came from, AER named', /Alberta Energy Regulator/.test(COPY_SOURCE['aer-st37']) && /BCER Open Data Licence/.test(COPY_SOURCE.bcer));

console.log(failed ? `\n${failed} FAILED` : '\nall energy checks passed');
process.exit(failed ? 1 : 0);
