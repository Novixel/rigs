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
  check('server: serves the app', page.ok && /<title>GoToRig<\/title>/.test(html) && page.headers.get('cache-control') === 'no-cache');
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
  check('server: /r/<rig> is a link preview that opens the rig', prev.ok && ph.includes(`og:title" content="${one.name}`) && ph.includes(`#rig=${encodeURIComponent(one.id)}`) && /og:description" content="[^"]*\d+ d ago/.test(ph), ph.slice(0, 400));
  check('server: unknown rig preview still opens the app', /Rig not found/.test(await (await fetch(`${base}/r/NOPE-1`)).text()));
  const sh = await (await fetch(`${base}/s/?t=${encodeURIComponent('<script>x</script> Pad 7')}&l=7-22-68-6%20W6`)).text();
  check('server: /s/ site preview, escaped, keeps #share for the app', sh.includes('&lt;script&gt;x&lt;/script&gt; Pad 7') && !sh.includes('<script>x') && sh.includes("startsWith('#share=')"));
  const cfg = await (await fetch(`${base}/api/config`)).json();
  check('server: /api/config (no Turnstile key, no corrections without a database, ads off)', cfg.turnstileSiteKey === null && cfg.corrections === false && cfg.ad === null);
  const post = (body, ct = 'application/json') => fetch(`${base}/api/suggestions`, { method: 'POST', headers: { 'content-type': ct }, body });
  check('server: corrections need the database', (await post(JSON.stringify({ kind: 'road-name', alias: 'a', canonical: 'b' }))).status === 503);
  check('server: POST only on /api/suggestions', (await fetch(`${base}/api/aliases`, { method: 'POST' })).status === 405);
  check('server: deploy check /api/ready answers', (await fetch(`${base}/api/ready`)).status === 200);
  check('server: supporter bar on by default, no donate link, no sign-up without a database', cfg.supporter?.on === true && cfg.supporter.donateUrl === null && cfg.supporter.signup === false, JSON.stringify(cfg.supporter));
  const su = (body) => fetch(`${base}/api/signup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  check('server: sign-up needs the database', (await su(JSON.stringify({ email: 'a@b.ca' }))).status === 503);
  check('server: Pro and deals are off by default', cfg.pro === null && cfg.deals === null, JSON.stringify({ pro: cfg.pro, deals: cfg.deals }));
  check('server: no Pro key checking while Pro is off', (await fetch(`${base}/api/pro/check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"key":"GTR-x"}' })).status === 404);
  check('server: sign-up takes JSON only', (await fetch(`${base}/api/signup`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'a@b.ca' })).status === 415);
  check('server: sw.js and fresh.js served as JS', /javascript/.test((await fetch(`${base}/sw.js`)).headers.get('content-type')) && (await fetch(`${base}/fresh.js`)).ok);
} catch (e) {
  check('server responded', false, e.message + '\n' + out);
} finally { srv.kill(); }

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
