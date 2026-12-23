// Back up with email, no account (rules shared with the app in public/restore.js).
//
// 1. On a phone, someone types their email. GoToRig emails a 6-digit code and a one-time link
//    (good for 30 minutes). Typing the code or tapping the link links that phone.
// 2. A linked phone gets its own key (kept on the phone) and sends its saved sites, routes, recorded
//    drives and map layers whenever they change. Only the newest copy is kept.
// 3. On a new phone, the same steps bring the copy back and link that phone too.
//
// What GoToRig keeps: the backup, and a keyed hash of the email (HMAC with RESTORE_SECRET), not the
// address itself. The address is only used to send the code, at the moment it's typed. Phone keys,
// codes and links are kept as hashes. A backup nobody has touched for 2 years is deleted (ops).
//
// Railway variables (web service): RESEND_API_KEY (server/mail.mjs) and RESTORE_SECRET (16+
// characters; changing it orphans every backup). Email backup is off unless both are set.
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { db } from './db.mjs';
import { mailReady, sendMail } from './mail.mjs';
import { cleanEmail, cleanCode, cleanPayload, CODE_RE, LINK_RE, TOKEN_RE, MAX_BYTES } from '../public/restore.js';

export const CODE_MINUTES = 30;
export const CODE_TRIES = 5;        // wrong codes before that code stops working
export const CODES_PER_DAY = 5;     // codes sent to one email a day
export const KEEP_YEARS = 2;

const secret = (env) => (String(env.RESTORE_SECRET || '').length >= 16 ? String(env.RESTORE_SECRET) : null);
export const restoreReady = (env = process.env) => !!(secret(env) && mailReady(env));
export const emailHash = (email, env = process.env) => createHmac('sha256', secret(env)).update('email|' + email).digest('base64url');
const codeHash = (email, code, env) => createHmac('sha256', secret(env)).update(`code|${email}|${code}`).digest('base64url');
export const sha = (s) => createHash('sha256').update(String(s)).digest('base64url');
const token = () => randomBytes(32).toString('base64url');   // 43 characters
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

/** The email with the code and link. Plain words, no images, no tracking. */
export function restoreEmail(code, link) {
  const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
  const text = `Your GoToRig code is ${spaced}

Type it into GoToRig, or tap this link on the phone you want your sites on:
${link}

The code and link work once, for ${CODE_MINUTES} minutes.

On an iPhone with GoToRig on the home screen, type the code: the link opens Safari instead.

If you didn't ask for this, ignore it. Nothing changes.
GoToRig · gotorig.ca · Made by Novixel Labs in Dawson Creek, BC`;
  const html = `<div style="font:16px/1.5 system-ui,sans-serif;color:#111;max-width:480px">
<p>Your GoToRig code is</p>
<p style="font-size:32px;font-weight:700;letter-spacing:4px;margin:8px 0 16px">${spaced}</p>
<p>Type it into GoToRig, or tap this on the phone you want your sites on:</p>
<p><a href="${link}" style="display:inline-block;padding:12px 18px;background:#ff8a3d;color:#111;border-radius:8px;text-decoration:none;font-weight:700">Get my sites on this phone</a></p>
<p style="color:#555;font-size:14px">The code and link work once, for ${CODE_MINUTES} minutes. On an iPhone with GoToRig on the home screen, type the code: the link opens Safari instead.</p>
<p style="color:#555;font-size:14px">If you didn't ask for this, ignore it. Nothing changes.</p>
<p style="color:#888;font-size:13px">GoToRig · gotorig.ca · Made by Novixel Labs in Dawson Creek, BC</p></div>`;
  return { subject: `Your GoToRig code: ${spaced}`, text, html };
}

/** Step 1: send a code and link. { ok } or { error, status }. The answer doesn't say whether a backup exists. */
export async function startRestore(rawEmail, origin, env = process.env, send = sendMail) {
  const email = cleanEmail(rawEmail);
  if (!email) return { error: 'That email address doesn’t look right.', status: 400 };
  const p = db(), eh = emailHash(email, env);
  const sent = (await p.query("select count(*)::int as n from restore_codes where email_hash = $1 and created_at > $2", [eh, new Date(Date.now() - 864e5)])).rows[0].n;
  if (sent >= CODES_PER_DAY) return { error: 'That email has had plenty of codes today. Use the newest one, or try tomorrow.', status: 429 };
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0'), link = token();
  await p.query(`insert into restore_codes (email_hash, code_hash, link_hash, expires_at)
    values ($1, $2, $3, $4)`, [eh, codeHash(email, code, env), sha(link), new Date(Date.now() + CODE_MINUTES * 60e3)]);
  const m = restoreEmail(code, `${origin}/#restore=${link}`);
  await send({ to: email, ...m }, env);
  return { ok: true };
}

/** Step 2: a code (with the email) or a link → link this phone. { token, version, data } or { error, status }. */
export async function verifyRestore({ email: rawEmail, code: rawCode, link }, env = process.env) {
  const p = db();
  let row;
  if (link != null) {
    if (!LINK_RE.test(String(link))) return { error: 'That link is damaged. Ask for a new code.', status: 400 };
    row = (await p.query('select * from restore_codes where link_hash = $1', [sha(link)])).rows[0];
  } else {
    const email = cleanEmail(rawEmail), code = cleanCode(rawCode);
    if (!email || !code || !CODE_RE.test(code)) return { error: 'Type the 6-digit code from the email.', status: 400 };
    const eh = emailHash(email, env);
    row = (await p.query('select * from restore_codes where email_hash = $1 and not used and expires_at > now() order by id desc limit 1', [eh])).rows[0];
    if (row && !same(row.code_hash, codeHash(email, code, env))) {
      await p.query('update restore_codes set tries = tries + 1, used = (tries + 1 >= $2) where id = $1', [row.id, CODE_TRIES]);
      return { error: row.tries + 1 >= CODE_TRIES ? 'That code has had too many tries. Ask for a new one.' : 'That code isn’t right. Check the newest email.', status: 400 };
    }
  }
  if (!row || row.used || row.tries >= CODE_TRIES || new Date(row.expires_at) < new Date()) {
    return { error: 'That code or link has run out or was already used. Ask for a new one.', status: 410 };
  }
  // One use only, even if two taps race.
  if ((await p.query('update restore_codes set used = true where id = $1 and not used', [row.id])).rowCount !== 1) {
    return { error: 'That code or link was already used. Ask for a new one.', status: 410 };
  }
  const c = await p.connect();
  try {
    await c.query('begin');
    await c.query('insert into restore_backups (email_hash) values ($1) on conflict (email_hash) do nothing', [row.email_hash]);
    const b = (await c.query('select id, version, data from restore_backups where email_hash = $1 for update', [row.email_hash])).rows[0];
    const t = token();
    await c.query('insert into restore_phones (token_hash, backup_id) values ($1, $2)', [sha(t), b.id]);
    await c.query('update restore_backups set used_at = now() where id = $1', [b.id]);
    await c.query('commit');
    return { token: t, version: b.version, data: b.data || null };
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
}

async function backupFor(t) {
  if (!TOKEN_RE.test(String(t || ''))) return null;
  return (await db().query(`select b.id, b.version, b.data from restore_phones ph join restore_backups b on b.id = ph.backup_id
    where ph.token_hash = $1`, [sha(t)])).rows[0] || null;
}
const GONE = { error: 'This phone isn’t linked any more. Link it again with your email.', status: 401 };

/** The current copy, for a linked phone. */
export async function pullBackup(t) {
  const b = await backupFor(t);
  if (!b) return GONE;
  return { version: b.version, data: b.data || null };
}

/** Save a linked phone's data. base: the version it last saw; a newer copy (another phone) → 409 with it, to merge. */
export async function pushBackup(t, base, raw) {
  const data = cleanPayload(raw);
  if (!data) return { error: 'That isn’t a backup.', status: 400 };
  const body = JSON.stringify(data);
  if (Buffer.byteLength(body) > MAX_BYTES) return { error: 'That’s too much to back up. Delete some old sites or recorded drives.', status: 413 };
  const b = await backupFor(t);
  if (!b) return GONE;
  const r = await db().query(`update restore_backups set data = $2::jsonb, version = version + 1, bytes = $3, updated_at = now(), used_at = now()
    where id = $1 and version = $4 returning version`, [b.id, body, Buffer.byteLength(body), Number(base) || 0]);
  if (r.rowCount !== 1) {
    const now = (await db().query('select version, data from restore_backups where id = $1', [b.id])).rows[0];
    return { conflict: true, version: now.version, data: now.data, status: 409 };
  }
  await db().query('update restore_phones set last_seen = now() where token_hash = $1', [sha(t)]);
  return { version: r.rows[0].version };
}

/** Delete the backup and unlink every phone on it. */
export async function deleteBackup(t) {
  const b = await backupFor(t);
  if (!b) return GONE;
  await db().query('delete from restore_backups where id = $1', [b.id]);
  return { ok: true };
}

/** Housekeeping for the ops job: old codes, and backups untouched for KEEP_YEARS. */
export async function tidyRestore(p = db()) {
  const codes = (await p.query('delete from restore_codes where created_at < $1', [new Date(Date.now() - 2 * 864e5)])).rowCount;
  const old = (await p.query('delete from restore_backups where used_at < $1', [new Date(Date.now() - KEEP_YEARS * 365.25 * 864e5)])).rowCount;
  const n = (await p.query('select count(*)::int as n, coalesce(sum(bytes), 0)::bigint as bytes from restore_backups')).rows[0];
  return { codes, old, backups: n.n, bytes: Number(n.bytes) };
}
