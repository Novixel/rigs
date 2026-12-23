// Search + My Sites helpers. Run: node test/features.test.mjs
import fs from 'node:fs';
import { queryTokens, indexRig, scoreRig, editDistance, matchRigs, uniqueEvents, sameEvent, wantsSuggestions } from '../public/search.js';
import { parseLocation } from '../public/geo.js';
import {
  cleanSite, loadSites, saveSites, mergeSites, encodeShare, decodeShare,
  parseDirections, distanceIn, odometer, routeWaypoints, gmapsRouteUrl, directionsText, STORE_KEY,
  directionsWarnings, stepIntent, parseLandmark,
} from '../public/sites.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); if (!ok) failed++; };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ------------------------------------------------------------------ search
check('tokens: PD534', eq(queryTokens('PD534'), ['precision', '534']), JSON.stringify(queryTokens('PD534')));
check('tokens: Precision #534', eq(queryTokens('Precision #534'), ['precision', '534']));
check('tokens: rig 534', eq(queryTokens('rig 534'), ['534']));
check('tokens: keep W5 together', eq(queryTokens('w5'), ['w5']));
check('edit distance', editDistance('ovintive', 'ovintiv') === 1 && editDistance('savana', 'savanna') === 1
  && editDistance('abc', 'xyz', 1) === Infinity);

// fixed sample so the test never depends on the day's data
const rigs = [
  { id: 'PRECISION-534', name: 'Precision 534', contractor: 'Precision', contractorFull: 'Precision Drilling Corporation', rig: '534', operator: 'Ovintiv Canada ULC', well: 'OVV HZ KAKWA', loc: '04-12-063-05 W6M', licence: '0512345', prov: 'AB' },
  { id: 'ENSIGN-534', name: 'Ensign 534', contractor: 'Ensign', contractorFull: 'Ensign Drilling Inc.', rig: '534', operator: 'Cenovus Energy Inc.', well: 'CVE SUNRISE', loc: '10-20-094-08 W4M', licence: '0499999', prov: 'AB' },
  { id: 'PRECISION-153', name: 'Precision 153', contractor: 'Precision', contractorFull: 'Precision Drilling Corporation', rig: '153', operator: 'Tourmaline Oil Corp.', well: 'TOU HZ', loc: '01-01-070-01 W6M', licence: '0505341', prov: 'AB' },
  { id: 'SAVANNA-6', name: 'Savanna 6', contractor: 'Savanna', contractorFull: 'Savanna Drilling Corp.', rig: '6', operator: 'Canadian Natural Resources Limited', well: 'CNRL', loc: '16-01-050-12 W4M', licence: '0510006', prov: 'AB' },
];
const ix = rigs.map((r) => ({ r, ix: indexRig(r) }));
const search = (q) => matchRigs(ix, q).map((e) => e.r.id);

check('PD 534 -> Precision 534 only', eq(search('PD 534'), ['PRECISION-534']), JSON.stringify(search('PD 534')));
check('pd534', eq(search('pd534'), ['PRECISION-534']));
check('ovintiv 534', eq(search('ovintiv 534'), ['PRECISION-534']));
check('typo: ovintive 534', eq(search('ovintive 534'), ['PRECISION-534']));
check('typo: savana 6', search('savana 6')[0] === 'SAVANNA-6');
check('ens 534', eq(search('ens 534'), ['ENSIGN-534']));
check('534 -> exact rig numbers only', eq(search('534').sort(), ['ENSIGN-534', 'PRECISION-534']), JSON.stringify(search('534')));
check('0505341 still finds a licence', eq(search('0505341'), ['PRECISION-153']));
check('53 (still typing) -> rig numbers starting 53', eq(search('53').sort(), ['ENSIGN-534', 'PRECISION-534']));
check('nonsense matches nothing', search('zzzz 999').length === 0);

// field notes: "Ovintiv E860" = Ensign rig 860 for operator Ovintiv (E = Ensign)
const field = [...rigs,
  { id: 'ENSIGN-860', name: 'Ensign 860', contractor: 'Ensign', contractorFull: 'Ensign Drilling', rig: '860', operator: 'Ovintiv Canada ULC', well: 'OVV HZ ELM 12-10-69-7', loc: '09-35-068-07 W6M', licence: '0526274', prov: 'AB' },
  { id: 'NABORS-860', name: 'Nabors 860', contractor: 'Nabors', contractorFull: 'Nabors Drilling', rig: '860', operator: 'Tourmaline Oil Corp.', well: 'TOU HZ', loc: '12-01-068-07 W6M', licence: '0520000', prov: 'AB' },
  { id: 'ENSIGN-879', name: 'Ensign 879', contractor: 'Ensign', contractorFull: 'Ensign Drilling Inc.', rig: '879', operator: 'Ovintiv Canada ULC', well: 'OVV HZ 104 ELM 2-19-67-6', loc: '14-30-067-06 W6M', licence: '0525165', prov: 'AB' }]
  .map((r) => ({ r, ix: indexRig(r) }));
const fsearch = (q) => matchRigs(field, q).map((e) => e.r.id);
check('tokens: Ovintiv E860', eq(queryTokens('Ovintiv E860'), ['ovintiv', 'ensign', '860']), JSON.stringify(queryTokens('Ovintiv E860')));
check('tokens: "E 860" and "e-860"', eq(queryTokens('E 860'), ['ensign', '860']) && eq(queryTokens('e-860'), ['ensign', '860']));
check('tokens: a lone E or W5 is left alone', eq(queryTokens('e'), ['e']) && eq(queryTokens('w5'), ['w5']));
check('Ovintiv E860 -> Ensign 860 only', eq(fsearch('Ovintiv E860'), ['ENSIGN-860']), JSON.stringify(fsearch('Ovintiv E860')));
check('Ovintiv E879 -> Ensign 879 at 14-30-067-06 W6M', eq(fsearch('Ovintiv E879'), ['ENSIGN-879']) && field.find((e) => e.r.id === 'ENSIGN-879').r.loc === '14-30-067-06 W6M');
check('E860 -> Ensign, not Nabors', eq(fsearch('E860'), ['ENSIGN-860']));
check('bare 860 -> every rig 860', eq(fsearch('860').sort(), ['ENSIGN-860', 'NABORS-860']));
check('bare 879 and ovintiv 879', eq(fsearch('879'), ['ENSIGN-879']) && eq(fsearch('ovintiv 879'), ['ENSIGN-879']));

// rig history: the regulator files repeat a report once per day it stays in the window
const rep = { date: '2026-11-21T20:26', activity: 'Drill to LD', well: 'OVV HZ  ELM 3-19-67-6', loc: '14-30-067-06 W6M' };
const hist = [rep, { ...rep }, { ...rep, well: 'OVV HZ ELM 3-19-67-6' }, { ...rep, date: '2026-11-09T21:00', activity: 'Resumption' }, { ...rep, date: '2026-11-09T21:00', activity: 'Resumption' }];
check('history: repeats removed, order kept', eq(uniqueEvents(hist).map((h) => h.date), ['2026-11-21T20:26', '2026-11-09T21:00']));
check('history: same event as the current report', sameEvent(rep, { ...rep, activity: 'drill to ld' }) && !sameEvent(rep, { ...rep, loc: 'x' }) && !sameEvent(rep, null));

// against today's real data, when it exists
try {
  const real = JSON.parse(fs.readFileSync(new URL('../public/data/rigs.json', import.meta.url))).rigs;
  const p = real.find((r) => r.contractor === 'Precision');
  const hit = real.map((r) => ({ r, s: scoreRig(indexRig(r), queryTokens(`PD ${p.rig}`)) })).filter((x) => x.s).sort((a, b) => b.s - a.s)[0];
  check(`real data: PD ${p.rig} -> ${p.name}`, hit?.r.id === p.id);
  const rix = real.map((r) => ({ r, ix: indexRig(r) }));
  const e879 = real.find((r) => r.id === 'ENSIGN-879');
  if (e879) check('real data: Ovintiv E879 -> Ensign 879', matchRigs(rix, 'Ovintiv E879')[0]?.r.id === 'ENSIGN-879');
} catch { console.log('skip  real data (no rigs.json)'); }

// ------------------------------------------------------------------ sites
check('distance: 60 km', distanceIn('right 60 km') === 60);
check('distance: 7.5km', distanceIn('left 7.5km to the cool road') === 7.5);
check('distance: 800 m', distanceIn('lease road 800 m on the left') === 0.8);
check('distance: W5M is not a distance', distanceIn('into lease at 15-31-042-06 W5M') === null);

const steps = parseDirections('From Dawson Creek go 5 km then right 60 km then left 7 km to this cool road\n'
  + 'down that road 5 km\n3. right into site');
check('parse: 5 steps', steps.length === 5, JSON.stringify(steps.map((s) => s.text)));
check('parse: km', eq(steps.map((s) => s.km), [5, 60, 7, 5, null]));
check('parse: list marker dropped, leading distance kept',
  steps[4].text === 'right into site' && parseDirections('5 km north on RR 64')[0].text === '5 km north on RR 64');

// directions from the field (Dec 18 handoff + field notes)
const EXCAL = 'From the highway 40 traffic circle travel 22.5km. Left onto Canfor for 11.6km. Left onto Gold rd for 19km. Continue straight on 11-15 access for 3km into';
const ex = parseDirections(EXCAL), exI = ex.map((x) => stepIntent(x.text));
check('Excalibur: start, Canfor, Gold rd, continue straight', ex.length === 4, JSON.stringify(ex.map((x) => x.text)));
check('"Left onto Gold rd for 19km" stays one step', ex[2].text === 'Left onto Gold rd for 19km.' && exI[2].side === 'left' && exI[2].onto === 'Gold rd' && ex[2].km === 19);
check('bare road name after onto: Canfor', exI[1].onto === 'Canfor' && exI[1].side === 'left' && ex[1].km === 11.6);
check('continue straight is its own step', exI[3].straight && exI[3].side === null && exI[3].onto === '11-15 access' && ex[3].km === 3);
check('"the" is never the start; the highway landmark is', exI[0].start === 'highway 40 traffic circle' && ex[0].km === 22.5, exI[0].start);
check('start: town names still work', stepIntent('From Grande Prairie take Hwy 43 west 40 km').start === 'Grande Prairie'
  && stepIntent('Form dawson creek.. hwy 49 to BA road').start === 'dawson creek' && stepIntent('From the plant go 5 km').start === 'plant');
check('start: filler only -> none', stepIntent('From the hwy 49 east 5 km').start === null && stepIntent('from there go 5 km').start === null);
check('landmarks', eq(parseLandmark('hwy 40 traffic circle'), { kind: 'roundabout', refs: ['40'] })
  && eq(parseLandmark('Hwy 97 & Hwy 2'), { kind: 'junction', refs: ['97', '2'] }) && eq(stepIntent('From Hwy 97 & Hwy 2 go north 5 km').start, 'Hwy 97 & Hwy 2')
  && parseLandmark('Dawson Creek') === null && parseLandmark('hwy 40') === null);
const E879 = "From GP take Hwy 40 south 25.8 km. Right on Twp Rd 690 for 2.3 km. Left on the gravel 9.6 km. Right on Paul's Cut Across 7.5 km. Sharp left onto the Pincher 1.44 km. Right into site";
const en = parseDirections(E879), enI = en.map((x) => stepIntent(x.text));
check('Ensign 879 directions: 6 steps, "sharp left" is a turn', en.length === 6 && enI[4].side === 'left' && enI[4].onto === 'Pincher' && en[4].km === 1.44, JSON.stringify(en.map((x) => x.text)));
check('Ensign 879 directions: roads and km', eq(en.map((x) => x.km), [25.8, 2.3, 9.6, 7.5, 1.44, null]) && enI[1].onto === 'Twp Rd 690' && enI[3].onto === "Paul's Cut Across" && enI[0].start === 'GP');
check('cut-off text is reported', directionsWarnings(EXCAL).length === 1 && /cut off/.test(directionsWarnings(EXCAL)[0]) && /3km into/.test(directionsWarnings(EXCAL)[0]));
check('cut-off: trailing "onto" and "…"', directionsWarnings('right 5 km then left onto').length === 1 && directionsWarnings('right 5 km then left on RR 64…').length === 1);
check('complete text is not flagged', directionsWarnings(E879).length === 0 && directionsWarnings('left 2 km to the lease.').length === 0);
check('too many steps / long step are reported', /first 3 steps/.test(directionsWarnings('right 1 km\nleft 1 km\nright 1 km\nleft 1 km.', 3)[0])
  && /longer than 300/.test(directionsWarnings('go ' + 'x'.repeat(320) + '.').join()));

const od = odometer(steps);
check('odometer', eq(od.starts, [0, 5, 65, 72, 77]) && od.total === 77, JSON.stringify(od));

const site = cleanSite({ name: 'Pad A', lat: 55.76, lon: -120.24, loc: '04-12-079-14 W6M', notes: 'Gate code 1234',
  route: { start: 'Dawson Creek', steps: steps.map((s, i) => ({ ...s, lat: i < 3 ? 55.7 + i / 100 : null, lon: i < 3 ? -120.2 : null })) } });
check('cleanSite keeps fields', site.name === 'Pad A' && site.route.steps.length === 5 && site.route.start === 'Dawson Creek');
check('cleanSite rejects junk', cleanSite({ lat: 'x', lon: 1 }) === null && cleanSite(null) === null
  && cleanSite({ lat: 95, lon: 0 }) === null);
check('cleanSite strips half a point', cleanSite({ lat: 55, lon: -120, route: { steps: [{ text: 'a', lat: 55 }] } }).route.steps[0].lat === null);
check('cleanSite caps sizes', cleanSite({ lat: 55, lon: -120, notes: 'x'.repeat(9000), route: { steps: Array(99).fill({ text: 'a' }) } })
  .notes.length === 5000);

const url = gmapsRouteUrl(site);
check('google url: destination + 3 waypoints', url.includes('destination=55.760000,-120.240000')
  && decodeURIComponent(url.split('waypoints=')[1]).split('|').length === 3, url);
const many = cleanSite({ lat: 55, lon: -120, route: { steps: Array.from({ length: 20 }, (_, i) => ({ text: 's' + i, lat: 55 + i / 100, lon: -120 })) } });
const wps = routeWaypoints(many);
check('waypoints thinned to 9, keeps last', wps.length === 9 && wps[8].text === 's19' && wps[0].text === 's0');
check('directions text', directionsText(site).includes('3. left 7 km (at km 65)')
  && directionsText(site).includes('4. to this cool road down that road 5 km (at km 72)')
  && directionsText(site).includes('Arrive at about km 77') && directionsText(site).includes('Gate code 1234'));

const back = decodeShare(encodeShare({ ...site, notes: 'Bärenlager — “quotes” 🚚' }));
check('share link round trip (unicode)', back?.notes === 'Bärenlager — “quotes” 🚚' && back.route.steps.length === 5);
check('bad share link', decodeShare('not-base64!!') === null);

const mem = { data: {}, getItem(k) { return this.data[k] ?? null; }, setItem(k, v) { this.data[k] = v; } };
saveSites([site], mem);
check('storage round trip', loadSites(mem)[0]?.id === site.id);
mem.setItem(STORE_KEY, '{broken');
check('corrupt storage -> empty list', loadSites(mem).length === 0);

const older = { ...site, name: 'Old name', updated: site.updated - 1000 };
const newer = { ...site, name: 'New name', updated: site.updated + 1000 };
const m1 = mergeSites([site], [older, { lat: 54, lon: -118, name: 'Other' }]);
const m2 = mergeSites([site], [newer]);
check('merge: older import ignored, new site added', m1.list.length === 2 && m1.list[0].name === 'Pad A' && m1.added === 1);
check('merge: newer import wins', m2.list[0].name === 'New name' && m2.updated === 1);

// ---------------------------------------------------------------- suggestions while typing
{
  const sites = await import('../public/sites.js');
  const o = { isLocation: parseLocation, isDirections: sites.looksLikeDirections };
  for (const t of ['E860', 'Ovintiv 860', 'ens', 'PD 534', 'Precision', '534', 'Savanna 6']) check(`suggest: rigs for “${t}”`, wantsSuggestions(t, o));
  for (const t of ['04-05-093-04W5', '04-05-0', '15-31', '15-31-42-6 W5', 'a-12-H/93-P-8', '93-P-8', 'turn left at km 12', 'Hwy 43 west 20 km',
    'north 3 km then left', 'km 12', 'Range Road 104', 'W5', 'line one\nline two', 'e', ''])
    check(`suggest: waits for Go on “${t.replace('\n', '⏎')}”`, !wantsSuggestions(t, o));
}

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
