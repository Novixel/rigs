// Site check-ins (public/checkin.js has the rules): what crews on site say a site is doing.
//   POST /api/checkins        { site: { lat, lon, rigId?, label? }, me: { lat, lon }, status, phone }
//   POST /api/checkins/note   { id, phone, note }   a note on your own check-in, within a day of it
//   GET  /api/checkins        every site reported on in the last 60 days, with its status and notes
// "phone" is a random id the phone made for itself; only a hash of it is kept, to count different
// phones. The phone's own position is used to check it is near the site and is not kept.
import { createHash } from 'node:crypto';
import { db } from './db.mjs';
import { STATUSES, siteStatus, MATCH_M, NEAR_M, metresApart, cleanNote, CONFIRM } from '../public/checkin.js';

const text = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '');
const coord = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
const point = (p) => { const lat = coord(p?.lat, 48, 61), lon = coord(p?.lon, -140, -109); return lat == null || lon == null ? null : { lat, lon }; };
export const phoneHash = (id) => createHash('sha256').update('gotorig-checkin|' + id).digest('base64url').slice(0, 22);
const phoneOk = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(v);

/** { x } a clean check-in, or { error } a message for the person who sent it. */
export function cleanCheckin(b) {
  const site = point(b?.site), me = point(b?.me);
  if (!site) return { error: 'That spot isn’t in Alberta or BC.' };
  if (!me) return { error: 'Your location is needed to check in.' };
  if (!Object.hasOwn(STATUSES, b.status)) return { error: 'Pick drilling, completion or unknown.' };
  if (!phoneOk(b.phone)) return { error: 'Please reload GoToRig and try again.' };
  if (metresApart(site, me) > NEAR_M) return { error: 'You need to be at the site to check in.' };
  return { x: { site: { ...site, rigId: text(b.site.rigId, 40) || null, label: text(b.site.label, 80) }, status: b.status, phone: phoneHash(b.phone) } };
}

/** The site this report is about: one already reported within MATCH_M (the same rig: a bit further), else a new one. */
async function siteFor(c, s) {
  const dLat = 1500 / 111320, dLon = dLat / Math.cos(s.lat * Math.PI / 180);
  const rows = (await c.query(`select id, lat, lon, rig_id from checkin_sites
    where lat between $1 and $2 and lon between $3 and $4`, [s.lat - dLat, s.lat + dLat, s.lon - dLon, s.lon + dLon])).rows;
  let best = null, bd = Infinity;
  for (const r of rows) {
    const m = metresApart(s, r), reach = s.rigId && r.rig_id === s.rigId ? 1500 : MATCH_M;
    if (m <= reach && m < bd) { bd = m; best = r; }
  }
  if (best) {
    if (s.rigId && !best.rig_id) await c.query('update checkin_sites set rig_id = $2 where id = $1', [best.id, s.rigId]);
    return best.id;
  }
  return (await c.query('insert into checkin_sites (lat, lon, rig_id, label) values ($1, $2, $3, $4) returning id',
    [Math.round(s.lat * 1e5) / 1e5, Math.round(s.lon * 1e5) / 1e5, s.rigId, s.label])).rows[0].id;
}

/** Store a check-in. The same phone saying the same thing again within 6 hours isn't stored twice. */
export async function addCheckin(x) {
  const c = await db().connect();
  try {
    await c.query('begin');
    await c.query('lock table checkin_sites in share row exclusive mode');   // two phones on a new site at once: one site
    const siteId = await siteFor(c, x.site);
    const same = (await c.query(`select id from checkins where site_id = $1 and phone = $2 and status = $3
      and created_at > now() - interval '6 hours' order by id desc limit 1`, [siteId, x.phone, x.status])).rows[0];
    const id = same ? same.id : (await c.query('insert into checkins (site_id, status, phone) values ($1, $2, $3) returning id',
      [siteId, x.status, x.phone])).rows[0].id;
    await c.query('commit');
    return { id, siteId };
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally { c.release(); }
}

/** Add a note to your own check-in (within a day of it). True when saved. */
export async function addNote(id, phone, note) {
  return (await db().query(`update checkins set note = $3 where id = $1 and phone = $2 and created_at > now() - interval '1 day'`,
    [id, phone, note])).rowCount === 1;
}
export { cleanNote, phoneOk };

/** Every site reported on in the last 60 days: { id, lat, lon, label, rigId, status..., notes }. */
export async function checkinSites(now = Date.now()) {
  const rows = (await db().query(`select s.id, s.lat, s.lon, s.label, s.rig_id, s.admin_status, s.admin_at, c.id as cid, c.status, c.phone, c.note, c.hidden, c.created_at
    from checkin_sites s join checkins c on c.site_id = s.id
    where s.id in (select site_id from checkins where created_at > now() - interval '60 days')
    order by s.id, c.created_at desc limit 20000`)).rows;
  const sites = new Map();
  for (const r of rows) {
    let s = sites.get(r.id);
    if (!s) sites.set(r.id, s = { id: r.id, lat: r.lat, lon: r.lon, label: r.label, rigId: r.rig_id, reports: [], notes: [], admin: r.admin_at ? { status: r.admin_status, at: r.admin_at.getTime() } : null });
    const at = r.created_at.getTime();
    s.reports.push({ status: r.status, phone: r.phone, at });
    if (r.note && !r.hidden && s.notes.length < 3 && now - at < 60 * 864e5) s.notes.push({ id: r.cid, text: r.note, status: r.status, at });
  }
  // An admin's confirmation stands until a crew reports something newer.
  return [...sites.values()].map(({ reports, admin, ...s }) => ({ ...s, ...(admin && admin.at >= reports[0].at
    ? { status: admin.status, state: 'confirmed', phones: CONFIRM, at: admin.at, last: null, byAdmin: true } : siteStatus(reports, now)) }));
}

/** Recent notes, for the ops job's log (to spot one that should come down). */
export async function recentNotes(n = 30) {
  return (await db().query(`select c.id, c.note, c.hidden, c.created_at, s.label from checkins c join checkin_sites s on s.id = c.site_id
    where c.note <> '' order by c.id desc limit $1`, [n])).rows;
}
export async function hideNotes(ids) {
  if (!ids.length) return 0;
  return (await db().query('update checkins set hidden = true where id = any($1::int[])', [ids])).rowCount;
}
