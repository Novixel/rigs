// Admin powers, each one locked to a passkey (WebAuthn, unlocked with the phone's fingerprint).
//
// Every admin action is its own passkey sign-in: the phone signs a fresh one-time challenge that is
// tied to that exact action, so a signature can't be reused for anything else, and there is no
// session or cookie to steal. Nothing here answers anyone else: every refusal looks like a plain 404.
//
//   POST /api/k/o  { for: 'act', action, args }     -> sign-in options (a challenge tied to the action)
//                  { for: 'reg', code }             -> passkey creation options (setup or invite code)
//   POST /api/k/a  { action, args, credential }     -> does the action once the passkey checks out
//   POST /api/k/r  { code, credential }             -> stores a new passkey
//
// People and roles live in the database (table admins): the owner (Tristan) can do everything and
// can invite or remove admins; an admin can do everything except manage admins. Each passkey
// belongs to one person.
//
// The owner's first passkey: set ADMIN_SETUP_CODE (24+ characters, in Railway only, never in the
// repo). A code works once. Lost phone: set a new code and ADMIN_SETUP_REPLACE=1, register the new
// phone, and the owner's other passkeys are removed. The ops job can also list and remove passkeys
// (OPS_ADMIN_KEYS). An admin joins with a one-time invite code the owner makes in the app (7 days).
//
// What's kept: per person a label the owner picks and their role; per passkey its id, public key and
// counter, and when it was added and last used. No names unless the owner types one, no contact details.
import { createHash, timingSafeEqual, randomBytes } from 'node:crypto';
import { db, kvStore } from './db.mjs';
import { verifyRegistration, verifyAssertion, newChallenge, b64u } from './passkey.mjs';
import { SITE } from './web.mjs';
import { cleanCard } from '../public/rigcard.js';
import { cleanNote, STATUSES } from '../public/checkin.js';
import { rigCard, saveCard } from './rigcards.mjs';
import { pendingDirs, decideDirs, saveRoute, removeRoute, dirsNear } from './dirfix.mjs';
import { decide, listSuggestions } from './review.mjs';

const sha = (s) => createHash('sha256').update(s).digest();
const NOT_FOUND = { status: 404, body: { error: 'not found' } };
const challenges = new Map();   // challenge -> { kind, bind, exp }
const CHALLENGE_MS = 3 * 60e3;
let wrongCodes = 0;             // since boot: setup and invites stop working after too many wrong codes

/** Where passkeys may be used: ADMIN_ORIGIN (comma list) or gotorig.ca. The passkey's site is the first one's host. */
export function adminSite(env = process.env) {
  const origins = String(env.ADMIN_ORIGIN || SITE).split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
  return { origins, rpId: new URL(origins[0]).hostname };
}
const bindOf = (action, args) => b64u(sha(JSON.stringify([String(action), args ?? null])));
function issue(kind, bind) {
  const now = Date.now();
  for (const [k, v] of challenges) if (v.exp < now) challenges.delete(k);
  if (challenges.size > 200) return null;   // someone hammering this: nothing for anyone for a few minutes
  const c = newChallenge();
  challenges.set(c, { kind, bind, exp: now + CHALLENGE_MS });
  return c;
}
/** The challenge the phone signed, taken (used once) if it was ours, for this kind and binding. */
function take(credential, kind, bind) {
  let c;
  try { c = JSON.parse(Buffer.from(String(credential?.clientDataJSON || ''), 'base64url').toString('utf8')).challenge; } catch { return null; }
  const v = typeof c === 'string' && challenges.get(c);
  if (!v) return null;
  challenges.delete(c);
  return v.kind === kind && v.bind === bind && v.exp >= Date.now() ? c : null;
}

const codeId = (code) => b64u(sha('gotorig-admin-setup|' + code)).slice(0, 22);
const inviteHash = (code) => b64u(sha('gotorig-admin-invite|' + code));
/**
 * Who a setup or invite code is for: { kind: 'setup' } (the owner) or { kind: 'invite', admin }; null when
 * it's neither (or spent, or expired). Counts wrong codes; after 20 none work until a restart.
 */
async function codeFor(env, code) {
  if (typeof code !== 'string' || code.length < 16 || code.length > 200 || wrongCodes >= 20) return null;
  const want = String(env.ADMIN_SETUP_CODE || '');
  if (want.length >= 24 && timingSafeEqual(sha(code), sha(want))) {
    if (((await kvStore.get('admin:spent')) || []).includes(codeId(code))) return null;
    return { kind: 'setup', bind: codeId(code) };
  }
  const a = (await db().query('select * from admins where invite_hash = $1 and invite_expires > now()', [inviteHash(code)])).rows[0];
  if (a) return { kind: 'invite', admin: a, bind: codeId(code) };
  wrongCodes++;
  return null;
}
async function ownerRow(c) {
  return (await c.query("select * from admins where role = 'owner' order by id limit 1")).rows[0]
    || (await c.query("insert into admins (label, role) values ('Owner', 'owner') returning *")).rows[0];
}
const anyKeys = async () => (await db().query('select 1 from admin_keys limit 1')).rows.length > 0;

/**
 * POST /api/k/o. limited(kind, max) is the server's per-address limiter.
 * Returns { status, body }.
 */
export async function adminOptions(b, env, limited) {
  const site = adminSite(env);
  if (b?.for === 'reg') {
    if (limited('kreg', 10)) return NOT_FOUND;
    const who = await codeFor(env, b.code);
    if (!who) return NOT_FOUND;
    const adminId = who.kind === 'invite' ? who.admin.id : 'owner';
    const existing = (await db().query('select id from admin_keys')).rows;
    const challenge = issue('reg', who.bind);
    if (!challenge) return NOT_FOUND;
    return { status: 200, body: { publicKey: {
      challenge, rp: { id: site.rpId, name: 'GoToRig' },
      // One account per person on the phone; no name, no email.
      user: { id: b64u(sha('gotorig-admin|' + adminId)).slice(0, 22), name: 'gotorig', displayName: 'GoToRig' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      attestation: 'none', timeout: 120000,
      excludeCredentials: who.kind === 'setup' && env.ADMIN_SETUP_REPLACE === '1' ? [] : existing.map((k) => ({ type: 'public-key', id: k.id })),
    } } };
  }
  if (b?.for === 'act') {
    if (limited('kopt', 300)) return NOT_FOUND;
    if (typeof b.action !== 'string' || !ACTIONS[b.action] || !(await anyKeys())) return NOT_FOUND;
    const challenge = issue('act', bindOf(b.action, b.args));
    if (!challenge) return NOT_FOUND;
    // No list of allowed passkeys: the phone offers its own, so nothing here says one exists.
    return { status: 200, body: { publicKey: { challenge, rpId: site.rpId, userVerification: 'required', timeout: 60000, allowCredentials: [] } } };
  }
  return NOT_FOUND;
}

/** POST /api/k/r: store a passkey made with a valid setup code (the owner) or invite code (that admin). */
export async function adminRegister(b, env, limited) {
  if (limited('kreg', 10)) return NOT_FOUND;
  const who = await codeFor(env, b?.code);
  if (!who) return NOT_FOUND;
  const challenge = take(b.credential, 'reg', who.bind);
  if (!challenge) return NOT_FOUND;
  let k;
  try { k = verifyRegistration(b.credential, { ...adminSite(env), challenge }); } catch (e) { console.error('passkey registration refused:', e.message); return NOT_FOUND; }
  const c = await db().connect();
  let replaced = false;
  try {
    await c.query('begin');
    let adminId;
    if (who.kind === 'setup') {
      const owner = await ownerRow(c);
      adminId = owner.id;
      if (env.ADMIN_SETUP_REPLACE === '1') { await c.query('delete from admin_keys where admin_id = $1 or admin_id is null', [adminId]); replaced = true; }
      const spent = (await c.query("select value from kv where key = 'admin:spent'")).rows[0]?.value || [];
      await c.query(`insert into kv (key, value, updated_at) values ('admin:spent', $1, now())
        on conflict (key) do update set value = excluded.value, updated_at = now()`, [JSON.stringify([...spent, who.bind].slice(-50))]);
    } else {
      adminId = who.admin.id;
      await c.query('update admins set invite_hash = null, invite_expires = null where id = $1', [adminId]);   // an invite works once
    }
    await c.query('insert into admin_keys (id, jwk, alg, sign_count, admin_id) values ($1, $2, $3, $4, $5) on conflict (id) do nothing',
      [k.id, JSON.stringify(k.jwk), k.alg, k.signCount, adminId]);
    await c.query('commit');
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
  console.log(who.kind === 'setup' ? `admin: the owner added a passkey${replaced ? ' and their others were removed' : ''}. Clear ADMIN_SETUP_CODE now.` : 'admin: an invited admin added a passkey.');
  return { status: 201, body: { ok: true } };
}

/** POST /api/k/a: check the passkey and the person's role for this exact action, then do it. deps: { rigById, afterChange } */
export async function adminAct(b, env, limited, deps) {
  if (limited('kact', 300)) return NOT_FOUND;
  const act = typeof b?.action === 'string' && ACTIONS[b.action];
  const challenge = act && take(b.credential, 'act', bindOf(b.action, b.args));
  if (!challenge) return NOT_FOUND;
  const key = (await db().query(`select k.id, k.jwk, k.alg, k.sign_count, k.admin_id, a.role, a.label from admin_keys k
    left join admins a on a.id = k.admin_id where k.id = $1`, [String(b.credential.id || '')])).rows[0];
  if (!key) return NOT_FOUND;
  let count;
  try { count = verifyAssertion(b.credential, { jwk: key.jwk, alg: key.alg, signCount: +key.sign_count }, { ...adminSite(env), challenge }); } catch (e) { console.error('admin sign-in refused:', e.message); return NOT_FOUND; }
  await db().query('update admin_keys set sign_count = $2, last_used = now() where id = $1', [key.id, count]);
  // A passkey from before roles (no person) is the owner's.
  const me = { id: key.admin_id, role: key.admin_id ? key.role : 'owner', label: key.label || 'Owner' };
  if (act.role === 'owner' && me.role !== 'owner') return { status: 403, body: { error: 'Only the owner can do that.' } };
  const out = await act.fn(b.args || {}, deps, me);
  if (out.status < 300) deps.afterChange?.();
  return out;
}

const ok = (body = {}) => ({ status: 200, body: { ok: true, ...body } });
const bad = (error) => ({ status: 400, body: { error } });
const int = (v) => (Number.isInteger(v) && v > 0 ? v : null);
const rigIdOk = (v) => typeof v === 'string' && /^[A-Za-z0-9._-]{1,40}$/.test(v);
// The admin actions. Each gets the action's args as signed, and the person doing it.
// role: 'admin' (any admin, the owner too) or 'owner' (only the owner).
const ACTIONS = {
  /** "Is it me?" Switching to admin mode: nothing changes. */
  hello: { role: 'admin', fn: async (a, d, me) => ok({ role: me.role, label: me.label }) },

  /** Add to or correct a card: the current site's, an earlier site's card (cardId), or start one for an earlier site (site: its index). */
  card: { role: 'admin', async fn(a, { rigById }) {
    const rig = rigIdOk(a.rigId) && await rigById(a.rigId);
    if (!rig) return bad('That rig isn’t on the current list.');
    const { x, error } = cleanCard(a.fields);
    if (error) return bad(error);
    let card;
    if (a.cardId != null) card = int(a.cardId) && await saveCard(rig, x, a.cardId);
    else if (a.site != null) {
      const s = Number.isInteger(a.site) && (await rigCard(rig)).earlier[a.site];
      if (!s) return bad('That site isn’t in the rig’s history.');
      card = await saveCard({ ...rig, lat: s.lat, lon: s.lon, loc: s.loc }, x);
    } else card = await saveCard(rig, x);
    return card ? ok({ card }) : bad('That card isn’t this rig’s.');
  } },

  /** Take a crew check-in note down (it stays stored, hidden, as OPS_HIDE_NOTES does). */
  hideNote: { role: 'admin', async fn(a) {
    const id = int(a.id);
    if (!id) return bad('Which note?');
    return (await db().query('update checkins set hidden = true where id = $1', [id])).rowCount ? ok() : bad('That note is gone.');
  } },
  /** Remove a wrong check-in report altogether. */
  removeCheckin: { role: 'admin', async fn(a) {
    const id = int(a.id);
    if (!id) return bad('Which report?');
    return (await db().query('delete from checkins where id = $1', [id])).rowCount ? ok() : bad('That report is gone.');
  } },
  /** Confirm what a check-in site is doing without waiting for 3 phones (stands until a crew reports something newer). */
  confirmSite: { role: 'admin', async fn(a) {
    const id = int(a.siteId);
    if (!id || !Object.hasOwn(STATUSES, a.status)) return bad('Which site, and what is it doing?');
    return (await db().query('update checkin_sites set admin_status = $2, admin_at = now() where id = $1', [id, a.status])).rowCount ? ok() : bad('That site is gone.');
  } },
  /** Undo a crew-corrected rig spot (back to the regulator's). */
  clearSpot: { role: 'admin', async fn(a) {
    if (!rigIdOk(a.rigId)) return bad('Which rig?');
    await db().query('delete from rig_overrides where rig_id = $1', [a.rigId]);
    return ok();
  } },

  /** Everything waiting for a decision: direction problems, unconfirmed site reports, crew spot corrections. */
  pending: { role: 'admin', async fn() {
    const sites = (await import('./checkins.mjs')).checkinSites;
    const potential = (await sites()).filter((s) => s.state === 'potential' || s.state === 'unsure').slice(0, 60);
    const sugg = (await listSuggestions(db())).map((s) => ({ id: s.id, kind: s.kind, rigId: s.rig_id, lat: s.lat, lon: s.lon, alias: s.alias, canonical: s.canonical, note: s.note, at: s.created_at }));
    return ok({ dirs: await pendingDirs(), sites: potential, suggestions: sugg });
  } },
  /** Direction reports at a spot, pending ones included (for the admin's view of a site). */
  dirs: { role: 'admin', async fn(a) {
    if (!Number.isFinite(a.lat) || !Number.isFinite(a.lon)) return bad('Where?');
    return ok(await dirsNear(a.lat, a.lon, { admin: true }));
  } },
  /** Approve (takes effect now, no 3 phones needed) or reject direction reports. */
  dirDecide: { role: 'admin', async fn(a) {
    const n = await decideDirs(a.ids, a.decision);
    return n ? ok({ changed: n }) : bad('Nothing to change.');
  } },
  /** Approve or reject a crew's rig spot correction (or nickname). */
  suggestion: { role: 'admin', async fn(a) {
    const id = int(a.id);
    if (!id || !['approve', 'reject'].includes(a.decision)) return bad('Which one, approve or reject?');
    const r = await decide(db(), id, a.decision);
    return r.done ? ok({ message: r.message }) : bad(r.message);
  } },
  /** Publish (or change) the GoToRig route to a spot, straight away. */
  route: { role: 'admin', async fn(a) {
    const r = await saveRoute(a);
    return r.error ? bad(r.error) : ok({ route: r.route });
  } },
  removeRoute: { role: 'admin', async fn(a) { return int(a.id) && await removeRoute(a.id) ? ok() : bad('That route is gone.'); } },

  /** The people with admin powers. */
  admins: { role: 'owner', async fn() {
    const rows = (await db().query(`select a.id, a.label, a.role, a.created_at, a.invite_expires,
      count(k.id) as keys, max(k.last_used) as last_used
      from admins a left join admin_keys k on k.admin_id = a.id
      group by a.id, a.label, a.role, a.created_at, a.invite_expires
      order by a.role desc, a.id`)).rows;
    return ok({ admins: rows.map((r) => ({ id: r.id, label: r.label, role: r.role, keys: +r.keys, lastUsed: r.last_used, invited: !!(r.invite_expires && r.invite_expires > new Date()), at: r.created_at })) });
  } },
  /** Add someone: a one-time invite code (7 days) they type into the same hidden box to register their own passkey. Shown once. */
  invite: { role: 'owner', async fn(a) {
    const label = cleanNote(a.label, 40);
    if (!label) return bad('Give them a name you’ll recognise (no phone or email).');
    const code = b64u(randomBytes(15)).replace(/[-_]/g, 'x');
    const id = int(a.id);
    const r = id
      ? (await db().query("update admins set invite_hash = $2, invite_expires = now() + interval '7 days' where id = $1 and role = 'admin' returning id", [id, inviteHash(code)])).rows[0]
      : (await db().query("insert into admins (label, role, invite_hash, invite_expires) values ($1, 'admin', $2, now() + interval '7 days') returning id", [label, inviteHash(code)])).rows[0];
    return r ? ok({ id: r.id, code }) : bad('That admin is gone.');
  } },
  /** Take someone's admin powers away (their passkeys stop working at once). */
  removeAdmin: { role: 'owner', async fn(a, d, me) {
    const id = int(a.id);
    if (!id) return bad('Who?');
    if (id === me.id) return bad('You can’t remove yourself.');
    return (await db().query("delete from admins where id = $1 and role = 'admin'", [id])).rowCount ? ok() : bad('That admin is gone.');
  } },
};
export const ADMIN_ACTIONS = Object.keys(ACTIONS);

/** For the ops job: the passkeys (no keys printed), and removing them by id prefix ("all" for every one). */
export async function listAdminKeys(p) {
  return (await p.query(`select k.id, k.created_at, k.last_used, coalesce(a.label, 'Owner') as label, coalesce(a.role, 'owner') as role
    from admin_keys k left join admins a on a.id = k.admin_id order by k.created_at`)).rows;
}
export async function removeAdminKeys(p, what) {
  if (what === 'all') return (await p.query('delete from admin_keys')).rowCount;
  const ids = String(what).split(/[\s,]+/).filter((s) => s.length >= 6);
  let n = 0;
  for (const s of ids) n += (await p.query('delete from admin_keys where id like $1', [s.replace(/[%_\\]/g, '\\$&') + '%'])).rowCount;
  return n;
}
