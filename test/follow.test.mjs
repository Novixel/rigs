// Auto-pins: typed directions -> pins on real roads.
// Fixture: OpenStreetMap roads east of Dawson Creek (see the note inside the file), and a real
// set of crew directions to a lease at 16-18-077-10 W6M. The true turns were checked on
// satellite imagery: off Hwy 49 at 55.8360,-119.7431; right at 55.6933,-119.5268 (past a
// plant); right at 55.6809,-119.5265; left at 55.6808,-119.5304.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildGraph, followDirections, roadKey, haversine, routeBox, roadQuery, findLandmark, landmarkQuery, roadNames, OVERPASS } from '../public/follow.js';
import { parseDirections, stepIntent, routeLegs, cleanSite, parseLandmark } from '../public/sites.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); if (!ok) failed++; };

const osm = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/roads-dawson-creek-east.json.gz', import.meta.url))).toString());
const g = buildGraph(osm);
const DAWSON = [55.7596, -120.2353], SITE = [55.67763, -119.52924];
const TURNS = [[55.83601, -119.74313], [55.69327, -119.52680], [55.68087, -119.52648], [55.68082, -119.53035]];
const CREW = 'Form dawson creek.. hwy 49 to BA road travel for 24.5km to Cabin rd. Turn right go past the plant on cabin road turn right. go 0.2km turn left go 0.2 turn left into';

// ---- reading the directions
const steps = parseDirections(CREW);
const it = steps.map((s) => stepIntent(s.text));
check('crew text: one step per turn', steps.length === 6, JSON.stringify(steps.map((s) => s.text)));
check('crew text: start and first road', it[0].start === 'dawson creek' && roadKey(it[0].onto).num === '49');
check('crew text: "to BA road travel for 24.5km"', it[1].onto === 'BA road' && it[1].side === null && it[1].km === 24.5);
check('crew text: "to Cabin rd. Turn right ..." is one right turn', it[2].side === 'right' && it[2].onto === 'Cabin rd' && it[2].km === null);
check('crew text: bare "go 0.2" is km', it[4].side === 'left' && it[4].km === 0.2);
check('crew text: last step goes into the lease', it[5].into && it[5].side === 'left');
check('common style', JSON.stringify(parseDirections('From Grande Prairie take Hwy 43 west 40 km, turn left on RR 64 south 12 km, right on Twp Rd 700 for 3.5 km, left into lease')
  .map((s) => [stepIntent(s.text).side, stepIntent(s.text).onto, s.km])) === JSON.stringify([[null, 'Hwy 43', 40], ['left', 'RR 64', 12], ['right', 'Twp Rd 700', 3.5], ['left', null, null]]));
check('"road 5 km" is not a road number', stepIntent('down that road 5 km').onto === null);
check('road keys', roadKey('Range Road 115').num === '115' && roadKey('RR 115').kind === 'rr' && roadKey('BA road').words.join() === 'ba');

// ---- following them on the map
const near = (pin, turn, km = 0.25) => pin && haversine([pin.lat, pin.lon], turn) < km;
function expectTurns(name, text, start = DAWSON) {
  const t0 = Date.now();
  const r = followDirections(g, parseDirections(text), start, SITE);
  const ms = Date.now() - t0;
  const ok = r.ok && near(r.pins[1], TURNS[0]) && near(r.pins[2], TURNS[1]) && near(r.pins[3], TURNS[2]) && near(r.pins[4], TURNS[3]) && r.endGap < 0.3;
  check(name, ok, `${ms} ms, ends ${r.endGap} km from site` + (ok ? '' : ' ' + JSON.stringify(r.pins) + ' ' + r.notes.join(' | ')));
  return r;
}
const r = expectTurns('crew directions -> pins on the right turns', CREW);
check('missing lease road is not an error', r.ok && r.pins[5] === null && /isn't on the map/.test(r.notes[0]));
check('pins sit just past each turn, on the new road', r.pins.slice(1, 5).every((p, i) => haversine([p.lat, p.lon], TURNS[i]) > 0.02));
check('route line drawn along roads', r.line.length > 100);
check('first pin is on Hwy 49', r.pins[0].road === 'Spirit River Highway');

expectTurns('no highway named', CREW.replace('hwy 49 ', ''));
expectTurns('odometer 10% short', CREW.replace('24.5km', '22km'));
expectTurns('start from another town', CREW.replace('dawson creek', 'Pouce Coupe'), [55.7155, -120.1322]);
expectTurns('plain style with every distance', 'From dawson creek take hwy 49 east 34 km then right 24.5 km, right past the plant, right 0.2 km, left 0.2 km, left into lease');
const short = r.notes.length;
const r22 = followDirections(g, parseDirections(CREW.replace('24.5km', '22km')), DAWSON, SITE);
check('says when the map disagrees with a distance', r22.notes.some((n) => /25 km, not 22 km/.test(n)), r22.notes.join(' | '));

const wrong = followDirections(g, parseDirections(CREW.replace('Turn right go past', 'Turn left go past')), DAWSON, SITE);
check('wrong turn side is reported, not faked', !wrong.ok && wrong.notes.length > 0, wrong.notes[0]);

// ---- Grande Prairie: Dec 18 handoff + field notes. Fixtures fetched with the app's own queries
// (roadQuery / landmarkQuery), so the graph is what a phone would download.
const gz = (n) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${n}.json.gz`, import.meta.url))).toString());
const EXCAL_SITE = [54.97596, -118.52492];
const lmOsm = gz('landmark-hwy40-roundabouts');
const circle = findLandmark(lmOsm, parseLandmark('hwy 40 traffic circle'), EXCAL_SITE);
check('landmark start: the Hwy 40 traffic circle nearest the site', circle && haversine(circle, [55.0252, -118.7595]) < 0.15, JSON.stringify(circle));
check('landmark query asks for Hwy 40 and roundabouts near the site', /ref"~"\(\^\|\[\^0-9\]\)40/.test(landmarkQuery({ kind: 'roundabout', refs: ['40'] }, EXCAL_SITE)) && /junction/.test(landmarkQuery({ kind: 'roundabout', refs: ['40'] }, EXCAL_SITE)));
check('landmark: a junction of two highways', (() => {
  const way = (ref, pts) => ({ type: 'way', tags: { highway: 'primary', ref }, geometry: pts.map(([lat, lon]) => ({ lat, lon })) });
  const at = findLandmark({ elements: [way('97', [[55.7, -120.3], [55.76, -120.24], [55.8, -120.2]]), way('2', [[55.6, -120.24], [55.76, -120.24]])] }, { kind: 'junction', refs: ['97', '2'] }, [55.7, -120]);
  return at && haversine(at, [55.76, -120.24]) < 0.01;
})());
check('landmark: none found -> null (place search takes over)', findLandmark({ elements: [] }, { kind: 'roundabout', refs: ['40'] }, EXCAL_SITE) === null);

const gEx = buildGraph(gz('roads-gp-excalibur'));
const EXCAL = 'From the highway 40 traffic circle travel 22.5km. Left onto Canfor for 11.6km. Left onto Gold rd for 19km. Continue straight on 11-15 access for 3km into';
const rx = followDirections(gEx, parseDirections(EXCAL), circle, EXCAL_SITE);
check('Excalibur 11: left onto Canfor at ~54.8458,-118.6929', near(rx.pins[1], [54.8458, -118.6929]) && /canfor/i.test(rx.pins[1].road), JSON.stringify(rx.pins[1]));
check('Excalibur 11: left onto Gold rd at ~54.8279,-118.5456', near(rx.pins[2], [54.8279, -118.5456]) && /gold/i.test(rx.pins[2].road), JSON.stringify(rx.pins[2]));
// OpenStreetMap has only 1.5 km of Gold Ck Rd, so step 4 can't be placed: say so rather than guess.
check('Excalibur 11: Gold rd runs off the map -> no made-up pin, says so', !rx.ok && rx.pins[3] === null && rx.failedStep === 3
  && /step 4|Pins 1–3/.test(rx.notes[0]) && /missing from the map/.test(rx.notes[0]), rx.notes.join(' | '));
// A reading that misses the site by a little (inside the search's slack) keeps the pins that can still
// reach the site in the km left, and drops the rest. Made-up grid: north 10 km, right 5 km, left 3 km,
// with the site 5.2 km east of the last turn instead of up the last road.
const lonKm = (km) => km / (111.32 * Math.cos(55.05 * Math.PI / 180));
const rd = (pts) => ({ type: 'way', tags: { highway: 'unclassified' }, geometry: pts.map(([lat, lon]) => ({ lat, lon })) });
const J1 = [55 + 10 / 111.2, -120], J2 = [J1[0], -120 + lonKm(5)];
const grid = buildGraph({ elements: [rd([[55, -120], J1, [J1[0] + 0.02, -120]]), rd([J1, J2, [J1[0], J2[1] + lonKm(2)]]), rd([J2, [J2[0] + 3 / 111.2, J2[1]]])] });
const rx2 = followDirections(grid, parseDirections('north 10 km, right 5 km, left 3 km'), [55, -120], [J2[0], J2[1] + lonKm(5.2)]);
check('a route that misses the site keeps only the pins that still fit', !rx2.ok && rx2.partial && rx2.pins[1] && rx2.pins[2] === null && rx2.failedStep === 2
  && /Pins 1–2 fit the map/.test(rx2.notes[0]), rx2.notes.join(' | ') + ' ' + JSON.stringify(rx2.pins));

const gEn = buildGraph(gz('roads-gp-ensign879'));
const E879 = "From GP take Hwy 40 south 25.8 km. Right on Twp Rd 690 for 2.3 km. Left on the gravel 9.6 km. Right on Paul's Cut Across 7.5 km. Sharp left onto the Pincher 1.44 km. Right into site";
const GP = [55.1707, -118.7947], E879_SITE = [54.8349, -118.8960];
const re = followDirections(gEn, parseDirections(E879), GP, E879_SITE);
check('Ensign 879: through the Hwy 40 roundabout, right on Twp Rd 690 at 54.9377,-118.7745', re.ok && near(re.pins[1], [54.9377, -118.7745]) && re.pins[1].road === 'Township Road 690', JSON.stringify(re.pins[1]));
check('Ensign 879: right onto the Cut Across at 54.8548,-118.8055', near(re.pins[3], [54.8548, -118.8055]), JSON.stringify(re.pins[3]));
check('Ensign 879: sharp left onto the Pincher at 54.8425,-118.9138', near(re.pins[4], [54.8425, -118.9138]), JSON.stringify(re.pins[4]));
check('Ensign 879: right into the site at 54.8349,-118.8960', near(re.pins[5], E879_SITE) && re.endGap < 0.3, JSON.stringify(re.pins[5]) + ' gap ' + re.endGap);

check('roundabouts become one junction', (() => {
  const ring = gz('landmark-hwy40-roundabouts').elements.filter((w) => w.tags.junction === 'roundabout');
  const gr = buildGraph({ elements: ring });   // 25 ring pieces, 6 roundabouts -> 6 centre nodes
  return ring.length === 25 && gr.lat.length === 6 && gr.lat.some((la, i) => haversine([la, gr.lon[i]], [55.0252, -118.7595]) < 0.05);
})());
check('road aliases from the field', roadNames("Paul's Cut Across").includes('Two Lakes Cut Across') && roadNames('the Pincher').includes('Penny Pincher')
  && roadNames('Canfor').includes('Canfor 2000 Rd') && roadNames('Gold Road').includes('Gold Ck Rd') && roadNames('RR 64').length === 1);
check('roadKey: Gold rd = Gold Ck Rd words, gravel is not a name', roadKey('Gold Ck Rd').words.join() === 'gold,ck' && roadKey('Gold Creek Road').words.join() === 'gold,ck' && roadKey('gravel').words.length === 0);
const D = haversine([55.0252, -118.7595], EXCAL_SITE);
const box = routeBox([55.0252, -118.7595], EXCAL_SITE, 56.1);
check('routeBox pad = (total - straight line)/2 + 2 km', Math.abs((EXCAL_SITE[0] - box[0]) * 111 - ((56.1 - D) / 2 + 2)) < 0.05, ((EXCAL_SITE[0] - box[0]) * 111).toFixed(2));
check('routeBox with no total keeps a guess', Math.abs((Math.min(55.0252, EXCAL_SITE[0]) - routeBox([55.0252, -118.7595], EXCAL_SITE)[0]) * 111 - 8) < 0.05);
check('road query keeps named service roads (Gold Ck Rd is one)', roadQuery(box, [55, -118], [54.9, -118.5]).includes('way["highway"="service"]["name"]'));
check('4 Overpass mirrors', OVERPASS.length === 4 && new Set(OVERPASS).size === 4);

// ---- Google Maps legs
const many = cleanSite({ lat: 55, lon: -120, route: { steps: Array.from({ length: 20 }, (_, i) => ({ text: 's' + i, lat: 55 + i / 100, lon: -120 })) } });
const legs = routeLegs(many);
const wpsOf = (u) => decodeURIComponent(u.split('waypoints=')[1] || '').split('|').filter(Boolean);
check('20 pins -> 3 even legs, each within 9 stops', legs.length === 3 && legs.every((l) => wpsOf(l.url).length <= 9), JSON.stringify(legs.map((l) => [l.from, l.to, wpsOf(l.url).length])));
check('legs hand over on a pin, last leg ends at the site', legs[0].url.includes('destination=55.060000,-120.000000') && legs[1].from === 8
  && legs[2].url.includes('destination=55.000000,-120.000000') && wpsOf(legs[2].url).at(-1) === '55.190000,-120.000000');
check('short route stays one trip', routeLegs(cleanSite({ lat: 55, lon: -120, route: { steps: [{ text: 'a', lat: 55.1, lon: -120 }] } })).length === 1);

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
