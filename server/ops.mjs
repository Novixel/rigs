// GoToRig's housekeeping job. It runs as its own Railway service ("ops", a daily cron), inside the
// project, so it reaches Postgres over the private network: the database has no public address.
//
// Every run:
//   1. carries out the review decisions in OPS_REVIEW, if any ("reject 3, approve 5");
//      a correction already decided is left alone, so a repeat run changes nothing;
//   2. prints the corrections still waiting (read them in the service's logs);
//   3. deletes the launch-news sign-ups listed in OPS_FORGET ("a@b.ca, c@d.ca"), for anyone who
//      asks to be removed, and prints how many sign-ups there are;
//   4. takes down the check-in notes listed in OPS_HIDE_NOTES ("12, 15") and prints the latest notes;
//   5. makes GoToRig Pro keys when OPS_PRO_ISSUE says how many ("1"), printed in the logs to email to
//      whoever paid. Keys never run out (Pro is paid once). Needs PRO_SECRET, the same as the web service's;
//   6. prints the latest feature ideas sent with tips, with the reference that is on the tip;
//   7. deletes used-up email-backup codes, and email backups nobody has saved or restored for 2 years,
//      and prints how many email backups there are;
//   8. removes admin passkeys listed in OPS_ADMIN_KEYS (id starts, or "all"; a lost phone) and lists
//      the passkeys and the latest rig card edits;
//   9. saves a backup of what can't be rebuilt (server/backup.mjs) to the "backups" bucket,
//      as backups/gotorig-YYYY-MM-DD.json, and the sign-up list as exports/signups.csv.
// Run it now from the dashboard (ops → Run now) or with Railway's run-cron.
import { db, closeDb, migrate, recentIdeas } from './db.mjs';
import { parseActions, listSuggestions, decide, show } from './review.mjs';
import { makeBackup, backupSummary } from './backup.mjs';
import { bucketFromEnv, putObject } from './s3.mjs';
import { emailList } from './supporter.mjs';
import { recentNotes, hideNotes } from './checkins.mjs';
import { listAdminKeys, removeAdminKeys } from './admin.mjs';
import { recentCardEdits } from './rigcards.mjs';
import { issueKey, keyCount } from './money.mjs';

/** Pro keys for OPS_PRO_ISSUE (how many, e.g. "1"). Lines to print. */
export function issueKeys(env = process.env) {
  const ask = String(env.OPS_PRO_ISSUE || '').trim();
  if (!ask) return [];
  if (String(env.PRO_SECRET || '').length < 16) return ['Pro keys NOT made: set PRO_SECRET (16+ characters, the same as the web service).'];
  const n = keyCount(ask);
  if (!n) return [`Pro keys NOT made for "${ask}": write how many, from 1 to 20 (usually 1).`];
  const out = Array.from({ length: n }, () => { const k = issueKey(env.PRO_SECRET); return `Pro key (id ${k.id}): ${k.key}   link: https://gotorig.ca/#pro=${k.key}`; });
  return [...out, 'Clear OPS_PRO_ISSUE now, or the next run makes new keys. To stop a key working, add its id to PRO_REVOKED on the web service.'];
}

/** The ideas sent with tips, for the logs. */
export const ideaLines = (rows) => (rows.length
  ? `Feature ideas sent with tips (newest first; the reference is on the tip as client_reference_id):\n${rows.map((r) => `#${String(r.id).padEnd(5)} ${r.created_at.toISOString().slice(0, 16).replace('T', ' ')} ${r.ref}  ${r.idea}`).join('\n')}`
  : 'Feature ideas: none.');
import { tidyRestore } from './restore.mjs';

/** The sign-up list as CSV (email,signed_up). */
export const signupsCsv = (rows) => 'email,signed_up\n' + rows.map((r) => `${r.email},${new Date(r.created_at).toISOString()}`).join('\n') + (rows.length ? '\n' : '');

async function main() {
  if (!db()) throw new Error('DATABASE_URL is not set.');
  await migrate();
  const p = db();
  let problems = 0;

  const actions = parseActions(process.env.OPS_REVIEW);
  for (const { action, id } of actions) console.log((await decide(p, id, action)).message);
  if (actions.length) console.log('Tip: clear OPS_REVIEW now; running it again changes nothing either way.');

  const waiting = await listSuggestions(p);
  console.log(waiting.length ? `Corrections waiting (${waiting.length}):\n${waiting.map(show).join('\n')}` : 'Corrections waiting: none.');

  const forget = emailList(process.env.OPS_FORGET);
  if (forget.length) {
    const gone = (await p.query('delete from signups where email = any($1) returning email', [forget])).rowCount;
    console.log(`Removed ${gone} of ${forget.length} address${forget.length === 1 ? '' : 'es'} from the sign-up list. Clear OPS_FORGET now.`);
  }
  const signups = (await p.query('select email, created_at from signups order by created_at')).rows;
  console.log(`Launch-news sign-ups: ${signups.length}`);

  for (const line of issueKeys()) console.log(line);
  console.log(ideaLines(await recentIdeas(30)));
  const hide = String(process.env.OPS_HIDE_NOTES || '').split(/[\s,;]+/).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (hide.length) console.log(`Took down ${await hideNotes(hide)} check-in note(s). Clear OPS_HIDE_NOTES now.`);
  const notes = await recentNotes(30);
  console.log(notes.length ? `Latest check-in notes (take one down with OPS_HIDE_NOTES=<number>):\n${notes.map((n) => `#${String(n.id).padEnd(5)} ${n.created_at.toISOString().slice(0, 16).replace('T', ' ')} ${n.hidden ? '(taken down) ' : ''}${n.label ? `[${n.label}] ` : ''}${n.note}`).join('\n')}` : 'Check-in notes: none.');

  const t = await tidyRestore(p);
  console.log(`Email backups: ${t.backups} (${Math.round(t.bytes / 1024)} KB)${t.old ? `; deleted ${t.old} untouched for 2 years` : ''}.`);
  const rm = String(process.env.OPS_ADMIN_KEYS || '').trim();
  if (rm) console.log(`Removed ${await removeAdminKeys(p, rm)} admin passkey(s). Clear OPS_ADMIN_KEYS now.`);
  const ak = await listAdminKeys(p);
  console.log(ak.length ? `Admin passkeys (remove one with OPS_ADMIN_KEYS=<id start>, or all):\n${ak.map((k) => `${k.id.slice(0, 10)}…  ${k.role} ${k.label}, added ${k.created_at.toISOString().slice(0, 10)}, last used ${k.last_used ? k.last_used.toISOString().slice(0, 16).replace('T', ' ') : 'never'}`).join('\n')}` : 'Admin passkeys: none.');
  const edits = await recentCardEdits(15);
  if (edits.length) console.log(`Latest rig card edits:\n${edits.map((e) => `${e.at.toISOString().slice(0, 16).replace('T', ' ')} ${e.rig_id} ${e.loc}: ${Object.keys(e.after).join(', ')}`).join('\n')}`);

  const bucket = bucketFromEnv();
  const b = await makeBackup(p);
  if (bucket) {
    try {
      const r = await putObject(bucket, `backups/gotorig-${b.at.slice(0, 10)}.json`, JSON.stringify(b));
      console.log(`Backup saved: ${r.key} (${r.bytes} bytes; ${backupSummary(b)})`);
      const c = await putObject(bucket, 'exports/signups.csv', signupsCsv(signups), 'text/csv');
      console.log(`Sign-up list saved: ${c.key} (${signups.length})`);
    } catch (e) { problems++; console.error(`Backup NOT saved: ${e.message}`); }
  } else console.log(`No bucket set (S3_* variables), so no backup saved. Would have saved: ${backupSummary(b)}`);
  return problems;
}

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(async (problems) => { await closeDb(); process.exitCode = problems ? 1 : 0; },
    async (e) => { console.error(e.message); await closeDb(); process.exitCode = 1; });
}
