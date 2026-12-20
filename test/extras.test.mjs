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
  const { proConfig, issueKey, checkKey, parseLength, cleanDeal, currentDeals } = await import('../server/money.mjs');
  const { issueKeys } = await import('../server/ops.mjs');
  const { areaAt, pickDeal, DEAL_AREAS } = await import('../public/deals.js');
  check('pro: off unless PRO_ENABLED', proConfig({}) === null && proConfig({ PRO_ENABLED: 'off' }) === null && proConfig({ PRO_ENABLED: 'on' })?.on === true);
  const pc = proConfig({ PRO_ENABLED: '1' });
  check('pro: $4.99 / $39.99 by default, nothing locked, no checkout, no keys', pc.month === '4.99' && pc.year === '39.99' && pc.features.length === 0 && pc.checkout === null && pc.keys === false, JSON.stringify(pc));
  const pc2 = proConfig({ PRO_ENABLED: 'yes', PRO_FEATURES: 'offline, Alerts,bogus,alerts', PRO_CHECKOUT_URL: 'http://pay.example', PRO_PRICE_MONTH: '5', PRO_PRICE_YEAR: 'free!', PRO_SECRET: 'x'.repeat(16) });
  check('pro: only known extras lock, https-only checkout, prices checked', pc2.features.join() === 'offline,alerts' && pc2.checkout === null && pc2.month === '5' && pc2.year === '39.99' && pc2.keys, JSON.stringify(pc2));
  check('pro: checkout link kept when https', proConfig({ PRO_ENABLED: 'on', PRO_CHECKOUT_URL: 'https://buy.stripe.com/test_123' }).checkout === 'https://buy.stripe.com/test_123');

  const env = { PRO_SECRET: 'a-long-enough-secret' }, now = Date.parse('2026-12-20T12:00:00Z');
  const k = issueKey(env.PRO_SECRET, 366, now);
  const ok = checkKey(env, k.key, now);
  check('pro key: a fresh key works until the day printed', ok.ok && ok.until === k.until && k.until === '2027-12-21' && /^GTR-[0-9A-F]{8}-[0-9A-Z]+-[0-9A-F]{12}$/.test(k.key), JSON.stringify({ k, ok }));
  check('pro key: case and spaces forgiven', checkKey(env, '  ' + k.key.toLowerCase() + ' ', now).ok);
  check('pro key: still good on its last day, not the day after', checkKey(env, k.key, Date.parse('2027-12-21T23:00:00Z')).ok && !checkKey(env, k.key, Date.parse('2027-12-22T01:00:00Z')).ok);
  const tampered = k.key.replace(/-([0-9A-Z]+)-(?=[0-9A-F]{12}$)/, (m, e) => `-${(Number.parseInt(e, 36) + 400).toString(36).toUpperCase()}-`);
  check('pro key: changing the date breaks it', tampered !== k.key && !checkKey(env, tampered, now).ok);
  check('pro key: another secret rejects it', !checkKey({ PRO_SECRET: 'some-other-secret!!' }, k.key, now).ok);
  check('pro key: revoked by id', /turned off/.test(checkKey({ ...env, PRO_REVOKED: `AAAAAAAA, ${k.id.toLowerCase()}` }, k.key, now).error || ''));
  check('pro key: no secret = not set up; junk = not a key', /set up/.test(checkKey({}, k.key).error) && /look like/.test(checkKey(env, 'hello').error));
  check('pro key: lengths', parseLength('12 months') === 366 && parseLength('1 year') === 366 && parseLength('30 days') === 30 && parseLength('6m') === 184 && parseLength('2 weeks') === null && parseLength('') === null);
  const lines = issueKeys({ OPS_PRO_ISSUE: '1 year, nonsense', PRO_SECRET: env.PRO_SECRET }, now);
  const made = /(GTR-\S+)$/.exec(lines[0])?.[1];
  check('ops: OPS_PRO_ISSUE prints working keys, refuses bad lengths', made && checkKey(env, made, now).ok && /NOT made for "nonsense"/.test(lines[1]) && /Clear OPS_PRO_ISSUE/.test(lines[2]), lines.join(' | '));
  check('ops: no PRO_SECRET = no keys, and nothing asked = nothing printed', /NOT made/.test(issueKeys({ OPS_PRO_ISSUE: '1 year' })[0]) && issueKeys({}).length === 0);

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

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
