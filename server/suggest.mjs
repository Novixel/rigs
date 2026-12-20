// Checking what a crew sends in (POST /api/suggestions) before it is stored for review.
export const text = (v, max) => (typeof v === 'string' ? v.trim().replace(/[\u0000-\u001f]/g, ' ').slice(0, max) : '');
const coord = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);

/** { x } a clean suggestion, or { error } a message for the person who sent it. */
export function cleanSuggestion(b) {
  const kind = ['rig-location', 'road-name', 'rig-alias', 'operator-alias'].includes(b?.kind) ? b.kind : null;
  if (!kind) return { error: 'Unknown kind of correction.' };
  const x = { kind, rigId: text(b.rigId, 40) || null, lat: coord(b.lat, 48, 61), lon: coord(b.lon, -140, -109),
    alias: text(b.alias, 60) || null, canonical: text(b.canonical, 80) || null, region: text(b.region, 60) || null, note: text(b.note, 500) };
  if (kind === 'rig-location' && (!x.rigId || x.lat == null || x.lon == null)) return { error: 'Pick the rig and tap where it is (Alberta or BC).' };
  if (kind !== 'rig-location' && (!x.alias || !x.canonical)) return { error: 'Give both the nickname and what it means.' };
  return { x };
}
