// Site check-ins (public/checkin.js, server/checkins.mjs) and finding a site from pasted directions.
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { siteStatus, restAt, stoppedFor, likelySite, cleanNote, rigReach, CONFIRM, STOP_MS } from '../public/checkin.js';
import { cleanCheckin, phoneHash } from '../server/checkins.mjs';
import { buildGraph, followDirections, findLandmark, haversine } from '../public/follow.js';
import { parseDirections, parseLandmark, readingsToKm, looksLikeDirections } from '../public/sites.js';
import { abToWays, mergeRoads } from '../public/abroads.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  ' + detail : ''}`); if (!ok) failed++; };
const gz = (n) => JSON.parse(gunzipSync(readFileSync(new URL(`fixtures/${n}.json.gz`, import.meta.url))));
const D = 864e5, now = Date.UTC(2026, 11, 22);
const rep = (status, phone, daysAgo) => ({ status, phone, at: now - daysAgo * D });

// ---------------------------------------------------------------- status rules
check('status: nothing reported → null', siteStatus([], now) === null);
let s = siteStatus([rep('drilling', 'a', 1)], now);
check('status: one phone → potential, 1 of 3', s.state === 'potential' && s.phones === 1 && s.status === 'drilling');
s = siteStatus([rep('drilling', 'a', 1), rep('drilling', 'a', 2), rep('drilling', 'b', 3)], now);
check('status: the same phone twice counts once', s.state === 'potential' && s.phones === 2);
s = siteStatus([rep('drilling', 'c', 0), rep('drilling', 'b', 3), rep('drilling', 'a', 5)], now);
check('status: 3 different phones → confirmed', s.state === 'confirmed' && s.phones === CONFIRM);
s = siteStatus([rep('drilling', 'a', 11)], now);
check('status: nobody confirmed in 10 days → unsure (greyed)', s.state === 'unsure');
s = siteStatus([rep('drilling', 'c', 0), rep('drilling', 'b', 12), rep('drilling', 'a', 13)], now);
check('status: reports more than 10 days apart don’t confirm each other', s.state === 'potential' && s.phones === 1);
s = siteStatus([rep('completion', 'd', 0), rep('drilling', 'c', 4), rep('drilling', 'b', 5), rep('drilling', 'a', 6)], now);
check('status: the newest report wins, the last confirmed status is kept', s.status === 'completion' && s.state === 'potential' && s.last?.status === 'drilling');
s = siteStatus([rep('drilling', 'c', 40), rep('drilling', 'b', 41), rep('drilling', 'a', 42)], now);
check('status: confirmed but over 30 days old → old (greyed)', s.state === 'old');

// ---------------------------------------------------------------- stopped, near a site
let rest = null;
const fix = (lat, lon, t, accuracy = 10) => ({ lat, lon, t, accuracy });
rest = restAt(rest, fix(55, -118, 0));
rest = restAt(rest, fix(55.0002, -118, 60e3));
check('stopped: small GPS wander still counts as stopped', stoppedFor(rest, STOP_MS + 1) > STOP_MS);
rest = restAt(rest, fix(55.01, -118, 90e3));
check('stopped: driving on starts over', stoppedFor(rest, STOP_MS + 1) < STOP_MS);
const c = likelySite({ lat: 55, lon: -118 }, [{ lat: 55.003, lon: -118, reach: 600, id: 'far' }, { lat: 55.0015, lon: -118, reach: 600, id: 'near' }, { lat: 55.1, lon: -118, reach: 2000, id: 'out' }]);
check('near: the nearest likely site within its reach', c?.id === 'near' && c.m > 150 && c.m < 180, JSON.stringify(c));
check('near: nothing in reach → null', likelySite({ lat: 56, lon: -118 }, [{ lat: 55, lon: -118, reach: 600 }]) === null);
check('near: a bottom-hole rig spot reaches further than a surface one', rigReach('bottomhole') > rigReach('surface'));

// ---------------------------------------------------------------- what the server takes
check('note: links, emails and phone numbers come out', cleanNote('Call 780-555-1234 or bob@x.ca, see https://x.co/a. North gate') === 'Call [number removed] or [email removed], see [link removed] North gate',
  cleanNote('Call 780-555-1234 or bob@x.ca, see https://x.co/a. North gate'));
check('note: gate km and radio channels stay', cleanNote('Soft spot at km 12, radio ch 4') === 'Soft spot at km 12, radio ch 4');
const good = { site: { lat: 55, lon: -118, rigId: 'ENS-123' }, me: { lat: 55.005, lon: -118 }, status: 'drilling', phone: 'abcdefghijklmnop1234' };
const ok = cleanCheckin(good);
check('checkin: a good one is taken, the phone id only as a hash', ok.x && ok.x.phone === phoneHash(good.phone) && ok.x.phone !== good.phone);
check('checkin: must be near the site', /at the site/.test(cleanCheckin({ ...good, me: { lat: 55.2, lon: -118 } }).error || ''));
check('checkin: only drilling, completion or unknown', !!cleanCheckin({ ...good, status: 'party' }).error);
check('checkin: outside Alberta and BC refused', !!cleanCheckin({ ...good, site: { lat: 45, lon: -75 } }).error);

// ---------------------------------------------------------------- directions in the search bar
const HWY = 'north on Hwy 88 to km 226, right onto the lease road, km 20, km 35 bridge, left at km 41 onto the B road, 6 km lease on right';
check('dirs: pasted directions are recognised', looksLikeDirections(HWY) && looksLikeDirections('From Dawson Creek go 5 km then right 60 km then left 7 km'));
check('dirs: rig searches and places are not', !looksLikeDirections('ensign 123') && !looksLikeDirections('15-31-42-6 W5') && !looksLikeDirections('Precision Drilling rig 534 near Grande Prairie'));
const st = readingsToKm(parseDirections(HWY));
check('dirs: lease-road km markers become distances (highway km posts don’t)', st.length === 3 && st[0].km == null && st[1].km === 41 && st[2].km === 6,
  JSON.stringify(st.map((x) => [x.text, x.km])));
{
  const SITE = [54.97596, -118.52492];
  const circle = findLandmark(gz('landmark-hwy40-roundabouts'), parseLandmark('hwy 40 traffic circle'), SITE);
  const EXCAL = parseDirections('From the highway 40 traffic circle travel 22.5km. Left onto Canfor for 11.6km. Left onto Gold rd for 19km. Continue straight on 11-15 access for 3km into');
  const merged = mergeRoads(gz('roads-gp-excalibur'), abToWays(gz('ab-roads-gp-excalibur').features));
  const known = followDirections(buildGraph(merged.osm), EXCAL, circle, SITE);
  const found = followDirections(buildGraph(merged.osm), EXCAL, circle, null);
  // (This map lacks the last lease road, so even knowing the site the reading stops 5 km short.)
  check('find: with no site given, it ends near where the known-site reading does', found.end && known.end && haversine(found.end, known.end) < 2.5,
    JSON.stringify({ end: found.end, knownEnd: known.end }));
  check('find: the same first pins as when the site is known', found.pins.slice(0, 2).every((p, i) => p && known.pins[i] && haversine([p.lat, p.lon], [known.pins[i].lat, known.pins[i].lon]) < 0.3));
}
{
  // A plain grid: north 2.5 km, then right 2 km. The site is where the km run out.
  const N = (km) => 55 + km / 111.2, E = (km) => -118 + km / (111.32 * Math.cos(55 * Math.PI / 180));
  const osm = { elements: [
    { type: 'way', tags: { highway: 'unclassified', name: 'Bear Ck Rd' }, geometry: [0, 1, 2, 2.5, 3, 4, 5].map((k) => ({ lat: N(k), lon: -118 })) },
    { type: 'way', tags: { highway: 'track' }, geometry: [0, 1, 2, 3].map((k) => ({ lat: N(2.5), lon: E(k) })) },
  ] };
  osm.elements[1].geometry[0] = { lat: N(2.5), lon: -118 };
  const r = followDirections(buildGraph(osm), parseDirections('north on Bear Ck Rd 2.5 km. right 2 km'), [N(0), -118], null);
  check('find: the site is where the last step’s km run out', r.ok && r.end && haversine(r.end, [N(2.5), E(2)]) < 0.1, JSON.stringify({ ok: r.ok, end: r.end, notes: r.notes }));
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
