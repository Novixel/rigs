// "Your rig moved": a saved site that came from a rig remembers which well the rig was on. When
// the rig reports a different well (or, for sites saved before that was kept, sits well away from
// the site), the site gets a heads-up until you look at it.
const R = 6371.0088, rad = Math.PI / 180;
const km = (a, b) => {
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/** The rig's well, for comparing ("" if unknown). */
export const wellKey = (r) => String(r?.uwi || r?.well || r?.licence || '').trim().toLowerCase();

/** One alert, or null: { site, rig, km, newWell } */
export function rigMove(site, rig) {
  if (!site?.rigId || !rig || rig.lat == null) return null;
  if (site.movedSeen && site.movedSeen === rig.date) return null;     // already seen this report
  const d = km(site, rig);
  const now = wellKey(rig);
  const newWell = site.rigWell ? !!now && now !== site.rigWell : false;
  if (site.rigWell ? !newWell : d < 2) return null;
  if (site.rigDate && rig.date && rig.date <= site.rigDate) return null;   // not a newer report
  return { site, rig, km: d, newWell };
}

/** All saved sites whose rig has moved since. */
export function rigMoves(sites, byId) {
  return (sites || []).map((s) => rigMove(s, byId.get(s.rigId))).filter(Boolean);
}

/** What to store on a site saved from a rig (and after "Got it"). */
export const rigStamp = (rig) => ({ rigId: rig.id, rigWell: wellKey(rig), rigDate: rig.date || '', movedSeen: '' });
