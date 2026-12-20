// Local deal spots: one small, plainly marked "Sponsored" card for a shop near the rigs, such as
// "Deal near Grande Prairie: 20% off insulated boots this week". Off unless the server turns it
// on (server/money.mjs: DEALS_ENABLED, DEALS_JSON).
//
// Local without tracking: the whole deal list comes down with the app's settings, and the phone
// picks the deal itself from the rig being looked at (or the middle of the map). Nothing about
// where the phone is, or what it looks at, goes to the server or to the shop.
//
// Shared by the app and the server (the server checks deals with the same areas and categories).

/** Areas a deal can be bought for: oilfield towns, each covering ~100 km around it. */
export const DEAL_AREAS = {
  'grande-prairie': { name: 'Grande Prairie', lat: 55.17, lon: -118.8 },
  'dawson-creek': { name: 'Dawson Creek', lat: 55.76, lon: -120.24 },
  'fort-st-john': { name: 'Fort St. John', lat: 56.25, lon: -120.85 },
  'fort-nelson': { name: 'Fort Nelson', lat: 58.81, lon: -122.7 },
  'peace-river': { name: 'Peace River', lat: 56.23, lon: -117.29 },
  'high-level': { name: 'High Level', lat: 58.52, lon: -117.14 },
  'slave-lake': { name: 'Slave Lake', lat: 55.28, lon: -114.77 },
  whitecourt: { name: 'Whitecourt', lat: 54.14, lon: -115.69 },
  edson: { name: 'Edson', lat: 53.58, lon: -116.44 },
  'drayton-valley': { name: 'Drayton Valley', lat: 53.22, lon: -114.98 },
  'red-deer': { name: 'Red Deer', lat: 52.27, lon: -113.81 },
  calgary: { name: 'Calgary', lat: 51.05, lon: -114.07 },
  'medicine-hat': { name: 'Medicine Hat', lat: 50.04, lon: -110.68 },
  lloydminster: { name: 'Lloydminster', lat: 53.28, lon: -110.01 },
  bonnyville: { name: 'Bonnyville', lat: 54.27, lon: -110.74 },
  'fort-mcmurray': { name: 'Fort McMurray', lat: 56.73, lon: -111.38 },
};
export const AREA_KM = 100;

/** Only things a rig hand would stop for. */
export const DEAL_CATEGORIES = ['workwear', 'boots', 'tools', 'safety', 'tires', 'parts', 'fuel', 'hotel', 'camp', 'food'];

const R = 6371;
const rad = (d) => (d * Math.PI) / 180;
function km(a, b) {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** The area a point is in (the nearest town within AREA_KM), or null. */
export function areaAt(p) {
  if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return null;
  let best = null, bestKm = AREA_KM;
  for (const [id, a] of Object.entries(DEAL_AREAS)) {
    const d = km(p, a);
    if (d <= bestKm) { best = id; bestKm = d; }
  }
  return best;
}

const day = (now) => Math.floor(new Date(now).getTime() / 864e5);
const dateOk = (d, now) => (!d.from || d.from <= isoDay(now)) && (!d.until || d.until >= isoDay(now));
export const isoDay = (now) => new Date(now).toISOString().slice(0, 10);

/**
 * The one deal to show near a point today, or null. When an area has several, they take turns by
 * day (the same for everyone, nothing remembered), so each shop gets its fair share.
 */
export function pickDeal(deals, p, now = Date.now()) {
  const area = areaAt(p);
  if (!area || !Array.isArray(deals)) return null;
  const here = deals.filter((d) => d && d.area === area && dateOk(d, now)).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  if (!here.length) return null;
  return { ...here[day(now) % here.length], areaName: DEAL_AREAS[area].name };
}
