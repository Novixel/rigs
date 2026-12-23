// Pull the latest AER (ST49 + ST1) and BCER rig data into Postgres, and for the map layers (weekly)
// the fuel, pullout and places-to-stay lists (server/places.mjs) and (daily) the drilled-but-not-
// completed wells (server/newwells.mjs).
//   node server/ingest.mjs        one run, then exit (the Railway cron service runs this 4x a day)
// The web server also calls runIngest() once at boot when the database has no data yet.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRigData } from '../scripts/build-data.mjs';
import { db, migrate, kvStore, saveRun, closeDb } from './db.mjs';
import { refreshPlaces } from './places.mjs';
import { refreshNewWells } from './newwells.mjs';
import { refreshRoadBans } from './roadbans.mjs';

const LOCK = 7_461_001;   // pg advisory lock id: one ingest at a time across services

/** @returns {Promise<{ ok: boolean, skipped?: boolean, rigs?: number, error?: string }>} */
export async function runIngest({ days = 60 } = {}) {
  const p = db();
  if (!p) throw new Error('DATABASE_URL is not set');
  await migrate();
  const c = await p.connect();
  let runId = null;
  const lines = [];
  const log = (m) => { lines.push(String(m)); console.log('[ingest]', m); };
  try {
    if (!(await c.query('select pg_try_advisory_lock($1) as ok', [LOCK])).rows[0].ok) {
      log('another ingest is running; skipping');
      return { ok: true, skipped: true };
    }
    runId = (await p.query('insert into ingest_runs default values returning id')).rows[0].id;
    const data = await buildRigData({ days, log, store: kvStore });
    await saveRun(runId, data);
    await p.query('update ingest_runs set log = $2 where id = $1', [runId, lines.join('\n').slice(0, 20000)]);
    log(`saved ${data.rigs.length} rigs (run ${runId})`);
    // Fuel and places to stay (map layers): weekly, and never a reason for the rig update to fail.
    try { await refreshPlaces(kvStore, { log }); } catch (e) { log('places not refreshed: ' + e.message); }
    try { await refreshNewWells(kvStore, { log }); } catch (e) { log('drilled-not-completed wells not refreshed: ' + e.message); }
    // Road bans (Alberta's list and BC's notices): every run, and never a reason for the rig update to fail.
    try { await refreshRoadBans(kvStore, { log }); } catch (e) { log('road bans not refreshed: ' + e.message); }
    return { ok: true, rigs: data.rigs.length };
  } catch (e) {
    log('failed: ' + e.message);
    if (runId) await p.query('update ingest_runs set finished_at = now(), ok = false, error = $2, log = $3 where id = $1', [runId, e.message, lines.join('\n').slice(0, 20000)]).catch(() => {});
    return { ok: false, error: e.message };
  } finally {
    await c.query('select pg_advisory_unlock($1)', [LOCK]).catch(() => {});
    c.release();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = await runIngest();
  await closeDb();
  process.exit(r.ok ? 0 : 1);
}
