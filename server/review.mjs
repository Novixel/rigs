// Review crew corrections. Nothing a crew sends is used until it is approved here.
//
// The database is private to the Railway project, so this runs there, in the "ops" job
// (server/ops.mjs): set OPS_REVIEW on that service (e.g. "reject 3, approve 5") and run it.
// The same commands work from a shell that can reach the database:
//
//   npm run review                     list pending corrections
//   npm run review -- approve 12       use it (aliases go live on the next app load; rig moves at once)
//   npm run review -- reject 12
//   npm run review -- all              list the last 50, any status
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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

/** One line (two with a note) describing a correction. */
export function show(s) {
  const what = s.kind === 'rig-location' ? `rig ${s.rig_id} is at ${s.lat?.toFixed(5)}, ${s.lon?.toFixed(5)}`
    : `“${s.alias}” means “${s.canonical}”${s.region ? ` (${s.region})` : ''}`;
  const at = s.created_at instanceof Date ? s.created_at.toISOString() : String(s.created_at || '');
  return `#${String(s.id).padEnd(4)} ${s.status.padEnd(8)} ${at.slice(0, 16).replace('T', ' ')}  ${s.kind.padEnd(14)} ${what}${s.note ? `\n       note: ${s.note}` : ''}`;
}

/** "reject 3, approve 5" -> [{ action: 'reject', id: 3 }, { action: 'approve', id: 5 }]; junk is an error. */
export function parseActions(text) {
  const out = [];
  for (const part of String(text || '').split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean)) {
    const m = part.match(/^(approve|reject)\s+#?(\d+)$/i);
    if (!m) throw new Error(`Can't read “${part}”: write “approve 12” or “reject 12”.`);
    out.push({ action: m[1].toLowerCase(), id: Number(m[2]) });
  }
  return out;
}

export async function listSuggestions(p, { all = false } = {}) {
  return (await p.query(`select * from suggestions ${all ? '' : "where status = 'pending'"} order by id desc limit 50`)).rows;
}

/**
 * Approve or reject one pending correction. One already decided is left alone (so running the
 * same actions twice changes nothing). Returns { s, done, message }.
 */
export async function decide(p, id, action) {
  const s = (await p.query('select * from suggestions where id = $1', [id])).rows[0];
  if (!s) return { s: null, done: false, message: `No correction #${id}.` };
  if (s.status !== 'pending') return { s, done: false, message: `#${id} was already ${s.status}; left as it is.` };
  if (action === 'approve') {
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
  const status = action === 'approve' ? 'approved' : 'rejected';
  await p.query("update suggestions set status = $2, reviewed_at = now() where id = $1 and status = 'pending'", [id, status]);
  return { s: { ...s, status }, done: true, message: `${action === 'approve' ? 'Approved' : 'Rejected'}:\n${show({ ...s, status })}` };
}

async function main([cmd = 'list', arg] = []) {
  if (!db()) throw new Error('DATABASE_URL is not set.');
  await migrate();
  const p = db();
  if (cmd === 'list' || cmd === 'all') {
    const rows = await listSuggestions(p, { all: cmd === 'all' });
    console.log(rows.length ? rows.map(show).join('\n') : 'Nothing waiting.');
    return;
  }
  const [{ action, id }] = parseActions(`${cmd} ${arg}`);
  console.log((await decide(p, id, action)).message);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(() => closeDb(), async (e) => { console.error(e.message); await closeDb(); process.exitCode = 1; });
}
