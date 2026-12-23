// Admin powers, locked to a passkey on Tristan's phone (WebAuthn, unlocked with its fingerprint).
//
// Every admin action is its own passkey sign-in: the phone signs a fresh one-time challenge that is
// tied to that exact action, so a signature can't be reused for anything else, and there is no
// session or cookie to steal. Nothing here answers anyone else: every refusal looks like a plain 404.
//
//   POST /api/k/o  { for: 'act', action, args }     -> sign-in options (a challenge tied to the action)
//                  { for: 'reg', code }             -> passkey creation options (needs the setup code)
//   POST /api/k/a  { action, args, credential }     -> does the action once the passkey checks out
//   POST /api/k/r  { code, credential }             -> stores a new passkey
//
// The first passkey: set ADMIN_SETUP_CODE (24+ characters, in Railway only, never in the repo).
// A code works once: after a phone registers with it, that code is spent. Lost phone: set a new
// code and ADMIN_SETUP_REPLACE=1, register the new phone, and every other passkey is removed.
// The ops job can also list and remove passkeys (OPS_ADMIN_KEYS). Only Railway access can do either.
//
// What's kept per passkey: its id, public key and counter, and when it was added and last used.
import { createHash, timingSafeEqual } from 'node:crypto';
import { db, kvStore } from './db.mjs';
import { verifyRegistration, verifyAssertion, newChallenge, b64u } from './passkey.mjs';
import { SITE } from './web.mjs';
import { cleanCard } from '../public/rigcard.js';
import { rigCard, saveCard } from './rigcards.mjs';

const sha = (s) => createHash('sha256').update(s).digest();
const NOT_FOUND = { status: 404, body: { error: 'not found' } };
const challenges = new Map();   // challenge -> { kind, bind, exp }
const CHALLENGE_MS = 3 * 60e3;
let wrongCodes = 0;             // since boot: setup stops working after too many wrong codes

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

function setupCodeOk(env, code) {
  const want = String(env.ADMIN_SETUP_CODE || '');
  if (want.length < 24 || typeof code !== 'string' || wrongCodes >= 20) return false;
  const ok = timingSafeEqual(sha(code), sha(want));
  if (!ok) wrongCodes++;
  return ok;
}
const codeId = (code) => b64u(sha('gotorig-admin-setup|' + code)).slice(0, 22);
async function codeSpent(code) { return ((await kvStore.get('admin:spent')) || []).includes(codeId(code)); }

async function keys() { return (await db().query('select id, jwk, alg, sign_count from admin_keys')).rows; }

/**
 * POST /api/k/o. limited(kind, max) is the server's per-address limiter.
 * Returns { status, body }.
 */
export async function adminOptions(b, env, limited) {
  const site = adminSite(env);
  if (b?.for === 'reg') {
    if (limited('kreg', 10)) return NOT_FOUND;
    if (!setupCodeOk(env, b.code) || await codeSpent(b.code)) return NOT_FOUND;
    const existing = await keys();
    const challenge = issue('reg', codeId(b.code));
    if (!challenge) return NOT_FOUND;
    return { status: 200, body: { publicKey: {
      challenge, rp: { id: site.rpId, name: 'GoToRig' },
      user: { id: b64u(sha('gotorig-admin')).slice(0, 22), name: 'gotorig', displayName: 'GoToRig' },   // no name, no email
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      attestation: 'none', timeout: 120000,
      excludeCredentials: env.ADMIN_SETUP_REPLACE === '1' ? [] : existing.map((k) => ({ type: 'public-key', id: k.id })),
    } } };
  }
  if (b?.for === 'act') {
    if (limited('kopt', 300)) return NOT_FOUND;
    if (typeof b.action !== 'string' || !ACTIONS[b.action] || !(await keys()).length) return NOT_FOUND;
    const challenge = issue('act', bindOf(b.action, b.args));
    if (!challenge) return NOT_FOUND;
    // No list of allowed passkeys: the phone offers its own, so nothing here says one exists.
    return { status: 200, body: { publicKey: { challenge, rpId: site.rpId, userVerification: 'required', timeout: 60000, allowCredentials: [] } } };
  }
  return NOT_FOUND;
}

/** POST /api/k/r: store a passkey made with a valid, unspent setup code. */
export async function adminRegister(b, env, limited) {
  if (limited('kreg', 10)) return NOT_FOUND;
  if (!setupCodeOk(env, b?.code) || await codeSpent(b.code)) return NOT_FOUND;
  const challenge = take(b.credential, 'reg', codeId(b.code));
  if (!challenge) return NOT_FOUND;
  let k;
  try { k = verifyRegistration(b.credential, { ...adminSite(env), challenge }); } catch (e) { console.error('passkey registration refused:', e.message); return NOT_FOUND; }
  const c = await db().connect();
  try {
    await c.query('begin');
    if (env.ADMIN_SETUP_REPLACE === '1') await c.query('delete from admin_keys');
    await c.query('insert into admin_keys (id, jwk, alg, sign_count) values ($1, $2, $3, $4) on conflict (id) do nothing', [k.id, JSON.stringify(k.jwk), k.alg, k.signCount]);
    const spent = (await c.query("select value from kv where key = 'admin:spent'")).rows[0]?.value || [];
    await c.query(`insert into kv (key, value, updated_at) values ('admin:spent', $1, now())
      on conflict (key) do update set value = excluded.value, updated_at = now()`, [JSON.stringify([...spent, codeId(b.code)].slice(-50))]);
    await c.query('commit');
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
  console.log(`admin: a passkey was added${env.ADMIN_SETUP_REPLACE === '1' ? ' and the others removed' : ''}. Clear ADMIN_SETUP_CODE now.`);
  return { status: 201, body: { ok: true } };
}

/** POST /api/k/a: check the passkey for this exact action, then do it. deps: { rigById, afterChange } */
export async function adminAct(b, env, limited, deps) {
  if (limited('kact', 300)) return NOT_FOUND;
  const fn = typeof b?.action === 'string' && ACTIONS[b.action];
  const challenge = fn && take(b.credential, 'act', bindOf(b.action, b.args));
  if (!challenge) return NOT_FOUND;
  const key = (await db().query('select id, jwk, alg, sign_count from admin_keys where id = $1', [String(b.credential.id || '')])).rows[0];
  if (!key) return NOT_FOUND;
  let count;
  try { count = verifyAssertion(b.credential, { jwk: key.jwk, alg: key.alg, signCount: +key.sign_count }, { ...adminSite(env), challenge }); } catch (e) { console.error('admin sign-in refused:', e.message); return NOT_FOUND; }
  await db().query('update admin_keys set sign_count = $2, last_used = now() where id = $1', [key.id, count]);
  const out = await fn(b.args || {}, deps);
  if (out.status < 300) deps.afterChange?.();
  return out;
}

const bad = (error) => ({ status: 400, body: { error } });
const int = (v) => (Number.isInteger(v) && v > 0 ? v : null);
// The admin actions. Each gets the action's args as signed.
const ACTIONS = {
  /** "Is it me?" Opening the editor: nothing changes. */
  async hello() { return { status: 200, body: { ok: true } }; },
  /** Add to or correct a card: the current site's, an earlier site's card (cardId), or start one for an earlier site (site: its index). */
  async card(a, { rigById }) {
    const rig = typeof a.rigId === 'string' && await rigById(a.rigId);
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
    return card ? { status: 200, body: { ok: true, card } } : bad('That card isn’t this rig’s.');
  },
  /** Take a crew check-in note down (it stays stored, hidden, as OPS_HIDE_NOTES does). */
  async hideNote(a) {
    const id = int(a.id);
    if (!id) return bad('Which note?');
    const n = (await db().query('update checkins set hidden = true where id = $1', [id])).rowCount;
    return n ? { status: 200, body: { ok: true } } : bad('That note is gone.');
  },
  /** Remove a wrong check-in report altogether. */
  async removeCheckin(a) {
    const id = int(a.id);
    if (!id) return bad('Which report?');
    const n = (await db().query('delete from checkins where id = $1', [id])).rowCount;
    return n ? { status: 200, body: { ok: true } } : bad('That report is gone.');
  },
  /** Undo a crew-corrected rig spot (back to the regulator's). */
  async clearSpot(a) {
    if (typeof a.rigId !== 'string') return bad('Which rig?');
    await db().query('delete from rig_overrides where rig_id = $1', [a.rigId]);
    return { status: 200, body: { ok: true } };
  },
};
export const ADMIN_ACTIONS = Object.keys(ACTIONS);

/** For the ops job: the passkeys (no keys printed), and removing them by id prefix ("all" for every one). */
export async function listAdminKeys(p) { return (await p.query('select id, created_at, last_used from admin_keys order by created_at')).rows; }
export async function removeAdminKeys(p, what) {
  if (what === 'all') return (await p.query('delete from admin_keys')).rowCount;
  const ids = String(what).split(/[\s,]+/).filter((s) => s.length >= 6);
  let n = 0;
  for (const s of ids) n += (await p.query('delete from admin_keys where id like $1', [s.replace(/[%_\\]/g, '\\$&') + '%'])).rowCount;
  return n;
}
