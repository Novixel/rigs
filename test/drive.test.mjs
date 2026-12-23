// Lease road view: the drive recording kept with a site (public/drive.js, sites.js).
import {
  encodeLine, decodeLine, simplifyLine, lineKm, metres, newRecording, addFix, tripKm, makeTrack, trackLines, cleanTrack,
  saveRecording, loadRecording, clearRecording, nextStep, TRACK_MAX_CHARS, TRACK_MAX_POINTS, REC_KEY, saveOdometer, loadOdometer, ODO_KEY,
} from '../public/drive.js';
import { cleanSite, encodeShare, decodeShare, odometer, mergeSites } from '../public/sites.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  ' + detail : ''}`); if (!ok) failed++; };

// ------------------------------------------------------------------ encoded polyline
// Google's own documented example: (38.5, -120.2), (40.7, -120.95), (43.252, -126.453)
check('polyline: matches Google’s documented example', encodeLine([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]) === '_p~iF~ps|U_ulLnnqC_mqNvxq`@');
const round = [[55.17123, -118.79456], [55.17001, -118.80012], [-0.00001, 0.00001], [89.9, -179.9]];
check('polyline: round trip to 5 decimals', JSON.stringify(decodeLine(encodeLine(round))) === JSON.stringify(round));
check('polyline: junk and cut-off strings are refused', decodeLine('abc def') === null && decodeLine('_p~iF~ps|U_ulL') === null && decodeLine(42) === null && decodeLine('`') === null);

// ------------------------------------------------------------------ a fake drive: 6 km east, then 3 km north, a fix every 5 m
const drive = [];
for (let i = 0; i <= 1200; i++) drive.push([55.2, -118.9 + (i * 5) / 1000 / (111.32 * Math.cos(55.2 * Math.PI / 180))]);
for (let i = 1; i <= 600; i++) drive.push([55.2 + (i * 5) / 1000 / 111.2, drive[1200][1]]);
const km = lineKm(drive);
check('distance: 6 km + 3 km drive measures about 9 km', Math.abs(km - 9) < 0.05, km.toFixed(3));
const simple = simplifyLine(drive, 10);
check('simplify: two straight roads keep just their ends and the corner', simple.length === 3 && Math.abs(lineKm(simple) - km) < 0.01, String(simple.length));
const wiggly = drive.map(([la, lo], i) => [la + (i % 2 ? 0.00003 : 0), lo]);   // about 3 m of GPS wobble
check('simplify: GPS wobble under the tolerance goes', simplifyLine(wiggly, 10).length <= 5);

// ------------------------------------------------------------------ recording
const t0 = 1766246400000;
const rec = newRecording('site1', t0);
let t = t0, added = 0;
for (const [lat, lon] of drive) { t += 1000; if (addFix(rec, { lat, lon, accuracy: 8, t }) === 'added') added++; }
check('record: fixes 5 m apart are thinned to 10 m or more apart', added > 580 && added < 920, String(added));
check('record: its km matches the road', Math.abs(rec.km - km) < 0.05, rec.km.toFixed(3));
check('record: a rough fix (±80 m) is skipped', addFix(rec, { lat: 55.3, lon: -118.8, accuracy: 80, t: t + 1000 }) === 'skipped');
check('record: an impossible jump (5 km in 2 s) is skipped', addFix(rec, { lat: 55.25, lon: -118.81, accuracy: 5, t: t + 2000 }) === 'skipped' && rec.segs.length === 1);
const before = rec.km;
check('record: after a long silence, a far fix starts a new stretch', addFix(rec, { lat: 55.25, lon: -118.81, accuracy: 5, t: t + 600000 }) === 'added' && rec.segs.length === 2 && rec.km === before);
check('record: the trip odometer still counts the gap, straight line', tripKm(rec) - rec.km > 2.5, String(tripKm(rec) - rec.km));
const odo = newRecording('odo');
for (let i = 0; i < 50; i++) addFix(odo, { lat: drive[i * 10][0], lon: drive[i * 10][1], accuracy: 5, t: t0 + i * 5000 }, { keep: false });
check('odometer: counts km without keeping points', odo.n === 0 && odo.segs.length === 0 && Math.abs(odo.km - 49 * 0.05) < 0.01, `${odo.n} ${odo.km}`);

// ------------------------------------------------------------------ the track kept with the site
addFix(rec, { lat: 55.2505, lon: -118.81, accuracy: 5, t: t + 610000 });   // a second point on the new stretch
const track = makeTrack(rec.segs, t0 + 999);
check('track: small (two stretches, a few points), the right km and date', track && track.line.split(' ').length === 2 && trackLines(track).flat().length <= 6 && Math.abs(track.km - km - 0.056) < 0.05 && track.at === t0 + 999, JSON.stringify(track));
check('track: too short to keep → nothing', makeTrack([[[55, -118], [55.0001, -118]]]) === null && makeTrack([]) === null);
// A long wiggly 200 km drive has to fit the limits.
const long = [];
for (let i = 0; i < 20000; i++) long.push([55 + i * 0.00009, -118 + Math.sin(i / 7) * 0.002]);
const big = makeTrack([long]);
check('track: a long, winding drive is simplified until it fits', big && big.line.length <= TRACK_MAX_CHARS && trackLines(big)[0].length <= TRACK_MAX_POINTS && big.km > 200, big && `${big.line.length} chars`);
check('track: cleanTrack keeps a good one as is', JSON.stringify(cleanTrack(track)) === JSON.stringify(track));
check('track: cleanTrack refuses junk', cleanTrack({ line: 'abc' }) === null && cleanTrack({ line: '<script>' }) === null && cleanTrack({ line: 'x'.repeat(TRACK_MAX_CHARS + 1) }) === null
  && cleanTrack(null) === null && cleanTrack({ line: encodeLine([[55, -118]]) }) === null && cleanTrack({ line: encodeLine([[95, -118], [96, -118]]) }) === null);
check('track: a bad km or date is fixed, not trusted', (() => { const c = cleanTrack({ line: track.line, km: -4, at: 'soon' }); return c && Math.abs(c.km - track.km) < 0.1 && c.at === 0; })());

// ------------------------------------------------------------------ sites: stored, shared, merged
const site = cleanSite({ name: 'Pad 14-22', lat: 55.23, lon: -118.81, track });
check('site: keeps its recorded drive', site.track && site.track.line === track.line);
check('site: older saved sites have no track', cleanSite({ name: 'old', lat: 55, lon: -118 }).track === null);
check('site: a broken track is dropped, the site kept', (() => { const s = cleanSite({ name: 'x', lat: 55, lon: -118, track: { line: 'zz' } }); return s && s.track === null; })());
const shared = decodeShare(encodeShare(site));
check('share: the recorded drive goes along in the link', shared.track && shared.track.line === track.line && shared.track.km === track.km);
check('share: a site with no drive has no track in the link', !JSON.stringify(decodeShare(encodeShare(cleanSite({ name: 'x', lat: 55, lon: -118 })))).includes('"line"'));
const fat = cleanSite({ name: 'big', lat: 55, lon: -118, notes: 'é'.repeat(5000), route: { start: 'x', steps: Array.from({ length: 40 }, () => ({ text: 'ü'.repeat(300) })) }, track: big });
check('share: the biggest possible site still makes a link (no argument-count crash)', (() => { try { return decodeShare(encodeShare(fat)).track.line === big.line; } catch (e) { return false; } })());
check('backup/merge: the newer copy brings its drive', mergeSites([{ ...site, track: null, updated: 1 }], [{ ...site, updated: 2 }]).list[0].track?.line === track.line);

// ------------------------------------------------------------------ unfinished recording survives a reload
const mem = new Map(), storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
saveRecording(rec, storage);
const back = loadRecording(storage);
check('reload: an unfinished recording comes back whole', back && back.siteId === 'site1' && back.segs.length === 2 && back.n === rec.n && Math.abs(back.km - rec.km) < 1e-9 && back.gapKm === rec.gapKm && back.last.t === rec.last.t);
check('reload: it carries on recording', addFix(back, { lat: back.last.lat + 0.001, lon: back.last.lon, accuracy: 5, t: back.last.t + 5000 }) === 'added' && back.n === rec.n + 1);
clearRecording(storage);
check('reload: cleared after saving or discarding', loadRecording(storage) === null && !mem.has(REC_KEY));
mem.set(REC_KEY, '{"siteId":"x","segs":["not a line"]}');
check('reload: a damaged one is ignored', loadRecording(storage) === null);

const trip = newRecording('site1');
addFix(trip, { lat: 55, lon: -118, accuracy: 5, t: t0 }, { keep: false }); addFix(trip, { lat: 55.01, lon: -118, accuracy: 5, t: t0 + 60000 }, { keep: false });
saveOdometer(trip, storage);
const tripBack = loadOdometer(storage, t0 + 3600e3);
check('reload: the trip odometer keeps its km and site', tripBack.siteId === 'site1' && Math.abs(tripKm(tripBack) - tripKm(trip)) < 1e-9 && tripBack.last.t === t0 + 60000 && Math.abs(tripKm(trip) - 1.11) < 0.01, JSON.stringify(tripBack));
check('reload: an odometer from an earlier trip (12 h+) starts at 0', loadOdometer(storage, t0 + 13 * 3600e3).km === 0);
mem.set(ODO_KEY, '{"km":"lots","last":{}}');
check('reload: a damaged odometer starts at 0', loadOdometer(storage, t0).km === 0 && loadOdometer(storage, t0).last === null);

// ------------------------------------------------------------------ the typed route by odometer
const steps = [{ text: 'From hwy 43 go 5 km', km: 5 }, { text: 'Right on RR 64', km: 12.5 }, { text: 'Left into lease', km: null }, { text: 'Gate', km: 0.4 }];
const { starts } = odometer(steps);
check('next step: at km 0 the first turn is next', JSON.stringify(nextStep(starts, 0)) === JSON.stringify({ i: 0, inKm: starts[0] }), JSON.stringify(starts));
const n1 = nextStep(starts, starts[1] - 2);
check('next step: part way, the coming turn and the km to it', n1.i === 1 && Math.abs(n1.inKm - 2) < 1e-9);
check('next step: within 50 m past a turn it still counts as that turn', nextStep(starts, starts[1] + 0.03).i === 1);
check('next step: past every turn → none', nextStep(starts, starts.at(-1) + 1) === null && nextStep([], 3) === null);
check('metres: 1 degree of latitude is about 111 km', Math.abs(metres([55, -118], [56, -118]) - 111195) < 100);

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
