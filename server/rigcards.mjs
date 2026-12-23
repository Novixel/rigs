// Rig cards (public/rigcard.js has the rules): an information sheet for every rig, built from
//   - the regulator's reports (rig_reports: every report ever seen, so history goes past the 60-day lists),
//   - check-in notes crews left near the rig (checkins, links, emails and phone numbers already taken out),
//   - what the site's card says (rig_cards: consultant and toolpush names, directions in, site notes).
// A card belongs to a site. When the rig moves, a new card starts for the new site and the old one
// stays with the old site in the rig's history.
import { db } from './db.mjs';
import { siteHistory, cardAt, SAME_SITE_M } from '../public/rigcard.js';
import { metresApart } from '../public/checkin.js';

const FIELDS = ['consultant', 'toolpush', 'directions', 'notes'];
const pub = (c) => (c ? { id: c.id, consultant: c.consultant, toolpush: c.toolpush, directions: c.directions, notes: c.notes, updatedAt: c.updated_at.toISOString() } : null);
const filled = (c) => c && FIELDS.some((k) => c[k]);

/** Everything known about where the rig has been: its reports, plus the current list entry (which may not be saved yet). */
async function reportsFor(rig) {
  const rows = (await db().query(`select date, activity, well, loc, lat, lon, operator from rig_reports
    where rig_id = $1 and lat is not null order by date desc limit 3000`, [rig.id])).rows;
  return [rig, ...(rig.history || []), ...rows];
}

/** Check-in notes near p (or at a check-in site tied to this rig), newest first, from the last year. */
async function notesNear(rigId, points) {
  if (!points.length) return [];
  const dLat = 2000 / 111320;
  const ors = points.map((_, i) => `(s.lat between $${i * 4 + 2} and $${i * 4 + 3} and s.lon between $${i * 4 + 4} and $${i * 4 + 5})`).join(' or ');
  const args = [rigId];
  for (const p of points) { const dLon = dLat / Math.cos(p.lat * Math.PI / 180); args.push(p.lat - dLat, p.lat + dLat, p.lon - dLon, p.lon + dLon); }
  return (await db().query(`select c.id, c.note, c.created_at, s.lat, s.lon, s.rig_id from checkins c join checkin_sites s on s.id = c.site_id
    where c.note <> '' and not c.hidden and c.created_at > now() - interval '365 days' and (s.rig_id = $1 or ${ors})
    order by c.id desc limit 60`, args)).rows;
}

/**
 * The card for a rig on the current list (its record from /api/rigs, crew corrections applied).
 * { id, site: { loc, lat, lon, from, card, notes, lastNames }, earlier: [{ loc, lat, lon, from, to, wells, operator, card, notes }], firstSeen }
 */
export async function rigCard(rig) {
  const p = db();
  const here = { lat: rig.lat, lon: rig.lon };
  const sites = siteHistory(await reportsFor(rig));
  // The current site is wherever the rig is now (a crew correction can move it off the reported spot).
  if (!sites.length || metresApart(sites[0], here) > SAME_SITE_M) sites.unshift({ loc: rig.loc || '', lat: rig.lat, lon: rig.lon, from: rig.date, to: rig.date, wells: rig.well ? [rig.well] : [], operator: rig.operator || '', reports: 1 });
  const [cur, ...earlier] = sites.slice(0, 31);
  cur.lat = rig.lat; cur.lon = rig.lon;
  if (!cur.operator) cur.operator = rig.operator || '';
  const cards = (await p.query('select * from rig_cards where rig_id = $1 order by updated_at desc limit 100', [rig.id])).rows;
  const notes = await notesNear(rig.id, [cur, ...earlier.slice(0, 10)]);
  const used = new Set();
  const take = (site) => {
    const c = cardAt(cards.filter((x) => !used.has(x.id)), site);
    if (c) used.add(c.id);
    return c;
  };
  const notesFor = (site, isCur) => notes.filter((n) => (isCur && n.rig_id === rig.id && metresApart(n, site) <= 3000) || metresApart(n, site) <= SAME_SITE_M)
    .slice(0, isCur ? 8 : 3).map((n) => ({ id: n.id, text: n.note, at: n.created_at.toISOString() }));
  const curCard = take(cur);
  // A new site has no card yet: show the last names written down, marked as from the last site.
  // Field by field: a name the current card is missing comes from the latest earlier card that has it.
  const lastNames = {};
  for (const k of ['consultant', 'toolpush']) {
    if (curCard?.[k]) continue;
    const prev = cards.find((c) => c.id !== curCard?.id && c[k]);
    if (prev) lastNames[k] = prev[k], lastNames.loc ??= prev.loc, lastNames.at ??= prev.updated_at.toISOString();
  }
  const site = { loc: cur.loc, lat: cur.lat, lon: cur.lon, from: cur.from, operator: cur.operator, wells: cur.wells, card: pub(curCard), notes: notesFor(cur, true),
    lastNames: lastNames.loc != null ? lastNames : null };
  const out = earlier.map((s) => {
    const c = take(s);
    return { loc: s.loc, lat: s.lat, lon: s.lon, from: s.from, to: s.to, wells: s.wells, operator: s.operator, card: filled(c) ? pub(c) : null, notes: notesFor(s, false) };
  });
  const first = (await p.query('select first_seen from rigs where id = $1', [rig.id])).rows[0];
  return { id: rig.id, site, earlier: out, firstSeen: first?.first_seen?.toISOString() || null };
}

/**
 * Save a card edit (x from cleanCard). cardId: a card of this rig to correct (an earlier site's);
 * otherwise the card for the rig's current site (made when there isn't one). Returns the card, or null
 * when cardId isn't one of this rig's cards.
 */
export async function saveCard(rig, x, cardId = null) {
  const c = await db().connect();
  try {
    await c.query('begin');
    let card;
    if (cardId != null) {
      card = (await c.query('select * from rig_cards where id = $1 and rig_id = $2 for update', [cardId, rig.id])).rows[0];
      if (!card) { await c.query('rollback'); return null; }
    } else {
      card = cardAt((await c.query('select * from rig_cards where rig_id = $1 for update', [rig.id])).rows, rig);
      if (!card) {
        card = (await c.query(`insert into rig_cards (rig_id, lat, lon, loc) values ($1, $2, $3, $4) returning *`,
          [rig.id, Math.round(rig.lat * 1e5) / 1e5, Math.round(rig.lon * 1e5) / 1e5, rig.loc || ''])).rows[0];
      }
    }
    const keys = Object.keys(x).filter((k) => FIELDS.includes(k) && x[k] !== card[k]);
    if (keys.length) {
      const before = Object.fromEntries(keys.map((k) => [k, card[k]])), after = Object.fromEntries(keys.map((k) => [k, x[k]]));
      card = (await c.query(`update rig_cards set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1 returning *`,
        [card.id, ...keys.map((k) => x[k])])).rows[0];
      await c.query('insert into rig_card_edits (card_id, before, after) values ($1, $2, $3)', [card.id, JSON.stringify(before), JSON.stringify(after)]);
    }
    await c.query('commit');
    return pub(card);
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally { c.release(); }
}

/** For the ops log: the latest card edits. */
export async function recentCardEdits(n = 20) {
  return (await db().query(`select e.id, e.at, e.after, c.rig_id, c.loc from rig_card_edits e join rig_cards c on c.id = e.card_id
    order by e.id desc limit $1`, [n])).rows;
}
