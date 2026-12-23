// Road data for route searches ("Place pins for me", finding a site from pasted directions).
// Phones used to ask OpenStreetMap's free Overpass servers directly, and those are often busy (two
// of the four were "at capacity" during the Dec 23 route tests). The server asks for them instead,
// with retries, and keeps each answer for 14 days, so the next search from the same town is quick.
//
// Only the public road map is stored: the key is a hash of the query and the body is OSM roads.
// No phone, address or account is attached. Rows past ROAD_CACHE_ROWS (least recently used) are dropped.
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { roadQuery, overpass } from '../public/follow.js';

export const ROAD_TTL_DAYS = 14;
const MAX_ROWS = () => Math.max(10, Number(process.env.ROAD_CACHE_ROWS) || 80);
const MAX_AREA = 3;   // square degrees: about 330 x 190 km at 55°N, past any route the app asks for

const inside = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const pt = (p) => Array.isArray(p) && p.length === 2 && inside(p[0], 41, 70) && inside(p[1], -141, -52);

/** A request from fetchRoadsIn (public/follow.js) -> { box, start, dest }, or null if it isn't one. */
export function cleanRoadAsk(b) {
  const box = b?.box;
  if (!Array.isArray(box) || box.length !== 4 || !box.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  const [s, w, n, e] = box;
  if (!(n > s && e > w) || (n - s) * (e - w) > MAX_AREA || !pt([s, w]) || !pt([n, e])) return null;
  if (!pt(b.start) || !pt(b.dest)) return null;
  const within = (p) => p[0] >= s && p[0] <= n && p[1] >= w && p[1] <= e;
  if (!within(b.start) || !within(b.dest)) return null;
  const r = (v, k) => Math.round(v * k) / k;
  return { box: box.map((v) => r(v, 100)), start: b.start.map((v) => r(v, 200)), dest: b.dest.map((v) => r(v, 200)) };
}

/**
 * The roads for an ask, as gzipped Overpass JSON: from the cache, else from Overpass (then kept).
 * @returns {{ gz: Buffer, cached: boolean }}
 */
export async function roadsFor(pool, ask, { fetchFn = fetch, pauses } = {}) {
  const q = roadQuery(ask.box, ask.start, ask.dest);
  const key = createHash('sha256').update(q).digest('hex');
  if (pool) {
    const hit = (await pool.query(`update road_cache set used_at = now() where key = $1 and fetched_at > now() - interval '${ROAD_TTL_DAYS} days' returning body`, [key])).rows[0];
    if (hit) return { gz: hit.body, cached: true };
  }
  const { text } = await overpass(q, { fetchFn, pauses });
  const gz = gzipSync(text);
  if (pool) {
    await pool.query(`insert into road_cache (key, body) values ($1, $2)
      on conflict (key) do update set body = excluded.body, fetched_at = now(), used_at = now()`, [key, gz]);
    await pool.query(`delete from road_cache where key in (select key from road_cache order by used_at desc offset $1)`, [MAX_ROWS()]);
  }
  return { gz, cached: false };
}

/** For tests and the ops log: what an entry holds. */
export const unzipRoads = (gz) => JSON.parse(gunzipSync(gz).toString('utf8'));
