// Validates the offline geo engine against official government coordinates.
//   node test/geo.test.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import {
  loadTownships, parseLocation, locate, latLonToDLS, latLonToNTS, ntsBounds, formatDLS, formatNTS,
  describePoint,
} from '../public/geo.js';

const J = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
loadTownships(J('../public/data/dls-townships.json'));

const dist = (lat1, lon1, lat2, lon2) => {
  const dy = (lat1 - lat2) * 110574, dx = (lon1 - lon2) * 111320 * Math.cos((lat1 * Math.PI) / 180);
  return Math.hypot(dx, dy);
};
const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
let failures = 0;
const check = (name, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`); if (!ok) failures++; };

// ---- parsing
const cases = {
  '00/15-31-042-06W5/0': 'dls 15-31-042-06 W5M',
  '15-31-42-6 W5': 'dls 15-31-042-06 W5M',
  '15-31-42-6-W5M': 'dls 15-31-042-06 W5M',
  'SE-31-42-6-W5': 'dls SE-31-042-06 W5M',
  'ne 3-80-12 w6': 'dls NE-03-080-12 W6M',
  '31-42-6W5': 'dls 31-042-06 W5M',
  '102/08-17-012-12W4/00': 'dls 08-17-012-12 W4M',
  'd-041-A/094-G-01': 'nts d-041-A/094-G-01',
  'B-C041-A/094-G-01': 'nts b-041-A/094-G-01',
  'A- 035-G/094-G-10': 'nts a-035-G/094-G-10',
  '200/d-96-H/94-A-15/00': 'nts d-096-H/094-A-15',
  'A 12-B 94-A-16': 'nts a-012-B/094-A-16',
  'a 12 b 94 a 16': 'nts a-012-B/094-A-16',
  '52.66, -114.85': 'latlon',
  '-114.85 52.66': 'latlon',
};
for (const [input, want] of Object.entries(cases)) {
  const l = parseLocation(input);
  const got = l ? `${l.type}${l.type === 'dls' ? ' ' + formatDLS(l) : l.type === 'nts' ? ' ' + formatNTS(l) : ''}` : 'null';
  check(`parse "${input}"`, got === want, `→ ${got}`);
}
for (const junk of ['12-25-2026', 'hello', '99-99-999-99 W5', '1-2-3']) {
  check(`reject "${junk}"`, parseLocation(junk) === null, '');
}

// ---- Alberta: LSD centre vs official ATS v4.1 LSD polygon centroids
{
  const rows = J('./fixtures/ab_lsd.json');
  const errs = []; let reverseOk = 0;
  for (const [m, twp, rge, sec, lsd, x, y] of rows) {
    const g = locate({ type: 'dls', m, twp, rge, sec, lsd });
    errs.push(g ? dist(g.lat, g.lon, y, x) : 1e9);
    const r = latLonToDLS(y, x);
    if (r && r.m === m && r.twp === twp && r.rge === rge && r.sec === sec && r.lsd === lsd) reverseOk++;
  }
  check('AB LSD centre accuracy', pct(errs, 0.9) < 60 && pct(errs, 0.99) < 400,
    `n=${rows.length} p50=${pct(errs, 0.5).toFixed(0)}m p90=${pct(errs, 0.9).toFixed(0)}m p99=${pct(errs, 0.99).toFixed(0)}m`);
  check('AB point→LSD round trip', reverseOk / rows.length > 0.97, `${reverseOk}/${rows.length}`);
}

// ---- BC NTS: official BCER well surface points must sit in their quarter unit
{
  const fs = J('./fixtures/bc_nts.json').features;
  let inside = 0, reverse = 0, n = 0; const errs = [];
  for (const f of fs) {
    const l = parseLocation(f.attributes.WELL_SURFACE_LOCATION);
    if (!l) continue;
    n++;
    const b = ntsBounds(l), { x, y } = f.geometry;
    const tol = 0.0005;
    if (y >= b.s - tol && y <= b.n + tol && x >= b.w - tol && x <= b.e + tol) inside++;
    errs.push(dist((b.s + b.n) / 2, (b.w + b.e) / 2, y, x));
    const r = latLonToNTS(y, x);
    if (r && formatNTS(r) === formatNTS(l)) reverse++;
  }
  check('BC NTS well inside its quarter unit', inside / n > 0.95, `${inside}/${n} p50=${pct(errs, .5).toFixed(0)}m p90=${pct(errs, .9).toFixed(0)}m`);
  check('BC point→NTS round trip', reverse / n > 0.9, `${reverse}/${n}`);
}

// ---- BC Peace River Block DLS (W6M, extrapolated past the AB border)
{
  const fs = J('./fixtures/bc_dls.json').features;
  const errs = []; let reverse = 0, n = 0;
  for (const f of fs) {
    const l = parseLocation(f.attributes.WELL_SURFACE_LOCATION.trim() + ' W6');
    if (!l) continue;
    n++;
    const g = locate(l);
    errs.push(g ? dist(g.lat, g.lon, f.geometry.y, f.geometry.x) : 1e9);
    const r = latLonToDLS(f.geometry.y, f.geometry.x);
    if (r && r.twp === l.twp && r.rge === l.rge && r.sec === l.sec && r.lsd === l.lsd) reverse++;
  }
  // a well can be anywhere in its 400 m LSD, so ~300 m from the centre is "correct"
  check('BC PRB LSD centre vs well', pct(errs, 0.5) < 250 && pct(errs, 0.9) < 450,
    `n=${n} p50=${pct(errs, .5).toFixed(0)}m p90=${pct(errs, .9).toFixed(0)}m p99=${pct(errs, .99).toFixed(0)}m`);
  check('BC PRB point→LSD', reverse / n > 0.85, `${reverse}/${n}`);
}

// ---- describePoint picks the right grids
{
  const ab = describePoint(52.6670, -114.8502);
  check('AB point has DLS, no NTS', ab.dls && !ab.nts, ab.dls ? formatDLS(ab.dls) : '');
  const bc = describePoint(57.03554, -122.00868);
  check('BC point has NTS', bc.nts && formatNTS(bc.nts) === 'b-041-A/094-G-01', bc.nts ? formatNTS(bc.nts) : '');
  check('BC point north of PRB has no DLS', !bc.dls, bc.dls ? formatDLS(bc.dls) : '');
  const border = describePoint(55.31829, -120.00855);   // just inside BC, south of the PRB
  check('BC border point south of PRB has no DLS', !border.dls && border.nts, border.dls ? formatDLS(border.dls) : '');
  const prb = describePoint(56.01254, -120.55448);      // BCER well 13-11-081-17
  check('PRB point has DLS', prb.dls && formatDLS(prb.dls) === '13-11-081-17 W6M', prb.dls ? formatDLS(prb.dls) : '');
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
