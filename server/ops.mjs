// GoToRig's housekeeping job. It runs as its own Railway service ("ops", a daily cron), inside the
// project, so it reaches Postgres over the private network: the database has no public address.
//
// Every run:
//   1. carries out the review decisions in OPS_REVIEW, if any ("reject 3, approve 5");
//      a correction already decided is left alone, so a repeat run changes nothing;
//   2. prints the corrections still waiting (read them in the service's logs);
//   3. saves a backup of what can't be rebuilt (server/backup.mjs) to the "backups" bucket,
//      as backups/gotorig-YYYY-MM-DD.json.
// Run it now from the dashboard (ops → Run now) or with Railway's run-cron.
import { db, closeDb, migrate } from './db.mjs';
import { parseActions, listSuggestions, decide, show } from './review.mjs';
import { makeBackup, backupSummary } from './backup.mjs';
import { bucketFromEnv, putObject } from './s3.mjs';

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

  const bucket = bucketFromEnv();
  const b = await makeBackup(p);
  if (bucket) {
    try {
      const r = await putObject(bucket, `backups/gotorig-${b.at.slice(0, 10)}.json`, JSON.stringify(b));
      console.log(`Backup saved: ${r.key} (${r.bytes} bytes; ${backupSummary(b)})`);
    } catch (e) { problems++; console.error(`Backup NOT saved: ${e.message}`); }
  } else console.log(`No bucket set (S3_* variables), so no backup saved. Would have saved: ${backupSummary(b)}`);
  return problems;
}

main().then(async (problems) => { await closeDb(); process.exitCode = problems ? 1 : 0; },
  async (e) => { console.error(e.message); await closeDb(); process.exitCode = 1; });
