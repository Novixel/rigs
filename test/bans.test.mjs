// Road bans: reading Alberta's list (a real PDF) and BC's notices (real pages, contacts blanked),
// finding segment ends, placing a ban on a highway, and a route meeting one. No network.
import { readFileSync } from 'node:fs';
import { pdfLines } from '../server/pdftext.mjs';
import { parseAbList, parseBcNotice, splitDesc, parseEnd, highwaysIn, routeBans, isoDate, AB_PDF, BC_AREAS,
  parseAbSummary, banDates, banKey, AB_SUMMARY_API } from '../public/bans.js';
import { graphOf, walk, meeting, thin, refreshRoadBans, metres } from '../server/roadbans.mjs';
import { loadTownships, gridRoadLines, locate, parseLocation } from '../public/geo.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  ' + detail : ''}`); if (!ok) failed++; };
const F = (f) => new URL(`./fixtures/bans/${f}`, import.meta.url);

// ---------------------------------------------------------------- Alberta's list
const pdf = readFileSync(F('ab-road-ban-list-26-ROAD-14.pdf'));
const lines = pdfLines(pdf);
check('pdf: text comes out, 3 pages', lines.length > 90 && lines.at(-1).page === 3);
const ab = parseAbList(lines);
check('list number, dates', ab.list === '26-ROAD-14' && ab.created === '2026-12-17' && ab.effective === '2026-12-21', JSON.stringify([ab.list, ab.created, ab.effective]));
check('52 roads under 100%', ab.rows.length === 52, String(ab.rows.length));
check('no "all other roads: 100" rows', ab.rows.every((r) => r.pct < 100 && !/^All other/i.test(r.desc)));
const r501 = ab.rows.find((r) => r.road === '501' && /Jct\. 2 - Jct\. 820/.test(r.desc));
check('a row: 501, Jct. 2 – Jct. 820, 75%', r501 && r501.pct === 75 && r501.section === 'highway');
check('wrapped descriptions join', ab.rows.some((r) => r.desc === 'MD 8 Boundary (7.8 km North of Jct. 1A) - Richards Road (Range Road 74)'));
check('page 2 rows keep their section', ab.rows.find((r) => r.road === '899')?.section === 'highway');
check('sections: access roads and reserves', ab.rows.filter((r) => r.section === 'access').length === 2 && ab.rows.filter((r) => r.section === 'reserve').length === 7);
check('lifted roads', ab.lifted.length === 2 && ab.lifted[0].road === '58');
check('dates: words → ISO', isoDate('Effective 1:00 pm Monday, December 21, 2026') === '2026-12-21' && isoDate('June 15th, 2026') === '2026-06-15' && isoDate('soon') === '');

// ---------------------------------------------------------------- BC's notices
const bc = (n) => parseBcNotice(readFileSync(F(`bc-area-${n}.html`), 'utf8'), n);
check('BC: rescinded area has no restrictions', bc(21).status === 'rescinded' && !bc(21).lines.some((l) => l.pct != null));
check('BC: year-round restriction kept after the seasonal ones are lifted', bc(22).status === 'year-round' && bc(22).lines.find((l) => l.pct === 50)?.permanent);
check('BC: "Provincial Side Roads 50% Legal Axle Loading" heading', bc(18).lines.some((l) => l.pct === 50 && /Stanley Rd/.test(l.text)));
check('BC: place sub-heading carried', bc(12).lines.some((l) => l.text === 'Golden: 1. Edgewater south approach road'));
check('BC: area names, effective date', bc(26).area === BC_AREAS[25] && bc(26).effective === '2026-04-22');
check('BC: no contacts kept', [12, 18, 21, 22, 26].every((n) => !/@|\d{3}-\d{3}-\d{4}|Issued|Contact|www\./i.test(JSON.stringify(bc(n)))));
check('BC: a page with no notice → none', parseBcNotice('<p>hello</p>', 3).status === 'none');

// ---------------------------------------------------------------- segment ends
check('split on " - " but not inside brackets', JSON.stringify(splitDesc('Jct. 25 - 3.2 km East of Jct. 25 (Range Road 190)')) === '["Jct. 25","3.2 km East of Jct. 25 (Range Road 190)"]');
check('end: junction', JSON.stringify(parseEnd('Jct. 820')) === '{"jct":"820"}');
check('end: grid road', parseEnd('Township Road 352 (Cottonwood Road)').road === 'Township Road 352');
check('end: km from a junction', JSON.stringify(parseEnd('5.4 km North of Jct. 561')) === '{"km":5.4,"dir":"north","of":{"jct":"561"}}');
check('end: metres', parseEnd('220 metres north of Township Road 412').km === 0.22);
check('end: typo "14. 3 km"', parseEnd('14. 3 km North of Jct. 61').km === 14.3);
check('end: boundary named in brackets', parseEnd('MD8 Boundary (7.8 km North of Jct. 1A)').km === 7.8);
check('end: highway km posts → not placeable', parseEnd('km 22.030 (La Biche River)') === null);
check('end: a town → not placeable', parseEnd('Vauxhall') === null);

// ---------------------------------------------------------------- highways named in directions
check('highways in text', JSON.stringify(highwaysIn('Hwy 501 east 20 km, then Highway 2A north, SH 881, hwy. 63')) === '["501","2A","881","63"]');
check('no false highways', highwaysIn('Range Road 104, km 12, ch 5').length === 0);

// ---------------------------------------------------------------- placing on a highway
// a made-up highway 501 running east along 49.2°N in pieces that don't quite touch, crossed by
// highway 2 at -113.0 and highway 820 at -112.7 (between its points, not at one)
const hw = [[[49.2, -113.2], [49.2, -113.05]], [[49.20005, -113.05], [49.2, -112.9]], [[49.2, -112.9], [49.2, -112.5]]];
const nodes = graphOf(hw);
const a = meeting(nodes, [[[49.1, -113.0], [49.3, -113.0]]]);
const b = meeting(nodes, [[[49.1, -112.7], [49.3, -112.7]]]);
check('a crossing between points is found (split there)', a && Math.abs(nodes.get(a).p[1] + 113.0) < 1e-6 && b && Math.abs(nodes.get(b).p[1] + 112.7) < 1e-6);
const { dist, prev } = walk(nodes, a);
check('pieces 6 m apart join; path ≈ 21.8 km', Math.abs(dist.get(b) - 21_800) < 300, String(dist.get(b)));
const path = [];
for (let k = b; k; k = prev.get(k)) { path.push(nodes.get(k).p); if (k === a) break; }
check('thin keeps the ends, drops close points', thin(path).length >= 2 && thin([[0, 0], [0, 0.0001], [0, 0.0002], [0, 1]]).length === 2);
check('no meeting with a far road', meeting(graphOf(hw), [[[50, -113], [50.1, -113]]]) === null);

// the survey grid: Township Road 342 runs 2 miles north of township 34's south edge
loadTownships(JSON.parse(readFileSync(new URL('../public/data/dls-townships.json', import.meta.url), 'utf8')));
const tr = gridRoadLines('Township', '342');
const sw = locate(parseLocation('SE-13-34-23-W4'));   // section 13 sits on that line (its south edge)
check('grid: township road line across every range', tr.length > 50);
check('grid: Township Road 342 passes the south edge of section 13', sw && tr.some((l) => Math.abs(l[0][0] - (sw.lat - 0.0036)) < 0.01 || Math.abs(l[1][0] - (sw.lat - 0.0036)) < 0.01), JSON.stringify(sw));
check('grid: "A" roads are off the grid', gridRoadLines('Range', '153A').length === 0);

// ---------------------------------------------------------------- when each ban started
// Alberta's 2025 road ban summary (open.alberta.ca, Open Government Licence – Alberta).
const summaryPdf = readFileSync(F('ab-2025-road-ban-summary.pdf'));
let summaryAsks = 0;
const summary = parseAbSummary(pdfLines(summaryPdf));
const seg = (road, re) => summary.find((s) => s.road === road && re.test(s.desc));
check('summary: every road section with its history', summary.length > 120, summary.length);
check('summary: 1A 90% → 75% Mar 6 → 90% May 29, 2025', JSON.stringify(seg('1A', /^0\.6 km East/)?.history) === JSON.stringify([{ date: '2024-05-30', pct: 90 }, { date: '2025-03-06', pct: 75 }, { date: '2025-05-29', pct: 90 }]));
check('summary: a wrapped road name stays one road', !!seg('Jamieson Road', /Stoney Indian Reserve #144 North Boundary\)$/) && !!seg('127 St. (Edmonton)', /Ellerslie/));
check('summary: lifted is no percent', seg('22', /Mayerthorpe/)?.history.at(-1)?.pct === null);
const now = parseAbList(pdfLines(pdf));
const row = (road, re) => now.rows.find((r) => r.road === road && re.test(r.desc));
check('since: back to the change that set today’s percent', banDates(row('1A', /^0\.6 km/), summary, {}).since === '2025-05-29');
check('since: a ban from 2008', banDates(row('500', /153A/), summary, {}).since === '2008-04-08');
check('since: spellings differ between the lists (M.D. 8, ±)', banDates(row('40', /^Jct\. 1A/), summary, {}).since === '2025-05-29');
const late = banDates(row('886', /^Jct\. 9/), summary, {}, { year: 2025 });
check('since: not in the 2025 summary → started after Dec 31, 2025', late.since === null && late.after === '2025-12-31');
check('last lifted: when that stretch was last freed up', banDates(row('10X', /^km 4\.05/), summary, {}).lastLifted === '2025-05-29');
const k = `${banKey('886', row('886', /^Jct\. 9/).desc)}|90`;
check('since: a list GoToRig saw it start on wins', banDates(row('886', /^Jct\. 9/), summary, { [k]: '2026-03-02' }).since === '2026-03-02');
check('changes: lifted, the percent and the date', now.lifted.length === 2 && now.lifted.every((c) => c.action === 'lifted' && c.pct === 75 && c.on === '2026-12-21'), JSON.stringify(now.lifted));
{
  // Central Cariboo, Nov 2026: every level says "-None", plus the notice's general wording (contacts left out here)
  const html = `<pre>Province of British Columbia
MINISTRY OF TRANSPORTATION AND TRANSIT
PUBLIC NOTICE #26
Pursuant to Section 66 of the Transportation Act, the following load restrictions will be imposed on the following Provincial Highways until further notice
Effective 10:00 pm Pacific Time on Friday, November 20, 2026
Provincial Numbered Routes - Unrestricted Legal Axle Loading
#97 Cariboo Highway
Provincial Numbered Routes - 70% Legal Axle Loading
-None
Provincial Numbered Routes - 50% Legal Axle Loading
-None
Provincial Side Roads - 70% Legal Axle Loading
Provincial Side Roads - 50% Legal Axle Loading:
-None
Restrictions will be imposed on select roads, as conditions warrant. The restrictions may limit vehicles to 100 percent,
70 percent or 50 percent of legal axle loading, as allowed under the regulations pursuant to the Commercial Transportation Act.
</pre>`;
  const n = parseBcNotice(html, 17);
  check('BC: "-None" at every level is no restriction', !n.lines.some((x) => x.pct != null) && n.status !== 'restricted', JSON.stringify(n.lines));
}
check('BC: "until further notice" noticed', parseBcNotice(readFileSync(F('bc-area-21.html'), 'utf8'), 21).untilFurtherNotice === true);

// ---------------------------------------------------------------- the whole refresh, offline
const geo = (lines) => ({ type: 'FeatureCollection', features: lines.map((l) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: l.map(([lat, lon]) => [lon, lat]) } })) });
const fakeFetch = async (url) => {
  const u = new URL(url);
  const ok = (body) => ({ ok: true, status: 200, text: async () => body, json: async () => body, arrayBuffer: async () => body });
  if (url === AB_PDF) return ok(pdf);
  if (url === AB_SUMMARY_API) return ok({ result: { resources: [
    { name: '2024 provincial road bans', format: 'PDF', url: 'https://open.alberta.ca/x/tec-2024-road-ban-summary-list.pdf' },
    { name: '2025 provincial road bans', format: 'PDF', url: 'https://open.alberta.ca/x/tec-2025-road-ban-summary-list.pdf' },
    { name: 'SEE ALSO', format: 'URI', url: 'https://open.alberta.ca/dataset?q=road+ban+orders' }] } });
  if (url === 'https://open.alberta.ca/x/tec-2025-road-ban-summary-list.pdf') { summaryAsks++; return ok(summaryPdf); }
  if (u.host === 'www.th.gov.bc.ca') { const n = +u.searchParams.get('filename').slice(4, 6); return [12, 18, 21, 22, 26].includes(n) ? ok(readFileSync(F(`bc-area-${n}.html`), 'utf8')) : ok('<p>no notice</p>'); }
  if (u.host === 'geospatial.alberta.ca') {
    const w = u.searchParams.get('where');
    if (w === "HWY_NUMBER = '501'") return ok(geo(hw));
    if (w === "HWY_NUMBER = '2'") return ok(geo([[[49.1, -113.0], [49.3, -113.0]]]));
    if (w === "HWY_NUMBER = '820'") return ok(geo([[[49.1, -112.7], [49.3, -112.7]]]));
    return ok(geo([]));
  }
  return { ok: false, status: 404 };
};
const mem = new Map(), store = { get: async (k) => mem.get(k) ?? null, set: async (k, v) => mem.set(k, JSON.parse(JSON.stringify(v))) };
const out = await refreshRoadBans(store, { fetchImpl: fakeFetch });
const placed = out.ab.rows.find((r) => r.road === '501' && /Jct\. 2 - Jct\. 820/.test(r.desc));
check('refresh: 501 Jct. 2 – Jct. 820 is placed, about 21.8 km', placed?.line?.length >= 2 && Math.abs(placed.km - 21.8) < 0.4, JSON.stringify(placed));
check('refresh: line runs from Hwy 2 to Hwy 820', placed && Math.abs(placed.line[0][1] + 113.0) < 0.001 && Math.abs(placed.line.at(-1)[1] + 112.7) < 0.001);
check('refresh: rows it can’t place stay listed, without a line', out.ab.rows.length === 52 && out.ab.rows.filter((r) => r.line).length === 1 && !out.ab.rows.some((r) => 'why' in r));
check('refresh: source and dates kept', out.ab.source && out.ab.pdf === AB_PDF && out.ab.fetchedAt && out.bc.source && out.bc.areas.length === 28);
check('refresh: stored as "bans"', mem.get('bans')?.ab?.list === '26-ROAD-14');
check('refresh: start dates on the rows, summary credited', out.ab.rows.find((r) => r.road === '500')?.since === '2008-04-08' && out.ab.summary?.year === 2025
  && /open\.alberta\.ca\/dataset\/road-ban-list/.test(out.ab.summary.source));
check('refresh: the summary is kept apart from what phones get', !JSON.stringify(mem.get('bans')).includes('"segs"') && mem.get('bans-history')?.summary?.segs?.length > 120);
// a later run with the same list keeps the lines without asking the road map again
let roadAsks = 0;
await refreshRoadBans(store, { fetchImpl: (url) => { if (url.includes('geospatial')) roadAsks++; return fakeFetch(url); } });
check('refresh: same list → lines kept, road map not asked', roadAsks === 0 && mem.get('bans').ab.rows.find((r) => r.line));
check('refresh: the summary is downloaded once, not every run', summaryAsks === 1, summaryAsks);
// a province that fails keeps its last good list
await refreshRoadBans(store, { fetchImpl: (url) => (url === AB_PDF ? Promise.resolve({ ok: false, status: 503 }) : fakeFetch(url)) });
check('refresh: Alberta down → last list kept, marked stale', mem.get('bans').ab.list === '26-ROAD-14' && mem.get('bans').ab.stale === true);

// ---------------------------------------------------------------- a route meeting a ban
const bans = mem.get('bans');
check('route: named highway', routeBans('From Cardston take Hwy 501 east 30 km', [], bans).ab.some((r) => r.road === '501'));
check('route: pins along a ban line', routeBans('', [[49.2, -112.95], [49.2005, -112.85], [49.5, -112]], bans).ab.length === 1);
check('route: crossing a ban line once isn’t on it', routeBans('', [[49.25, -112.8], [49.2, -112.8], [49.15, -112.8]], bans).ab.length === 0);
check('route: BC area line naming the highway', routeBans('Old Fort Road then Hwy 97', [], { bc: { areas: [{ area: 'X', lines: [{ pct: 70, text: 'Highway 97 from A to B' }] }] } }).bc.length === 1);
check('metres sanity', Math.abs(metres([49, -113], [49, -112]) - 72_950) < 300);

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
