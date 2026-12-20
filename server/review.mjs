// Review crew corrections. Nothing a crew sends is used until it is approved here.
//
//   npm run review                     list pending corrections
//   npm run review -- approve 12       use it (aliases go live on the next app load; rig moves at once)
//   npm run review -- reject 12
//   npm run review -- all              list the last 50, any status
//
// Needs DATABASE_URL: on your own computer use the Postgres service's public URL
// (Railway → Postgres → Variables → DATABASE_PUBLIC_URL).
import { db, closeDb, migrate } from './db.mjs';

const KIND = { 'road-name': ['road', 'name'], 'rig-alias': ['rig', 'token'], 'operator-alias': ['operator', 'token'] };

/** The alias row an approved suggestion becomes (single letters on rigs mean a letter prefix like E860). */
export function aliasFromSuggestion(s) {
  const pair = KIND[s.kind];
  if (!pair) return null;
  let [kind, match] = pair;
  if (kind === 'rig' && /^[a-z]$/i.test(s.alias)) match = 'letter-prefix';
  return { kind, match, alias: s.alias, canonical: s.canonical, region: s.region || '', source: `crew #${s.id}`, confidence: 0.6 };
}

const show = (s) => {
  const what = s.kind === 'rig-location' ? `rig ${s.rig_id} is at ${s.lat?.toFixed(5)}, ${s.lon?.toFixed(5)}`
    : `“${s.alias}” means “${s.canonical}”${s.region ? ` (${s.region})` : ''}`;
  return `#${String(s.id).padEnd(4)} ${s.status.padEnd(8)} ${s.created_at.toISOString().slice(0, 16).replace('T', ' ')}  ${s.kind.padEnd(14)} ${what}${s.note ? `\n       note: ${s.note}` : ''}`;
};

async function main([cmd = 'list', arg] = []) {
  if (!db()) throw new Error('DATABASE_URL is not set.');
  await migrate();
  const p = db();
  if (cmd === 'list' || cmd === 'all') {
    const rows = (await p.query(`select * from suggestions ${cmd === 'list' ? "where status = 'pending'" : ''} order by id desc limit 50`)).rows;
    console.log(rows.length ? rows.map(show).join('\n') : 'Nothing waiting.');
    return;
  }
  const id = Number(arg);
  if (!['approve', 'reject'].includes(cmd) || !Number.isInteger(id)) throw new Error('Usage: review [list|all|approve <id>|reject <id>]');
  const s = (await p.query('select * from suggestions where id = $1', [id])).rows[0];
  if (!s) throw new Error(`No correction #${id}.`);
  if (cmd === 'approve') {
    if (s.kind === 'rig-location') {
      await p.query(`insert into rig_overrides (rig_id, lat, lon, note) values ($1, $2, $3, $4)
        on conflict (rig_id) do update set lat = excluded.lat, lon = excluded.lon, note = excluded.note, created_at = now()`,
      [s.rig_id, s.lat, s.lon, s.note || '']);
    } else {
      const a = aliasFromSuggestion(s);
      await p.query(`insert into aliases (kind, alias, canonical, match, source, confidence, region) values ($1, $2, $3, $4, $5, $6, $7)
        on conflict (kind, alias, region) do update set canonical = excluded.canonical, match = excluded.match, source = excluded.source,
          confidence = excluded.confidence, active = true`,
      [a.kind, a.alias, a.canonical, a.match, a.source, a.confidence, a.region]);
    }
  }
  await p.query('update suggestions set status = $2, reviewed_at = now() where id = $1', [id, cmd === 'approve' ? 'approved' : 'rejected']);
  console.log(`${cmd === 'approve' ? 'Approved' : 'Rejected'}:\n${show({ ...s, status: cmd === 'approve' ? 'approved' : 'rejected' })}`);
}

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(() => closeDb(), async (e) => { console.error(e.message); await closeDb(); process.exitCode = 1; });
}
