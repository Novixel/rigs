// GoToRig server + shared modules. Run: node test/server.test.mjs
// The server is started with no DATABASE_URL, so this checks the fallback path (bundled rigs.json);
// the Postgres path is checked against the Railway deployment.
import { spawn } from 'node:child_process';
import { freshness } from '../public/fresh.js';
import { applyAliases, roadAliasPattern, DEFAULT_ALIASES } from '../public/aliases.js';
import { queryTokens, ALIASES, LETTER_PREFIX } from '../public/search.js';
import { roadNames, ROAD_ALIASES } from '../public/follow.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); if (!ok) failed++; };

// ------------------------------------------------------------------ freshness
const NOW = Date.parse('2026-12-20T12:00:00Z');
const ago = (d) => new Date(NOW - d * 864e5).toISOString();
const f0 = freshness({ date: ago(0.5), activity: 'Drill to LD' }, NOW);
const f3 = freshness({ date: ago(3), activity: 'Drill to LD' }, NOW);
const f20 = freshness({ date: ago(20), activity: 'Drill to LD' }, NOW);
check('fresh: reported today = 100, fresh, not moved', f0.score === 100 && f0.level === 'fresh' && !f0.probablyMoved);
check('fresh: 3 days ~75, still there', f3.score >= 70 && f3.score <= 80 && !f3.probablyMoved, JSON.stringify(f3));
check('fresh: 20 days of silence = probably moved', f20.probablyMoved && f20.level === 'stale' && /20 days/.test(f20.reason));
const rel = freshness({ date: ago(2), activity: 'Rig Released' }, NOW);
check('fresh: released 2 days ago = probably moved', rel.probablyMoved && /Released/.test(rel.reason) && rel.score < freshness({ date: ago(2), activity: 'Spud' }, NOW).score);
check('fresh: released today is not moved yet', !freshness({ date: ago(0.3), activity: 'Rig Released' }, NOW).probablyMoved);
check('fresh: suspended 8 days = probably moved', freshness({ date: ago(8), activity: 'Drilling Suspended' }, NOW).probablyMoved);
check('fresh: no date', freshness({}, NOW).probablyMoved && freshness({}, NOW).score === 0);

// ------------------------------------------------------------------ aliases from the database
check('default aliases: the 4 roads and the E rule', DEFAULT_ALIASES.filter((a) => a.kind === 'road').length === 4
  && DEFAULT_ALIASES.some((a) => a.match === 'letter-prefix' && a.alias === 'E' && a.canonical === 'Ensign'));
check('road alias pattern', roadAliasPattern("Paul's Cut Across").test('pauls cut across') && roadAliasPattern("Paul's Cut Across").test("the Paul's Cut-Across road")
  && roadAliasPattern('Gold Road').test('Gold rd') && !roadAliasPattern('Canfor').test('Canfor Hauling'));
const before = ROAD_ALIASES.length;
check('built-in aliases are not added twice', applyAliases(DEFAULT_ALIASES) === 0 && ROAD_ALIASES.length === before, String(ROAD_ALIASES.length - before));
const added = applyAliases([
  { kind: 'road', alias: 'Bear Cut', canonical: 'Bear Lake Rd', match: 'name' },
  { kind: 'operator', alias: 'OVV', canonical: 'Ovintiv Canada ULC', match: 'token' },
  { kind: 'rig', alias: 'B', canonical: 'Bonanza', match: 'letter-prefix' },
  { kind: 'road', alias: '', canonical: 'x' }, { kind: 'nonsense', alias: 'a', canonical: 'b' }, null,
]);
check('new aliases from the server are applied, junk skipped', added === 3, String(added));
check('new road alias works in route matching', roadNames('the Bear Cut').includes('Bear Lake Rd'));
check('new operator and rig shorthand work in search', JSON.stringify(queryTokens('OVV B12')) === JSON.stringify(['ovintiv', 'bonanza', '12']) && ALIASES.ovv === 'ovintiv' && LETTER_PREFIX.b === 'bonanza');

// ------------------------------------------------------------------ the server, no database
const PORT = 18000 + Math.floor(Math.random() * 1000);
const env = { ...process.env, PORT: String(PORT) };
delete env.DATABASE_URL;
const srv = spawn(process.execPath, ['server/index.mjs'], { cwd: new URL('..', import.meta.url), env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
srv.stdout.on('data', (d) => { out += d; }); srv.stderr.on('data', (d) => { out += d; });
const base = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 50 && !out.includes('GoToRig on'); i++) await new Promise((r) => setTimeout(r, 100));
try {
  const rigs = await (await fetch(`${base}/api/rigs`)).json();
  check('server: /api/rigs falls back to the bundled data', rigs.live === false && rigs.rigs.length > 100 && rigs.generated, `${rigs.rigs?.length} rigs`);
  check('server: every rig has a freshness score', rigs.rigs.every((r) => typeof r.fresh?.score === 'number' && typeof r.fresh.probablyMoved === 'boolean'));
  const al = await (await fetch(`${base}/api/aliases`)).json();
  check('server: /api/aliases gives the built-ins with no database', al.live === false && al.aliases.length === DEFAULT_ALIASES.length);
  const h = await (await fetch(`${base}/api/health`)).json();
  check('server: health says no database', h.ok && h.db === false);
  const page = await fetch(`${base}/`);
  const html = await page.text();
  check('server: serves the app', page.ok && /<title>GoToRig: find drilling rigs in Alberta and BC<\/title>/.test(html) && page.headers.get('cache-control') === 'no-cache');
  const hd = (k) => page.headers.get(k) || '';
  check('server: security headers (CSP, HSTS, no framing, nosniff, permissions)', /default-src 'self'/.test(hd('content-security-policy')) && /frame-ancestors 'none'/.test(hd('content-security-policy'))
    && !/google/.test(hd('content-security-policy')) && /script-src [^;]*https:\/\/static\.cloudflareinsights\.com/.test(hd('content-security-policy')) && /max-age=\d+/.test(hd('strict-transport-security')) && hd('x-frame-options') === 'DENY'
    && hd('x-content-type-options') === 'nosniff' && /geolocation=\(self\)/.test(hd('permissions-policy')), hd('content-security-policy'));
  check('server: home page SEO: description, canonical, social preview, structured data', /<meta name="description" content="Free rig locator/.test(html)
    && html.includes('<link rel="canonical" href="https://gotorig.ca/">') && html.includes('og:image" content="https://gotorig.ca/icons/social.png"')
    && html.includes('twitter:card" content="summary_large_image"') && /"@type":"WebApplication"/.test(html) && /<h1>Find drilling rigs in Alberta and BC<\/h1>/.test(html));
  check('server: no Google tag or other analytics on the page (Cloudflare adds its own counter at the edge)', !/googletagmanager|gtag\(|google-analytics|cloudflareinsights/.test(html));
  check('server: the home page links the privacy section', html.includes('href="/#privacy"'));
  check('server: Novixel Labs named as the publisher (links back to novixel.ca)', /"@type":"Organization","@id":"https:\/\/novixel\.ca\/#org","name":"Novixel Labs","url":"https:\/\/novixel\.ca\/"/.test(html));
  const robots = await (await fetch(`${base}/robots.txt`)).text();
  check('server: robots.txt allows the site, keeps out /api/, points at the sitemap', /User-agent: \*/.test(robots) && /Disallow: \/api\//.test(robots) && /Sitemap: https:\/\/gotorig\.ca\/sitemap\.xml/.test(robots));
  const sm = await fetch(`${base}/sitemap.xml`), smx = await sm.text();
  check('server: sitemap.xml lists the home page and a page per rig', sm.ok && /xml/.test(sm.headers.get('content-type')) && smx.includes('<loc>https://gotorig.ca/</loc>') && (smx.match(/<loc>https:\/\/gotorig\.ca\/r\//g) || []).length > 100, smx.slice(0, 300));
  check('server: /favicon.ico answers', (await fetch(`${base}/favicon.ico`)).ok);
  const rw = await fetch(`${base}/r/X?y=1`, { headers: { 'x-forwarded-host': 'gotorig.up.railway.app' }, redirect: 'manual' });
  check('server: the Railway address sends people to gotorig.ca, the API still answers there', rw.status === 301 && rw.headers.get('location') === 'https://gotorig.ca/r/X?y=1'
    && (await fetch(`${base}/api/ready`, { headers: { 'x-forwarded-host': 'gotorig.up.railway.app' } })).ok);
  check('server: health shows no error text', !JSON.stringify(h).includes('"error"'));
  const raw = await fetch(`${base}/data/dls-townships.json`, { headers: { 'Accept-Encoding': 'gzip' } });
  check('server: big files are gzipped', raw.headers.get('content-encoding') === 'gzip' || raw.headers.get('content-length') === null);
  const etag = raw.headers.get('etag');
  check('server: ETag revalidation', etag && (await fetch(`${base}/data/dls-townships.json`, { headers: { 'If-None-Match': etag } })).status === 304);
  check('server: no path tricks', (await fetch(`${base}/..%2fpackage.json`)).status === 404 && (await fetch(`${base}/%2e%2e/server/db.mjs`)).status === 404);
  check('server: unknown API path is a 404', (await fetch(`${base}/api/nope`)).status === 404);
  check('server: only GET/HEAD', (await fetch(`${base}/api/rigs`, { method: 'POST' })).status === 405);
  const one = rigs.rigs.find((r) => r.loc);
  const prev = await fetch(`${base}/r/${encodeURIComponent(one.id)}`);
  const ph = await prev.text();
  check('server: /r/<rig> is the app with the rig\'s own title, description, canonical and opening text', prev.ok && ph.includes(`<title>${one.name}`) && ph.includes(`og:title" content="${one.name}`)
    && ph.includes(`<link rel="canonical" href="https://gotorig.ca/r/${encodeURIComponent(one.id)}">`) && /og:description" content="Where is [^"]*\d+ d ago/.test(ph)
    && ph.includes(`<h1>${one.name}</h1>`) && ph.includes('<script type="module" src="app.js">') && !ph.includes('"@type":"WebApplication"') && !/name="robots"/.test(ph), ph.slice(0, 600));
  const nope = await fetch(`${base}/r/NOPE-1`), nh = await nope.text();
  check('server: an unknown rig is a 404 the app still opens, kept out of search', nope.status === 404 && /<meta name="robots" content="noindex">/.test(nh) && nh.includes('src="app.js"'));
  const sh = await (await fetch(`${base}/s/?t=${encodeURIComponent('<script>x</script> Pad 7')}&l=7-22-68-6%20W6`)).text();
  check('server: /s/ site preview, escaped, keeps #share for the app', sh.includes('&lt;script&gt;x&lt;/script&gt; Pad 7') && !sh.includes('<script>x') && sh.includes("startsWith('#share=')"));
  const shr = await fetch(`${base}/s/?t=Pad`);
  const nonce = /nonce-([A-Za-z0-9+/=]+)/.exec(shr.headers.get('content-security-policy') || '')?.[1];
  check('server: /s/ kept out of search; its one script runs by nonce', shr.headers.get('x-robots-tag') === 'noindex' && nonce && (await shr.text()).includes(`<script nonce="${nonce}">`));
  // Map layers: OpenStreetMap fuel / places to stay by map square (bundled copy without a database).
  const gpFuel = await fetch(`${base}/api/places/fuel/55/-120`, { headers: { 'accept-encoding': 'gzip' } });
  const gpJson = await (await fetch(`${base}/api/places/fuel/55/-120`)).json();
  check('server: /api/places/fuel/55/-120 = Grande Prairie square, OpenStreetMap credited, cacheable', gpFuel.status === 200 && /public, max-age=\d+/.test(gpFuel.headers.get('cache-control'))
    && gpJson.items.length > 10 && gpJson.items.every((r) => r[0] >= 55 && r[0] < 56 && r[1] >= -120 && r[1] < -118) && /OpenStreetMap/.test(gpJson.source), `${gpJson.items?.length} items`);
  const stay = await (await fetch(`${base}/api/places/stay/53/-114`)).json();
  check('server: places to stay around Edmonton (hotels, motels…)', stay.items.length > 20 && stay.items.some((r) => r[2] === 'hotel'));
  const nw = await (await fetch(`${base}/api/places/new/55/-122`)).json();
  check('server: drilled-not-completed wells by square (Groundbirch / Montney), both regulators credited', nw.items.some((r) => r[2] === 'bc') && /BC Energy Regulator/.test(nw.source) && /Alberta/.test(nw.source), `${nw.items?.length} items`);
  const stops = await (await fetch(`${base}/api/places/stop/49/-122`)).json();
  check('server: pullouts on the Coquihalla / Hope square (brake checks, BC rest areas credited)', stops.items.some((r) => r[2] === 'brake') && stops.items.some((r) => /^bc\d+$/.test(r[6])) && /Ministry of Transportation/.test(stops.source), `${stops.items?.length} items`);
  // GoToRig's own well and facility copy: no database here, so empty squares and taps, never an error
  const en = await (await fetch(`${base}/api/energy/well/220/-238`)).json();
  check('server: /api/energy/well/<square> answers empty without a database', Array.isArray(en.items) && en.items.length === 0 && en.live === false, JSON.stringify(en));
  const enAt = await (await fetch(`${base}/api/energy/at?lat=55.17&lon=-118.8&r=40`)).json();
  check('server: /api/energy/at answers empty without a database', Array.isArray(enAt.wells) && Array.isArray(enAt.facs), JSON.stringify(enAt));
  const enOdd = await Promise.all(['/api/energy/well/100/-238', '/api/energy/gas/220/-238', '/api/energy/at?lat=10&lon=-118'].map((p) => fetch(base + p).then((r) => r.status)));
  check('server: well squares outside Alberta and BC, odd kinds and far taps refused', enOdd.join() === '404,404,400', enOdd.join());
  const gd = await Promise.all(['/api/grid/220/-238', '/api/grid/t/55/-60'].map((p) => fetch(base + p).then((r) => r.json())));
  check('server: /api/grid squares (small and big) answer empty without a database', gd.every((j) => Array.isArray(j.items) && j.items.length === 0 && j.live === false), JSON.stringify(gd));
  const gdOdd = await Promise.all(['/api/grid/100/-238', '/api/grid/t/47/-60', '/api/grid/t/55/-50', '/api/grid/x/55/-60'].map((p) => fetch(base + p).then((r) => r.status)));
  check('server: grid squares outside Alberta and BC refused', gdOdd.slice(0, 3).every((x) => x === 404) && gdOdd[3] !== 200, String(gdOdd));
  const rd = await (await fetch(`${base}/api/roads/220/-238`)).json();
  check('server: /api/roads/<square> answers empty without a database', Array.isArray(rd.ab) && Array.isArray(rd.bc) && rd.live === false, JSON.stringify(rd));
  const rdIn = await (await fetch(`${base}/api/roads/in?p=ab&k=main&s=55&w=-119&n=55.5&e=-118`)).json();
  check('server: /api/roads/in says not ready without a database (the app asks the government instead)', rdIn.ready === false && Array.isArray(rdIn.items), JSON.stringify(rdIn));
  const rdOdd = await Promise.all(['/api/roads/100/-238', '/api/roads/in?p=sk&k=all&s=55&w=-119&n=55.5&e=-118', '/api/roads/in?p=bc&k=main&s=55&w=-121&n=55.5&e=-120',
    '/api/roads/in?p=ab&k=all&s=50&w=-119&n=55&e=-110', '/api/roads/in?p=ab&k=all&s=55&w=-119&n=54&e=-118'].map((p) => fetch(base + p).then((r) => r.status)));
  check('server: road squares outside, odd provinces and kinds, huge or upside-down boxes refused', rdOdd.join() === '404,400,400,400,400', rdOdd.join());
  const odd = await Promise.all(['/api/places/fuel/55/-119', '/api/places/fuel/70/-120', '/api/places/gold/55/-120', '/api/places/fuel/55/-120/x'].map((p) => fetch(base + p).then((r) => r.status)));
  check('server: places only for real Alberta / BC squares and layers', odd.every((x) => x === 404), odd.join());
  check('server: security policy allows the two well map services', /img-src[^;]*https:\/\/gis\.energy\.gov\.ab\.ca[^;]*https:\/\/geoweb-ags\.bc-er\.ca/.test(hd('content-security-policy'))
    && /connect-src[^;]*https:\/\/gis\.energy\.gov\.ab\.ca/.test(hd('content-security-policy')));
  const cfg = await (await fetch(`${base}/api/config`)).json();
  check('server: /api/config (no Turnstile key, no corrections without a database, ads off)', cfg.turnstileSiteKey === null && cfg.corrections === false && cfg.ad === null);
  const post = (body, ct = 'application/json') => fetch(`${base}/api/suggestions`, { method: 'POST', headers: { 'content-type': ct }, body });
  check('server: corrections need the database', (await post(JSON.stringify({ kind: 'road-name', alias: 'a', canonical: 'b' }))).status === 503);
  check('server: POST only on /api/suggestions', (await fetch(`${base}/api/aliases`, { method: 'POST' })).status === 405);
  check('server: deploy check /api/ready answers', (await fetch(`${base}/api/ready`)).status === 200);
  check('server: supporter bar on by default, no donate link, no sign-up without a database', cfg.supporter?.on === true && cfg.supporter.donateUrl === null && cfg.supporter.signup === false, JSON.stringify(cfg.supporter));
  const su = (body) => fetch(`${base}/api/signup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  check('server: email backup off without a database or Resend key', cfg.restore === false && (await fetch(`${base}/api/restore/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"email":"a@b.ca"}' })).status === 503);
  check('server: sign-up needs the database', (await su(JSON.stringify({ email: 'a@b.ca' }))).status === 503);
  check('server: Pro and deals are off by default', cfg.pro === null && cfg.deals === null, JSON.stringify({ pro: cfg.pro, deals: cfg.deals }));
  check('server: no tip link by default, and no ideas taken', cfg.tip === null && (await fetch(`${base}/api/ideas`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"ref":"idea-abcdef","idea":"x"}' })).status === 404);
  check('server: no Pro key checking while Pro is off', (await fetch(`${base}/api/pro/check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"key":"GTR-x"}' })).status === 404);
  check('server: sign-up takes JSON only', (await fetch(`${base}/api/signup`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'a@b.ca' })).status === 415);
  check('server: sw.js and fresh.js served as JS', /javascript/.test((await fetch(`${base}/sw.js`)).headers.get('content-type')) && (await fetch(`${base}/fresh.js`)).ok);
} catch (e) {
  check('server responded', false, e.message + '\n' + out);
} finally { srv.kill(); }

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
