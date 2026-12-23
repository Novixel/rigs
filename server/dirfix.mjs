// "Were the directions right?" (rules in public/dirfix.js) and the routes GoToRig publishes.
//   POST /api/dirs                { site, me, ok, issue?, text?, phone }  a crew's answer, at the site
//   GET  /api/dirs?lat=&lon=      what's known about the directions to that spot: crews who said they
//                                 were right, confirmed problems (3 phones, or an admin), and the
//                                 GoToRig route there if an admin published one
// Pending problems (fewer than 3 phones) are only shown to admins, who can approve or reject them.
import { db } from './db.mjs';
import { dirSummary, MATCH_M, DIR_DAYS } from '../public/dirfix.js';
import { metresApart, cleanNote } from '../public/checkin.js';
import { phoneHash } from './checkins.mjs';
import { looksLikeCode } from '../public/rigcard.js';

const box = (lat, lon, m) => { const d = m / 111320; return [lat - d, lat + d, lon - d / Math.cos(lat * Math.PI / 180), lon + d / Math.cos(lat * Math.PI / 180)]; };
const since = () => new Date(Date.now() - DIR_DAYS * 864e5);
const row = (r) => ({ id: r.id, ok: r.ok, issue: r.issue, text: r.text, phone: r.phone, status: r.status, at: r.created_at.getTime() });

/** Store an answer (x from cleanDirReport). The same phone, spot and answer again within 30 days updates the first one. */
export async function addDirReport(x, phone) {
  const p = db(), [a, b, c, d] = box(x.site.lat, x.site.lon, MATCH_M);
  const mine = (await p.query(`select id, lat, lon from dir_reports where phone = $1 and ok = $2 and issue = $3
    and lat between $4 and $5 and lon between $6 and $7 and created_at > now() - interval '30 days' order by id desc`,
  [phone, x.ok, x.issue, a, b, c, d])).rows.find((r) => metresApart(r, x.site) <= MATCH_M);
  if (mine) {
    await p.query("update dir_reports set text = $2, created_at = now(), status = case when status = 'rejected' then 'pending' else status end where id = $1", [mine.id, x.text]);
    return mine.id;
  }
  return (await p.query(`insert into dir_reports (lat, lon, rig_id, phone, ok, issue, text) values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [Math.round(x.site.lat * 1e5) / 1e5, Math.round(x.site.lon * 1e5) / 1e5, x.site.rigId, phone, x.ok, x.issue, x.text])).rows[0].id;
}
export { phoneHash };

async function reportsNear(lat, lon) {
  const [a, b, c, d] = box(lat, lon, MATCH_M);
  return (await db().query(`select * from dir_reports where lat between $1 and $2 and lon between $3 and $4
    and created_at > $5`, [a, b, c, d, since()])).rows.filter((r) => metresApart(r, { lat, lon }) <= MATCH_M);
}

/** The route an admin published for this spot (within MATCH_M), or null. */
export async function routeNear(lat, lon) {
  const [a, b, c, d] = box(lat, lon, MATCH_M);
  const rows = (await db().query('select * from place_routes where lat between $1 and $2 and lon between $3 and $4', [a, b, c, d])).rows;
  let best = null, bd = Infinity;
  for (const r of rows) { const m = metresApart(r, { lat, lon }); if (m <= MATCH_M && m < bd) { bd = m; best = r; } }
  return best && { id: best.id, lat: best.lat, lon: best.lon, label: best.label, directions: best.directions, steps: best.steps || [], updatedAt: best.updated_at.toISOString() };
}

/** GET /api/dirs: public view (confirmed problems only; nobody's phone hash ever leaves the server). */
export async function dirsNear(lat, lon, { admin = false } = {}) {
  const s = dirSummary((await reportsNear(lat, lon)).map(row));
  const issues = s.issues.filter((i) => admin || i.state === 'confirmed').map(({ ids, ...i }) => (admin ? { ...i, ids } : i));
  return { right: s.right, issues, route: await routeNear(lat, lon) };
}

/** For the admins' review list: every spot with problems still waiting (newest first). */
export async function pendingDirs() {
  const rows = (await db().query(`select * from dir_reports where not ok and status = 'pending'
    and created_at > $1 order by id desc limit 500`, [since()])).rows;
  const spots = [];
  for (const r of rows) {
    let s = spots.find((x) => metresApart(x, r) <= MATCH_M);
    if (!s) spots.push(s = { lat: r.lat, lon: r.lon, rigId: r.rig_id, rows: [] });
    s.rows.push(r);
  }
  return spots.slice(0, 40).map((s) => ({ lat: s.lat, lon: s.lon, rigId: s.rigId,
    issues: dirSummary(s.rows.map(row)).issues.filter((i) => i.state === 'pending') })).filter((s) => s.issues.length);
}

/** Approve (takes effect now) or reject reports by id. Returns how many changed. */
export async function decideDirs(ids, decision) {
  const list = (Array.isArray(ids) ? ids : []).filter((n) => Number.isInteger(n) && n > 0).slice(0, 200);
  if (!list.length || !['approve', 'reject'].includes(decision)) return 0;
  return (await db().query(`update dir_reports set status = $2, decided_at = now() where id = any($1::int[])`,
    [list, decision === 'approve' ? 'approved' : 'rejected'])).rowCount;
}

/** A route an admin publishes (or changes) for a spot: { lat, lon, rigId?, label, directions, steps }. { route } or { error }. */
export async function saveRoute(a) {
  const lat = +a.lat, lon = +a.lon;
  if (!(lat >= 48 && lat <= 61 && lon >= -140 && lon <= -109)) return { error: 'That spot isn’t in Alberta or BC.' };
  const texts = [a.label, a.directions, ...(Array.isArray(a.steps) ? a.steps.map((s) => s?.text) : [])];
  if (texts.some((t) => typeof t === 'string' && looksLikeCode(t))) return { error: 'No gate codes or lock combos in routes.' };
  const steps = (Array.isArray(a.steps) ? a.steps : []).slice(0, 40).map((s) => ({
    text: cleanNote(s?.text, 300), km: Number.isFinite(s?.km) && s.km >= 0 && s.km < 5000 ? s.km : null,
    lat: Number.isFinite(s?.lat) ? s.lat : null, lon: Number.isFinite(s?.lon) ? s.lon : null })).filter((s) => s.text);
  const label = cleanNote(a.label, 80), directions = cleanNote(a.directions, 2000);
  if (!steps.length && !directions) return { error: 'Add some directions or steps first.' };
  const old = await routeNear(lat, lon);
  const rigId = typeof a.rigId === 'string' && /^[A-Za-z0-9._-]{1,40}$/.test(a.rigId) ? a.rigId : null;
  const r = old
    ? (await db().query('update place_routes set label = $2, directions = $3, steps = $4, rig_id = coalesce($5, rig_id), updated_at = now() where id = $1 returning id', [old.id, label, directions, JSON.stringify(steps), rigId])).rows[0]
    : (await db().query('insert into place_routes (lat, lon, rig_id, label, directions, steps) values ($1, $2, $3, $4, $5, $6) returning id',
      [Math.round(lat * 1e5) / 1e5, Math.round(lon * 1e5) / 1e5, rigId, label, directions, JSON.stringify(steps)])).rows[0];
  return { route: await routeNear(lat, lon), id: r.id };
}
export async function removeRoute(id) { return (await db().query('delete from place_routes where id = $1', [id])).rowCount; }
