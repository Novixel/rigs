// How much to trust a rig's last reported position. Shared by the server (API) and the app.
//
// Rigs report to the regulator per well (spud, set surface, drill to depth, release), so a rig
// working a pad reports every few days. Long silence, or a release, means it has probably moved.

const DAY = 864e5;
const RELEASED = /\brig\s*released?\b|\breleased\b/i;
const SUSPENDED = /\bsuspend/i;

/**
 * @param {{ date: string, activity?: string }} rig   date: last report (ISO, local or UTC)
 * @param {number} [now]
 * @returns {{ score: number, level: 'fresh'|'recent'|'stale', probablyMoved: boolean, ageDays: number, reason: string }}
 *   score 0-100: 100 = reported in the last day; about 75 at 3 days, 40 at a week, 15 at two weeks.
 */
export function freshness(rig, now = Date.now()) {
  const t = new Date(rig?.date).getTime();
  if (!Number.isFinite(t)) return { score: 0, level: 'stale', probablyMoved: true, ageDays: Infinity, reason: 'No report date.' };
  const ageDays = Math.max(0, (now - t) / DAY);
  const act = String(rig.activity || '');
  let score = 100 * Math.exp(-Math.max(0, ageDays - 1) / 7);
  let probablyMoved = false, reason = '';
  if (RELEASED.test(act)) {
    score *= 0.5;
    if (ageDays > 1) { probablyMoved = true; reason = `Released ${Math.round(ageDays)} d ago: it has probably moved to its next location.`; }
  } else if (SUSPENDED.test(act) && ageDays > 7) {
    probablyMoved = true; reason = `Drilling was suspended ${Math.round(ageDays)} d ago and nothing reported since.`;
  }
  if (!probablyMoved && ageDays > 14) {
    probablyMoved = true; reason = `No report for ${Math.round(ageDays)} days: it has probably moved.`;
  }
  score = Math.round(Math.max(0, Math.min(100, score)));
  const level = ageDays <= 3 ? 'fresh' : ageDays <= 10 ? 'recent' : 'stale';
  return { score, level, probablyMoved, ageDays: Math.round(ageDays * 10) / 10, reason };
}
