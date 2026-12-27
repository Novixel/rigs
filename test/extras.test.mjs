// Moved-rig alerts, offline route tiles, Alberta access roads, crew corrections.
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { rigMove, rigMoves, rigStamp, wellKey } from '../public/alerts.js';
import { routeTiles, saveRouteOffline, MAX_ROUTE_TILES } from '../public/offline.js';
import { abToWays, mergeRoads, abQueryUrl, inAlberta, betterResult, fetchAbRoads } from '../public/abroads.js';
import { buildGraph, followDirections, findLandmark, haversine } from '../public/follow.js';
import { parseDirections, parseLandmark, cleanSite } from '../public/sites.js';
import { cleanSuggestion } from '../server/suggest.mjs';
import { aliasFromSuggestion } from '../server/review.mjs';
import { compactPlaces, splitByCell, cellOf, cellInRange, refreshPlaces, bcRestRows } from '../server/places.mjs';
import {
  loadLayers, saveLayers, DEFAULT_LAYERS, wellQueries, parseWells, nearestPad, cellsFor, describePoi, AB_WELL_STYLE, BC_WELL_STYLE,
  lastMonths, addBcLife, facilityQueries, parseFacilities, nearestFacilities, isBrandFuel,
  AB_FAC_STYLE, BC_FAC_STYLE, BC_ROAD_STYLE, touchesAB, touchesBC,
} from '../public/layers.js';
import { inBC, bcQueryUrl, bcToWays } from '../public/bcroads.js';
import { abNewWellsUrl, bcNewWellsUrl, compactNewWells, refreshNewWells } from '../server/newwells.mjs';
import { ST37_NEW_KEY, drilledCasedPicker, excelDay } from '../server/energy.mjs';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  ' + detail : ''}`); if (!ok) failed++; };
const gz = (n) => JSON.parse(gunzipSync(readFileSync(new URL(`fixtures/${n}.json.gz`, import.meta.url))));

// ------------------------------------------------------------------ rig moved
const rig = { id: 'ENSIGN-879', name: 'Ensign 879', uwi: '100/07-22-068-06W6/00', date: '2026-12-01T08:00', lat: 54.83, lon: -118.9, loc: '7-22-68-6 W6' };
const site = cleanSite({ name: 'E879 lease', lat: 54.83, lon: -118.9, ...rigStamp(rig) });
check('alerts: saved site keeps which well the rig was on', site.rigWell === wellKey(rig) && site.rigDate === rig.date && site.rigId === rig.id);
check('alerts: same well = no alert', rigMove(site, rig) === null);
const moved = { ...rig, uwi: '100/10-03-069-06W6/00', date: '2026-12-15T10:00', lat: 54.88, lon: -118.85, loc: '10-3-69-6 W6' };
const m = rigMove(site, moved);
check('alerts: new well = alert with distance', m && m.newWell && m.km > 5 && m.km < 8, JSON.stringify(m && { km: m.km }));
check('alerts: "Got it" silences it', rigMove({ ...site, ...rigStamp(moved), movedSeen: moved.date }, moved) === null);
check('alerts: an older report never alerts', rigMove(site, { ...moved, date: '2026-11-20T00:00' }) === null);
const old = cleanSite({ name: 'old save', lat: 54.83, lon: -118.9, rigId: rig.id });
check('alerts: sites saved before (no well kept): alert only when 2+ km away', rigMove(old, rig) === null && !!rigMove(old, moved));
check('alerts: list over all sites', rigMoves([site, old, cleanSite({ name: 'x', lat: 55, lon: -118 })], new Map([[rig.id, moved]])).length === 2);

// ------------------------------------------------------------------ offline tiles
const line = [[55.0238, -118.7596], [54.8456, -118.6908], [54.8288, -118.5442], [54.976, -118.525]];
const tiles = routeTiles(line, { spots: line.slice(1) });
const keys = new Set(tiles.map((t) => `${t.z}/${t.x}/${t.y}`));
check('offline: a 56 km route is a few hundred tiles, under the cap', tiles.length > 150 && tiles.length < MAX_ROUTE_TILES, String(tiles.length));
check('offline: no duplicates', keys.size === tiles.length);
check('offline: street map only to zoom 16 (OSM tile policy)', tiles.every((t) => t.z >= 11 && t.z <= 16));
const z16 = (lat, lon) => `16/${Math.floor(((lon + 180) / 360) * 65536)}/${Math.floor(((1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2) * 65536)}`;
check('offline: the site itself at zoom 16', keys.has(z16(54.976, -118.525)));
{
  const store = new Map();
  const cacheStore = { open: async () => ({ match: async (u) => store.get(u), put: async (u, r) => store.set(u, r) }) };
  store.set('u1', 'old');
  let calls = 0;
  const fetchFn = async (u) => { calls++; return { ok: u !== 'u3' }; };
  const r = await saveRouteOffline(['u1', 'u2', 'u3', 'u4'], { cacheStore, fetchFn });
  check('offline: saves new tiles, skips saved ones, counts failures', r.saved === 2 && r.skipped === 1 && r.failed === 1 && calls === 3, JSON.stringify(r));
}

// ------------------------------------------------------------------ Alberta access roads
check('ab: query asks the province for roads in the box, as GeoJSON', /access_facility_roads\/MapServer\/0\/query/.test(abQueryUrl([54, -119, 55, -118]))
  && /geometry=-119\.00000%2C54\.00000%2C-118\.00000%2C55\.00000/.test(abQueryUrl([54, -119, 55, -118])) && /f=geojson/.test(abQueryUrl([54, -119, 55, -118])));
check('ab: Alberta vs BC', inAlberta(54.9, -118.5) && !inAlberta(56.2, -120.8));
const feats = [
  { properties: { NAME: 'Gold Ck Rd', FEATURE_TYPE: 5, HWY_NUMBER: ' ' }, geometry: { type: 'LineString', coordinates: [[-118, 55], [-118, 55.1]] } },
  { properties: { NAME: '', FEATURE_TYPE: 1 }, geometry: { type: 'LineString', coordinates: [[-118, 55], [-118.1, 55]] } },
  { properties: { NAME: '', FEATURE_TYPE: 10 }, geometry: { type: 'MultiLineString', coordinates: [[[-118, 55], [-118.01, 55]], [[-118, 55.1], [-118.01, 55.1]]] } },
];
const w = abToWays(feats);
check('ab: road types become OSM-like classes, ferries dropped, multi-lines split', w.length === 3 && w[0].tags.highway === 'unclassified'
  && w[0].tags.name === 'Gold Ck Rd' && !w[0].tags.ref && w[1].tags.highway === 'service' && w[0].geometry[1].lat === 55.1, JSON.stringify(w.map((x) => x.tags)));
{
  // OSM: one road north 0..5 km. Alberta: the same road (named), plus a lease road going east from its middle.
  const N = (km) => 55 + km / 111.2, E = (km) => -118 + km / (111.32 * Math.cos(55 * Math.PI / 180));
  const osm = { elements: [{ type: 'way', tags: { highway: 'unclassified' }, geometry: [0, 1, 2, 3, 4, 5].map((k) => ({ lat: N(k), lon: -118 })) }] };
  const ab = abToWays([
    { properties: { NAME: 'Bear Ck Rd', FEATURE_TYPE: 5 }, geometry: { type: 'LineString', coordinates: [0, 2.5, 5].map((k) => [-118.00005, N(k)]) } },
    { properties: { NAME: '', FEATURE_TYPE: 4 }, geometry: { type: 'LineString', coordinates: [[E(0.01), N(2.5)], [E(1), N(2.5)], [E(2), N(2.52)]] } },
  ]);
  const r = mergeRoads(osm, ab);
  check('ab merge: a road OSM has is not added twice, but its name is kept', r.named === 1 && r.osm.elements[0].tags.alt_name === 'Bear Ck Rd' && r.added === 1, JSON.stringify({ named: r.named, added: r.added }));
  check('ab merge: the input is not changed', !osm.elements[0].tags.alt_name && osm.elements[0].geometry.length === 6);
  const g = buildGraph(r.osm);
  const res = followDirections(g, parseDirections('north on Bear Ck Rd 2.5 km. right 2 km'), [N(0), -118], [N(2.52), E(2)]);
  check('ab merge: the new lease road joins the mapped road and can be followed', res.ok && res.endGap < 0.15 && res.pins[1] && Math.abs(res.pins[1].lat - N(2.5)) < 0.002, JSON.stringify({ ok: res.ok, gap: res.endGap, notes: res.notes }));
}
{
  const SITE = [54.97596, -118.52492];
  const circle = findLandmark(gz('landmark-hwy40-roundabouts'), parseLandmark('hwy 40 traffic circle'), SITE);
  const EXCAL = parseDirections('From the highway 40 traffic circle travel 22.5km. Left onto Canfor for 11.6km. Left onto Gold rd for 19km. Continue straight on 11-15 access for 3km into');
  const osm = gz('roads-gp-excalibur');
  const plain = followDirections(buildGraph(osm), EXCAL, circle, SITE);
  const merged = mergeRoads(osm, abToWays(gz('ab-roads-gp-excalibur').features));
  const withAb = followDirections(buildGraph(merged.osm), EXCAL, circle, SITE);
  check('ab: Excalibur, Alberta adds thousands of lease-road pieces', merged.added > 3000, String(merged.added));
  check('ab: Excalibur gets much closer with Alberta roads, same first 3 pins', withAb.endGap < plain.endGap / 2 && withAb.pins.slice(0, 3).every((p, i) => p && haversine([p.lat, p.lon], [plain.pins[i].lat, plain.pins[i].lon]) < 0.3),
    `${plain.endGap} -> ${withAb.endGap}`);
  check('ab: better of two results is kept', betterResult(plain, withAb) === withAb && betterResult({ ok: true, pins: [1] }, withAb).ok);
}
{
  let n = 0;
  const pages = await fetchAbRoads([54, -119, 55, -118], { fetchFn: async () => ({ ok: true, json: async () => ({ features: Array(n++ < 2 ? 2000 : 5).fill({}) }) }) });
  check('ab: pages through big areas', pages.length === 4005 && n === 3);
}

// ------------------------------------------------------------------ crew corrections
check('corrections: a rig spot needs the rig and a point in AB/BC', !!cleanSuggestion({ kind: 'rig-location', rigId: 'ENSIGN-879', lat: 54.9, lon: -118.9 }).x
  && !!cleanSuggestion({ kind: 'rig-location', rigId: 'X', lat: 40, lon: -118 }).error && !!cleanSuggestion({ kind: 'rig-location', lat: 54, lon: -118 }).error);
check('corrections: a nickname needs both names', !!cleanSuggestion({ kind: 'road-name', alias: 'the Pincher' }).error
  && cleanSuggestion({ kind: 'road-name', alias: ' the Pincher ', canonical: 'Penny Pincher\u0000Rd' }).x.canonical === 'Penny Pincher Rd');
check('corrections: unknown kinds and long text', !!cleanSuggestion({ kind: 'drop table' }).error && cleanSuggestion({ kind: 'road-name', alias: 'a'.repeat(500), canonical: 'b' }).x.alias.length === 60);
check('review: approved nicknames become aliases (crew, lower confidence)', (() => {
  const a = aliasFromSuggestion({ id: 7, kind: 'road-name', alias: 'the Pincher', canonical: 'Penny Pincher', region: 'Grande Prairie' });
  const b = aliasFromSuggestion({ id: 8, kind: 'rig-alias', alias: 'H', canonical: 'Horizon', region: null });
  return a.kind === 'road' && a.match === 'name' && a.confidence < 0.9 && a.source === 'crew #7' && b.match === 'letter-prefix' && b.region === ''
    && aliasFromSuggestion({ kind: 'rig-location' }) === null;
})());

// ------------------------------------------------------------------ the ad slot
{
  const { cleanAd, currentAd } = await import('../server/ads.mjs');
  check('ads: off unless ADS_ENABLED', currentAd({}) === null && currentAd({ ADS_ENABLED: '0', AD_JSON: '{"title":"x","link":"https://a.ca"}' }) === null);
  const house = currentAd({ ADS_ENABLED: '1' });
  check('ads: on with nothing sold = the house ad (our own image)', house && house.label === 'GoToRig' && house.image === 'ads/house.svg' && /^mailto:/.test(house.link), JSON.stringify(house));
  const sold = currentAd({ ADS_ENABLED: 'true', AD_JSON: JSON.stringify({ title: 'Winter FR coveralls 20% off', text: 'At the Grande Prairie store', link: 'https://example.ca/fr', image: 'ads/fr-gear.webp', sponsor: 'Example Workwear' }) });
  check('ads: a sold ad from AD_JSON, labelled "Ad"', sold && sold.label === 'Ad' && sold.sponsor === 'Example Workwear' && sold.image === 'ads/fr-gear.webp');
  check('ads: no outside images (they could track), no javascript: links, bad JSON falls back to the house ad',
    cleanAd({ title: 't', link: 'https://a.ca', image: 'https://tracker.example/pixel.gif' }).image === null
    && cleanAd({ title: 't', link: 'javascript:alert(1)' }) === null && cleanAd({ title: 't', link: 'http://plain.ca' }) === null
    && currentAd({ ADS_ENABLED: '1', AD_JSON: '{nope' })?.label === 'GoToRig');
}

// ------------------------------------------------------------------ ops job: review decisions, backups to the bucket
{
  const { signV4, putObject, bucketFromEnv } = await import('../server/s3.mjs');
  // AWS's worked example (S3 docs, "GET Object" with SigV4 header auth).
  const auth = signV4({ method: 'GET', path: '/test.txt', amzDate: '20130524T000000Z', region: 'us-east-1',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    headers: { host: 'examplebucket.s3.amazonaws.com', range: 'bytes=0-9', 'x-amz-content-sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'x-amz-date': '20130524T000000Z' } });
  check('s3: signature matches the AWS documentation example', auth.endsWith('Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41')
    && auth.includes('SignedHeaders=host;range;x-amz-content-sha256;x-amz-date'), auth);
  let sent;
  const b = bucketFromEnv({ S3_ENDPOINT: 'https://t3.storageapi.dev', S3_BUCKET: 'backups-x', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' });
  await putObject(b, 'backups/gotorig-2026-12-20.json', '{}', 'application/json', { fetchFn: async (u, o) => { sent = { u, o }; return { ok: true }; }, now: new Date('2026-12-20T18:00:00Z') });
  check('s3: PUT to the bucket host, signed for region auto', sent.u === 'https://backups-x.t3.storageapi.dev/backups/gotorig-2026-12-20.json'
    && sent.o.method === 'PUT' && /20261220\/auto\/s3\/aws4_request/.test(sent.o.headers.authorization) && sent.o.headers['x-amz-date'] === '20261220T180000Z');
  check('s3: no bucket variables = no bucket', bucketFromEnv({}) === null);

  const { parseActions, decide } = await import('../server/review.mjs');
  check('ops: review actions are read from one line', JSON.stringify(parseActions('reject 1, approve #5; Reject 7')) === JSON.stringify([{ action: 'reject', id: 1 }, { action: 'approve', id: 5 }, { action: 'reject', id: 7 }])
    && parseActions('').length === 0 && (() => { try { parseActions('delete 3'); return false; } catch { return true; } })());
  // a stand-in database
  const rows = { 1: { id: 1, kind: 'rig-location', rig_id: 'ENSIGN-879', lat: 54.8, lon: -118.9, status: 'pending', note: '', created_at: new Date() } };
  const log = [];
  const p = { query: async (sql, args = []) => {
    log.push(sql.trim().split(/\s+/)[0]);
    if (/^select \* from suggestions where id/.test(sql)) return { rows: rows[args[0]] ? [rows[args[0]]] : [] };
    if (/^update suggestions/.test(sql)) { if (rows[args[0]].status === 'pending') rows[args[0]].status = args[1]; return { rowCount: 1 }; }
    return { rows: [], rowCount: 1 };
  } };
  const r1 = await decide(p, 1, 'reject');
  const r2 = await decide(p, 1, 'approve');
  check('ops: reject marks it rejected and changes nothing else', r1.done && rows[1].status === 'rejected' && !log.includes('insert'));
  check('ops: a decided correction is left alone on a repeat run', !r2.done && /already rejected/.test(r2.message) && rows[1].status === 'rejected');
  check('ops: unknown id says so', /No correction #9/.test((await decide(p, 9, 'reject')).message));
}

// ------------------------------------------------------------------ launch supporter bar
{
  const { supporterConfig, cleanEmail, cleanDonateUrl, emailList } = await import('../server/supporter.mjs');
  check('supporter: on by default, off with SUPPORTER_BAR=off/0/false', supporterConfig({}).on && !supporterConfig({ SUPPORTER_BAR: 'off' }).on
    && !supporterConfig({ SUPPORTER_BAR: '0' }).on && !supporterConfig({ SUPPORTER_BAR: ' False ' }).on && supporterConfig({ SUPPORTER_BAR: 'on' }).on);
  check('supporter: Donate hidden until a link is set, https only', supporterConfig({}).donateUrl === null
    && supporterConfig({ DONATE_URL: 'https://ko-fi.com/gotorig' }).donateUrl === 'https://ko-fi.com/gotorig'
    && cleanDonateUrl('http://plain.example') === null && cleanDonateUrl('javascript:alert(1)') === null && cleanDonateUrl('https://a.ca/"x') === null);
  check('supporter: sign-up only when the database is up', supporterConfig({}, true).signup && !supporterConfig({}, false).signup);
  check('supporter: emails tidied, junk refused', cleanEmail(' Crew.Boss@Example.CA ') === 'crew.boss@example.ca' && cleanEmail('nope') === null
    && cleanEmail('a@b') === null && cleanEmail('<x>@y.ca') === null && cleanEmail('a b@c.ca') === null && cleanEmail('x'.repeat(250) + '@y.ca') === null);
  check('supporter: OPS_FORGET list', JSON.stringify(emailList('A@b.ca, junk; c@d.com a@b.ca')) === JSON.stringify(['a@b.ca', 'c@d.com']));
  const { signupsCsv } = await import('../server/ops.mjs');
  check('ops: sign-up list as CSV', signupsCsv([{ email: 'a@b.ca', created_at: new Date('2026-12-20T18:00:00Z') }]) === 'email,signed_up\na@b.ca,2026-12-20T18:00:00.000Z\n'
    && signupsCsv([]) === 'email,signed_up\n');
}

// ------------------------------------------------------------------ moving from novixel.ca
{
  const { encodeMove, decodeMove, mergeSites } = await import('../public/sites.js');
  const many = Array.from({ length: 300 }, (_, i) => cleanSite({ name: `Lease ${i} – é`, lat: 55 + i / 1000, lon: -118, notes: 'gate 1234\n'.repeat(40) }));
  const code = encodeMove(many);
  const back = decodeMove(code);
  check('move: 300 sites with notes survive the trip in the link (no stack overflow)', back?.length === 300 && back[299].name === 'Lease 299 – é' && /^[A-Za-z0-9_-]+$/.test(code));
  check('move: merged into what is already there, nothing lost', mergeSites([many[0]], back).list.length === 300);
  check('move: a damaged link imports nothing', decodeMove('not-base64!') === null && decodeMove(encodeMove({})) === null);
}

// ------------------------------------------------------------------ GoToRig Pro and local deal spots (off by default)
{
  const { proConfig, issueKey, checkKey, keyCount, cleanDeal, currentDeals, tipConfig, ideaRefOk, tipLink } = await import('../server/money.mjs');
  const { issueKeys, ideaLines } = await import('../server/ops.mjs');
  const { newIdeaRef } = await import('../public/tip.js');
  const { areaAt, pickDeal, DEAL_AREAS } = await import('../public/deals.js');
  check('pro: off unless PRO_ENABLED', proConfig({}) === null && proConfig({ PRO_ENABLED: 'off' }) === null && proConfig({ PRO_ENABLED: 'on' })?.on === true);
  const pc = proConfig({ PRO_ENABLED: '1' });
  check('pro: one price, paid once ($14.99 placeholder), nothing locked, no checkout, no keys', pc.price === '14.99' && !('month' in pc) && !('year' in pc) && pc.features.length === 0 && pc.checkout === null && pc.keys === false, JSON.stringify(pc));
  const pc2 = proConfig({ PRO_ENABLED: 'yes', PRO_FEATURES: 'offline, Alerts,bogus,alerts', PRO_CHECKOUT_URL: 'http://pay.example', PRO_PRICE: '20', PRO_SECRET: 'x'.repeat(16) });
  check('pro: only known extras lock, https-only checkout, price set', pc2.features.join() === 'offline,alerts' && pc2.checkout === null && pc2.price === '20' && pc2.keys, JSON.stringify(pc2));
  check('pro: a bad price falls back to the placeholder', proConfig({ PRO_ENABLED: 'on', PRO_PRICE: 'free!' }).price === '14.99');
  check('pro: checkout link kept when https', proConfig({ PRO_ENABLED: 'on', PRO_CHECKOUT_URL: 'https://buy.stripe.com/test_123' }).checkout === 'https://buy.stripe.com/test_123');

  const env = { PRO_SECRET: 'a-long-enough-secret' };
  const k = issueKey(env.PRO_SECRET);
  check('pro key: a fresh key works, and has no end date in it', checkKey(env, k.key).ok && /^GTR-[0-9A-F]{8}-[0-9A-F]{12}$/.test(k.key) && !('until' in checkKey(env, k.key)), k.key);
  check('pro key: still works years later (paid once)', checkKey(env, k.key, Date.parse('2040-01-01')).ok);
  check('pro key: case and spaces forgiven', checkKey(env, '  ' + k.key.toLowerCase() + ' ').ok);
  const other = issueKey(env.PRO_SECRET);
  check('pro key: two keys differ; a signature from another key fails', other.key !== k.key && !checkKey(env, `GTR-${k.id}-${other.key.slice(-12)}`).ok);
  check('pro key: another secret rejects it', !checkKey({ PRO_SECRET: 'some-other-secret!!' }, k.key).ok);
  check('pro key: revoked by id', /turned off/.test(checkKey({ ...env, PRO_REVOKED: `AAAAAAAA, ${k.id.toLowerCase()}` }, k.key).error || ''));
  check('pro key: no secret = not set up; junk or an old dated key = not a key', /set up/.test(checkKey({}, k.key).error) && /look like/.test(checkKey(env, 'hello').error)
    && /look like/.test(checkKey(env, 'GTR-0A1B2C3D-LZ8-0123456789AB').error));
  check('pro key: how many to make', keyCount('1') === 1 && keyCount(' 3 ') === 3 && keyCount('0') === null && keyCount('21') === null && keyCount('12 months') === null && keyCount('') === null);
  const lines = issueKeys({ OPS_PRO_ISSUE: '2', PRO_SECRET: env.PRO_SECRET });
  const made = lines.slice(0, 2).map((l) => /: (GTR-\S+)/.exec(l)?.[1]);
  check('ops: OPS_PRO_ISSUE=2 prints two working keys with their links', made.every((x) => x && checkKey(env, x).ok) && made[0] !== made[1] && lines[0].includes(`#pro=${made[0]}`) && /Clear OPS_PRO_ISSUE/.test(lines[2]), lines.join(' | '));
  check('ops: refuses a length, no PRO_SECRET = no keys, nothing asked = nothing printed', /NOT made for "1 year"/.test(issueKeys({ OPS_PRO_ISSUE: '1 year', PRO_SECRET: env.PRO_SECRET })[0])
    && /NOT made/.test(issueKeys({ OPS_PRO_ISSUE: '1' })[0]) && issueKeys({}).length === 0);

  check('tip: off without TIP_URL; https only', tipConfig({}) === null && tipConfig({ TIP_URL: 'http://x.ca' }) === null && tipConfig({ TIP_URL: 'https://buy.stripe.com/t' }, true).ideas === true
    && tipConfig({ TIP_URL: 'https://buy.stripe.com/t' }, false).ideas === false);
  const ref = newIdeaRef();
  check('tip: idea references', ideaRefOk(ref) && !ideaRefOk('idea-') && !ideaRefOk('idea-ABC123') && !ideaRefOk('x'.repeat(10)) && !ideaRefOk(5), ref);
  check('tip: the reference goes on a Stripe link only', tipLink('https://buy.stripe.com/abc', ref) === `https://buy.stripe.com/abc?client_reference_id=${ref}`
    && tipLink('https://ko-fi.com/x', ref) === 'https://ko-fi.com/x' && tipLink('https://buy.stripe.com/abc', 'bad ref') === 'https://buy.stripe.com/abc'
    && tipLink('https://evilstripe.com/a', ref) === 'https://evilstripe.com/a');
  check('ops: ideas listed with their reference', /idea-abc123.*show camps/.test(ideaLines([{ id: 4, ref: 'idea-abc123', idea: 'show camps', created_at: new Date() }])) && /none/.test(ideaLines([])));

  const now = Date.parse('2026-12-20T12:00:00Z');
  check('deals: off unless DEALS_ENABLED', currentDeals({}) === null && currentDeals({ DEALS_JSON: '[]' }) === null && Array.isArray(currentDeals({ DEALS_ENABLED: 'on' })));
  const D = (o) => ({ id: 'gp-boots', area: 'grande-prairie', category: 'boots', shop: 'Peace Country Boots', title: '20% off insulated boots', text: 'This week', link: 'https://example.ca/boots', ...o });
  check('deals: a good deal is kept', cleanDeal(D())?.shop === 'Peace Country Boots');
  check('deals: unknown area, category, link or missing shop are dropped', !cleanDeal(D({ area: 'mars' })) && !cleanDeal(D({ category: 'casino' })) && !cleanDeal(D({ link: 'http://x.ca' }))
    && !cleanDeal(D({ link: 'javascript:alert(1)' })) && !cleanDeal(D({ shop: '' })) && !!cleanDeal(D({ link: 'tel:+1 780 555 0100' })));
  check('deals: images only from our own deals/ folder', cleanDeal(D({ image: 'deals/boots.webp' })).image === 'deals/boots.webp' && cleanDeal(D({ image: 'https://tracker.example/p.gif' })).image === null);
  const list = currentDeals({ DEALS_ENABLED: '1', DEALS_JSON: JSON.stringify([D(), D(), D({ id: 'old', until: '2026-01-01' }), D({ id: 'gp-tires', category: 'tires', title: 'Winter tires' }), { junk: 1 }]) }, now);
  check('deals: duplicates, expired and junk dropped', list.map((d) => d.id).join() === 'gp-boots,gp-tires', JSON.stringify(list));
  check('deals: bad DEALS_JSON = no deals, not a crash', currentDeals({ DEALS_ENABLED: 'on', DEALS_JSON: '{oops' }).length === 0);

  check('deal areas: Grande Prairie rigs are in Grande Prairie; the middle of nowhere is in none', areaAt({ lat: 54.83, lon: -118.9 }) === 'grande-prairie' && areaAt({ lat: 59.9, lon: -112 }) === null && areaAt(null) === null);
  check('deal areas: Dawson Creek vs Fort St. John by nearest', areaAt({ lat: 55.8, lon: -120.3 }) === 'dawson-creek' && areaAt({ lat: 56.3, lon: -120.9 }) === 'fort-st-john');
  check('deal areas: every area has a name and position', Object.values(DEAL_AREAS).every((a) => a.name && Number.isFinite(a.lat) && Number.isFinite(a.lon)));
  const near = { lat: 55.2, lon: -118.7 };
  const day1 = pickDeal(list, near, Date.parse('2026-12-20T12:00Z')), day2 = pickDeal(list, near, Date.parse('2026-12-21T12:00Z'));
  check('deals: one deal at a time, shops take turns by day, named by area', day1 && day2 && day1.id !== day2.id && day1.areaName === 'Grande Prairie', JSON.stringify([day1?.id, day2?.id]));
  check('deals: none outside its area or before it starts', pickDeal(list, { lat: 51.05, lon: -114.07 }, now) === null
    && pickDeal([cleanDeal(D({ from: '2027-01-01' }))], near, now) === null && pickDeal(null, near) === null);
}

// ------------------------------------------------------------------ who is asking; rig pages for search
{
  const { isCloudflare, clientIp, rigSeo, seoHead, appPage, sitemapXml } = await import('../server/web.mjs');
  check('ip: Cloudflare addresses recognised, others not', isCloudflare('172.70.1.2') && isCloudflare('104.16.0.1') && isCloudflare('2606:4700:10::ac43:1')
    && isCloudflare('::ffff:162.158.3.4') && !isCloudflare('8.8.8.8') && !isCloudflare('2001:db8::1') && !isCloudflare('nonsense') && !isCloudflare(''));
  const req = (h, peer = '10.0.0.1') => ({ headers: h, socket: { remoteAddress: peer } });
  check('ip: through Cloudflare, the visitor is CF-Connecting-IP', clientIp(req({ 'x-real-ip': '172.70.1.2', 'cf-connecting-ip': '24.64.1.1' })) === '24.64.1.1');
  check('ip: straight to Railway, a made-up CF-Connecting-IP is ignored', clientIp(req({ 'x-real-ip': '203.0.113.9', 'cf-connecting-ip': '1.2.3.4' })) === '203.0.113.9');
  check('ip: no proxy headers = the connection itself', clientIp(req({}, '::ffff:127.0.0.1')) === '127.0.0.1');
  const evil = { id: 'X-1', name: 'Rig <script>alert(1)</script>', operator: 'Bad "Co" Ltd', loc: '1-2-3-4 W5', prov: 'AB', activity: 'Spud', date: '2026-12-01T08:00', well: '<b>W</b>', fresh: { ageDays: 19 } };
  const seo = rigSeo(evil), page = appPage('<head><!--seo-->old<!--/seo--><!--ld-->x<!--/ld--></head><div id="panel"><!--intro-->old<!--/intro--></div>',
    { head: seoHead({ title: seo.title, desc: seo.desc, url: 'https://gotorig.ca/r/X-1' }), intro: seo.intro });
  check('rig page: names are escaped in title, tags and text', !page.includes('<script>alert') && page.includes('Rig &lt;script&gt;') && !page.includes('<b>W</b>') && !page.includes('old') && !page.includes('<!--ld-->'), page.slice(0, 300));
  check('rig page: description says where, for whom and when', /^Where is Rig <script>alert\(1\)<\/script>\? At 1-2-3-4 W5 in Alberta for Bad "Co" \(Spud, reported Dec\.? 1, 2026, 19 d ago\)/.test(seo.desc), seo.desc);
  const sm = sitemapXml([{ id: 'A&B', date: '2026-12-01T08:00' }, { id: 'A&B' }, { id: '' }], '2026-12-20T01:00:00Z');
  check('sitemap: escaped, no duplicates, dates', sm.includes('<loc>https://gotorig.ca/r/A%26B</loc><lastmod>2026-12-01</lastmod>') && (sm.match(/<url>/g) || []).length === 2 && sm.includes('<lastmod>2026-12-20</lastmod>'));
}

// ------------------------------------------------------------------ map layers: fuel and places to stay
{
  const el = [
    { type: 'node', id: 1, lat: 55.17001, lon: -118.79501, tags: { amenity: 'fuel', name: 'Petro-Canada', 'fuel:diesel': 'yes', hgv: 'yes', opening_hours: '24/7', phone: '+1 780-555-0101;+1 780-555-0102' } },
    { type: 'way', id: 2, center: { lat: 55.17002, lon: -118.79502 }, tags: { amenity: 'fuel', name: 'Petro-Canada' } },   // same station, as a building
    { type: 'node', id: 3, lat: 55.2, lon: -118.8, tags: { amenity: 'fuel', brand: 'Shell' } },
    { type: 'node', id: 4, lat: 55.18, lon: -118.81, tags: { tourism: 'motel', name: 'Grande Motel' } },
    { type: 'node', id: 5, lat: 55.19, lon: -118.82, tags: { tourism: 'camp_site', name: 'Backcountry 4', backcountry: 'yes' } },
    { type: 'node', id: 6, lat: 55.19, lon: -118.83, tags: { tourism: 'camp_site' } },   // no name: a backcountry pad
    { type: 'node', id: 7, lat: 55.21, lon: -118.84, tags: { tourism: 'caravan_site', name: 'Evergreen RV Park' } },
    { type: 'node', id: 8, lat: 55.22, lon: -118.85, tags: { amenity: 'fuel', name: 'Old Esso', disused: 'yes' } },
    { type: 'relation', id: 9, center: { lat: 55.23, lon: -118.86 }, tags: { tourism: 'hotel', name: 'Pomeroy Hotel' } },
    { type: 'node', id: 10, lat: 55.24, lon: -118.87, tags: { amenity: 'school', name: 'Not a place to stay' } },
  ];
  const p = compactPlaces(el, '2026-12-20T00:00:00Z');
  check('places: fuel deduped, flags d/t/n, first phone only, OSM id kept', p.fuel.items.length === 2
    && JSON.stringify(p.fuel.items[0]) === JSON.stringify([55.17, -118.795, 'fuel', 'Petro-Canada', 'dtn', '+1 780-555-0101', 'n1'])
    && p.fuel.items[1][3] === 'Shell', JSON.stringify(p.fuel.items));
  check('places: closed stations, backcountry and unnamed campsites, schools left out', p.stay.items.map((r) => r[2] + ':' + r[3]).join() === 'motel:Grande Motel,rv:Evergreen RV Park,hotel:Pomeroy Hotel', JSON.stringify(p.stay.items));
  check('places: attribution and date on the list', p.fuel.source.includes('OpenStreetMap') && p.fuel.generated === '2026-12-20T00:00:00Z');
  const cells = splitByCell(p.fuel);
  check('places: split into 1°×2° squares', cellOf(55.17, -118.795).join('/') === '55/-120' && JSON.parse(cells.get('55/-120')).items.length === 2 && JSON.parse(cells.empty).items.length === 0);
  check('places: only Alberta / BC squares answered', cellInRange(55, -120) && !cellInRange(55, -119) && !cellInRange(40, -120) && !cellInRange(55, -100));
  // weekly refresh: skipped when fresh, refused when the new list is much smaller
  const mem = new Map(), store = { get: async (k) => mem.get(k) ?? null, set: async (k, v) => { mem.set(k, v); } };
  const many = Array.from({ length: 1200 }, (_, i) => ({ type: 'node', id: 100 + i, lat: 50 + i / 1000, lon: -115 - i / 1000, tags: { amenity: 'fuel', name: 'S' + i } }));
  const fakeFetch = (els) => async () => ({ ok: true, json: async () => ({ elements: els }) });
  const r1 = await refreshPlaces(store, { fetchImpl: fakeFetch(many), now: Date.parse('2026-12-20') });
  const r2 = await refreshPlaces(store, { fetchImpl: fakeFetch(many), now: Date.now() });
  let refused = false;
  try { await refreshPlaces(store, { fetchImpl: fakeFetch([...many.slice(0, 500), ...Array.from({ length: 600 }, (_, i) => ({ type: 'node', id: 9000 + i, lat: 51, lon: -114, tags: { amenity: 'school' } }))]), force: true }); } catch { refused = true; }
  check('places: weekly refresh stores all three lists, skips when fresh, keeps a good list over a thin one', r1.fuel === 1200 && r2.skipped && refused && mem.get('places:fuel').items.length === 1200 && Array.isArray(mem.get('places:stay').items) && Array.isArray(mem.get('places:stop').items));
  mem.delete('places:stop');
  const r3 = await refreshPlaces(store, { fetchImpl: fakeFetch(many), now: Date.now() });
  check('places: a fresh list without pullouts yet is refreshed (first run after this update)', !r3.skipped && Array.isArray(mem.get('places:stop').items), JSON.stringify(r3));
}

// ------------------------------------------------------------------ map layers: UFA / Co-op / cardlocks, pullouts, BC rest areas
{
  const el = [
    { type: 'node', id: 1, lat: 55.1, lon: -118.7, tags: { amenity: 'fuel', brand: 'UFA', name: 'UFA Cardlock', 'fuel:diesel': 'yes', 'fuel:DEF': 'yes' } },
    { type: 'node', id: 2, lat: 55.2, lon: -118.7, tags: { amenity: 'fuel', brand: 'Federated Co-operatives', name: 'Co-op Gas Bar' } },
    { type: 'node', id: 3, lat: 55.3, lon: -118.7, tags: { amenity: 'fuel', brand: 'Petro-Canada', name: 'Petro-Pass Cardlock' } },
    { type: 'node', id: 4, lat: 55.4, lon: -118.7, tags: { amenity: 'fuel', name: 'Cooper’s Gas' } },   // not a co-op
    { type: 'way', id: 10, center: { lat: 56.0, lon: -121.0 }, tags: { highway: 'rest_area', name: 'Pine Pass Summit' } },
    { type: 'node', id: 11, lat: 49.5, lon: -117.0, tags: { amenity: 'parking', parking: 'layby', hgv: 'yes' } },
    { type: 'node', id: 12, lat: 49.6, lon: -117.1, tags: { name: 'Brake Check', amenity: 'parking' } },
    { type: 'node', id: 13, lat: 49.7, lon: -117.2, tags: { amenity: 'waste_basket', name: 'Roadside Turnout' } },
    { type: 'way', id: 14, center: { lat: 49.8, lon: -117.3 }, tags: { highway: 'unclassified', name: 'Turnout Road' } },   // a road, not a stop
    { type: 'node', id: 15, lat: 49.9, lon: -117.4, tags: { amenity: 'parking', parking: 'layby', access: 'private' } },
  ];
  const bcRest = bcRestRows({ features: [
    { properties: { REST_AREA_ID: 1, REST_AREA_NAME: 'PINE PASS', HIGHWAY_NUMBER: '97', NUMBER_OF_TOILETS: 2, ACCOM_COMMERCIAL_TRUCKS_IND: 'Yes', OPEN_YEAR_ROUND_IND: 'Yes' }, geometry: { type: 'Point', coordinates: [-121.002, 56.001] } },
    { properties: { REST_AREA_ID: 2, REST_AREA_NAME: 'MOBERLY LAKE', HIGHWAY_NUMBER: '29', NUMBER_OF_TOILETS: 0, ACCOM_COMMERCIAL_TRUCKS_IND: 'No', OPEN_YEAR_ROUND_IND: 'No' }, geometry: { type: 'Point', coordinates: [-121.7, 55.8] } },
  ] });
  check('bc rest areas: name in words with the highway, toilets / trucks / season flags', JSON.stringify(bcRest[0]) === JSON.stringify([56.001, -121.002, 'rest', 'Pine Pass (Hwy 97)', 'twy', '', 'bc1']) && bcRest[1][4] === 's', JSON.stringify(bcRest));
  const p = compactPlaces(el, '2026-12-20T00:00:00Z', bcRest);
  const f = Object.fromEntries(p.fuel.items.map((r) => [r[6], r]));
  check('fuel: UFA, Co-op, cardlock and DEF marked; a name like "Cooper’s" is not a co-op', f.n1[2] === 'ufa' && f.n1[4] === 'dcx' && f.n2[2] === 'coop' && f.n3[2] === 'fuel' && f.n3[4] === 'c' && f.n4[2] === 'fuel', JSON.stringify(p.fuel.items));
  check('fuel: UFA / Co-op / cardlocks get the brand dot', isBrandFuel(f.n1) && isBrandFuel(f.n2) && isBrandFuel(f.n3) && !isBrandFuel(f.n4));
  const s = p.stop.items.map((r) => `${r[2]}:${r[3]}:${r[4]}:${r[6]}`);
  check('stops: rest area merged with BC’s (BC flags, OSM name), pullout, brake check, turnout bin; roads and private lay-bys left out',
    JSON.stringify(s) === JSON.stringify(['layby::t:n11', 'brake:Brake Check::n12', 'layby:Roadside Turnout::n13', 'rest:Moberly Lake (Hwy 29):s:bc2', 'rest:Pine Pass Summit:twy:bc1']), JSON.stringify(s));
  check('stops: attribution names OSM and BC’s ministry', /OpenStreetMap/.test(p.stop.source) && /Ministry of Transportation/.test(p.stop.source));
  const d = describePoi('stop', [56, -121, 'rest', 'Pine Pass Summit', 'twy', '', 'bc1']);
  check('poi: a BC rest area in words, no OSM link', d.type === 'Rest area' && d.bits.join() === 'Fits big trucks,Toilets,Open all year' && d.bcRest && !d.osmUrl, JSON.stringify(d));
  const u = describePoi('fuel', f.n1);
  check('poi: UFA cardlock in words', u.type === 'Fuel · UFA' && u.bits.join() === 'Cardlock,Diesel,DEF', JSON.stringify(u));
  check('poi: a nameless pullout is called a pullout', describePoi('stop', [49.5, -117, 'layby', '', 't', '', 'n11']).name === 'Pullout');
}

// ------------------------------------------------------------------ map layers: drilled, not completed; facilities; BC lease roads
{
  const now = new Date('2026-12-20T12:00:00Z');
  check('months: the last 12, newest first', lastMonths(now).join() === '2026-12,2026-11,2026-10,2026-09,2026-08,2026-07,2026-06,2026-05,2026-04,2026-03,2026-02,2026-01');
  const abWhere = new URL(abNewWellsUrl(now)).searchParams.get('where');
  check('new wells: Alberta = drilled and cased in the last 12 months, LIKE only, no domestic water wells', /WELLTYPE LIKE 'Drilled and Cased%'/.test(abWhere) && /LIKE '2026-01%'/.test(abWhere) && !/2025-12/.test(abWhere)
    && /NOT LIKE 'Domestic%'/.test(abWhere) && !/ IN \(|<>|>|</.test(abWhere), abWhere.slice(0, 120));
  check('new wells: BC = rig released since the 1st, 11 months back, no completion', new URL(bcNewWellsUrl(now)).searchParams.get('where') === "LAST_RIG_RELS_DATE >= DATE '2026-01-01' AND LAST_COMPLTN_DATE IS NULL");
  const nw = compactNewWells([
    { attributes: { FMT_UWI: 'a', FINAL_DRILL_DATE: '2026-03-01', SURFACE_LATITUDE: 54.610655, SURFACE_LONGITUDE: 110.487904 } },
    { attributes: { FMT_UWI: 'b', FINAL_DRILL_DATE: '2026-04-11', SURFACE_LATITUDE: 54.61066, SURFACE_LONGITUDE: 110.48791 } },   // same pad
    { attributes: { FMT_UWI: 'c', FINAL_DRILL_DATE: '2026-05-01', SURFACE_LATITUDE: null, SURFACE_LONGITUDE: null } },
  ], [{ attributes: { WELL_AUTHORIZATION: '28557', LAST_RIG_RELS_DATE: Date.parse('2026-02-01') }, geometry: { x: -121.1909, y: 55.9273 } }], '2026-12-20T00:00:00Z');
  check('new wells: one dot per pad (count, latest date), Alberta longitudes turned west, blanks dropped', JSON.stringify(nw.items) === JSON.stringify([[54.6107, -110.4879, 'ab', 2, '2026-04-11'], [55.9273, -121.1909, 'bc', 1, '2026-02-01']]) && /BC Energy Regulator/.test(nw.source), JSON.stringify(nw.items));
  const kv = new Map(), kvs = { get: async (k) => kv.get(k) ?? null, set: async (k, v) => { kv.set(k, v); } };
  const answer = (ab, bc) => async (url) => ({ ok: true, json: async () => ({ features: /COMP_PT/.test(url) ? bc : ab }) });
  const abF = Array.from({ length: 40 }, (_, i) => ({ attributes: { FINAL_DRILL_DATE: '2026-05-01', SURFACE_LATITUDE: 54 + i / 100, SURFACE_LONGITUDE: 115 } }));
  const bcF = Array.from({ length: 30 }, (_, i) => ({ attributes: { LAST_RIG_RELS_DATE: Date.parse('2026-05-01') }, geometry: { x: -121, y: 56 + i / 100 } }));
  const n1 = await refreshNewWells(kvs, { fetchImpl: answer(abF, bcF), now: Date.parse('2026-12-20') });
  const n2 = await refreshNewWells(kvs, { fetchImpl: answer(abF, bcF), now: Date.parse('2026-12-20T10:00:00Z') });
  const n3 = await refreshNewWells(kvs, { fetchImpl: answer(abF.slice(0, 39), bcF.slice(0, 5)), force: true });
  check('new wells: daily refresh, skipped when fresh; a thin answer from one province keeps its old dots, the other still updates',
    n1.ab === 40 && n1.bc === 30 && n2.skipped && n3.ab === 39 && n3.bc === 30 && kv.get('places:new').items.length === 69, JSON.stringify(n3));
  // GeoView gone (Dec 2026, whole server 404): Alberta from the AER's ST37 list; BC on its own.
  const gone = (bc) => async (url) => (/COMP_PT/.test(url) ? { ok: true, json: async () => ({ features: bc }) } : { ok: false, status: 404 });
  kv.set(ST37_NEW_KEY, { version: 'v1', since: '2026-01-01', items: [...Array.from({ length: 38 }, (_, i) => [55 + i / 100, -118.5, '2026-06-01']), [55.9, -118.5, '2025-11-30']] });
  const n4 = await refreshNewWells(kvs, { fetchImpl: gone(bcF), force: true, now: Date.parse('2026-12-27') });
  const l4 = kv.get('places:new');
  check('new wells: GeoView 404 → Alberta from ST37 (older than 12 months left out), AER named, BC still fresh',
    n4.abFrom === 'st37' && n4.ab === 38 && n4.bc === 30 && /Alberta Energy Regulator \(ST37/.test(l4.source) && /BCER/.test(l4.source) && l4.items.every((r) => r[1] < 0), JSON.stringify([n4, l4.source]));
  kv.delete(ST37_NEW_KEY);
  const n5 = await refreshNewWells(kvs, { fetchImpl: gone(bcF.slice(0, 29)), force: true, now: Date.parse('2026-12-28') });
  const l5 = kv.get('places:new');
  check('new wells: GeoView gone and no ST37 list → Alberta keeps its old dots (pads and dates as they were), BC updates',
    n5.ab === 38 && n5.bc === 29 && l5.abFrom === 'st37' && JSON.stringify(l5.items.filter((r) => r[2] === 'ab')) === JSON.stringify(l4.items.filter((r) => r[2] === 'ab')), JSON.stringify(n5));
  let both = '';
  try { await refreshNewWells(kvs, { fetchImpl: async () => ({ ok: false, status: 503 }), force: true }); } catch (e) { both = e.message; }
  check('new wells: both provinces down → nothing saved, says why', /Alberta kept its old dots \(said 404|said 503/.test(both) && /BC kept its old dots/.test(both) && kv.get('places:new').items.length === l5.items.length, both);
  // ST37's production strings: which wells are drilled and cased, not completed (dates are Excel day numbers).
  check('st37: Excel day numbers to dates', excelDay(28357) === '1977-08-20' && excelDay(46000) === '2025-12-09' && excelDay('') === '');
  const pk = drilledCasedPicker('2026-01-01'), day = (iso) => String((Date.parse(iso) - Date.UTC(1899, 11, 30)) / 864e5);
  const row = (lic, mode, date, licensee = 'Some Energy Ltd.') => ({ Well_Licence_Number: ' ' + lic, Status_Mode: mode + '   ', Final_Drill_Date: day(date), Licensee: licensee });
  [row('0500001', 'DRILLED AND CASED', '2026-04-11'), row('0500001', 'Not Applicable', '2026-04-11'),   // waiting: in
    row('0500002', 'DRILLED AND CASED', '2026-05-01'), row('0500002', 'FLOWING', '2026-05-01'),        // one string producing: out
    row('0500003', 'DRILLED AND CASED', '2025-10-01'),                                                  // drilled too long ago: out
    row('0500004', 'DRILLED AND CASED', '2026-06-01', 'Domestic Water Well'),                           // domestic: out
    row('0500005', 'PUMPING', '2026-07-01')].forEach((o) => pk.add(o));                                 // completed: out
  check('st37: drilled and cased this year, every string waiting, not domestic', JSON.stringify([...pk.wells()]) === JSON.stringify([['0500001', '2026-04-11']]), JSON.stringify([...pk.wells()]));
  const ab = parseWells('ab', { features: [
    { attributes: { FMT_UWI: 'A', WELLTYPE: 'Drilled and Cased', WELL_STATUS: 'Drilled and Cased', FINAL_DRILL_DATE: '2026-04-11' }, geometry: { x: -110.48, y: 54.61 } },
    { attributes: { FMT_UWI: 'B', WELLTYPE: 'Drilled and Cased', FINAL_DRILL_DATE: '2019-04-11' }, geometry: { x: -110.48, y: 54.61 } },
  ] }, now);
  check('wells: Alberta drilled-and-cased this year = waiting on completion; an old one isn’t', ab[0].waiting && !ab[1].waiting);
  const bc = addBcLife(parseWells('bc', { features: [
    { attributes: { WELL_AUTHORITY_NUMBER: '28557', WELL_NAME: 'SHELL HZ GROUNDBIRCH 02-15-080-21', OPERATOR_ABBREVIATION: 'SHELL', WELL_ACTIVITY: 'DRIL' }, geometry: { x: -121.19, y: 55.927 } },
    { attributes: { WELL_AUTHORITY_NUMBER: '22870', WELL_NAME: 'KXL EAGLE', OPERATOR_ABBREVIATION: 'KXL', WELL_ACTIVITY: 'ACT' }, geometry: { x: -121.19, y: 55.927 } },
  ] }), { features: [
    { attributes: { WELL_AUTHORIZATION: '28557', LAST_SPUD_DATE: Date.parse('2025-11-20'), LAST_RIG_RELS_DATE: Date.parse('2026-02-01'), LAST_COMPLTN_DATE: null, PROPONENT: 'Shell Canada Limited' } },
    { attributes: { WELL_AUTHORIZATION: '22870', LAST_SPUD_DATE: Date.parse('2007-09-02'), LAST_RIG_RELS_DATE: Date.parse('2007-09-17'), LAST_COMPLTN_DATE: Date.parse('2007-11-26'), PROPONENT: 'KXL Resources' } },
  ] }, now);
  check('wells: BC spud / rig release / completion dates and full operator name added; waiting only without a completion',
    bc[0].spud === '2025-11-20' && bc[0].released === '2026-02-01' && !bc[0].completed && bc[0].waiting && bc[0].operator === 'Shell Canada Limited'
    && bc[1].completed === '2007-11-26' && !bc[1].waiting, JSON.stringify(bc));
  check('wells: tapping a BC well also asks the life-cycle service', /PASR_WELL_SURFACE_STATE_COMP_PT.*returnGeometry=false.*LAST_COMPLTN_DATE/.test(wellQueries(56, -121, 40).bcLife));

  const fq = facilityQueries(53, -115, 40);
  check('facilities: tap queries (Alberta layer 11; BC without removed / restored)', /ERCB_Ext_PROD\/MapServer\/11\/query/.test(fq.ab) && /PASR_FACILITY_PT/.test(fq.bc) && /NOT LIKE 'Removed'/.test(decodeURIComponent(fq.bc)));
  check('facilities: Alberta drawing filters LIKE only; sour on top', !/ IN \(|<>|>|</.test(AB_FAC_STYLE) && JSON.parse(AB_FAC_STYLE)[0].definitionExpression === "SWT_SR_CD LIKE 'Y'" && /MAXIMUM_H2S_PERCENT > 0/.test(BC_FAC_STYLE));
  const fa = parseFacilities('ab', { features: [{ attributes: { FAC_CODE: 'ABBT0040038', FAC_NAME: 'AMOCO PEMBINA 16-11', FAC_TYPE_CODE: '04', FAC_TYDESC: 'CR OIL - PERMANENT SINGLE', OPER_NAME: 'BP Canada Energy Group ULC', CD_ISU_DT: '2002-10-01', SWT_SR_CD: ' ' }, geometry: { points: [[-115.0, 53.0]] } },
    { attributes: { FAC_CODE: 'ABGP0001', FAC_NAME: 'X PLANT', FAC_TYPE_CODE: 'ZZ', FAC_TYDESC: 'SOME NEW TYPE', SWT_SR_CD: 'Y' }, geometry: { points: [[-115.0001, 53.0001]] } }] });
  const fb = parseFacilities('bc', { features: [{ attributes: { FACILITY_ID: '00000255', FACILITY_NAME: 'PC  FORTSTJOHNSE  02-06', FACILITY_TYPE_DESC: 'Compressor Dehydrator', STATUS: 'Active', MAXIMUM_H2S_PERCENT: 0.5, PROPONENT: 'Petro-Canada', ACTIVITY_APPROVAL_DATE: Date.parse('1980-01-23') }, geometry: { x: -120.8, y: 56.2 } }] });
  check('facilities: Alberta type codes in words, sour flag; unknown types tidied', fa[0].type === 'Oil battery (single well)' && !fa[0].sour && fa[0].since === '2002-10-01' && fa[1].type === 'Some New Type' && fa[1].sour, JSON.stringify(fa));
  check('facilities: BC H2S % kept, dates, names tidied', fb[0].h2s === 0.5 && fb[0].sour && fb[0].since === '1980-01-23' && fb[0].name === 'PC FORTSTJOHNSE 02-06' && fb[0].status === 'Active', JSON.stringify(fb[0]));
  const odd = parseFacilities('bc', { features: [{ attributes: { FACILITY_ID: '1', MAXIMUM_H2S_PERCENT: 7500 }, geometry: { x: -121.1, y: 55.93 } }] })[0];
  check('facilities: an H2S figure over 100 % is shown as "on record", not as a percentage', odd.sour && odd.h2s === null);
  const near = nearestFacilities([...fa, ...fb], 53.00005, -115.00005);
  check('facilities: the nearest site, all its facilities, sour ones first', near.length === 2 && near[0].sour && near[0].id === 'ABGP0001');

  check('bc roads: drawn in Alberta’s colours by road type (winter dashed blue)', /"field1":"ROAD_TYPE"/.test(BC_ROAD_STYLE) && /"value":"ETWA".*esriSLSDash/.test(BC_ROAD_STYLE));
  check('bc roads: in BC = Fort St. John, Fort Nelson, Prince George, Vancouver; not Grande Prairie, Edmonton, Calgary',
    inBC(56.25, -120.85) && inBC(58.8, -122.7) && inBC(53.9, -122.75) && inBC(49.28, -123.1) && !inBC(55.17, -118.8) && !inBC(53.55, -113.5) && !inBC(51.05, -114.07));
  check('border: map squares asked of each province only on its side (Pembina: Alberta only; Groundbirch: BC only; Dawson Creek, on the line: both)',
    touchesAB(52.9, -115.1, 53.1, -114.9) && !touchesBC(52.9, -115.1, 53.1, -114.9) && touchesBC(55.9, -121.3, 56, -121.1) && !touchesAB(55.9, -121.3, 56, -121.1)
    && touchesAB(55.7, -120.3, 55.8, -120.1) && touchesBC(55.7, -120.3, 55.8, -120.1) && touchesBC(49.0, -114.4, 49.2, -114.2));
  check('bc roads: route queries leave winter roads out', /ROAD_TYPE IS NULL OR ROAD_TYPE IN \('LTAW','STLG'\)/.test(decodeURIComponent(bcQueryUrl([56, -121.4, 56.2, -121]).replace(/\+/g, ' '))));
  const ways = bcToWays([
    { properties: { ROAD_TYPE: 'LTAW' }, geometry: { type: 'LineString', coordinates: [[-121, 56], [-121.01, 56.01]] } },
    { properties: { ROAD_TYPE: 'STLG' }, geometry: { type: 'MultiLineString', coordinates: [[[-121, 56], [-121.02, 56]], [[-121.1, 56], [-121.2, 56]]] } },
    { properties: { ROAD_TYPE: 'ETWA' }, geometry: { type: 'LineString', coordinates: [[-121, 56], [-121.3, 56]] } },
  ]);
  check('bc roads: all-weather = unclassified, low-grade = track, winter skipped', ways.length === 3 && ways[0].tags.highway === 'unclassified' && ways[1].tags.highway === 'track' && ways[0].geometry[1].lat === 56.01);
  const merged = mergeRoads({ elements: [] }, ways, { prefix: 'bc' });
  check('bc roads: merged pieces get their own ids (no clash with Alberta’s)', merged.added === 3 && merged.osm.elements.every((w) => /^bc\d+$/.test(w.id)));
}

// ------------------------------------------------------------------ map layers: wells and settings
{
  const st = new Map(), storage = { getItem: (k) => st.get(k) ?? null, setItem: (k, v) => st.set(k, String(v)) };
  check('layers: grid on, the rest off, by default', JSON.stringify(loadLayers(storage)) === JSON.stringify(DEFAULT_LAYERS));
  st.set('rigs-roads', '1');
  check('layers: the old Lease rds setting carries over', loadLayers(storage).roads === true);
  saveLayers(storage, { ...DEFAULT_LAYERS, wells: true, roads: false });
  check('layers: choices remembered', loadLayers(storage).wells === true && loadLayers(storage).roads === false);
  st.set('gotorig-layers', '{broken');
  check('layers: damaged setting = defaults (with the old roads setting)', loadLayers(storage).grid === true && loadLayers(storage).wells === false);
  const q = wellQueries(55.15, -118.98, 50);
  check('wells: tap queries ask both provinces near the point, AB without domestic water wells', /gis\.energy\.gov\.ab\.ca.*\/3\/query\?geometry=-118\.98\d+,55\.149\d+,-118\.979\d+,55\.150\d+/.test(q.ab)
    && /Domestic/.test(decodeURIComponent(q.ab)) && /geoweb-ags\.bc-er\.ca.*\/0\/query/.test(q.bc), q.ab.slice(0, 160));
  check('wells: drawing filters use LIKE only (Alberta draws nothing with IN or <>)', !/ IN \(|<>/.test(AB_WELL_STYLE + BC_WELL_STYLE) && JSON.parse(AB_WELL_STYLE).length === 2);
  const ab = parseWells('ab', { features: [
    { attributes: { FMT_UWI: '00/08-28-071-07W6/0', WELL_NAME: 'TIDEWATER DIMSD 8-28-71-7', OPERATOR_NAME: 'Tidewater', WELLTYPE: 'Abandoned Oil', WELL_STATUS: 'Crude Oil/Abandon Zone', FINAL_DRILL_DATE: '1980-12-25' }, geometry: { points: [[-119.005849, 55.177486]] } },
    { attributes: { FMT_UWI: '00/08-28-071-07W6/2', WELL_NAME: 'TIDEWATER DIMSD 8-28-71-7', OPERATOR_NAME: 'Tidewater', WELLTYPE: 'Gas', WELL_STATUS: 'Gas/Flowing', FINAL_DRILL_DATE: '1980-12-25' }, geometry: { points: [[-119.005849, 55.177486]] } },
    { attributes: { FMT_UWI: '00/15-15-071-07W6/0', WELL_NAME: 'OTHER', WELLTYPE: 'Oil' }, geometry: { points: [[-118.983, 55.1529]] } },
  ] });
  const bc = parseWells('bc', { features: [{ attributes: { WELL_AUTHORITY_NUMBER: '00031', WELL_NAME: 'PREDATOR OIL BC   FT ST JOHN  03-30-083-18', OPERATOR_ABBREVIATION: 'PREDATOR OIL BC', WELL_ACTIVITY: 'ABAN', BORE_FLUID_TYPE: 'GAS', OPERATION_TYPE: 'PROD', STATUS_EFFECTIVE_DATE: 139449600000, WELL_SURFACE_LOCATION: ' 03-30-083-18' }, geometry: { x: -120.8376, y: 56.2193 } }] });
  check('wells: Alberta rows read (UWI, type, status detail, drilled, abandoned flag)', ab[0].id === '00/08-28-071-07W6/0' && ab[0].gone && ab[0].detail === 'Crude Oil/Abandon Zone' && ab[0].drilled === '1980-12-25' && ab[0].lon === -119.005849);
  check('wells: BC rows read (WA number, words for codes, date)', bc[0].id === 'WA 31' && bc[0].status === 'Abandoned' && bc[0].detail === 'gas · production' && bc[0].operator === 'Predator Oil Bc' && bc[0].since === '1974-06-03' && bc[0].gone, JSON.stringify(bc[0]));
  const pad = nearestPad(ab, 55.1774, -119.0057);
  check('wells: the nearest pad, all its wells, working ones first', pad.wells.length === 2 && pad.wells[0].status === 'Gas' && pad.lat === 55.177486);
  check('wells: nothing found = no pad', nearestPad([], 55, -119) === null);
  check('squares: a phone view near Grande Prairie needs 2 to 4 squares; a province-wide view none', cellsFor(54.9, -119.6, 55.4, -118.2).join() === '54/-120,55/-120' && cellsFor(54.9, -119.6, 55.4, -117.5).length === 4 && cellsFor(48, -140, 60, -110).length === 0, cellsFor(54.9, -119.6, 55.4, -118.2).join());
  const d = describePoi('fuel', [55.17, -118.795, 'fuel', 'Petro-Canada', 'dtn', '+1 780-555-0101', 'w42']);
  check('poi: fuel details in words, phone, OSM link', d.bits.join() === 'Diesel,Trucks welcome,Open 24 h' && d.phone === '+1 780-555-0101' && d.osmUrl === 'https://www.openstreetmap.org/way/42' && d.type === 'Fuel');
  const m = describePoi('stay', [55, -118, 'rv', '', '', 'call me', 'x9']);
  check('poi: places to stay by kind; junk phone and bad ids dropped', m.type === 'RV park' && m.name === 'RV park' && !m.phone && !m.osmUrl);
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
