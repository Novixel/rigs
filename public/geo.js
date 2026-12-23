// geo.js — Canadian legal land location engine (runs in browser and Node).
//
//  * DLS / ATS  (Alberta + BC Peace River Block):  LSD-SEC-TWP-RGE W#M
//    Uses a township corner table built from the Government of Alberta ATS v4.1
//    polygons (public/data/dls-townships.json). Townships outside Alberta
//    (BC Peace River Block, W6M ranges past the border) are extrapolated from
//    the same township row.
//  * NTS / BCGS (BC):  q-unit-block/series-area-sheet  e.g. d-041-A/094-G-01
//    Pure math: the NTS grid is defined in latitude/longitude.
//
// Coordinates are [lon, lat] internally (GeoJSON order). Longitudes are negative (West).

// ---------------------------------------------------------------- utilities
const pad = (n, w) => String(n).padStart(w, '0');
const MERIDIAN_LON = { 4: -110.005, 5: -114, 6: -118, 7: -122 };
const snakeCol = (idx, perRow) => {
  // Canadian grids number cells boustrophedon starting in the SE corner:
  // even rows run east→west, odd rows run west→east.
  const row = Math.floor(idx / perRow);
  const i = idx % perRow;
  return { row, colFromEast: row % 2 === 0 ? i : perRow - 1 - i };
};
const snakeIndex = (row, colFromEast, perRow) =>
  row * perRow + (row % 2 === 0 ? colFromEast : perRow - 1 - colFromEast);

// ---------------------------------------------------------------- parsing
const RE_DLS = /^(?:([0-9A-Z]{2,3})\s*\/\s*)?(?:(\d{1,2}|[NS][EW])\s*[-\s]\s*)?(\d{1,2})\s*[-\s]\s*(\d{1,3})\s*[-\s]\s*(\d{1,2})\s*(?:[-\s]\s*)?(?:W\s*(\d)\s*M?)?(?:\s*\/\s*\d{1,2})?$/i;
const RE_NTS = /^(?:\d{3}\s*\/\s*)?([A-D])\s*-\s*[A-Z]?\s*(\d{1,3})\s*-\s*([A-L])\s*\/\s*(\d{2,3})\s*-\s*([A-P])\s*-\s*(\d{1,2})(?:\s*\/\s*\d{2})?$/i;
const RE_LATLON = /^(-?\d{1,3}(?:\.\d+)?)\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)$/;

/** Parse free text into a location descriptor, or null. */
export function parseLocation(text) {
  if (!text) return null;
  const s = String(text).trim().replace(/\s+/g, ' ').replace(/^(lsd|loc|location)\s*/i, '');

  let m = s.match(RE_LATLON);
  if (m) {
    let a = parseFloat(m[1]), b = parseFloat(m[2]);
    // accept "lat, lon" or "lon, lat"; Western Canada lat 48–61, lon −140…−100
    if (Math.abs(a) > 90 || (Math.abs(a) > 61 && Math.abs(b) < 61)) [a, b] = [b, a];
    if (b > 0) b = -b;
    if (a < 40 || a > 75) return null;
    return { type: 'latlon', lat: a, lon: b };
  }

  m = s.match(RE_NTS);
  if (m) {
    const unit = +m[2], sheet = +m[6];
    if (unit < 1 || unit > 100 || sheet < 1 || sheet > 16) return null;
    return {
      type: 'nts', q: m[1].toUpperCase(), unit, block: m[3].toUpperCase(),
      series: +m[4], area: m[5].toUpperCase(), sheet,
    };
  }

  m = s.match(RE_DLS);
  if (m) {
    const part = m[2] ? m[2].toUpperCase() : null;
    const sec = +m[3], twp = +m[4], rge = +m[5], mer = m[6] ? +m[6] : null;
    if (sec < 1 || sec > 36 || twp < 1 || twp > 130 || rge < 1 || rge > 34) return null;
    if (mer != null && (mer < 1 || mer > 7)) return null;
    const loc = { type: 'dls', sec, twp, rge, m: mer };
    if (part && /^\d+$/.test(part)) {
      if (+part < 1 || +part > 16) return null;
      loc.lsd = +part;
    } else if (part) loc.qs = part;
    // A bare "a-b-c" with no meridian is too ambiguous (could be a date, a phone number…)
    if (mer == null && !part) return null;
    return loc;
  }
  return null;
}

// ---------------------------------------------------------------- formatting
export function formatDLS(l) {
  const head = l.lsd ? pad(l.lsd, 2) + '-' : l.qs ? l.qs + '-' : '';
  return `${head}${pad(l.sec, 2)}-${pad(l.twp, 3)}-${pad(l.rge, 2)} W${l.m ?? '?'}M`;
}
export function formatNTS(l) {
  return `${l.q.toLowerCase()}-${pad(l.unit, 3)}-${l.block}/${pad(l.series, 3)}-${l.area}-${pad(l.sheet, 2)}`;
}
export function formatLocation(l) {
  if (!l) return '';
  if (l.type === 'dls') return formatDLS(l);
  if (l.type === 'nts') return formatNTS(l);
  if (l.type === 'latlon') return `${l.lat.toFixed(5)}, ${l.lon.toFixed(5)}`;
  return '';
}

// ---------------------------------------------------------------- NTS (BC)
// The BC petroleum grid is laid out on NAD27; everything else here is NAD83/WGS84.
// Shift fitted against 1,500 BCER well surface points (98% land in their quarter unit).
const NTS_DLON = -0.0015, NTS_DLAT = -0.00005;
/** Bounds of an NTS location: {s, w, n, e}. Works for any level of precision present. */
export function ntsBounds(l) {
  const a = Math.floor(l.series / 10), b = l.series % 10;
  let s = 40 + 4 * b, e = -(48 + 8 * a);               // series: 4° lat × 8° lon
  let h = 1, w = 2;                                      // map area: 1° × 2°
  let c = snakeCol(l.area.charCodeAt(0) - 65, 4);
  s += c.row * h; e -= c.colFromEast * w;
  h /= 4; w /= 4;                                        // sheet: 15' × 30'
  c = snakeCol(l.sheet - 1, 4);
  s += c.row * h; e -= c.colFromEast * w;
  if (l.block) {
    h /= 3; w /= 4;                                      // block: 5' × 7.5'
    c = snakeCol(l.block.charCodeAt(0) - 65, 4);
    s += c.row * h; e -= c.colFromEast * w;
  }
  if (l.unit) {
    h /= 10; w /= 10;                                    // unit: 30" × 45"
    c = { row: Math.floor((l.unit - 1) / 10), colFromEast: (l.unit - 1) % 10 }; // NOT snaked: every row runs E→W
    s += c.row * h; e -= c.colFromEast * w;
  }
  if (l.q) {
    h /= 2; w /= 2;                                      // quarter unit: a=SE b=SW c=NW d=NE
    const qi = 'ABCD'.indexOf(l.q);
    if (qi === 1 || qi === 2) e -= w;
    if (qi === 2 || qi === 3) s += h;
  }
  s += NTS_DLAT; e += NTS_DLON;
  return { s, w: e - w, n: s + h, e };
}

export function latLonToNTS(lat, lon) {
  lat -= NTS_DLAT;
  const x = -(lon - NTS_DLON);
  const a = Math.floor((x - 48) / 8), b = Math.floor((lat - 40) / 4);
  if (a < 8 || a > 11 || b < 0 || b > 6) return null;
  const series = a * 10 + b;
  let fy = lat - (40 + 4 * b), fx = x - (48 + 8 * a);   // offsets from SE corner (deg)
  const step = (h, w, perRow, rows) => {
    const row = Math.min(rows - 1, Math.floor(fy / h)), col = Math.min(perRow - 1, Math.floor(fx / w));
    fy -= row * h; fx -= col * w;
    return snakeIndex(row, col, perRow);
  };
  const area = String.fromCharCode(65 + step(1, 2, 4, 4));
  const sheet = step(0.25, 0.5, 4, 4) + 1;
  const block = String.fromCharCode(65 + step(0.25 / 3, 0.125, 4, 3));
  const ur = Math.min(9, Math.floor(fy / (0.25 / 30))), uc = Math.min(9, Math.floor(fx / 0.0125));
  fy -= ur * (0.25 / 30); fx -= uc * 0.0125;
  const unit = ur * 10 + uc + 1;
  const north = fy >= 0.25 / 60, west = fx >= 0.00625;
  const q = north ? (west ? 'C' : 'D') : (west ? 'B' : 'A');
  return { type: 'nts', q, unit, block, series, area, sheet };
}

// ---------------------------------------------------------------- DLS (AB + BC PRB)
let TWP = null;      // Map "m-twp-rge" -> [seLon,seLat, swLon,swLat, nwLon,nwLat, neLon,neLat]
let ROWS = null;     // Map "m-twp" -> sorted list of known ranges

/** Load the township corner table (rows from dls-townships.json). */
export function loadTownships(rows) {
  TWP = new Map(); ROWS = new Map();
  for (const r of rows) {
    const [m, t, g, x, y, dx1, dy1, dx2, dy2, dx3, dy3] = r;
    const se = [x / 1e5, y / 1e5];
    TWP.set(`${m}-${t}-${g}`, [se[0], se[1],
      (x + dx1) / 1e5, (y + dy1) / 1e5,
      (x + dx2) / 1e5, (y + dy2) / 1e5,
      (x + dx3) / 1e5, (y + dy3) / 1e5]);
    const k = `${m}-${t}`;
    if (!ROWS.has(k)) ROWS.set(k, []);
    ROWS.get(k).push(g);
  }
  for (const v of ROWS.values()) v.sort((a, b) => a - b);
}
export const townshipsLoaded = () => TWP != null;

/** Corners of a township; extrapolates west along the row when outside the table (BC). */
function township(m, twp, rge) {
  if (!TWP) throw new Error('Township table not loaded');
  const hit = TWP.get(`${m}-${twp}-${rge}`);
  if (hit) return { c: hit, exact: true };
  const ranges = ROWS.get(`${m}-${twp}`);
  if (!ranges || ranges.length < 3) return null;
  const last = ranges[ranges.length - 1];
  if (rge < last) return null;                      // gap inside Alberta: refuse to guess
  // average range width from interior (non-fractional) townships of this row
  let wsum = 0, n = 0;
  for (const g of ranges.slice(1, -1)) {
    const c = TWP.get(`${m}-${twp}-${g}`);
    wsum += (c[0] - c[2] + c[6] - c[4]) / 2; n++;
  }
  const wd = wsum / n;
  const c = TWP.get(`${m}-${twp}-${last}`);
  const k = rge - last;
  // The table's westmost township can be a fractional one cut by the AB/BC border,
  // so anchor on its east edge and step whole ranges west.
  const eS = c[0] - k * wd, eN = c[6] - k * wd;
  return { c: [eS, c[1], eS - wd, c[3], eN - wd, c[5], eN, c[7]], exact: false };
}

// bilinear interpolation inside a township quad; u = fraction from east, v = fraction from south
function quadPoint(c, u, v) {
  const lon = c[0] * (1 - u) * (1 - v) + c[2] * u * (1 - v) + c[4] * u * v + c[6] * (1 - u) * v;
  const lat = c[1] * (1 - u) * (1 - v) + c[3] * u * (1 - v) + c[5] * u * v + c[7] * (1 - u) * v;
  return [lon, lat];
}

/** u/v cell (fractions of the township) covered by a DLS location. */
function dlsCell(l) {
  const s = snakeCol(l.sec - 1, 6);
  let u0 = s.colFromEast / 6, v0 = s.row / 6, du = 1 / 6, dv = 1 / 6;
  if (l.lsd) {
    const q = snakeCol(l.lsd - 1, 4);
    du /= 4; dv /= 4;
    u0 += q.colFromEast * du; v0 += q.row * dv;
  } else if (l.qs) {
    du /= 2; dv /= 2;
    if (l.qs[1] === 'W') u0 += du;
    if (l.qs[0] === 'N') v0 += dv;
  }
  return { u0, v0, du, dv };
}

/** Polygon ring [[lon,lat]…] + centre for a DLS location, or null. */
export function dlsGeometry(l) {
  if (!l.m) return null;
  const t = township(l.m, l.twp, l.rge);
  if (!t) return null;
  const { u0, v0, du, dv } = dlsCell(l);
  const ring = [
    quadPoint(t.c, u0, v0), quadPoint(t.c, u0 + du, v0),
    quadPoint(t.c, u0 + du, v0 + dv), quadPoint(t.c, u0, v0 + dv),
  ];
  ring.push(ring[0]);
  const [lon, lat] = quadPoint(t.c, u0 + du / 2, v0 + dv / 2);
  return { ring, lat, lon, exact: t.exact };
}

/**
 * Where a numbered grid road runs, as lines [[lat, lon], …], one piece per township it crosses:
 * Township Road 342 is 2 miles north of township 34's south edge; Range Road 195 is 5 miles west of
 * range 19's east edge (the survey's road allowances). Every meridian (W4, W5, W6) is included, since
 * the numbers repeat; the caller keeps the piece that meets its road. "A" roads (off the grid) → [].
 */
export function gridRoadLines(kind, number) {
  if (!TWP) throw new Error('Township table not loaded');
  const m = /^(\d{2,3})$/.exec(String(number));
  if (!m) return [];
  const main = Math.floor(+m[1] / 10), k = +m[1] % 10;
  if (k > 6) return [];
  const out = [];
  for (const [key, c] of TWP) {
    const [, twp, rge] = key.split('-').map(Number);
    let a, b;
    if (/^town/i.test(kind) && twp === main) { a = quadPoint(c, 0, k / 6); b = quadPoint(c, 1, k / 6); }
    else if (/^range/i.test(kind) && rge === main) { a = quadPoint(c, k / 6, 0); b = quadPoint(c, k / 6, 1); }
    else continue;
    out.push([[a[1], a[0]], [b[1], b[0]]]);
  }
  return out;
}

/** Point → DLS LSD (Alberta, and BC Peace River Block by extrapolation). */
export function latLonToDLS(lat, lon) {
  if (!TWP || lat < 48.99 || lat > 60.05 || lon > -109.9) return null;
  // North of 53.8°N the AB/BC border is the 120th meridian; west of it only the PRB uses DLS.
  if (lon < -120 && lat > 53.8 && !inPeaceRiverBlock(lat, lon)) return null;
  const primary = lon > MERIDIAN_LON[5] ? 4 : lon > MERIDIAN_LON[6] ? 5 : 6;
  // surveyed meridians wander a little, so near one also try the neighbouring meridian
  const cands = [primary];
  if (primary > 4 && lon > MERIDIAN_LON[primary] - 0.05) cands.push(primary - 1);
  if (primary < 6 && lon < MERIDIAN_LON[primary + 1] + 0.05) cands.push(primary + 1);
  for (const m of cands) {
    const hit = searchTownship(m, lat, lon);
    if (hit) return hit;
  }
  return null;
}

// BC only uses the DLS grid inside the Peace River Block (W6M, townships ~75–88).
const inPeaceRiverBlock = (lat, lon) => lat > 55.45 && lat < 56.75 && lon > -122.5 && lon < -119.98;

function searchTownship(m, lat, lon) {
  const twpGuess = Math.floor((lat - 49) / 0.08725) + 1;
  const kmPerDegLon = 111.32 * Math.cos((lat * Math.PI) / 180);
  const rgeGuess = Math.max(1, Math.floor(((MERIDIAN_LON[m] - lon) * kmPerDegLon) / 9.75) + 1);
  for (let dt = 0; dt <= 2; dt++) for (const t of dt ? [twpGuess - dt, twpGuess + dt] : [twpGuess]) {
    for (let dr = 0; dr <= 2; dr++) for (const r of dr ? [rgeGuess - dr, rgeGuess + dr] : [rgeGuess]) {
      if (t < 1 || r < 1) continue;
      const tw = township(m, t, r);
      if (!tw || (!tw.exact && !inPeaceRiverBlock(lat, lon))) continue;
      const uv = invertQuad(tw.c, lon, lat);
      if (!uv) continue;
      const [u, v] = uv;
      if (u < -1e-9 || u > 1 + 1e-9 || v < -1e-9 || v > 1 + 1e-9) continue;
      const cu = Math.min(23, Math.max(0, Math.floor(u * 24)));
      const cv = Math.min(23, Math.max(0, Math.floor(v * 24)));
      const sec = snakeIndex(Math.floor(cv / 4), Math.floor(cu / 4), 6) + 1;
      const lsd = snakeIndex(cv % 4, cu % 4, 4) + 1;
      return { type: 'dls', lsd, sec, twp: t, rge: r, m, exact: tw.exact };
    }
  }
  return null;
}

// Newton iteration to invert the bilinear map.
function invertQuad(c, lon, lat) {
  let u = 0.5, v = 0.5;
  for (let i = 0; i < 8; i++) {
    const [x, y] = quadPoint(c, u, v);
    const ex = x - lon, ey = y - lat;
    const xu = (c[2] - c[0]) * (1 - v) + (c[4] - c[6]) * v, xv = (c[6] - c[0]) * (1 - u) + (c[4] - c[2]) * u;
    const yu = (c[3] - c[1]) * (1 - v) + (c[5] - c[7]) * v, yv = (c[7] - c[1]) * (1 - u) + (c[5] - c[3]) * u;
    const det = xu * yv - xv * yu;
    if (!det) return null;
    u -= (ex * yv - ey * xv) / det;
    v -= (ey * xu - ex * yu) / det;
    if (Math.abs(ex) < 1e-9 && Math.abs(ey) < 1e-9) break;
  }
  return [u, v];
}

// ---------------------------------------------------------------- unified API
/** Resolve any parsed location to {lat, lon, ring?, label, exact}. */
export function locate(l) {
  if (!l) return null;
  if (l.type === 'latlon') return { lat: l.lat, lon: l.lon, label: formatLocation(l), exact: true };
  if (l.type === 'nts') {
    const b = ntsBounds(l);
    return {
      lat: (b.s + b.n) / 2, lon: (b.w + b.e) / 2, exact: true, label: formatNTS(l),
      ring: [[b.e, b.s], [b.w, b.s], [b.w, b.n], [b.e, b.n], [b.e, b.s]],
    };
  }
  if (l.type === 'dls') {
    const g = dlsGeometry(l);
    return g && { ...g, label: formatDLS(l) };
  }
  return null;
}

/** Everything we can say about a point: DLS (if in the grid) + NTS (if in BC). */
export function describePoint(lat, lon) {
  const out = { lat, lon };
  const d = latLonToDLS(lat, lon);
  if (d) out.dls = d;
  // NTS is BC's grid: west of the 120th meridian north of the Rockies, or west of
  // the Continental Divide further south (rough line from 49°N/114°W to 53.8°N/120°W).
  const divideLon = lat >= 53.8 ? -120 : -114.06 - ((lat - 49) / 4.8) * 5.94;
  if (lon < divideLon) {
    const n = latLonToNTS(lat, lon);
    if (n) out.nts = n;
  }
  return out;
}

export const _test = { township, snakeCol, snakeIndex };
