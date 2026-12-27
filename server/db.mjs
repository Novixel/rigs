// Postgres for GoToRig (Railway). Everything here is optional at runtime: with no DATABASE_URL,
// or the database down, the server falls back to the bundled public/data/rigs.json.
import pg from 'pg';
import { DEFAULT_ALIASES } from '../public/aliases.js';

let pool = null;
/** Tests only: use this pool (e.g. an in-memory database) instead of DATABASE_URL. */
export function useDb(p) { pool = p; }
export function db() {
  if (pool || !process.env.DATABASE_URL) return pool;
  const url = process.env.DATABASE_URL;
  // Railway's private network (*.railway.internal) is plain TCP; its public proxy needs TLS.
  const ssl = /\.railway\.internal\b|localhost|127\.0\.0\.1/.test(url) || process.env.PGSSL === 'off' ? false : { rejectUnauthorized: false };
  pool = new pg.Pool({ connectionString: url, ssl, max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000 });
  pool.on('error', (e) => console.error('postgres:', e.message));
  return pool;
}
export async function closeDb() { if (pool) { await pool.end(); pool = null; } }

const SCHEMA = `
create table if not exists rigs (
  id            text primary key,
  data          jsonb not null,
  report_date   timestamptz,
  first_seen    timestamptz not null default now(),
  last_seen     timestamptz not null default now(),
  last_run      integer
);
create table if not exists rig_reports (            -- every report ever seen: history past the 60-day window
  rig_id    text not null,
  date      text not null,
  activity  text not null default '',
  well      text not null default '',
  loc       text,
  lat       double precision,
  lon       double precision,
  acc       text,
  prov      text,
  seen_at   timestamptz not null default now(),
  primary key (rig_id, date, activity, well)
);
create table if not exists ingest_runs (
  id           serial primary key,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  ok           boolean,
  rig_count    integer,
  generated    timestamptz,
  window_days  integer,
  sources      jsonb,
  error        text,
  log          text
);
create table if not exists aliases (
  id          serial primary key,
  kind        text not null check (kind in ('road', 'rig', 'operator')),
  alias       text not null,
  canonical   text not null,
  match       text not null default 'name' check (match in ('name', 'token', 'letter-prefix')),
  source      text not null default '',
  confidence  real not null default 0.5 check (confidence between 0 and 1),
  region      text not null default '',
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (kind, alias, region)
);
create table if not exists suggestions (           -- crew corrections, reviewed before use (server/review.mjs)
  id          serial primary key,
  kind        text not null check (kind in ('rig-location', 'road-name', 'rig-alias', 'operator-alias')),
  rig_id      text,
  lat         double precision,
  lon         double precision,
  alias       text,
  canonical   text,
  region      text,
  note        text not null default '',
  status      text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at  timestamptz not null default now(),
  reviewed_at timestamptz
);
create table if not exists rig_overrides (         -- approved "the rig is actually here", until it reports again
  rig_id      text primary key,
  lat         double precision not null,
  lon         double precision not null,
  note        text not null default '',
  created_at  timestamptz not null default now()
);
create table if not exists signups (               -- launch news by email (the supporter bar): the address and when, nothing else
  email       text primary key,
  created_at  timestamptz not null default now()
);
-- site check-ins (server/checkins.mjs, rules in public/checkin.js)
create table if not exists checkin_sites (
  id          serial primary key,
  lat         double precision not null,
  lon         double precision not null,
  rig_id      text,
  label       text not null default '',
  created_at  timestamptz not null default now()
);
create index if not exists checkin_sites_lat on checkin_sites (lat);
create table if not exists checkins (
  id          serial primary key,
  site_id     integer not null references checkin_sites (id) on delete cascade,
  status      text not null check (status in ('drilling', 'completion', 'unknown')),
  phone       text not null,                -- hash of the phone's random id: counts different phones, nothing else
  note        text not null default '',
  hidden      boolean not null default false, -- a note taken down (OPS_HIDE_NOTES)
  created_at  timestamptz not null default now()
);
create index if not exists checkins_site on checkins (site_id, created_at desc);
create index if not exists checkins_at on checkins (created_at);
create table if not exists ideas (                 -- feature ideas sent with a tip (server/money.mjs); read in the ops logs
  id          serial primary key,
  ref         text not null unique,           -- also on the tip link, to match a tip to its idea
  idea        text not null,
  created_at  timestamptz not null default now()
);
-- back up with email, no account (server/restore.mjs): a keyed hash of the email, never the address
create table if not exists restore_backups (
  id          serial primary key,
  email_hash  text not null unique,
  data        jsonb,                          -- { v, sites, layers, base } (public/restore.js)
  version     integer not null default 0,     -- +1 on every save, so two phones don't overwrite each other unseen
  bytes       integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  used_at     timestamptz not null default now()  -- last save or restore; deleted after 2 years without one
);
create table if not exists restore_phones (      -- linked phones: a hash of each phone's own key
  token_hash  text primary key,
  backup_id   integer not null references restore_backups (id) on delete cascade,
  created_at  timestamptz not null default now(),
  last_seen   timestamptz not null default now()
);
create table if not exists restore_codes (       -- emailed codes and links (hashes), good for 30 minutes
  id          serial primary key,
  email_hash  text not null,
  code_hash   text not null,
  link_hash   text not null unique,
  expires_at  timestamptz not null,
  tries       integer not null default 0,
  used        boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists restore_codes_email on restore_codes (email_hash, created_at desc);
create table if not exists kv (                     -- small state that must outlive a container (ST1 daily records)
  key         text primary key,
  value       jsonb not null,
  updated_at  timestamptz not null default now()
);
-- GoToRig's own copy of every well and facility in Alberta and BC (server/energy.mjs), so a government map
-- server outage doesn't blank the map. Nothing is deleted: a site its source stops listing gets removed_at.
create table if not exists energy_sites (
  kind        text not null check (kind in ('well', 'fac')),
  prov        text not null check (prov in ('ab', 'bc')),
  id          text not null,                  -- AB well: licence number; BC well: WA number; facilities: their ids
  lat         double precision not null,
  lon         double precision not null,
  gone        boolean not null default false, -- abandoned / reclaimed / cancelled: a small grey dot (facilities: not drawn)
  data        jsonb not null,                 -- what a tap shows (operator, status, dates…)
  hash        text not null,                  -- of the above, to spot a change cheaply
  source      text not null,                  -- aer-st37 | aer-st102 | bcer
  first_seen  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  removed_at  timestamptz,
  primary key (kind, prov, id)
);
create index if not exists energy_sites_geo on energy_sites (kind, lat, lon) where removed_at is null;
create table if not exists energy_changes (         -- every addition, change, removal and return after the first fill
  id          bigserial primary key,
  at          timestamptz not null default now(),
  kind        text not null,
  prov        text not null,
  site_id     text not null,
  change      text not null check (change in ('added', 'changed', 'removed', 'back')),
  diff        jsonb,                          -- changed / back: { field: [before, after] }
  site        jsonb,                          -- added: the whole site
  source      text not null,
  version     text not null default ''        -- the source file's date (AER) or the day (BCER)
);
create index if not exists energy_changes_site on energy_changes (kind, prov, site_id, at desc);
create index if not exists energy_changes_at on energy_changes (at);
create table if not exists energy_runs (            -- each refresh of a source: when, which file, what changed
  id          serial primary key,
  at          timestamptz not null default now(),
  source      text not null,
  kind        text not null,
  prov        text not null,
  version     text not null default '',
  ok          boolean not null,
  counts      jsonb
);
-- GoToRig's own copy of the lease roads (server/leaseroads.mjs): Alberta's access roads and BC's oil and gas
-- roads. Its history (lines added, removed, back) goes in energy_changes and energy_runs with kind 'road'.
create table if not exists road_lines (
  prov        text not null check (prov in ('ab', 'bc')),
  id          text not null,                  -- a hash of the line's type, name, number and shape
  cls         text not null default '',       -- AB: FEATURE_TYPE (4 one-lane gravel, 5 two-lane gravel…); BC: ROAD_TYPE
  name        text not null default '',
  ref         text not null default '',       -- AB highway number; BC road permit number
  line        text not null,                  -- encoded polyline (public/leaseroads.js)
  bbox        box not null,                   -- (lon, lat) corners, for finding the lines in a map square
  first_seen  timestamptz not null default now(),
  removed_at  timestamptz,
  primary key (prov, id)
);
create index if not exists road_lines_box on road_lines using gist (bbox) where removed_at is null;
create table if not exists road_seen (               -- the lines a full copy under way has seen so far (emptied when it ends)
  prov text not null,
  id   text not null,
  primary key (prov, id)
);
-- GoToRig's own copy of the land grid (server/gridcopy.mjs): Alberta's townships and sections (ATS), and BC's
-- Peace River Block townships and sections and NTS blocks (BCER). Quarters, LSDs and NTS units are drawn by
-- splitting these. History in energy_changes and energy_runs with kind 'grid'.
create table if not exists grid_cells (
  part        text not null,                  -- which layer: ab-twp, ab-sec, bc-twp, bc-sec, bc-nts
  id          text not null,                  -- a hash of the shape's type, name and outline
  cls         text not null,                  -- twp, sec or blk (NTS block)
  name        text not null,                  -- m-twp-rge, m-twp-rge-sec, or the NTS block (094J16B)
  ref         text not null default '',
  line        text not null,                  -- the outline, encoded (public/leaseroads.js)
  bbox        box not null,
  first_seen  timestamptz not null default now(),
  removed_at  timestamptz,
  primary key (part, id)
);
create index if not exists grid_cells_box on grid_cells using gist (bbox) where removed_at is null;
create table if not exists grid_seen (               -- the shapes a full copy under way has seen so far (emptied when it ends)
  part text not null,
  id   text not null,
  primary key (part, id)
);
create table if not exists road_cache (             -- OpenStreetMap roads for route searches (server/roads.mjs): public map data, gzipped
  key         text primary key,                     -- sha-256 of the Overpass query
  body        bytea not null,
  fetched_at  timestamptz not null default now(),
  used_at     timestamptz not null default now()
);
`;

/** Create tables and seed the built-in aliases (existing rows are left as they are). */
export async function migrate() {
  const p = db();
  if (!p) return false;
  await p.query(SCHEMA);
  for (const a of DEFAULT_ALIASES) {
    await p.query(`insert into aliases (kind, alias, canonical, match, source, confidence, region)
      values ($1, $2, $3, $4, $5, $6, $7) on conflict (kind, alias, region) do nothing`,
    [a.kind, a.alias, a.canonical, a.match, a.source, a.confidence, a.region]);
  }
  return true;
}

/** Store for build-data's saved state, backed by the kv table. */
export const kvStore = {
  async get(key) { return (await db().query('select value from kv where key = $1', [key])).rows[0]?.value ?? null; },
  async set(key, value) {
    await db().query(`insert into kv (key, value, updated_at) values ($1, $2, now())
      on conflict (key) do update set value = excluded.value, updated_at = now()`, [key, JSON.stringify(value)]);
  },
};

/** Save one ingest's result: upsert every rig, add their reports to the long history. */
export async function saveRun(runId, data) {
  const c = await db().connect();
  try {
    await c.query('begin');
    for (const r of data.rigs) {
      await c.query(`insert into rigs (id, data, report_date, last_seen, last_run) values ($1, $2, $3, now(), $4)
        on conflict (id) do update set data = excluded.data, report_date = excluded.report_date, last_seen = now(), last_run = excluded.last_run`,
      [r.id, JSON.stringify(r), toTs(r.date), runId]);
      for (const h of [r, ...(r.history || [])]) {
        if (!h.date) continue;
        await c.query(`insert into rig_reports (rig_id, date, activity, well, loc, lat, lon, acc, prov)
          values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict do nothing`,
        [r.id, h.date, h.activity || '', h.well || '', h.loc, h.lat, h.lon, h.acc, r.prov]);
      }
    }
    await c.query(`update ingest_runs set finished_at = now(), ok = true, rig_count = $2, generated = $3, window_days = $4, sources = $5 where id = $1`,
      [runId, data.rigs.length, data.generated, data.windowDays, JSON.stringify(data.sources)]);
    await c.query('commit');
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally { c.release(); }
}
const toTs = (d) => { const t = new Date(d); return Number.isFinite(t.getTime()) ? t.toISOString() : null; };

/** The current rig list (rigs in the latest successful run), shaped like rigs.json; null if there is none yet. */
export async function currentRigs() {
  const p = db();
  if (!p) return null;
  const run = (await p.query('select * from ingest_runs where ok order by id desc limit 1')).rows[0];
  if (!run) return null;
  const rows = (await p.query(`select r.data, o.lat as o_lat, o.lon as o_lon, o.note as o_note, o.created_at as o_at
    from rigs r left join rig_overrides o on o.rig_id = r.id and o.created_at > coalesce(r.report_date, 'epoch')
    where r.last_run = $1`, [run.id])).rows;
  // A crew correction (approved) wins until the rig files a newer report.
  const rigs = rows.map((r) => (r.o_lat == null ? r.data
    : { ...r.data, lat: r.o_lat, lon: r.o_lon, acc: 'crew', crewNote: r.o_note, crewAt: r.o_at.toISOString() }));
  return { generated: run.generated.toISOString(), windowDays: run.window_days, sources: run.sources, rigs };
}

export async function activeAliases() {
  const p = db();
  if (!p) return null;
  return (await p.query(`select kind, alias, canonical, match, source, confidence, region from aliases where active order by kind, alias`)).rows;
}

export async function lastRuns(n = 5) {
  const p = db();
  if (!p) return [];
  return (await p.query('select id, started_at, finished_at, ok, rig_count, error from ingest_runs order by id desc limit $1', [n])).rows;
}

/** Store a crew correction as pending. Returns its id. */
/** Store a sign-up. Resolves to true when new, false when the address was already on the list. */
export async function addSignup(email) {
  return (await db().query('insert into signups (email) values ($1) on conflict (email) do nothing returning email', [email])).rowCount === 1;
}

/** Store a feature idea sent with a tip. Resolves to true when new (a reference is only used once). */
export async function addIdea(ref, idea) {
  return (await db().query('insert into ideas (ref, idea) values ($1, $2) on conflict (ref) do nothing', [ref, idea])).rowCount === 1;
}
/** The latest ideas, newest first (for the ops job). */
export async function recentIdeas(n = 30) {
  const p = db();
  if (!p) return [];
  return (await p.query('select id, ref, idea, created_at from ideas order by id desc limit $1', [n])).rows;
}

export async function addSuggestion(x) {
  return (await db().query(`insert into suggestions (kind, rig_id, lat, lon, alias, canonical, region, note)
    values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
  [x.kind, x.rigId, x.lat, x.lon, x.alias, x.canonical, x.region, x.note])).rows[0].id;
}
export async function pendingCount() {
  return +(await db().query("select count(*) from suggestions where status = 'pending'")).rows[0].count;
}
