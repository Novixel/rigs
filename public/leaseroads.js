// GoToRig's own copy of the lease roads (server/leaseroads.mjs): shared by the server and the app.
// Lines travel as encoded polylines (the common 5-decimal format, about 1 m), served in the same map
// squares as the wells (energy.js).

/** [[lat, lon], …] -> a short string. */
export function encodeLine(pts) {
  let out = '', plat = 0, plon = 0;
  const put = (v) => {
    v = v < 0 ? ~(v << 1) : v << 1;
    while (v >= 0x20) { out += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
    out += String.fromCharCode(v + 63);
  };
  for (const [lat, lon] of pts) {
    const a = Math.round(lat * 1e5), o = Math.round(lon * 1e5);
    put(a - plat); put(o - plon);
    plat = a; plon = o;
  }
  return out;
}
/** The string back to [[lat, lon], …]. */
export function decodeLine(s) {
  const pts = [];
  let i = 0, lat = 0, lon = 0;
  const take = () => {
    let shift = 0, v = 0, b;
    do { b = s.charCodeAt(i++) - 63; v |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20 && i < s.length);
    return v & 1 ? ~(v >> 1) : v >> 1;
  };
  while (i < s.length) { lat += take(); lon += take(); pts.push([lat / 1e5, lon / 1e5]); }
  return pts;
}

/**
 * The copy's rows for a route search ([cls, name, ref, line]) -> the GeoJSON features the government
 * services give (abroads.js / bcroads.js read either the same way).
 */
export function copyToFeatures(prov, rows) {
  return (rows || []).map(([cls, name, ref, line]) => ({
    properties: prov === 'ab' ? { NAME: name || '', HWY_NUMBER: ref || '', FEATURE_TYPE: Number(cls) } : { ROAD_TYPE: cls || null },
    geometry: { type: 'LineString', coordinates: decodeLine(line).map(([lat, lon]) => [lon, lat]) },
  }));
}

// How each road type is drawn: the governments' own colours (Alberta's legend; layers.js BC_ROAD_STYLE),
// at the width their pictures show on screen. Drawn in this order, so the paved roads end up on top.
const AB = {
  12: ['#005ce6', 1, [4, 3]], 2: ['#005ce6', 1, [4, 3]], 1: ['#005ce6', 2],
  14: ['#000', 0.8, [4, 3]], 10: ['#b2b2b2', 1], 4: ['#686868', 1], 5: ['#b2b2b2', 2],
  3: ['#ffa77f', 1], 7: ['#fa3411', 1], 8: ['#fa3411', 1.3], 9: ['#fa3411', 2], 6: ['#e60000', 2],
};
const BC = { ETWA: ['#005ce6', 1.1, [4, 3]], SNIC: ['#005ce6', 1.1, [4, 3]], STLG: ['#000', 1.1, [4, 3]], LTAW: ['#686868', 1.6], '': ['#686868', 1.3] };
const ORDER = [12, 2, 1, 14, 10, 4, 5, 3, 7, 8, 9, 6];
/** [colour, width, dash?] for a line, and its drawing order (low first). */
export function roadStyle(prov, cls) {
  if (prov === 'bc') return { s: BC[cls || ''] || BC[''], z: cls === 'LTAW' ? 2 : 1 };
  const k = Number(cls);
  return { s: AB[k] || AB[4], z: Math.max(0, ORDER.indexOf(k)) };
}
