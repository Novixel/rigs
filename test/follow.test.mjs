// Auto-pins: typed directions -> pins on real roads.
// Fixture: OpenStreetMap roads east of Dawson Creek (see the note inside the file), and a real
// set of crew directions to a lease at 16-18-077-10 W6M. The true turns were checked on
// satellite imagery: off Hwy 49 at 55.8360,-119.7431; right at 55.6933,-119.5268 (past a
// plant); right at 55.6809,-119.5265; left at 55.6808,-119.5304.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildGraph, followDirections, roadKey, haversine } from '../public/follow.js';
import { parseDirections, stepIntent, routeLegs, cleanSite } from '../public/sites.js';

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
