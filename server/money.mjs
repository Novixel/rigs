// The two money ideas, both OFF until turned on in Railway (web service variables). Rig search,
// LSD/NTS lookup, Navigate and My sites stay free whatever these are set to.
//
// GoToRig Pro: pay once (no subscription). Pro takes the ads off (the ad slot, deal spots and the
// Railway card) and opens every extra listed in PRO_FEATURES.
//   PRO_ENABLED=on        shows the Pro page and a small "GoToRig Pro" link (off when unset)
//   PRO_PRICE=14.99       the one-time price shown, CAD (14.99 when unset: a placeholder, not decided)
//   PRO_CHECKOUT_URL=https://…   the "Get Pro" button, e.g. a Stripe Payment Link. Unset: the page
//                         says Pro isn't for sale yet. Nothing here takes payments itself.
//   PRO_FEATURES=offline,alerts,cards,roads   which extras need Pro. EMPTY BY DEFAULT: turning Pro
//                         on takes nothing away until features are listed here.
//   PRO_SECRET=…          signs Pro keys (at least 16 characters; the ops service needs the same one)
//   PRO_REVOKED=id,id     keys to stop accepting (a refund, a key posted online)
// There are no accounts. Someone who pays gets a Pro key by email (ops: OPS_PRO_ISSUE). It never
// runs out, and works on any phone it's typed into; each phone remembers it.
//
// Tips: any amount, with an optional "what would you like added?" box. Kept out of the way on
// purpose: no bar, no prompt, only a small link at the bottom of the Pro page and in the footer's
// fine print, and its own page at gotorig.ca/#tip.
//   TIP_URL=https://…     the tip link, e.g. a Stripe Payment Link where the customer picks the
//                         amount (minimum $1). Unset: no tip link anywhere.
// An idea is stored (table ideas) with a short reference like "idea-k3x9q2" that also goes on the
// tip link (Stripe: client_reference_id), so a tip and its idea can be matched up. The ops job
// prints the latest ideas.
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

export const PRO_PRICE = '14.99';   // placeholder: no price decided yet; set PRO_PRICE
const price = (v, dflt) => (/^\d{1,3}(\.\d{2})?$/.test(String(v ?? '').trim()) ? String(v).trim() : dflt);
const https = (v) => { const s = String(v || '').trim(); return /^https:\/\/[^\s"'<>]+$/i.test(s) && s.length <= 300 ? s : null; };

/** Pro settings for /api/config, or null while Pro is off. */
export function proConfig(env = process.env) {
  if (!isOn(env.PRO_ENABLED)) return null;
  const features = [...new Set(String(env.PRO_FEATURES || '').split(/[,\s]+/).map((f) => f.trim().toLowerCase()).filter((f) => f in PRO_EXTRAS))];
  return {
    on: true,
    price: price(env.PRO_PRICE, PRO_PRICE),   // once, CAD
    checkout: https(env.PRO_CHECKOUT_URL),
    features,
    keys: proSecret(env) != null,   // can keys be checked?
  };
}

// ------------------------------------------------------------------ Pro keys
// GTR-<id>-<signature>. No name, email or end date inside: a random id (so one key can be turned
// off with PRO_REVOKED) and a signature only the server can make. Pro is paid once, so keys never run out.
const proSecret = (env) => (String(env.PRO_SECRET || '').length >= 16 ? String(env.PRO_SECRET) : null);
const sign = (secret, body) => createHmac('sha256', secret).update('pro-once|' + body).digest('hex').slice(0, 12).toUpperCase();

/** A new Pro key. */
export function issueKey(secret) {
  if (!secret || String(secret).length < 16) throw new Error('PRO_SECRET must be at least 16 characters');
  const id = randomBytes(4).toString('hex').toUpperCase();
  return { key: `GTR-${id}-${sign(secret, id)}`, id };
}

/** Check a Pro key: { ok, id } or { ok: false, error }. */
export function checkKey(env, key) {
  const secret = proSecret(env);
  if (!secret) return { ok: false, error: 'Pro keys aren’t set up yet.' };
  const m = /^GTR-([0-9A-F]{8})-([0-9A-F]{12})$/.exec(String(key || '').trim().toUpperCase());
  if (!m) return { ok: false, error: 'That doesn’t look like a Pro key.' };
  const [, id, sig] = m;
  const want = Buffer.from(sign(secret, id)), got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, error: 'That key isn’t right. Check it against your email.' };
  if (String(env.PRO_REVOKED || '').toUpperCase().split(/[,\s]+/).includes(id)) return { ok: false, error: 'That key has been turned off.' };
  return { ok: true, id };
}

/** OPS_PRO_ISSUE ("1", "3") → how many keys to make (1 to 20), or null. */
export function keyCount(text) {
  const m = /^\s*(\d{1,2})\s*$/.exec(String(text ?? ''));
  return m && +m[1] >= 1 && +m[1] <= 20 ? +m[1] : null;
}

// ------------------------------------------------------------------ tips and feature ideas
/** Tip settings for /api/config, or null while there's no tip link. ideas: can ideas be stored now? */
export function tipConfig(env = process.env, dbReady = false) {
  const url = https(env.TIP_URL);
  return url ? { url, ideas: !!dbReady } : null;
}
export { ideaRefOk, tipLink } from '../public/tip.js';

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
