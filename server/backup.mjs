// Back up the data GoToRig can't rebuild: nicknames (aliases), crew corrections (suggestions),
// approved rig spots (rig_overrides), launch-news sign-ups (signups), the ST1 licence memory (kv) and
// site check-ins (checkin_sites, checkins) rig cards (rig_cards, rig_card_edits) and admin passkeys'
// public keys (admin_keys). Rig positions themselves
// are rebuilt from the regulators by the next update, so they're left out.
//
//   DATABASE_URL=… npm run backup                    -> gotorig-backup-YYYY-MM-DD.json
//   DATABASE_URL=… npm run backup -- restore <file>  -> puts those rows back (existing rows are kept)
import { writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, closeDb, migrate } from './db.mjs';

// table -> its unique key (for "skip rows that are already there")
export const TABLES = { aliases: ['kind', 'alias', 'region'], suggestions: ['id'], rig_overrides: ['rig_id'], signups: ['email'], kv: ['key'],
  checkin_sites: ['id'], checkins: ['id'], ideas: ['id'], restore_backups: ['id'], restore_phones: ['token_hash'],   // sites before their check-ins
  rig_cards: ['id'], rig_card_edits: ['id'],   // cards before their edits
  admins: ['id'], admin_keys: ['id'],   // passkeys' public keys only: nothing secret
  dir_reports: ['id'], place_routes: ['id'] };

/** The backup as an object: { app, version, at, tables: { name: rows } }. */
export async function makeBackup(p) {
  const out = { app: 'gotorig', version: 1, at: new Date().toISOString(), tables: {} };
  for (const t of Object.keys(TABLES)) out.tables[t] = (await p.query(`select * from ${t}`)).rows;
  return out;
}
export const backupSummary = (b) => Object.entries(b.tables).map(([t, r]) => `${r.length} ${t}`).join(', ');

async function main([cmd = 'save', file] = []) {
  if (!db()) throw new Error('DATABASE_URL is not set.');
  await migrate();
  const p = db();
  if (cmd === 'save') {
    const out = await makeBackup(p);
    const name = file || `gotorig-backup-${out.at.slice(0, 10)}.json`;
    writeFileSync(name, JSON.stringify(out));
    console.log(`Saved ${Object.entries(out.tables).map(([t, r]) => `${r.length} ${t}`).join(', ')} to ${name}`);
    return;
  }
  if (cmd !== 'restore' || !file) throw new Error('Usage: backup [save [file] | restore <file>]');
  const j = JSON.parse(readFileSync(file, 'utf8'));
  if (j.app !== 'gotorig') throw new Error('Not a GoToRig backup.');
  for (const [t, keys] of Object.entries(TABLES)) {
    let n = 0;
    for (const row of j.tables[t] || []) {
      const cols = Object.keys(row).filter((c) => !(t === 'aliases' && c === 'id'));   // a new id; the built-ins are already there
      const vals = cols.map((c) => ((t === 'kv' && c === 'value') || (t === 'restore_backups' && c === 'data') ? JSON.stringify(row[c]) : row[c]));
      const r = await p.query(`insert into ${t} (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})
        on conflict (${keys.join(', ')}) do nothing`, vals);
      n += r.rowCount;
    }
    if (['suggestions', 'checkin_sites', 'checkins', 'ideas', 'restore_backups', 'rig_cards', 'rig_card_edits', 'admins', 'dir_reports', 'place_routes'].includes(t)) await p.query("select setval(pg_get_serial_sequence($1, 'id'), (select coalesce(max(id), 1) from " + t + "))", [t]);
    console.log(`${t}: ${n} restored`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(() => closeDb(), async (e) => { console.error(e.message); await closeDb(); process.exitCode = 1; });
}
