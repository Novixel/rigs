// The two money ideas, both OFF until turned on in Railway (web service variables). Rig search,
// LSD/NTS lookup, Navigate and My sites stay free whatever these are set to.
//
// GoToRig Pro ($4.99 a month or $39.99 a year)
//   PRO_ENABLED=on        shows the Pro page and a small "GoToRig Pro" link (off when unset)
//   PRO_PRICE_MONTH=4.99  PRO_PRICE_YEAR=39.99   prices shown (CAD)
//   PRO_CHECKOUT_URL=https://…   the "Get Pro" button, e.g. a Stripe Payment Link. Unset: the page
//                         says Pro isn't for sale yet. Nothing here takes payments itself.
//   PRO_FEATURES=offline,alerts,cards,roads   which extras need Pro. EMPTY BY DEFAULT: turning Pro
//                         on takes nothing away until features are listed here.
//   PRO_SECRET=…          signs Pro keys (at least 16 characters; the ops service needs the same one)
//   PRO_REVOKED=id,id     keys to stop accepting
// There are no accounts. Someone who pays gets a Pro key by email (ops: OPS_PRO_ISSUE), and types
// it into the Pro page once; the phone remembers it.
//
// Local deal spots ($49 to $99 per area per month, sold by hand to shops near the rigs)
//   DEALS_ENABLED=on      shows deals (off when unset)
//   DEALS_JSON=[…]        the deals, changeable in Railway without a deploy, e.g.
//     [{"id":"gp-boots","area":"grande-prairie","category":"boots","shop":"Peace Country Boots",
//       "title":"20% off insulated boots","text":"This week, show the app at the till","link":"https://…",
//       "until":"2027-02-28"}]
// The phone picks the deal from the area on its own screen (public/deals.js), so nothing about where
// anyone is goes anywhere. One card, marked Sponsored, below a rig's details: never on the map or
// the Navigate bar, never a pop-up. No ad network, no tracking, no click counting.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { DEAL_AREAS, DEAL_CATEGORIES, isoDay } from '../public/deals.js';

const ON = /^(1|on|true|yes)$/i;
const isOn = (v) => ON.test(String(v ?? '').trim());
const str = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '');

/** What Pro can unlock. Each is free unless listed in PRO_FEATURES. */
export const PRO_EXTRAS = {
  offline: 'Save routes for offline: map tiles along the way, for when there’s no signal',
  alerts: 'Rig-move alerts: know when a saved rig goes to a new well',
  cards: 'Shared site cards: send a site, its route and notes to the crew',
  roads: 'Lease-road check: Alberta access roads on the map for the last mile',
};

const price = (v, dflt) => (/^\d{1,3}(\.\d{2})?$/.test(String(v ?? '').trim()) ? String(v).trim() : dflt);
const https = (v) => { const s = String(v || '').trim(); return /^https:\/\/[^\s"'<>]+$/i.test(s) && s.length <= 300 ? s : null; };

/** Pro settings for /api/config, or null while Pro is off. */
export function proConfig(env = process.env) {
  if (!isOn(env.PRO_ENABLED)) return null;
  const features = [...new Set(String(env.PRO_FEATURES || '').split(/[,\s]+/).map((f) => f.trim().toLowerCase()).filter((f) => f in PRO_EXTRAS))];
  return {
    on: true,
    month: price(env.PRO_PRICE_MONTH, '4.99'),
    year: price(env.PRO_PRICE_YEAR, '39.99'),
    checkout: https(env.PRO_CHECKOUT_URL),
    features,
    keys: proSecret(env) != null,   // can keys be checked?
  };
}

// ------------------------------------------------------------------ Pro keys
// GTR-<id>-<expiry day, base 36>-<signature>. No name or email inside: just a random id (so one
// key can be revoked) and the last day it works.
const proSecret = (env) => (String(env.PRO_SECRET || '').length >= 16 ? String(env.PRO_SECRET) : null);
const sign = (secret, body) => createHmac('sha256', secret).update(body).digest('hex').slice(0, 12).toUpperCase();

/** A new Pro key good for `days` days. */
export function issueKey(secret, days, now = Date.now()) {
  if (!secret || String(secret).length < 16) throw new Error('PRO_SECRET must be at least 16 characters');
  if (!(days > 0 && days <= 3700)) throw new Error('days must be 1 to 3700');
  const id = randomBytes(4).toString('hex').toUpperCase();
  const exp = (Math.floor(now / 864e5) + Math.ceil(days)).toString(36).toUpperCase();
  const body = `${id}-${exp}`;
  return { key: `GTR-${body}-${sign(secret, body)}`, id, until: isoDay(Number.parseInt(exp, 36) * 864e5) };
}

/** Check a Pro key: { ok, id, until } or { ok: false, error }. */
export function checkKey(env, key, now = Date.now()) {
  const secret = proSecret(env);
  if (!secret) return { ok: false, error: 'Pro keys aren’t set up yet.' };
  const m = /^GTR-([0-9A-F]{8})-([0-9A-Z]{1,6})-([0-9A-F]{12})$/.exec(String(key || '').trim().toUpperCase());
  if (!m) return { ok: false, error: 'That doesn’t look like a Pro key.' };
  const [, id, exp, sig] = m;
  const want = Buffer.from(sign(secret, `${id}-${exp}`)), got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, error: 'That key isn’t right. Check it against your email.' };
  if (String(env.PRO_REVOKED || '').toUpperCase().split(/[,\s]+/).includes(id)) return { ok: false, error: 'That key has been turned off.' };
  const expDay = Number.parseInt(exp, 36);
  if (expDay < Math.floor(now / 864e5)) return { ok: false, error: 'That key has run out.' };
  return { ok: true, id, until: isoDay(expDay * 864e5) };
}

/** "12 months", "1 year", "30 days", "6m" → days, or null. */
export function parseLength(text) {
  const m = /^\s*(\d{1,3})\s*(d|days?|m|months?|y|years?)\s*$/i.exec(String(text || ''));
  if (!m) return null;
  const n = +m[1], u = m[2][0].toLowerCase();
  const days = u === 'd' ? n : u === 'm' ? Math.round(n * 30.44) + 1 : n * 366;
  return days > 0 && days <= 3700 ? days : null;
}

// ------------------------------------------------------------------ deal spots
/** A clean deal, or null when it isn't fit to show. */
export function cleanDeal(d) {
  if (!d || typeof d !== 'object') return null;
  const id = str(d.id, 40), area = str(d.area, 40), category = str(d.category, 20).toLowerCase();
  const title = str(d.title, 60), text = str(d.text, 140), shop = str(d.shop, 60), link = str(d.link, 300);
  if (!/^[a-z0-9-]{1,40}$/i.test(id) || !(area in DEAL_AREAS) || !DEAL_CATEGORIES.includes(category) || !title || !shop) return null;
  if (!/^(https:\/\/[^\s"'<>]+|tel:\+?[0-9 ()-]{7,20}|mailto:[^\s"'<>]+)$/i.test(link)) return null;
  const date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
  const image = str(d.image, 120);
  return {
    id, area, category, title, text, shop, link,
    image: /^deals\/[a-z0-9._-]+\.(png|jpe?g|webp|svg)$/i.test(image) ? image : null,   // our own files only
    from: date(d.from), until: date(d.until),
  };
}

/** The deals for /api/config: null while deals are off; else the clean, current ones. */
export function currentDeals(env = process.env, now = Date.now()) {
  if (!isOn(env.DEALS_ENABLED)) return null;
  let list = [];
  try { list = JSON.parse(env.DEALS_JSON || '[]'); } catch { list = []; }
  const today = isoDay(now), seen = new Set();
  return (Array.isArray(list) ? list : []).map(cleanDeal)
    .filter((d) => d && !seen.has(d.id) && seen.add(d.id) && (!d.until || d.until >= today))
    .slice(0, 200);
}
