// Builds public/data/dls-townships.json — the offline DLS township corner table —
// from the Government of Alberta ATS v4.1 township polygons (Open Government Licence – Alberta).
//   node scripts/build-grid.mjs
// Only needs re-running if the government republishes the ATS (rare).
import { writeFileSync } from 'node:fs';

const SVC = 'https://geospatial.alberta.ca/titan/rest/services/base/alberta_township_system/MapServer/7/query';
const OUT = new URL('../public/data/dls-townships.json', import.meta.url);

async function fetchAll() {
  const all = [];
  for (let offset = 0; ; offset += 1000) {
    const url = `${SVC}?where=1%3D1&outFields=M,RGE,TWP&outSR=4326&geometryPrecision=6` +
      `&resultOffset=${offset}&resultRecordCount=1000&orderByFields=OBJECTID&f=json`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${r.status} ${url}`);
    const j = await r.json();
    if (j.error) throw new Error(JSON.stringify(j.error));
    all.push(...j.features);
    process.stdout.write(`\r  ${all.length} townships`);
    if (j.features.length < 1000) break;
  }
  console.log();
  return all;
}

// extreme vertex in a direction (sx: +1 east / -1 west, sy: +1 north / -1 south)
const corner = (pts, sx, sy) => {
  let best = null, bv = -Infinity;
  for (const p of pts) { const v = sx * p[0] + sy * p[1] * 1.6; if (v > bv) { bv = v; best = p; } }
  return best;
};

const features = await fetchAll();
const T = new Map();
for (const f of features) {
  const { M, TWP, RGE } = f.attributes;
  const pts = f.geometry.rings.flat();
  const se = corner(pts, 1, -1), sw = corner(pts, -1, -1), nw = corner(pts, -1, 1), ne = corner(pts, 1, 1);
  T.set(`${M}-${TWP}-${RGE}`, { M, TWP, RGE, se, sw, nw, ne });
}

// Fractional townships (cut by the next meridian on the west, or by 60°N on the north):
// sections are still numbered from the SE corner at full size, so give them the
// footprint of a whole township instead of stretching sections to fit.
const width = (t) => ((t.se[0] - t.sw[0]) + (t.ne[0] - t.nw[0])) / 2;
const height = (t) => ((t.nw[1] - t.sw[1]) + (t.ne[1] - t.se[1])) / 2;
let fixedW = 0, fixedH = 0;
for (const t of T.values()) {
  const east = T.get(`${t.M}-${t.TWP}-${t.RGE - 1}`);
  if (east && width(t) < 0.9 * width(east)) {
    const w = width(east);
    t.sw = [t.se[0] - w, t.se[1]]; t.nw = [t.ne[0] - w, t.ne[1]]; fixedW++;
  }
  const south = T.get(`${t.M}-${t.TWP - 1}-${t.RGE}`);
  if (south && height(t) < 0.9 * height(south)) {
    const h = height(south);
    t.nw = [t.nw[0], t.sw[1] + h]; t.ne = [t.ne[0], t.se[1] + h]; fixedH++;
  }
}

const q = (v) => Math.round(v * 1e5);
const rows = [...T.values()].map((t) => {
  const x = q(t.se[0]), y = q(t.se[1]);
  return [t.M, t.TWP, t.RGE, x, y,
    q(t.sw[0]) - x, q(t.sw[1]) - y, q(t.nw[0]) - x, q(t.nw[1]) - y, q(t.ne[0]) - x, q(t.ne[1]) - y];
}).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);

writeFileSync(OUT, JSON.stringify(rows));
console.log(`wrote ${rows.length} townships (${fixedW} fractional-width, ${fixedH} fractional-height fixed)`);
