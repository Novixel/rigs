// GoToRig server: the app (public/) plus a small API, on Railway.
//   GET /api/rigs      current rigs from Postgres, each with { fresh: { score, level, probablyMoved, reason } };
//                      falls back to the bundled public/data/rigs.json when the database has nothing
//   GET /api/aliases   road / rig / operator nicknames (table `aliases`)
//   GET /api/places/<fuel|stop|stay|new>/<lat>/<lon>   fuel, pullouts, places to stay or drilled-not-completed
//                      wells (server/newwells.mjs) in one map square
//                      (server/places.mjs), for the map layers
//   GET /api/energy/<well|fac>/<cy>/<cx>   GoToRig's own copy of the wells or facilities in one map square
//                      (server/energy.mjs; squares in public/energy.js), drawn under the governments' map pictures
//   GET /api/energy/at?lat=&lon=&r=&w=1&f=1   the stored card data under a tap, for when a government service is down
//   GET /api/grid/<cy>/<cx>   GoToRig's own copy of the land grid in one small map square (server/gridcopy.mjs): sections,
//                      townships and NTS blocks, for drawing zoomed in (quarters, LSDs and units are split from them)
//   GET /api/grid/t/<cy>/<cx>   townships and NTS blocks in one big square (1° × 2°, public/landgrid.js), for zoomed out
//   GET /api/roads/<cy>/<cx>   GoToRig's own copy of the lease roads in one map square (server/leaseroads.mjs), for drawing
//   GET /api/roads/in?p=ab|bc&k=main|all&s=&w=&n=&e=   the copy's roads in a box, for the directions search
//   GET /api/ready     200 once the server is up (Railway's deploy check)
//   GET /api/health    { ok, db, lastRun }; 503 when the data has stopped updating (for an uptime monitor)
//   GET /api/config    { turnstileSiteKey, corrections, ad, supporter, pro, deals, tip } (ads, Pro, deals and tips are null while off)
//   POST /api/signup   launch news by email (supporter bar; see supporter.mjs)
//   POST /api/pro/check  checks a GoToRig Pro key (only while PRO_ENABLED; see money.mjs)
//   POST /api/ideas    a feature idea sent with a tip (only while TIP_URL is set; see money.mjs)
//   POST /api/suggestions   a crew correction (pending until reviewed with server/review.mjs)
//   GET  /api/checkins      site check-ins: sites crews have reported on in the last 60 days (server/checkins.mjs)
//   POST /api/checkins      "Is this an active site?" answered on site; POST /api/checkins/note adds a note to it
//   POST /api/restore/start   back up with email: sends a code and link (server/restore.mjs)
//   POST /api/restore/verify  a code or link → links this phone; POST /api/restore/{pull,push,delete} for a linked phone
//   GET /r/<rig id>    a page with link-preview tags that opens the rig in the app
//   GET /s/?t=&l=      the same for a shared site (its data stays in the #share= part, never sent here)
// No accounts, no tracking: saved sites and routes stay on the phone; no IPs are stored.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { cleanSuggestion, text } from './suggest.mjs';
import { currentAd } from './ads.mjs';
import { SECURITY_HEADERS, clientIp, ROBOTS, sitemapXml, seoHead, rigSeo, appPage, SITE, CF_ANALYTICS } from './web.mjs';
import { supporterConfig, cleanEmail } from './supporter.mjs';
import { db, migrate, currentRigs, activeAliases, lastRuns, closeDb, addSuggestion, addSignup, addIdea, kvStore } from './db.mjs';
import { splitByCell, cellInRange } from './places.mjs';
import { restoreReady, startRestore, verifyRestore, pullBackup, pushBackup, deleteBackup } from './restore.mjs';
import { MAX_BYTES as BACKUP_MAX } from '../public/restore.js';
import { cleanCheckin, addCheckin, addNote, cleanNote, phoneOk, phoneHash, checkinSites } from './checkins.mjs';
import { proConfig, checkKey, currentDeals, tipConfig, ideaRefOk } from './money.mjs';
import { cleanNote as cleanIdea } from '../public/checkin.js';
import { runIngest } from './ingest.mjs';
import { freshness } from '../public/fresh.js';
import { DEFAULT_ALIASES } from '../public/aliases.js';
import { cleanRoadAsk, roadsFor } from './roads.mjs';
import { energyCell, energyAt } from './energy.mjs';
import { energyCellOk } from '../public/energy.js';
import { roadCell, roadsIn, ROUTE_MAX_AREA } from './leaseroads.mjs';
import { gridCell, gridCoarse, gridFilled } from './gridcopy.mjs';
import { gridCoarseOk } from '../public/landgrid.js';

const ROOT = fileURLToPath(new URL('../public/', import.meta.url));
const PORT = +process.env.PORT || 8080;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
};
const SQUEEZE = /^(text\/|application\/(json|manifest|xml)|image\/svg)/;
const BASE_HEADERS = SECURITY_HEADERS;   // nosniff, CSP, HSTS, no framing (server/web.mjs)

let dbReady = false;

// ------------------------------------------------------------------ responses
function send(req, res, status, body, type, headers = {}) {
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const h = { ...BASE_HEADERS, 'Content-Type': type, Vary: 'Accept-Encoding', ...headers };
  if (buf.length > 1024 && SQUEEZE.test(type) && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    buf = h['X-Gz'] || gzipSync(buf, { level: 6 });
    h['Content-Encoding'] = 'gzip';
  }
  delete h['X-Gz'];
  h['Content-Length'] = buf.length;
  res.writeHead(status, h);
  res.end(req.method === 'HEAD' ? undefined : buf);
}
const json = (req, res, status, obj, headers = {}) => send(req, res, status, JSON.stringify(obj), TYPES['.json'], { 'Cache-Control': 'no-cache', ...headers });

// ------------------------------------------------------------------ static files
const fileCache = new Map();   // path -> { mtime, buf, gz }
async function serveStatic(req, res, path) {
  if (path.endsWith('/')) path += 'index.html';
  const file = normalize(join(ROOT, path));
  if (!file.startsWith(ROOT) || file.slice(ROOT.length).split(sep).some((p) => p.startsWith('.'))) return json(req, res, 404, { error: 'not found' });
  let st;
  try { st = await stat(file); } catch { return send(req, res, 404, 'not found', TYPES['.txt']); }
  if (!st.isFile()) return send(req, res, 404, 'not found', TYPES['.txt']);
  let c = fileCache.get(file);
  if (!c || c.mtime !== st.mtimeMs) {
    const buf = await readFile(file);
    const type = TYPES[extname(file)] || 'application/octet-stream';
    c = { mtime: st.mtimeMs, buf, type, gz: SQUEEZE.test(type) && buf.length > 1024 ? gzipSync(buf, { level: 9 }) : null, etag: `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"` };
    fileCache.set(file, c);
  }
  if (req.headers['if-none-match'] === c.etag) { res.writeHead(304, { ...BASE_HEADERS, ETag: c.etag }); return res.end(); }
  // The service worker does the offline caching; the browser should always check for a new app.
  const cache = /^\/(vendor|icons)\//.test(path) ? 'public, max-age=86400' : 'no-cache';
  send(req, res, 200, c.buf, c.type, { 'Cache-Control': cache, ETag: c.etag, ...(c.gz ? { 'X-Gz': c.gz } : {}) });
}

// ------------------------------------------------------------------ API
let rigsCache = { at: 0, body: null };
async function bundledRigs() { return JSON.parse(await readFile(join(ROOT, 'data', 'rigs.json'), 'utf8')); }
async function rigsPayload() {
  if (rigsCache.body && Date.now() - rigsCache.at < 60_000) return rigsCache.body;
  let data = null, live = false;
  if (dbReady) {
    try { data = await currentRigs(); live = !!data; } catch (e) { console.error('rigs from db:', e.message); }
  }
  if (!data) data = await bundledRigs();
  const now = Date.now();
  const body = JSON.stringify({ ...data, live, served: new Date(now).toISOString(), rigs: data.rigs.map((r) => ({ ...r, fresh: freshness(r, now) })) });
  rigsCache = { at: now, body };
  return body;
}

// Fuel and places to stay (map layers): the weekly OpenStreetMap list from the database, or the
// bundled copy until there is one; split into map squares once per list.
const placesCache = {};   // kind -> { at, generated, cells }
async function placeCells(kind) {
  const c = placesCache[kind];
  if (c && Date.now() - c.at < 10 * 60_000) return c.cells;
  let list = null;
  if (dbReady) { try { list = await kvStore.get('places:' + kind); } catch (e) { console.error('places from db:', e.message); } }
  if (!list?.items?.length) {
    if (c?.bundled) { c.at = Date.now(); return c.cells; }
    try { list = JSON.parse(await readFile(join(ROOT, 'data', `places-${kind}.json`), 'utf8')); } catch { list = { items: [] }; }
    placesCache[kind] = { at: Date.now(), cells: splitByCell(list), bundled: true };
    return placesCache[kind].cells;
  }
  if (c?.generated === list.generated) { c.at = Date.now(); return c.cells; }
  placesCache[kind] = { at: Date.now(), generated: list.generated, cells: splitByCell(list) };
  return placesCache[kind].cells;
}

// The well and facility copy: a square's dots change at most daily, so the server keeps each for 30 minutes
// and phones for an hour, once all four sources' first copies are in. Before that (an empty or restored
// database) a square may be empty only for now, so nobody keeps it.
const energyCache = new Map();   // 'kind/cy/cx' -> { at, body }
let energyDone = { at: 0, ok: false };
async function energyFilled() {
  if (energyDone.ok || Date.now() - energyDone.at < 60_000) return energyDone.ok;
  const st = (await kvStore.get('energy:state').catch(() => null)) || {};
  energyDone = { at: Date.now(), ok: ['bcer-well', 'bcer-fac', 'st102', 'st37'].every((k) => st[k]?.ok) };
  return energyDone.ok;
}
async function energyBody(kind, cy, cx, keep) {
  const k = `${kind}/${cy}/${cx}`, c = energyCache.get(k);
  if (keep && c && Date.now() - c.at < 30 * 60_000) return c.body;
  const items = await energyCell(db(), kind, cy, cx);
  const body = JSON.stringify({ v: 1, kind, items });
  if (energyCache.size > 3000) energyCache.clear();
  if (keep) energyCache.set(k, { at: Date.now(), body });
  return body;
}

// The lease road copy: changes a few times a year, so a square is kept 30 minutes here and 6 hours on phones,
// once both provinces' first copies are in. Before that (the first ingest after it goes live) a square may be
// half filled, so nobody keeps it.
const roadCache = new Map();   // 'cy/cx' -> { at, body }
let roadsDone = { at: 0, ok: false };
async function roadsFilled() {
  if (roadsDone.ok || Date.now() - roadsDone.at < 60_000) return roadsDone.ok;
  const st = (await kvStore.get('roads:state').catch(() => null)) || {};
  roadsDone = { at: Date.now(), ok: !!(st.ab?.filled && st.bc?.filled) };
  return roadsDone.ok;
}
async function roadBody(cy, cx, keep) {
  const k = `${cy}/${cx}`, c = roadCache.get(k);
  if (keep && c && Date.now() - c.at < 30 * 60_000) return c.body;
  const body = JSON.stringify({ v: 1, ...(await roadCell(db(), cy, cx)) });
  if (roadCache.size > 300) roadCache.clear();   // (a busy square is a few hundred KB)
  if (keep) roadCache.set(k, { at: Date.now(), body });
  return body;
}

// The land grid copy: changes about never, so a square is kept 30 minutes here and a day on phones, once
// every layer's first copy is in (before that a square may be half filled, so nobody keeps it).
const gridCache = new Map();   // 'f/cy/cx' or 't/cy/cx' -> { at, p: a promise of { body, gz } }
let gridDone = { at: 0, ok: false };
async function gridReady() {
  if (gridDone.ok || Date.now() - gridDone.at < 60_000) return gridDone.ok;
  gridDone = { at: Date.now(), ok: await gridFilled(kvStore).catch(() => false) };
  return gridDone.ok;
}
// Kept squares carry their gzip too, and many asking for one square at once share one look-up.
function gridBody(kind, cy, cx, keep) {
  const k = `${kind}/${cy}/${cx}`, c = gridCache.get(k);
  if (keep && c && Date.now() - c.at < 30 * 60_000) return c.p;
  const p = (kind === 't' ? gridCoarse : gridCell)(db(), cy, cx).then((r) => {
    const body = JSON.stringify({ v: 1, ...r });
    return { body, gz: keep && body.length > 1024 ? gzipSync(body, { level: 9 }) : null };
  });
  if (gridCache.size > 400) gridCache.clear();
  if (keep) { gridCache.set(k, { at: Date.now(), p }); p.catch(() => { if (gridCache.get(k)?.p === p) gridCache.delete(k); }); }
  return p;
}

async function api(req, res, path, url) {
  const gc = path.match(/^\/api\/grid\/(t\/)?(-?\d{1,4})\/(-?\d{1,4})$/);
  if (gc) {
    const coarse = !!gc[1], cy = +gc[2], cx = +gc[3];
    if (!(coarse ? gridCoarseOk(cy, cx) : energyCellOk(cy, cx))) return json(req, res, 404, { error: 'outside Alberta and BC' });
    if (!dbReady) return json(req, res, 200, { v: 1, items: [], live: false });
    try {
      const keep = await gridReady(), { body, gz } = await gridBody(coarse ? 't' : 'f', cy, cx, keep);
      return send(req, res, 200, body, TYPES['.json'], { 'Cache-Control': keep ? 'public, max-age=86400' : 'no-cache', ...(gz ? { 'X-Gz': gz } : {}) });
    }
    catch (e) { console.error('grid cell:', e.message); return json(req, res, 503, { error: 'not available' }); }
  }
  const rc = path.match(/^\/api\/roads\/(-?\d{1,4})\/(-?\d{1,4})$/);
  if (rc) {
    const cy = +rc[1], cx = +rc[2];
    if (!energyCellOk(cy, cx)) return json(req, res, 404, { error: 'outside Alberta and BC' });
    if (!dbReady) return json(req, res, 200, { v: 1, ab: [], bc: [], live: false });
    try { const keep = await roadsFilled(); return send(req, res, 200, await roadBody(cy, cx, keep), TYPES['.json'], { 'Cache-Control': keep ? 'public, max-age=21600' : 'no-cache' }); }
    catch (e) { console.error('road cell:', e.message); return json(req, res, 503, { error: 'not available' }); }
  }
  if (path === '/api/roads/in') {
    const q = url?.searchParams || new URLSearchParams(), p = q.get('p'), k = q.get('k') || 'all';
    const box = ['s', 'w', 'n', 'e'].map((x) => +q.get(x)), [s, w, n, e] = box;
    if (!['ab', 'bc'].includes(p) || !['main', 'all'].includes(k) || (p === 'bc' && k !== 'all')) return json(req, res, 400, { error: 'p=ab|bc, k=main|all' });
    if (!box.every(Number.isFinite) || !(n > s && e > w) || s < 48 || n > 61 || w < -140 || e > -109 || (n - s) * (e - w) > ROUTE_MAX_AREA) return json(req, res, 400, { error: 'a box in Alberta or BC, up to 3 square degrees' });
    if (!dbReady) return json(req, res, 200, { ready: false, items: [] });
    try { return json(req, res, 200, await roadsIn(db(), kvStore, p, k, box), { 'Cache-Control': 'public, max-age=3600' }); }
    catch (e) { console.error('roads in:', e.message); return json(req, res, 503, { error: 'not available' }); }
  }
  const en = path.match(/^\/api\/energy\/(well|fac)\/(-?\d{1,4})\/(-?\d{1,4})$/);
  if (en) {
    const cy = +en[2], cx = +en[3];
    if (!energyCellOk(cy, cx)) return json(req, res, 404, { error: 'outside Alberta and BC' });
    if (!dbReady) return json(req, res, 200, { v: 1, kind: en[1], items: [], live: false });
    try { const keep = await energyFilled(); return send(req, res, 200, await energyBody(en[1], cy, cx, keep), TYPES['.json'], { 'Cache-Control': keep ? 'public, max-age=3600' : 'no-cache' }); }
    catch (e) { console.error('energy cell:', e.message); return json(req, res, 503, { error: 'not available' }); }
  }
  if (path === '/api/energy/at') {
    const q = url?.searchParams || new URLSearchParams(), lat = +q.get('lat'), lon = +q.get('lon'), r = Math.min(500, Math.max(5, +q.get('r') || 30));
    if (!(lat >= 48 && lat <= 61 && lon >= -140 && lon <= -109)) return json(req, res, 400, { error: 'outside Alberta and BC' });
    if (!dbReady) return json(req, res, 200, { wells: [], facs: [], live: false });
    try { return json(req, res, 200, await energyAt(db(), lat, lon, r, { wells: q.get('w') !== '0', fac: q.get('f') !== '0' }), { 'Cache-Control': 'public, max-age=600' }); }
    catch (e) { console.error('energy at:', e.message); return json(req, res, 503, { error: 'not available' }); }
  }
  const pl = path.match(/^\/api\/places\/(fuel|stop|stay|new)\/(-?\d{1,3})\/(-?\d{1,3})$/);
  if (pl) {
    const lat = +pl[2], lon = +pl[3];
    if (!cellInRange(lat, lon)) return json(req, res, 404, { error: 'outside Alberta and BC' });
    const cells = await placeCells(pl[1]);
    // Changes weekly: phones and Cloudflare may keep a square for an hour.
    return send(req, res, 200, cells.get(`${lat}/${lon}`) || cells.empty, TYPES['.json'], { 'Cache-Control': 'public, max-age=3600' });
  }
  if (path === '/api/checkins') {
    if (!dbReady) return json(req, res, 200, { sites: [], live: false });
    if (!checkinCache.body || Date.now() - checkinCache.at > 60_000) checkinCache = { at: Date.now(), body: JSON.stringify({ sites: await checkinSites(), live: true }) };
    return send(req, res, 200, checkinCache.body, TYPES['.json'], { 'Cache-Control': 'no-cache' });
  }
  if (path === '/api/rigs') return send(req, res, 200, await rigsPayload(), TYPES['.json'], { 'Cache-Control': 'no-cache' });
  if (path === '/api/aliases') {
    let list = null;
    if (dbReady) { try { list = await activeAliases(); } catch (e) { console.error('aliases:', e.message); } }
    return json(req, res, 200, { aliases: list || DEFAULT_ALIASES, live: !!list });
  }
  if (path === '/api/ready') return json(req, res, 200, { ok: true, db: dbReady });   // Railway's deploy check: up = ready
  if (path === '/api/health') {
    let runs = [];
    if (dbReady) { try { runs = await lastRuns(3); } catch { /* reported as db: false below */ } }
    const last = runs.find((r) => r.ok);
    // Unhealthy (503) when the last two updates failed, or nothing good for 18 hours: a monitor alerts on that.
    const failing = runs.length >= 2 && !runs[0].ok && !runs[1].ok && runs[0].finished_at;
    const stale = dbReady && (!last || Date.now() - new Date(last.finished_at).getTime() > 18 * 3600e3) && process.uptime() > 900;
    const healthy = !dbReady || (!failing && !stale);
    return json(req, res, healthy ? 200 : 503, { ok: healthy, failing: !!failing, stale: !!stale, db: dbReady, lastRun: last ? { at: last.finished_at, rigs: last.rig_count } : null, recentRuns: runs.map((r) => ({ id: r.id, at: r.started_at, ok: r.ok, rigs: r.rig_count })) });   // error details stay in the ingest logs
  }
  if (path === '/api/config') return json(req, res, 200, { turnstileSiteKey: process.env.TURNSTILE_SITE_KEY || null, corrections: dbReady, restore: dbReady && restoreReady(), ad: currentAd(), supporter: supporterConfig(process.env, dbReady), pro: proConfig(), deals: currentDeals(), tip: tipConfig(process.env, dbReady) });
  return json(req, res, 404, { error: 'not found' });
}

// ------------------------------------------------------------------ crew corrections
// Kept small and checked by hand before anything is used (server/review.mjs). Abuse limits:
// a hidden honeypot field, 6 a day per address (counted in memory by a salted hash, never
// stored), and Cloudflare Turnstile when TURNSTILE_SECRET is set.
const SALT = Math.random().toString(36);
const recent = new Map();   // hash -> [times]
// count: false only asks whether the limit is reached, without counting this request.
function limited(req, kind = 'fix', max = 6, count = true) {
  const ip = clientIp(req);   // CF-Connecting-IP only counts when the request really came through Cloudflare
  const k = kind + createHash('sha256').update(SALT + ip).digest('base64url').slice(0, 16);
  const now = Date.now(), list = (recent.get(k) || []).filter((t) => now - t < 864e5);
  if (recent.size > 5000) recent.clear();
  if (list.length >= max) return true;
  if (count) { list.push(now); recent.set(k, list); }
  return false;
}
async function readJson(req, max = 4096) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > max) throw Object.assign(new Error('too big'), { status: 413 }); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Object.assign(new Error('bad json'), { status: 400 }); }
}
async function turnstileOk(token, req) {
  const secret = process.env.TURNSTILE_SECRET;
  if (!secret) return true;
  if (typeof token !== 'string' || !token) return false;
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST',
      body: new URLSearchParams({ secret, response: token, remoteip: String(req.headers['cf-connecting-ip'] || '') }), signal: AbortSignal.timeout(8000) });
    return (await r.json()).success === true;
  } catch { return false; }
}
async function suggestion(req, res) {
  if (!dbReady) return json(req, res, 503, { error: 'Corrections are not available right now.' });
  const ct = req.headers['content-type'] || '';
  if (!/application\/json/.test(ct)) return json(req, res, 415, { error: 'JSON only' });
  let b;
  try { b = await readJson(req); } catch (e) { return json(req, res, e.status || 400, { error: e.message }); }
  if (b.website) return json(req, res, 200, { ok: true });   // honeypot: quietly ignore bots
  if (limited(req)) return json(req, res, 429, { error: 'Thanks! That’s plenty for today.' });
  if (!(await turnstileOk(b.turnstile, req))) return json(req, res, 403, { error: 'Please complete the check and try again.' });
  const { x, error } = cleanSuggestion(b);
  if (error) return json(req, res, 400, { error });
  const id = await addSuggestion(x);
  return json(req, res, 201, { ok: true, id });
}

// ------------------------------------------------------------------ site check-ins
// One tap from a crew on site, so no bot check: the phone must be near the site, each address
// gets 20 a day, and it takes 3 different phones to confirm anything (server/checkins.mjs).
let checkinCache = { at: 0, body: null };
async function checkin(req, res, path) {
  if (!dbReady) return json(req, res, 503, { error: 'Check-ins aren’t available right now.' });
  if (!/application\/json/.test(req.headers['content-type'] || '')) return json(req, res, 415, { error: 'JSON only' });
  let b;
  try { b = await readJson(req, 2048); } catch (e) { return json(req, res, e.status || 400, { error: e.message }); }
  if (path === '/api/checkins/note') {
    const id = Number(b.id), note = cleanNote(b.note);
    if (!Number.isInteger(id) || !phoneOk(b.phone)) return json(req, res, 400, { error: 'Please reload GoToRig and try again.' });
    if (!note) return json(req, res, 400, { error: 'Write a note first.' });
    if (limited(req, 'note', 20)) return json(req, res, 429, { error: 'Thanks! That’s plenty for today.' });
    if (!(await addNote(id, phoneHash(b.phone), note))) return json(req, res, 404, { error: 'That check-in can’t take a note any more.' });
    checkinCache.at = 0;
    return json(req, res, 200, { ok: true, note });
  }
  const { x, error } = cleanCheckin(b);
  if (error) return json(req, res, 400, { error });
  if (limited(req, 'checkin', 20)) return json(req, res, 429, { error: 'Thanks! That’s plenty for today.' });
  const { id, siteId } = await addCheckin(x);
  checkinCache.at = 0;
  const site = (await checkinSites()).find((s) => s.id === siteId) || null;
  return json(req, res, 201, { ok: true, id, site });
}

// ------------------------------------------------------------------ road map for route searches (server/roads.mjs)
// The phone asks here first; if this fails it asks OpenStreetMap itself, so an error is never fatal.
const roadsInflight = new Map();   // the same area asked for twice at once: one fetch
const overpassFetch = (url, opts) => fetch(url, { ...opts, headers: { 'User-Agent': 'GoToRig route search (https://gotorig.ca)' }, signal: AbortSignal.timeout(120000) });
async function roads(req, res) {
  if (!/application\/json/.test(req.headers['content-type'] || '')) return json(req, res, 415, { error: 'JSON only' });
  let b;
  try { b = await readJson(req, 1024); } catch (e) { return json(req, res, e.status || 400, { error: e.message }); }
  const ask = cleanRoadAsk(b);
  if (!ask) return json(req, res, 400, { error: 'That area is too big or not in Canada.' });
  if (limited(req, 'roads', 60)) return json(req, res, 429, { error: 'That’s a lot of route searches for one day.' });
  const k = JSON.stringify(ask);
  let job = roadsInflight.get(k);
  if (!job) {
    job = roadsFor(dbReady ? db() : null, ask, { fetchFn: overpassFetch }).finally(() => roadsInflight.delete(k));
    roadsInflight.set(k, job);
  }
  try {
    const { gz, cached } = await job;
    const body = /\bgzip\b/.test(req.headers['accept-encoding'] || '') ? Buffer.alloc(2048) : gunzipSync(gz);   // only its size is read when gz goes out
    return send(req, res, 200, body, TYPES['.json'], { 'Cache-Control': 'no-store', 'X-Gz': gz, 'X-Roads': cached ? 'cached' : 'fetched' });
  } catch (e) {
    console.error('roads:', e.cause?.message || e.message);
    return json(req, res, 503, { error: e.message });
  }
}

// ------------------------------------------------------------------ back up with email (server/restore.mjs)
// The link in the email always points at the real site (never the request's Host, which a sender can set).
const RESTORE_ORIGIN = /^https?:\/\/[a-z0-9.:-]+$/i.test(process.env.RESTORE_ORIGIN || '') ? process.env.RESTORE_ORIGIN : SITE;
const RESTORE_LIMITS = { start: 10, verify: 30, pull: 200, push: 600, delete: 10 };
async function restore(req, res, step) {
  if (!dbReady || !restoreReady()) return json(req, res, 503, { error: 'Email backup isn’t available right now.' });
  if (!/application\/json/.test(req.headers['content-type'] || '')) return json(req, res, 415, { error: 'JSON only' });
  let b;
  try { b = await readJson(req, step === 'push' ? BACKUP_MAX + 4096 : 2048); } catch (e) { return json(req, res, e.status || 400, { error: e.status === 413 ? 'That’s too much to back up.' : e.message }); }
  if (b.website) return json(req, res, 200, { ok: true });   // honeypot
  if (limited(req, 'restore-' + step, RESTORE_LIMITS[step])) return json(req, res, 429, { error: 'That’s plenty for today. Try again tomorrow.' });
  let r;
  try {
    if (step === 'start') r = await startRestore(b.email, RESTORE_ORIGIN);
    else if (step === 'verify') r = await verifyRestore(b.link != null ? { link: b.link } : { email: b.email, code: b.code });
    else if (step === 'pull') r = await pullBackup(b.token);
    else if (step === 'push') r = await pushBackup(b.token, b.base, b.data);
    else r = await deleteBackup(b.token);
  } catch (e) {
    console.error(`restore ${step}:`, e.message);
    return json(req, res, 502, { error: step === 'start' ? 'The email couldn’t be sent. Try again in a minute.' : 'Something went wrong. Try again in a minute.' });
  }
  const { status = 200, ...body } = r;
  return json(req, res, status, body);
}

// ------------------------------------------------------------------ launch news sign-ups (supporter bar)
async function signup(req, res) {
  if (!supporterConfig(process.env).on) return json(req, res, 404, { error: 'not found' });
  if (!/application\/json/.test(req.headers['content-type'] || '')) return json(req, res, 415, { error: 'JSON only' });
  if (!dbReady) return json(req, res, 503, { error: 'Sign-up isn’t available right now. Please try again later.' });
  let b;
  try { b = await readJson(req, 1024); } catch (e) { return json(req, res, e.status || 400, { error: e.message }); }
  if (b.website) return json(req, res, 200, { ok: true });   // honeypot
  const email = cleanEmail(b.email);
  if (!email) return json(req, res, 400, { error: 'That email address doesn’t look right.' });
  if (limited(req, 'signup')) return json(req, res, 429, { error: 'Thanks! That’s plenty for today.' });
  if (!(await turnstileOk(b.turnstile, req))) return json(req, res, 403, { error: 'Please complete the check and try again.' });
  await addSignup(email);
  return json(req, res, 201, { ok: true });   // the same answer whether or not it was already on the list
}

// Pro keys are checked here and remembered on the phone; nothing about the key is stored.
async function proCheck(req, res) {
  if (!proConfig()) return json(req, res, 404, { error: 'not found' });
  if (!/application\/json/.test(req.headers['content-type'] || '')) return json(req, res, 415, { error: 'JSON only' });
  let b;
  try { b = await readJson(req, 512); } catch (e) { return json(req, res, e.status || 400, { error: e.message }); }
  // Only wrong keys count (10 a day per connection), so a camp sharing one connection isn't locked out.
  if (limited(req, 'pro', 10, false)) return json(req, res, 429, { error: 'Too many wrong keys today. Try again tomorrow.' });
  const r = checkKey(process.env, b.key);
  if (!r.ok) limited(req, 'pro', 10);
  return json(req, res, 200, r.ok ? { ok: true } : { ok: false, error: r.error });
}

// A feature idea sent with a tip: the idea and its reference, nothing else. Links, emails and phone
// numbers are taken out, the same as check-in notes. Read in the ops logs, never shown in the app.
async function idea(req, res) {
  if (!tipConfig(process.env)) return json(req, res, 404, { error: 'not found' });
  if (!/application\/json/.test(req.headers['content-type'] || '')) return json(req, res, 415, { error: 'JSON only' });
  if (!dbReady) return json(req, res, 503, { error: 'Ideas can’t be saved right now.' });
  let b;
  try { b = await readJson(req, 2048); } catch (e) { return json(req, res, e.status || 400, { error: e.message }); }
  if (b.website) return json(req, res, 200, { ok: true });   // honeypot
  const text = cleanIdea(b.idea, 500);
  if (!ideaRefOk(b.ref) || !text) return json(req, res, 400, { error: 'Write your idea first.' });
  if (limited(req, 'idea', 10)) return json(req, res, 429, { error: 'Thanks! That’s plenty for today.' });
  await addIdea(b.ref, text);
  return json(req, res, 201, { ok: true });
}

// ------------------------------------------------------------------ link previews
const attr = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function origin(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'gotorig.ca').split(',')[0].trim();
  return `https://${/^[a-z0-9.:-]+$/i.test(host) ? host : 'gotorig.ca'}`;
}
function previewPage(req, res, { title, desc, hash }) {
  const o = origin(req), nonce = randomBytes(12).toString('base64');
  const target = `/${hash}`;
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${attr(title)} · GoToRig</title>
<meta name="description" content="${attr(desc)}">
<meta property="og:site_name" content="GoToRig"><meta property="og:type" content="website">
<meta property="og:title" content="${attr(title)}"><meta property="og:description" content="${attr(desc)}">
<meta property="og:image" content="${o}/icons/icon-512.png"><meta name="twitter:card" content="summary">
<meta http-equiv="refresh" content="0;url=${attr(target)}">
<script nonce="${nonce}">location.replace(${JSON.stringify(target).replace(/</g, '\\u003c')} + (location.hash.startsWith('#share=') ? location.hash : ''))</script>
</head><body style="background:#0f1115;color:#eef0f4;font:16px system-ui;padding:24px">
<p><a style="color:#ff7a1a" href="${attr(target)}">Open ${attr(title)} in GoToRig</a></p></body></html>`;
  send(req, res, 200, html, TYPES['.html'], { 'Cache-Control': 'public, max-age=300', 'X-Robots-Tag': 'noindex',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}' ${CF_ANALYTICS}; connect-src 'self'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'` });
}
// /r/<id> is the app itself, opened on that rig: a real page for search engines and link previews.
let indexCache = { mtime: 0, html: '' };
async function indexHtml() {
  const file = join(ROOT, 'index.html'), st = await stat(file);
  if (st.mtimeMs !== indexCache.mtime) indexCache = { mtime: st.mtimeMs, html: await readFile(file, 'utf8') };
  return indexCache.html;
}
async function rigPage(req, res, id) {
  const data = JSON.parse(await rigsPayload());
  const r = data.rigs.find((x) => x.id === id);
  const url = `${SITE}/r/${encodeURIComponent(id)}`;
  if (!r) {
    const html = appPage(await indexHtml(), { head: seoHead({ title: 'Rig not on the current list | GoToRig', desc: 'This rig isn’t on the current Alberta and BC rig lists. Search all active rigs on GoToRig.', url, noindex: true }), intro: null });
    return send(req, res, 404, html, TYPES['.html'], { 'Cache-Control': 'no-cache' });
  }
  const seo = rigSeo(r);
  const html = appPage(await indexHtml(), { head: seoHead({ title: seo.title, desc: seo.desc, url }), intro: seo.intro });
  send(req, res, 200, html, TYPES['.html'], { 'Cache-Control': 'no-cache' });
}
const server = createServer(async (req, res) => {
  try {
    let path, url;
    try { url = new URL(req.url, 'http://x'); path = decodeURIComponent(url.pathname); } catch { return json(req, res, 400, { error: 'bad url' }); }
    if (req.method === 'POST' && path === '/api/suggestions') return await suggestion(req, res);
    if (req.method === 'POST' && path === '/api/signup') return await signup(req, res);
    if (req.method === 'POST' && path === '/api/pro/check') return await proCheck(req, res);
    if (req.method === 'POST' && path === '/api/ideas') return await idea(req, res);
    if (req.method === 'POST' && /^\/api\/restore\/(start|verify|pull|push|delete)$/.test(path)) return await restore(req, res, path.slice(13));
    if (req.method === 'POST' && (path === '/api/checkins' || path === '/api/checkins/note')) return await checkin(req, res, path);
    if (req.method === 'POST' && path === '/api/roads') return await roads(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(req, res, 405, { error: 'method not allowed' }, { Allow: 'GET, HEAD' });
    // One address for search engines: the Railway one sends people to gotorig.ca (the API still answers there).
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
    if (host === 'gotorig.up.railway.app' && !path.startsWith('/api/')) { res.writeHead(301, { ...BASE_HEADERS, Location: SITE + req.url }); return res.end(); }
    if (path.startsWith('/api/')) return await api(req, res, path, url);
    if (path === '/robots.txt') return send(req, res, 200, ROBOTS, TYPES['.txt'], { 'Cache-Control': 'public, max-age=3600' });
    if (path === '/sitemap.xml') { const d = JSON.parse(await rigsPayload()); return send(req, res, 200, sitemapXml(d.rigs, d.generated), TYPES['.xml'], { 'Cache-Control': 'public, max-age=3600' }); }
    if (path === '/favicon.ico') return await serveStatic(req, res, '/icons/icon-192.png');
    const rig = path.match(/^\/r\/([A-Za-z0-9._-]{1,40})\/?$/);
    if (rig) return await rigPage(req, res, rig[1]);
    if (path === '/s' || path === '/s/') {
      const t = text(url.searchParams.get('t'), 80) || 'Shared site', l = text(url.searchParams.get('l'), 80);
      return previewPage(req, res, { title: t, desc: l ? `${l} · location, notes and route` : 'Location, notes and route', hash: '' });
    }
    return await serveStatic(req, res, path);
  } catch (e) {
    console.error(req.url, e);
    if (!res.headersSent) json(req, res, 500, { error: 'server error' }); else res.end();
  }
});

async function boot() {
  if (db()) {
    try { dbReady = await migrate(); console.log('database ready'); } catch (e) { console.error('database unavailable, serving bundled data:', e.message); }
  } else console.log('no DATABASE_URL: serving bundled data');
  server.listen(PORT, () => console.log(`GoToRig on :${PORT}`));
  // First deploy (or the cron service has stopped): fill the database now instead of waiting for the next run.
  if (dbReady && process.env.INGEST_ON_BOOT !== 'off') {
    const runs = await lastRuns(10).catch(() => []);
    const last = runs.find((r) => r.ok);
    if (!last || Date.now() - new Date(last.finished_at).getTime() > 12 * 3600e3) {
      console.log('no recent data in the database: ingesting now');
      runIngest().then((r) => { rigsCache.at = 0; console.log('boot ingest:', JSON.stringify(r)); });
    }
  }
}
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(); closeDb().finally(() => process.exit(0)); });
boot();
