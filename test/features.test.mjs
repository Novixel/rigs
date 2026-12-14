// Search + My Sites helpers. Run: node test/features.test.mjs
import fs from 'node:fs';
import { queryTokens, indexRig, scoreRig, editDistance, matchRigs } from '../public/search.js';
import {
  cleanSite, loadSites, saveSites, mergeSites, encodeShare, decodeShare,
  parseDirections, distanceIn, odometer, routeWaypoints, gmapsRouteUrl, directionsText, STORE_KEY,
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

// against today's real data, when it exists
try {
  const real = JSON.parse(fs.readFileSync(new URL('../public/data/rigs.json', import.meta.url))).rigs;
  const p = real.find((r) => r.contractor === 'Precision');
  const hit = real.map((r) => ({ r, s: scoreRig(indexRig(r), queryTokens(`PD ${p.rig}`)) })).filter((x) => x.s).sort((a, b) => b.s - a.s)[0];
  check(`real data: PD ${p.rig} -> ${p.name}`, hit?.r.id === p.id);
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

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
