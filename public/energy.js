// GoToRig's own copy of the wells and facilities (server/energy.mjs): the map squares it is served in,
// shared by the server and the app. A square is 0.25° of latitude by 0.5° of longitude (about 28 by 32 km),
// small enough that a busy one near Lloydminster stays a quick download.
export const energyCellOf = (lat, lon) => [Math.floor(lat * 4), Math.floor(lon * 2)];
/** A square's edges. */
export const energyBounds = (cy, cx) => ({ s: cy / 4, n: (cy + 1) / 4, w: cx / 2, e: (cx + 1) / 2 });
/** Alberta and BC only (48–61°N, 140–109°W). */
export const energyCellOk = (cy, cx) => Number.isInteger(cy) && Number.isInteger(cx) && cy >= 192 && cy <= 243 && cx >= -280 && cx <= -219;
/** The squares ("cy/cx") that cover a view; none for a view too big to draw dots in. */
export function energyCellsFor(south, west, north, east, max = 24) {
  const [s, w] = energyCellOf(Math.max(48, south), Math.max(-140, west)), [n, e] = energyCellOf(Math.min(60.99, north), Math.min(-109.01, east));
  const out = [];
  for (let y = s; y <= n; y++) for (let x = w; x <= e; x++) if (energyCellOk(y, x)) out.push(`${y}/${x}`);
  return out.length > max ? [] : out;
}
/** Where a card's data came from, when it's GoToRig's copy. */
export const COPY_SOURCE = {
  'aer-st37': 'Alberta Energy Regulator (ST37 well list)',
  'aer-st102': 'Alberta Energy Regulator (ST102 facility list)',
  bcer: 'BC Energy Regulator (BCER Open Data Licence)',
};
