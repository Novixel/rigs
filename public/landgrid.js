// GoToRig's own copy of the land grid (server/gridcopy.mjs): shared by the server and the app.
//
// The copy holds Alberta's townships and sections (the Government of Alberta's ATS), and BC's Peace River
// Block townships and sections and NTS blocks (the BC Energy Regulator's grid). Everything finer is drawn
// by splitting those: a section's outline has a point at every LSD corner along its sides (4 to a side),
// and an NTS block's at every quarter-unit corner (20 to a side), so quarters, LSDs, units and quarter
// units land where the governments' own grids put them.
//
// Zoomed out (below GRID_FINE_ZOOM) the map asks for townships and NTS blocks in big squares (1° × 2°,
// outlines simplified); zoomed in, for everything in the small squares the wells use (energy.js).

export const ATS_SERVICE = 'https://geospatial.alberta.ca/titan/rest/services/base/alberta_township_system/MapServer';
export const BC_GRID_SERVICE = 'https://geoweb-ags.bc-er.ca/arcgis/rest/services/REFERENCE/GRID_EXT/MapServer';
export const GRID_FINE_ZOOM = 12;

// ---------------------------------------------------------------- the big squares (zoomed out)
export const gridCoarseOf = (lat, lon) => [Math.floor(lat), Math.floor(lon / 2)];
export const gridCoarseBounds = (cy, cx) => ({ s: cy, n: cy + 1, w: cx * 2, e: cx * 2 + 2 });
/** Alberta and BC only (48–61°N, 140–109°W). */
export const gridCoarseOk = (cy, cx) => Number.isInteger(cy) && Number.isInteger(cx) && cy >= 48 && cy <= 60 && cx >= -70 && cx <= -55;
/** The big squares ("cy/cx") that cover a view; none for a view too big. */
export function gridCoarseFor(south, west, north, east, max = 40) {
  const [s, w] = gridCoarseOf(Math.max(48, south), Math.max(-140, west)), [n, e] = gridCoarseOf(Math.min(60.99, north), Math.min(-109.01, east));
  const out = [];
  for (let y = s; y <= n; y++) for (let x = w; x <= e; x++) if (gridCoarseOk(y, x)) out.push(`${y}/${x}`);
  return out.length > max ? [] : out;
}

// ---------------------------------------------------------------- drawing fast
/** [south, west, north, east] around some [lat, lon] points. */
export function ptsBox(pts) {
  let s = 90, n = -90, w = 180, e = -180;
  for (const [la, lo] of pts) { if (la < s) s = la; if (la > n) n = la; if (lo < w) w = lo; if (lo > e) e = lo; }
  return [s, w, n, e];
}
/**
 * Lat/lon -> pixels on one map tile, the same Web Mercator sums Leaflet does (EPSG:3857), without making
 * a point object for every vertex: a tile of a grid square has thousands. ts: tile size in px; tx, ty: the
 * tile's column and row at zoom z.
 */
export function tileProjector(z, tx, ty, ts = 256) {
  const s = ts * 2 ** z, ox = tx * ts, oy = ty * ts, D = Math.PI / 180, M = 85.0511287798;
  return {
    x: (lon) => (lon / 360 + 0.5) * s - ox,
    y: (lat) => { const t = Math.sin(Math.max(-M, Math.min(M, lat)) * D); return (0.5 - Math.log((1 + t) / (1 - t)) / (4 * Math.PI)) * s - oy; },
    /** How many degrees of longitude n pixels are (latitude: fewer, so it's a safe margin either way). */
    deg: (n) => (n * 360) / s,
  };
}

// ---------------------------------------------------------------- splitting a four-sided shape
/**
 * A section's or block's outline ([[lat, lon], …]) -> its four sides, each from one corner to the next in n
 * steps: E and W run south to north, S and N east to west. A side's step points are its own where it has
 * them (an outline from the governments has a point at each LSD or quarter-unit corner), otherwise even
 * steps along it; an outline with a few extra points (where a neighbour's road allowance meets it) still
 * splits. aspect: how wide it should be for its height (1 for a section); off by more than a fifth, or
 * opposite sides of different lengths, it's a part section or block (cut by a meridian or the border) and
 * isn't split (null): it's drawn as an outline only.
 */
export function quadSides(pts, n, aspect = 1) {
  let ring = pts;
  if (ring.length > 1 && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1]) ring = ring.slice(0, -1);
  const L = ring.length;
  if (L < 4 || !(n >= 1)) return null;
  const k = 1.8;   // a degree of latitude is about 1.8 of longitude up here: keeps the corners' pull even
  const pick = (sx, sy) => { let bi = -1, bv = -Infinity; ring.forEach(([la, lo], i) => { const v = sx * lo + sy * la * k; if (v > bv) { bv = v; bi = i; } }); return bi; };
  const se = pick(1, -1), sw = pick(-1, -1), nw = pick(-1, 1), ne = pick(1, 1);
  if (new Set([se, sw, nw, ne]).size < 4) return null;
  const walk = (x, y) => { const out = []; for (let i = x; ; i = (i + 1) % L) { out.push(ring[i]); if (i === y) break; } return out; };
  const fwd = (x, y) => (y - x + L) % L;
  let E, N, W, S;
  if (fwd(se, ne) < fwd(se, nw) && fwd(se, nw) < fwd(se, sw)) { E = walk(se, ne); N = walk(ne, nw); W = walk(nw, sw).reverse(); S = walk(sw, se).reverse(); }
  else if (fwd(se, sw) < fwd(se, nw) && fwd(se, nw) < fwd(se, ne)) { S = walk(se, sw); W = walk(sw, nw); N = walk(nw, ne).reverse(); E = walk(ne, se).reverse(); }
  else return null;
  // Lengths in metres (longitude at its true width): a part section is much narrower or shorter than long.
  const c = Math.cos(ring[0][0] * Math.PI / 180), m = (p, q) => Math.hypot((q[1] - p[1]) * c, q[0] - p[0]) * 111320;
  const len = (side) => side.reduce((t, p, i) => (i ? t + m(side[i - 1], p) : 0), 0);
  const [le, lw, ls, ln] = [E, W, S, N].map(len);
  if (Math.min(le, lw) / Math.max(le, lw) < 0.85 || Math.min(ls, ln) / Math.max(ls, ln) < 0.85 || (ls + ln) / (le + lw) / aspect < 0.8 || (ls + ln) / (le + lw) / aspect > 1.25) return null;
  return { n, E: steps(E, n, m), N: steps(N, n, m), W: steps(W, n, m), S: steps(S, n, m) };
}
/** n + 1 points along a side: its own point near each step where there is one (within an eighth of a step), else an even step. */
function steps(side, n, m) {
  if (side.length === n + 1) return side;
  const at = [0];
  for (let i = 1; i < side.length; i++) at.push(at[i - 1] + m(side[i - 1], side[i]));
  const T = at.at(-1), out = [side[0]];
  for (let j = 1; j < n; j++) {
    const t = T * j / n;
    let best = -1, bd = T / n / 8;
    for (let i = 1; i < side.length - 1; i++) { const d = Math.abs(at[i] - t); if (d < bd) { bd = d; best = i; } }
    if (best >= 0) { out.push(side[best]); continue; }
    let i = 1; while (i < side.length - 1 && at[i] < t) i++;
    const f = (t - at[i - 1]) / ((at[i] - at[i - 1]) || 1);
    out.push([side[i - 1][0] + (side[i][0] - side[i - 1][0]) * f, side[i - 1][1] + (side[i][1] - side[i - 1][1]) * f]);
  }
  out.push(side.at(-1));
  return out;
}
const cross = (a, b, c, d) => {   // where line a-b meets line c-d (falls back to the middle of the two)
  const x1 = a[1], y1 = a[0], x2 = b[1], y2 = b[0], x3 = c[1], y3 = c[0], x4 = d[1], y4 = d[0];
  const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(den) < 1e-14) return [(a[0] + b[0] + c[0] + d[0]) / 4, (a[1] + b[1] + c[1] + d[1]) / 4];
  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den;
  return [y1 + t * (y2 - y1), x1 + t * (x2 - x1)];
};
/** The grid point on row line i (0 = south side) and column line j (0 = east side). */
export function quadPoint(q, i, j) {
  if (i === 0) return q.S[j];
  if (i === q.n) return q.N[j];
  if (j === 0) return q.E[i];
  if (j === q.n) return q.W[i];
  return cross(q.E[i], q.W[i], q.S[j], q.N[j]);
}
/**
 * The lines that split it into m × m cells (m divides n): row lines then column lines, each [[lat, lon], [lat, lon]].
 * except: leave out the ones that a split into that many cells already draws (quarters' lines among the LSDs').
 */
export function quadLines(q, m, except = 0) {
  const step = q.n / m, skip = except ? q.n / except : 0, out = [];
  for (let i = step; i < q.n; i += step) if (!skip || i % skip) out.push([q.E[i], q.W[i]]);
  for (let j = step; j < q.n; j += step) if (!skip || j % skip) out.push([q.S[j], q.N[j]]);
  return out;
}
/** The middle of cell (row r from the south, column c from the east) of m × m. */
export function quadCentre(q, m, r, c) {
  const k = q.n / m, p = [quadPoint(q, r * k, c * k), quadPoint(q, r * k, (c + 1) * k), quadPoint(q, (r + 1) * k, c * k), quadPoint(q, (r + 1) * k, (c + 1) * k)];
  return [(p[0][0] + p[1][0] + p[2][0] + p[3][0]) / 4, (p[0][1] + p[1][1] + p[2][1] + p[3][1]) / 4];
}
// Canadian grids number cells from the south-east corner, back and forth (row 0 east to west, row 1 west to east…).
const snake = (r, c, per) => r * per + (r % 2 === 0 ? c : per - 1 - c);

// ---------------------------------------------------------------- what to draw at a zoom
// Drawn in the colours of the governments' own pictures, before the look the app gives both (style.css .ats:
// inverted and brightened): their labels are black with a white edge there, so white with a black edge on
// screen; Alberta's lines mid grey; BC's sections dark and its township and map area edges light. The
// zooms are the ones their pictures show each thing from, on screen.
// (Given before that look: on screen a grey comes out (255 - this) x 1.6, so lighter here is darker there.)
const LINE = {
  twp: ['#b9b9b9', 1.5], sec: ['#a5a5a5', 1], qtr: ['#969696', 0.8], lsd: ['#8c8c8c', 0.7],
  'prb-twp': ['#8a8a8a', 1.6], 'prb-sec': ['#cacaca', 1.6], 'prb-qtr': ['#b4b4b4', 1], 'prb-lsd': ['#a0a0a0', 0.8],
  area: ['#000', 2], sheet: ['#bfbfbf', 1.8], blk: ['#b5b5b5', 1], unit: ['#a8a8a8', 0.8], qu: ['#969696', 0.6],
};
const FONT = (px) => `bold ${px}px Arial, Helvetica, sans-serif`;
const pad = (v, w) => String(v).padStart(w, '0');
const bboxOf = (pts) => { let s = 90, n = -90, w = 180, e = -180; for (const [la, lo] of pts) { if (la < s) s = la; if (la > n) n = la; if (lo < w) w = lo; if (lo > e) e = lo; } return [s, w, n, e]; };
const midOf = (pts) => { const [s, w, n, e] = bboxOf(pts); return [(s + n) / 2, (w + e) / 2]; };
const LETTERS = 'ABCDEFGHIJKL';
const QUARTERS = [['SE', 0, 0], ['SW', 0, 1], ['NW', 1, 1], ['NE', 1, 0]];
/** Where a cell sits in a back-and-forth grid of per columns: [row from the south, column from the east]. */
const place = (i, per) => { const r = Math.floor(i / per); return [r, r % 2 === 0 ? i % per : per - 1 - (i % per)]; };

/**
 * One shape of the copy at zoom z -> { lines: [{ pts, c, w }], labels: [{ at, t, f }] } in lat/lon (a label's
 * t may have line breaks; drawn black with a white edge). cls: twp / sec (Alberta), prb-twp / prb-sec (BC's
 * Peace River Block), blk (NTS block, named for its map area, sheet and letter: 094J16B).
 */
export function gridShape(cls, name, pts, z) {
  const lines = [], labels = [];
  const line = (p, k) => lines.push({ pts: p, c: LINE[k][0], w: LINE[k][1] });
  const label = (at, t, px) => labels.push({ at, t, f: FONT(px) });
  const prb = cls.startsWith('prb-'), kind = prb ? cls.slice(4) : cls, k = (x) => (prb ? 'prb-' + x : x);
  if (kind === 'twp') {
    line(pts, k('twp'));
    const [m, t, r] = name.split('-').map(Number);
    if (z >= 10 && z <= 14 && t) label(midOf(pts), prb ? `T${pad(t, 3)} - R${pad(r, 2)}` : `T${t}\nR${r}\nW${m} M`, z >= 13 ? 13 : 12);
  } else if (kind === 'sec') {
    if (z < (prb ? 12 : 13)) return { lines, labels };
    line(pts, k('sec'));
    const q = quadSides(pts, 4);
    const [m, t, r, s] = name.split('-').map(Number);
    const mid = q ? quadPoint(q, 2, 2) : midOf(pts);
    if (z >= 15 && !prb) label(mid, `Sec ${s} T ${t} R${r} W${m}M`, 13);
    else if (z >= 13) label(prb ? midOf(pts) : mid, prb ? pad(s, 2) : String(s), 12);
    if (q && z >= 14) {
      for (const l of quadLines(q, 2)) line(l, k('qtr'));
      if (!prb) for (const [t2, r2, c2] of QUARTERS) label(quadCentre(q, 2, r2, c2), t2, 11);
    }
    if (q && z >= 15) {
      for (const l of quadLines(q, 4, 2)) line(l, k('lsd'));
      for (let r2 = 0; r2 < 4; r2++) for (let c2 = 0; c2 < 4; c2++) label(quadCentre(q, 4, r2, c2), String(snake(r2, c2, 4) + 1), 11);
    }
  } else if (kind === 'blk') {
    const area = name.slice(0, 4), sheet = Number(name.slice(4, 6)), block = name.slice(6, 7);
    const [row, colE] = place(LETTERS.indexOf(block), 4), [srow, scolE] = place(sheet - 1, 4);
    // 7.5' of longitude by 5' of latitude. (Zoomed out its outline is just the corners: the units are even steps anyway.)
    const q = quadSides(pts, 20, 1.5 * Math.cos(pts[0][0] * Math.PI / 180));
    if (z >= 11) line(pts, 'blk');
    if (q) {   // the sheet's and the map area's own outlines, along their blocks' outer sides
      const edge = (side, onSheet, onArea) => { if (onSheet) line(side, onArea ? 'area' : 'sheet'); };
      edge(q.S, row === 0, srow === 0); edge(q.N, row === 2, srow === 3); edge(q.E, colE === 0, scolE === 0); edge(q.W, colE === 3, scolE === 3);
    }
    const mid = q ? quadCentre(q, 1, 0, 0) : midOf(pts);
    if (z >= 11 && z <= 13) label(mid, block, 11);
    if (q && block === 'G' && z >= 10 && z <= 12) label([(q.W[0][0] + q.W.at(-1)[0]) / 2, (q.W[0][1] + q.W.at(-1)[1]) / 2], pad(sheet, 2), 12);
    if (q && sheet === 10 && block === 'D' && z >= 9 && z <= 11) label(q.S.at(-1), area, 12);
    if (q && z >= 13) {
      for (const l of quadLines(q, 10)) line(l, 'unit');
      if (z >= 14) for (let r2 = 0; r2 < 10; r2++) for (let c2 = 0; c2 < 10; c2++) label(quadCentre(q, 10, r2, c2), pad(r2 * 10 + c2 + 1, 3), 11);
      if (z >= 16) {
        for (const l of quadLines(q, 20, 10)) line(l, 'qu');
        if (z >= 17) for (let r2 = 0; r2 < 20; r2++) for (let c2 = 0; c2 < 20; c2++) label(quadCentre(q, 20, r2, c2), 'abcd'[[0, 1, 3, 2][(r2 % 2) * 2 + (c2 % 2)]], 11);
      }
    }
  }
  return { lines, labels };
}
