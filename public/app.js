import {
  loadTownships, parseLocation, locate, describePoint, formatDLS, formatNTS,
} from './geo.js';
import { indexRig, matchRigs, queryTokens, uniqueEvents, sameEvent } from './search.js';
import {
  loadSites, saveSites, mergeSites, cleanSite, newId, encodeShare, decodeShare,
  parseDirections, distanceIn, odometer, directionsText, routeLegs, stepIntent, MAX_WAYPOINTS,
  directionsWarnings, parseLandmark, decodeMove, readingsToKm, looksLikeDirections, reversedSheet, flipDirections,
} from './sites.js';
import { STATUSES, CONFIRM, STOP_MS, metresApart, restAt, stoppedFor, likelySite, rigReach, askKey } from './checkin.js';
import { fetchRoadsIn, findStart, routeBox, ROADS_BUSY } from './follow.js';
import { inAlberta, fetchAbRoadsCached, AB_ROADS } from './abroads.js';
import { inBC, fetchBcRoadsCached } from './bcroads.js';
import { followOnRoads, sourcesNote, searchReach } from './dirsearch.js';
import { freshness as rigFreshness } from './fresh.js';
import { applyAliases } from './aliases.js';
import { rigMoves, rigMove, rigStamp } from './alerts.js';
import { cleanEmail, cleanCode, maskEmail, makePayload, cleanPayload } from './restore.js';
import { saveRouteOffline, routeTiles, MAX_ROUTE_TILES } from './offline.js';
import {
  newRecording, addFix, tripKm, makeTrack, trackLines, saveRecording, loadRecording, clearRecording, nextStep, saveOdometer, loadOdometer,
} from './drive.js';
import {
  LAYERS, MIN_ZOOM, loadLayers, saveLayers, AB_WELLS, BC_WELLS, AB_WELL_STYLE, BC_WELL_STYLE, AB_BOUNDS, BC_BOUNDS,
  NEW_WELL_COLOR, addBcLife, BC_ROADS, touchesAB, touchesBC, BC_ROAD_STYLE, BC_FAC, AB_FAC_STYLE, BC_FAC_STYLE,
  facilityQueries, parseFacilities, nearestFacilities, nearness,
  wellQueries, parseWells, nearestPad, POI_COLOR, BRAND_COLOR, isBrandFuel, cellsFor, describePoi,
} from './layers.js';
import { pickDeal } from './deals.js';
import { newIdeaRef, tipLink } from './tip.js';
import { micsEverywhere } from './dictate.js';
import { flickAway, tapOutside } from './flick.js';
import { energyCellsFor, COPY_SOURCE } from './energy.js';
import { roadStyle, copyToFeatures, decodeLine } from './leaseroads.js';
import { ATS_SERVICE, BC_GRID_SERVICE, GRID_FINE_ZOOM, gridCoarseFor, gridShape, ptsBox, tileProjector } from './landgrid.js';

/* global L */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const state = {
  rigs: [], byId: new Map(), index: [], meta: null, me: null, filter: 'all', view: { type: 'list' }, gridReady: false,
  sites: loadSites(), pick: null,
};

// ================================================================== map
const map = L.map('map', { zoomControl: false, preferCanvas: true, worldCopyJump: false, maxZoom: 19 })
  .setView([54.3, -116.5], 6);
const bases = {
  street: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, crossOrigin: 'anonymous', attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }),
  sat: L.layerGroup([
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19, maxNativeZoom: 18, crossOrigin: 'anonymous', attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
    }),
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19, maxNativeZoom: 18, opacity: 0.85, crossOrigin: 'anonymous',
    }),
  ]),
};
let base = bases.street.addTo(map);

// Alberta Township System grid, drawn by the Government of Alberta's public map service.
const ATS = ATS_SERVICE;
// An ArcGIS map service drawn as map tiles (each tile is one export of that square).
// keep(s, w, n, e): only squares it says yes to are asked for (a province's service, its own side of the border).
const ExportLayer = L.TileLayer.extend({
  _isValidTile(c) {
    if (!L.TileLayer.prototype._isValidTile.call(this, c)) return false;
    if (!this.options.keep) return true;
    const b = this._tileCoordsToBounds(c);
    return this.options.keep(b.getSouth(), b.getWest(), b.getNorth(), b.getEast());
  },
  getTileUrl(c) {
    const span = 40075016.68557849 / 2 ** c.z, o = 20037508.342789244;
    const x0 = -o + c.x * span, y1 = o - c.y * span, px = 256 * Math.min(2, Math.ceil(devicePixelRatio || 1));
    return `${this.options.service}/export?bbox=${x0},${y1 - span},${x0 + span},${y1}&bboxSR=3857&imageSR=3857&size=${px},${px}&format=png32&transparent=true${this.options.layers ? '&layers=' + this.options.layers : ''}${this.options.dynamicLayers ? '&dynamicLayers=' + encodeURIComponent(this.options.dynamicLayers) : ''}${this.options.dpi ? '&dpi=' + 96 * px / 256 : ''}&f=image`;
  },
});
const abGrid = new ExportLayer('', { service: ATS, crossOrigin: 'anonymous', minZoom: 9, maxZoom: 19, className: 'ats',
  bounds: AB_BOUNDS, keep: touchesAB, attribution: 'ATS grid © Government of Alberta' });
// BC's half: the BC Energy Regulator's grid service. In the Peace River Block it draws the same township /
// section / quarter grid as Alberta (W6M); elsewhere in BC, the NTS grid (map sheets, blocks A–L, units 1–100).
const BC_GRID = BC_GRID_SERVICE;
const bcGrid = new ExportLayer('', { service: BC_GRID, crossOrigin: 'anonymous', minZoom: 9, maxZoom: 19, className: 'ats',
  bounds: BC_BOUNDS, keep: touchesBC, attribution: 'BC grid © BC Energy Regulator (BCER Open Data Licence)' });
// Underneath: GoToRig's own copy of the grid (server/gridcopy.mjs, public/landgrid.js), drawn in their greys
// with the same look (.ats), so the grid stays on the map when their servers are down. Its own labels show
// only on a province whose service isn't answering; otherwise theirs, on top, are the ones you read.
const gridSquares = new Map();   // 'cy/cx' (small squares) or 't/cy/cx' (big ones) -> items | Promise
function gridSquare(key) {
  const have = gridSquares.get(key);
  if (have) return have;
  // A square outside the copy (404) is empty for good; one that didn't come (server busy, no signal, the
  // copy not in yet) is empty for a minute, then asked again, so a hiccup doesn't leave a hole all visit.
  const later = () => { const none = []; gridSquares.set(key, none); setTimeout(() => { if (gridSquares.get(key) === none) gridSquares.delete(key); }, 60_000); return none; };
  const p = fetch(`api/grid/${key}`, { signal: AbortSignal.timeout(25000) })
    .then((r) => (r.ok ? r.json() : r.status === 404 ? { items: [] } : null))
    .then((j) => {
      if (!j || j.live === false) return later();
      // Each shape as { cls, name, line, b: its box }: a tile skips the ones nowhere near it before any work.
      const items = (Array.isArray(j.items) ? j.items : []).filter((it) => Array.isArray(it) && typeof it[2] === 'string')
        .map(([cls, name, line]) => ({ cls, name, line, b: ptsBox(decodeLine(line)) }));
      if (gridSquares.size > 150) { gridSquares.clear(); shapeWeight = 0; }   // a view needs at most 24
      gridSquares.set(key, items);
      return items;
    })
    .catch(later);
  gridSquares.set(key, p);
  return p;
}
const gridDown = { ab: false, bc: false };   // a province's grid service not answering: draw our labels there
// What to draw for a shape at a zoom (with each line's box), kept on the shape itself, so it goes when its
// square does; past about 150,000 lines and labels in all, every square's are let go and made again as needed.
let shapeWeight = 0;
function gridShapeAt(it, z) {
  const have = it.z?.[z];
  if (have) return have;
  const d = gridShape(it.cls, it.name, decodeLine(it.line), z);
  for (const l of d.lines) l.b = ptsBox(l.pts);
  shapeWeight += d.lines.length + d.labels.length;
  if (shapeWeight > 150_000) {
    for (const items of gridSquares.values()) if (Array.isArray(items)) for (const x of items) x.z = null;
    shapeWeight = d.lines.length + d.labels.length;
  }
  (it.z ||= {})[z] = { ...d, prov: it.cls === 'twp' || it.cls === 'sec' ? 'ab' : 'bc' };
  return it.z[z];
}
const GridCopy = L.GridLayer.extend({
  createTile(c, done) {
    const tile = L.DomUtil.create('canvas', 'grid-tile'), size = this.getTileSize(), dpr = Math.min(2, window.devicePixelRatio || 1);
    tile.width = size.x * dpr; tile.height = size.y * dpr;
    const b = this._tileCoordsToBounds(c), pad = 0.01;
    const S = b.getSouth() - pad, N = b.getNorth() + pad, W = b.getWest() - pad, E = b.getEast() + pad;
    const keys = c.z >= GRID_FINE_ZOOM ? energyCellsFor(S, W, N, E) : gridCoarseFor(S, W, N, E).map((k) => 't/' + k);
    Promise.all(keys.map(gridSquare)).then((lists) => {
      if (!this._map) return done(null, tile);
      const g = tile.getContext('2d'), P = tileProjector(c.z, c.x, c.y, size.x);
      g.scale(dpr, dpr); g.lineCap = 'butt'; g.lineJoin = 'miter';
      // A label is drawn by every tile it's within 90 px of (so one across a tile edge is whole on both).
      const m = gridDown.ab || gridDown.bc ? Math.max(pad, P.deg(90)) : pad;
      const seen = new Set(), shapes = [];
      for (const items of lists) for (const it of items) {
        const b = it.b;
        if (b[0] > N + m || b[2] < S - m || b[1] > E + m || b[3] < W - m) continue;   // nowhere near this tile
        if (seen.has(it.line)) continue;   // a shape on two squares comes in both
        seen.add(it.line);
        shapes.push(gridShapeAt(it, c.z));
      }
      for (const sh of shapes) for (const l of sh.lines) {
        if (l.b[0] > N || l.b[2] < S || l.b[1] > E || l.b[3] < W) continue;
        const pts = l.pts;
        if (pts.length < 2) continue;
        g.beginPath();
        g.moveTo(P.x(pts[0][1]), P.y(pts[0][0]));
        for (let i = 1; i < pts.length; i++) g.lineTo(P.x(pts[i][1]), P.y(pts[i][0]));
        g.strokeStyle = l.c; g.lineWidth = l.w; g.stroke();
      }
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
      for (const sh of shapes) {
        if (!gridDown[sh.prov]) continue;
        for (const l of sh.labels) {
          const x = P.x(l.at[1]);
          if (x < -90 || x > size.x + 90) continue;
          const y0 = P.y(l.at[0]);
          if (y0 < -40 || y0 > size.y + 40) continue;
          g.font = l.f;
          const rows = l.t.split('\n'), h = parseInt(l.f.replace(/^bold /, ''), 10) * 1.15;
          rows.forEach((t, i) => {
            const y = y0 + (i - (rows.length - 1) / 2) * h;
            g.lineWidth = 3.5; g.strokeStyle = '#fff'; g.strokeText(t, x, y);
            g.fillStyle = '#000'; g.fillText(t, x, y);
          });
        }
      }
      done(null, tile);
    });
    return tile;
  },
});
const ownGrid = new GridCopy({ minZoom: MIN_ZOOM.grid, maxZoom: 19, className: 'ats grid-copy', attribution: 'Land grid: GoToRig’s copy' });
const grid = L.layerGroup([ownGrid, abGrid, bcGrid]);
// Lease roads, the ones OpenStreetMap is missing: Alberta's access and facility roads, and the BC
// Energy Regulator's oil and gas road permits, drawn in Alberta's colours (layers.js).
// Underneath: GoToRig's own copy of both (server/leaseroads.mjs), drawn the same way, so the roads stay on
// the map when a government server is down. The governments' pictures draw on top when they load.
const roadCells = new Map();   // 'cy/cx' -> { ab, bc } | Promise
function roadCell(key) {
  const have = roadCells.get(key);
  if (have) return have;
  const p = fetch(`api/roads/${key}`, { signal: AbortSignal.timeout(25000) }).then((r) => (r.ok ? r.json() : {}))
    .then((j) => { const v = { ab: Array.isArray(j.ab) ? j.ab : [], bc: Array.isArray(j.bc) ? j.bc : [] }; if (roadCells.size > 200) roadCells.clear(); roadCells.set(key, v); return v; })
    .catch(() => { roadCells.delete(key); return { ab: [], bc: [] }; });
  roadCells.set(key, p);
  return p;
}
const lineCache = new Map();   // encoded line -> [[lat, lon], …]
const linePts = (s) => { let p = lineCache.get(s); if (!p) { if (lineCache.size > 60000) lineCache.clear(); p = decodeLine(s); lineCache.set(s, p); } return p; };
const RoadLines = L.GridLayer.extend({
  createTile(c, done) {
    const tile = L.DomUtil.create('canvas', 'road-tile'), size = this.getTileSize(), dpr = Math.min(2, window.devicePixelRatio || 1);
    tile.width = size.x * dpr; tile.height = size.y * dpr;
    const b = this._tileCoordsToBounds(c), pad = 0.002;
    const keys = energyCellsFor(b.getSouth() - pad, b.getWest() - pad, b.getNorth() + pad, b.getEast() + pad);
    Promise.all(keys.map(roadCell)).then((cells) => {
      if (!this._map) return done(null, tile);
      const g = tile.getContext('2d'), origin = c.scaleBy(size);
      g.scale(dpr, dpr); g.lineCap = 'round'; g.lineJoin = 'round';
      const S = b.getSouth() - pad, N = b.getNorth() + pad, W = b.getWest() - pad, E = b.getEast() + pad;
      const seen = new Set(), list = [];
      for (const cell of cells) for (const prov of ['ab', 'bc']) for (const [cls, line] of cell[prov] || []) {
        if (seen.has(line)) continue;   // a line crossing two squares comes in both
        seen.add(line);
        list.push({ prov, cls, line, st: roadStyle(prov, cls) });
      }
      list.sort((x, y) => x.st.z - y.st.z);
      // Their pictures are drawn big and shrunk, so their lines look bolder zoomed out: match that.
      const thick = c.z <= 11 ? 1.6 : c.z === 12 ? 1.5 : c.z === 13 ? 1.2 : 1;
      for (const { line, st } of list) {
        const pts = linePts(line);
        let s = 90, n = -90, w = 180, e = -180;
        for (const [la, lo] of pts) { if (la < s) s = la; if (la > n) n = la; if (lo < w) w = lo; if (lo > e) e = lo; }
        if (s > N || n < S || w > E || e < W) continue;   // nowhere near this tile
        const [colour, width, dash] = st.s;
        g.beginPath();
        pts.forEach(([la, lo], i) => { const p = this._map.project([la, lo], c.z).subtract(origin); i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y); });
        g.strokeStyle = colour; g.lineWidth = dash ? width : width * thick; g.setLineDash(dash || []); g.stroke();
      }
      done(null, tile);
    });
    return tile;
  },
});
const ownRoads = new RoadLines({ minZoom: 10, maxZoom: 19, className: 'roads-copy', attribution: 'Lease roads: GoToRig’s copy' });
const abRoads = new ExportLayer('', { service: AB_ROADS, layers: 'show:0', crossOrigin: 'anonymous', minZoom: 10, maxZoom: 19, className: 'abroads', opacity: 0.9,
  bounds: AB_BOUNDS, keep: touchesAB, attribution: 'Access roads © Government of Alberta (OGL-Alberta)' });
const bcRoads = new ExportLayer('', { service: BC_ROADS, dynamicLayers: BC_ROAD_STYLE, crossOrigin: 'anonymous', minZoom: 10, maxZoom: 19, className: 'abroads', opacity: 0.9,
  bounds: BC_BOUNDS, keep: touchesBC, attribution: 'BC oil and gas roads © BC Energy Regulator' });
const leaseRoads = L.layerGroup([ownRoads, abRoads, bcRoads]);
// Wells, drawn by each province's own service in one style (layers.js): violet, abandoned small and
// grey, drilled but not completed (last 12 months) big and green.
// dpi matches the sharper picture asked for on high-density screens, so the dots stay full size.
const wellOpts = { dpi: true, crossOrigin: 'anonymous', minZoom: MIN_ZOOM.wells, maxZoom: 19, className: 'wells-gov' };
// Under the governments' pictures: GoToRig's own copy of every well and facility (server/energy.mjs),
// drawn in the same style, so the map isn't blank when a government server is down (AER's GeoView was
// down for days at Christmas 2026). When their pictures load, they draw on top: the newest wells, live.
const energyCells = new Map();   // 'kind/cy/cx' -> rows | Promise
function energyCell(kind, key) {
  const k = kind + '/' + key, have = energyCells.get(k);
  if (have) return have;
  const p = fetch(`api/energy/${k}`, { signal: AbortSignal.timeout(20000) }).then((r) => (r.ok ? r.json() : { items: [] }))
    .then((j) => { const rows = Array.isArray(j.items) ? j.items : []; energyCells.set(k, rows); return rows; })
    .catch(() => { energyCells.delete(k); return []; });   // offline or busy: try again when the map moves
  energyCells.set(k, p);
  return p;
}
const EnergyDots = L.GridLayer.extend({
  createTile(c, done) {
    const tile = L.DomUtil.create('canvas', 'energy-tile'), size = this.getTileSize(), dpr = Math.min(2, window.devicePixelRatio || 1);
    tile.width = size.x * dpr; tile.height = size.y * dpr;
    const b = this._tileCoordsToBounds(c), pad = 0.003;
    const keys = energyCellsFor(b.getSouth() - pad, b.getWest() - pad, b.getNorth() + pad, b.getEast() + pad);
    Promise.all(keys.map((k) => energyCell(this.options.kind, k))).then((lists) => {
      const g = tile.getContext('2d'), origin = c.scaleBy(size), fac = this.options.kind === 'fac';
      g.scale(dpr, dpr);
      const at = (row) => this._map.project([row[0], row[1]], c.z).subtract(origin);
      const inTile = (p) => p.x > -10 && p.y > -10 && p.x < size.x + 10 && p.y < size.y + 10;
      // Wells: done-with ones small and grey underneath, the rest violet on top. Facilities: teal squares, red edge if sour.
      for (const pass of fac ? [0] : [1, 0]) {
        for (const rows of lists) for (const row of rows) {
          if (!fac && (row[2] & 1) !== pass) continue;
          const p = at(row);
          if (!inTile(p)) continue;
          g.beginPath();
          if (fac) {
            g.rect(p.x - 5, p.y - 5, 10, 10); g.fillStyle = '#0d9488'; g.fill();
            g.lineWidth = row[2] & 2 ? 2.5 : 1; g.strokeStyle = row[2] & 2 ? '#dc2626' : '#fff'; g.stroke();
          } else if (pass) {
            g.arc(p.x, p.y, 3.3, 0, 2 * Math.PI); g.fillStyle = 'rgba(128,134,150,.82)'; g.fill();
            g.lineWidth = 1; g.strokeStyle = 'rgba(255,255,255,.67)'; g.stroke();
          } else {
            g.arc(p.x, p.y, 4.5, 0, 2 * Math.PI); g.fillStyle = '#7c3aed'; g.fill();
            g.lineWidth = 1; g.strokeStyle = '#fff'; g.stroke();
          }
        }
      }
      done(null, tile);
    });
    return tile;
  },
});
const ownWells = new EnergyDots({ kind: 'well', minZoom: MIN_ZOOM.wells, maxZoom: 19, className: 'wells-copy', attribution: 'Wells: GoToRig’s copy of AER and BCER data' });
const ownFacs = new EnergyDots({ kind: 'fac', minZoom: MIN_ZOOM.fac, maxZoom: 19, className: 'fac-copy' });
const abWellsGov = new ExportLayer('', { ...wellOpts, service: AB_WELLS, dynamicLayers: AB_WELL_STYLE, bounds: AB_BOUNDS, keep: touchesAB, attribution: 'Wells © Gov. of Alberta, BC Energy Regulator' });
const bcWellsGov = new ExportLayer('', { ...wellOpts, service: BC_WELLS, dynamicLayers: BC_WELL_STYLE, bounds: BC_BOUNDS, keep: touchesBC });
const wells = L.layerGroup([ownWells, abWellsGov, bcWellsGov]);   // (+ green dots for drilled-not-completed wells: drawPois, from GoToRig's server)
// Facilities (batteries, compressors, plants…): teal squares, red outline where sour / H2S is on record.
const facOpts = { dpi: true, crossOrigin: 'anonymous', minZoom: MIN_ZOOM.fac, maxZoom: 19, className: 'fac-gov' };
const abFacsGov = new ExportLayer('', { ...facOpts, service: AB_WELLS, dynamicLayers: AB_FAC_STYLE, bounds: AB_BOUNDS, keep: touchesAB, attribution: 'Facilities © Gov. of Alberta, BC Energy Regulator' });
const bcFacsGov = new ExportLayer('', { ...facOpts, service: BC_FAC, dynamicLayers: BC_FAC_STYLE, bounds: BC_BOUNDS, keep: touchesBC });
const facilities = L.layerGroup([ownFacs, abFacsGov, bcFacsGov]);
// A government map service that's down draws nothing, which looks like GoToRig is broken. Say so once
// (the first few pictures all fail, none loads) and mark it in Map layers, instead of leaving an empty map.
const serviceDown = {}, serviceCopy = {};   // layer key -> who isn't answering; and whether GoToRig's copy stands in
function watchService(layer, key, who, copy = false, onDown = null) {
  let bad = 0, good = 0;
  layer.on('add', () => { bad = 0; good = 0; });
  layer.on('tileload', () => { good++; bad = 0; if (serviceDown[key] === who) delete serviceDown[key]; onDown?.(false); });
  layer.on('tileerror', () => {
    if (copy) serviceCopy[key] = true;
    if (++bad < 4 || good > 0 || !navigator.onLine) return;
    onDown?.(true);
    if (serviceDown[key]) return;
    serviceDown[key] = who;
    const what = { grid: 'land grid', roads: 'lease roads', wells: 'wells', fac: 'facilities' }[key];
    toast(copy ? `${who} isn’t answering right now. Showing GoToRig’s own copy of the ${what} instead.` : `${who} isn’t answering right now, so ${what} can’t show there. It’s their server; try again later.`, 7000);
    if (state.view?.type === 'layers') render();
  });
}
{
  watchService(abWellsGov, 'wells', 'Alberta’s energy map (AER)', true); watchService(bcWellsGov, 'wells', 'BC Energy Regulator’s map', true);
  watchService(abFacsGov, 'fac', 'Alberta’s energy map (AER)', true); watchService(bcFacsGov, 'fac', 'BC Energy Regulator’s map', true);
  watchService(abRoads, 'roads', 'Alberta’s access road map', true); watchService(bcRoads, 'roads', 'BC Energy Regulator’s road map', true);
  const gridLabels = (prov) => (down) => { if (gridDown[prov] !== down) { gridDown[prov] = down; ownGrid.redraw(); } };
  watchService(abGrid, 'grid', 'Alberta’s township grid service', true, gridLabels('ab')); watchService(bcGrid, 'grid', 'BC Energy Regulator’s grid service', true, gridLabels('bc'));
}
map.attributionControl.setPrefix(false);

// Rigs far apart stay single dots; a crowd of them (Grande Prairie, Drayton Valley) becomes one
// numbered bubble until you zoom in. Labels show from zoom 10, where clustering stops.
const rigLayer = (L.markerClusterGroup ? L.markerClusterGroup({
  disableClusteringAtZoom: 10, maxClusterRadius: 45, showCoverageOnHover: false, spiderfyOnMaxZoom: false,
  iconCreateFunction(c) {
    const kids = c.getAllChildMarkers(), n = kids.length;
    const best = ['fresh', 'recent', 'stale'].find((f) => kids.some((m) => m.options.fresh === f)) || 'stale';
    const size = n < 10 ? 34 : n < 50 ? 40 : 46;
    return L.divIcon({ html: `<span>${n}</span>`, className: `rig-cluster ${best}`, iconSize: [size, size] });
  },
}) : L.layerGroup()).addTo(map);
const sitesLayer = L.layerGroup().addTo(map);
const focusLayer = L.layerGroup().addTo(map);
const meLayer = L.layerGroup().addTo(map);

document.querySelectorAll('[data-base]').forEach((b) => b.addEventListener('click', () => {
  map.removeLayer(base);
  base = bases[b.dataset.base].addTo(map);
  base.bringToBack?.();
  document.querySelectorAll('[data-base]').forEach((x) => x.classList.toggle('on', x === b));
  if ((localStorage.getItem('rigs-base') || 'map') !== b.dataset.base) { localStorage.setItem('rigs-base', b.dataset.base); markDirty(); }
}));
if (localStorage.getItem('rigs-base') === 'sat') document.querySelector('[data-base="sat"]').click();
$('#layers-open').addEventListener('click', () => (state.view.type === 'layers' ? goBack() : go({ type: 'layers' })));

// ---------------------------------------------------------------- layers people tick on and off
// Grid and lease roads (Alberta's services), wells (Alberta's and BC's services, as map pictures),
// fuel and places to stay (OpenStreetMap, from GoToRig's server by map square). Chosen in "Map
// layers" (the Layers button), remembered on this phone.
const layersOn = loadLayers(localStorage);
const NAMES = { grid: 'The LSD / NTS grid', roads: 'Lease roads', wells: 'Wells', fac: 'Facilities', fuel: 'Fuel stops', stop: 'Pullouts and rest stops', stay: 'Places to stay' };
const POI_LAYERS = ['stay', 'stop', 'fuel'];   // drawn in this order (fuel on top)
const poiRenderer = L.canvas({ padding: 0.2, tolerance: 10 });   // a bigger target than the dot, for thumbs
const poiLayer = L.layerGroup().addTo(map);
const poiCells = { fuel: new Map(), stop: new Map(), stay: new Map(), new: new Map() };   // "lat/lon" -> rows | Promise
// At start-up (boot) the Pro check is skipped: it isn't defined yet further down this file (calling it
// stopped the whole app for anyone who'd left Lease roads on), and the server's settings aren't in yet
// anyway. Once they are, roads are switched off there if they're locked (see api/config below).
function setLayer(k, on, { tell = false, boot = false } = {}) {
  if (k === 'roads' && on && !boot && locked('roads')) { toast('Lease roads are part of GoToRig Pro.', 3500); return go({ type: 'pro' }); }
  if (layersOn[k] !== on) markDirty();
  layersOn[k] = on;
  saveLayers(localStorage, layersOn);
  const tile = { grid, roads: leaseRoads, wells, fac: facilities }[k];
  if (tile) on ? tile.addTo(map) : map.removeLayer(tile);
  if (k === 'grid') grid.eachLayer((l) => l.bringToFront?.());
  if (k === 'grid') gridHint();
  if (POI_LAYERS.includes(k) || k === 'wells') drawPois();
  $('#layers-open').classList.toggle('on', LAYERS.some((x) => x !== 'grid' && layersOn[x]));
  if (tell && on && map.getZoom() < MIN_ZOOM[k]) toast(`${NAMES[k]} show from closer in. Zoom in on an area.`, 3000);
}
function fetchCell(layer, key) {
  const have = poiCells[layer].get(key);
  if (have) return have;
  const p = fetch(`api/places/${layer}/${key}`).then((r) => (r.ok ? r.json() : { items: [] })).then((j) => {
    poiCells[layer].set(key, Array.isArray(j.items) ? j.items : []);
  }).catch(() => { poiCells[layer].delete(key); });   // offline: try again next time the map moves
  poiCells[layer].set(key, p);
  return p;
}
let poiTimer = 0;
function drawPois() {
  clearTimeout(poiTimer);
  poiTimer = setTimeout(() => {
    poiLayer.clearLayers();
    const z = map.getZoom(), b = map.getBounds().pad(0.15);
    let drawn = 0;
    // Wells drilled, not completed: big green dots over the wells layer's violet ones. Not tappable
    // themselves: a tap there finds the pad, as on any well.
    if (layersOn.wells && z >= MIN_ZOOM.wells) {
      const keys = cellsFor(b.getSouth(), b.getWest(), b.getNorth(), b.getEast());
      const waiting = keys.map((k) => fetchCell('new', k)).filter((x) => x instanceof Promise);
      if (waiting.length) Promise.all(waiting).then(() => drawPois());
      for (const k of keys) {
        for (const row of Array.isArray(poiCells.new.get(k)) ? poiCells.new.get(k) : []) {
          if (b.contains([row[0], row[1]])) L.circleMarker([row[0], row[1]], { renderer: poiRenderer, radius: z >= 14 ? 7 : 5.5, color: '#fff', weight: 1.5, fillColor: NEW_WELL_COLOR, fillOpacity: 1, interactive: false }).addTo(poiLayer);
        }
      }
    }
    for (const layer of POI_LAYERS) {
      if (!layersOn[layer] || z < MIN_ZOOM[layer]) continue;
      const keys = cellsFor(b.getSouth(), b.getWest(), b.getNorth(), b.getEast());
      const waiting = keys.map((k) => fetchCell(layer, k)).filter((x) => x instanceof Promise);
      if (waiting.length) Promise.all(waiting).then(() => drawPois());
      for (const k of keys) {
        const rows = poiCells[layer].get(k);
        if (!Array.isArray(rows)) continue;
        for (const row of rows) {
          if (drawn >= 800 || !b.contains([row[0], row[1]])) continue;
          drawn++;
          // UFA, Co-op and cardlocks: a bigger, darker fuel dot with a blue ring, to pick out at a glance.
          const brand = layer === 'fuel' && isBrandFuel(row), r = z >= 13 ? 7 : 5.5;
          L.circleMarker([row[0], row[1]], { renderer: poiRenderer, radius: brand ? r + 1.5 : r, color: brand ? POI_COLOR.fuel : '#fff', weight: brand ? 2.5 : 1.5,
            fillColor: brand ? BRAND_COLOR : POI_COLOR[layer], fillOpacity: 1 })
            .on('click', (e) => { L.DomEvent.stop(e); openPoi(layer, row); })
            .addTo(poiLayer);
        }
      }
    }
  }, 120);
}
map.on('moveend', () => { if (layersOn.wells || POI_LAYERS.some((k) => layersOn[k])) drawPois(); });
for (const k of LAYERS) if (layersOn[k]) setLayer(k, true, { boot: true });
function openPoi(layer, row) {
  const p = describePoi(layer, row);
  go({ ...placeAt(p.lat, p.lon), poi: { layer, ...p } });
}

// ================================================================== helpers
const ageDays = (d) => (Date.now() - new Date(d).getTime()) / 864e5;
const freshness = (d) => { const a = ageDays(d); return a <= 3 ? 'fresh' : a <= 10 ? 'recent' : 'stale'; };
function ago(d) {
  const a = ageDays(d);
  if (a < 1 / 24) return 'just now';
  if (a < 1) return `${Math.round(a * 24)} h ago`;
  if (a < 1.5) return 'yesterday';
  return `${Math.round(a)} d ago`;
}
function distKm(a, b) {
  const R = 6371, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function bearing(a, b) {
  const r = Math.PI / 180;
  const y = Math.sin((b.lon - a.lon) * r) * Math.cos(b.lat * r);
  const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lon - a.lon) * r);
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((Math.atan2(y, x) / r + 360) % 360) / 45) % 8];
}
const fmtKm = (k) => (k < 10 ? k.toFixed(1) : Math.round(k)) + ' km';
const odo = (k) => `km ${Math.round(k * 10) / 10}`;
const gmapsNav = (p) => `https://www.google.com/maps/dir/?api=1&destination=${p.lat.toFixed(6)},${p.lon.toFixed(6)}&travelmode=driving`;
const gmapsView = (p) => `https://www.google.com/maps/search/?api=1&query=${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
// Talk instead of type: a mic in every text box (dictate.js), now and as the app draws more.
queueMicrotask(() => micsEverywhere(document.body, { toast }));
function toast(msg, ms = 2400) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, ms);
}
async function copyText(text, done = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(done); } catch { toast('Copy not allowed here'); }
}
async function shareLink(title, url, text = title) {
  if (navigator.share) { try { await navigator.share({ title, text, url }); } catch { /* cancelled */ } } else copyText(url, 'Link copied');
}
const sheet = $('#sheet');
// Modes: 'tuck' (just the handle: flicked down out of the way), 'mini', '' (half), 'full'.
const setSheet = (mode) => {
  sheet.classList.toggle('full', mode === 'full'); sheet.classList.toggle('mini', mode === 'mini');
  sheet.classList.toggle('tuck', mode === 'tuck');
  document.body.classList.toggle('sheet-mini', mode === 'mini');   // keeps the map attribution just above the sheet
  document.body.classList.toggle('sheet-tuck', mode === 'tuck');
};
const sheetTucked = () => sheet.classList.contains('tuck');
let sheetDragged = 0;   // when the last drag ended, so the tap that ends it doesn't also toggle
$('#handle').addEventListener('click', () => {
  if (Date.now() - sheetDragged < 400) return;
  setSheet(sheetTucked() ? '' : sheet.classList.contains('full') ? 'mini' : sheet.classList.contains('mini') ? '' : 'full');
});
// Slide the panel with a finger: drag its handle, or drag the list down once it's scrolled to the top.
// It follows the finger, then settles on the nearest of tucked / small / half / tall (a quick flick goes one
// step). Tucked is just the handle: one flick down from small gets the panel out of the way; tap to bring it back.
(() => {
  const phone = () => !matchMedia('(min-width: 820px)').matches && !document.body.classList.contains('kb-open');
  const steps = () => [44, 128, innerHeight * 0.46, innerHeight - 76];
  const modes = ['tuck', 'mini', '', 'full'];
  let drag = null;
  const begin = (y) => { drag = { y0: y, h0: sheet.getBoundingClientRect().height, y, t: performance.now(), v: 0, on: false }; };
  const move = (y) => {
    if (!drag) return false;
    const now = performance.now();
    drag.v = (y - drag.y) / Math.max(1, now - drag.t); drag.y = y; drag.t = now;
    if (!drag.on && Math.abs(y - drag.y0) < 6) return false;
    if (!drag.on) { drag.on = true; sheet.style.transition = 'none'; }
    const s = steps();
    sheet.style.maxHeight = Math.round(Math.min(s[3], Math.max(44, drag.h0 - (y - drag.y0)))) + 'px';
    return true;
  };
  const end = () => {
    const d = drag; drag = null;
    if (!d?.on) return;
    const h = sheet.getBoundingClientRect().height, s = steps();
    let i = s.reduce((best, x, k) => (Math.abs(x - h) < Math.abs(s[best] - h) ? k : best), 0);
    const cur = modes.indexOf(sheetTucked() ? 'tuck' : sheet.classList.contains('full') ? 'full' : sheet.classList.contains('mini') ? 'mini' : '');
    if (d.v > 0.6) i = Math.min(i, Math.max(0, cur - 1));         // flicked down
    else if (d.v < -0.6) i = Math.max(i, Math.min(3, cur + 1));   // flicked up
    sheet.style.transition = ''; sheet.style.maxHeight = '';
    setSheet(modes[i]);
    sheetDragged = Date.now();
  };
  const handle = $('#handle'), panelEl = $('#panel');
  handle.addEventListener('pointerdown', (e) => { if (!phone()) return; handle.setPointerCapture?.(e.pointerId); begin(e.clientY); });
  handle.addEventListener('pointermove', (e) => { if (drag) move(e.clientY); });
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  // The list itself: only a downward drag that starts with the list at its top moves the panel.
  panelEl.addEventListener('touchstart', (e) => {
    if (!phone() || e.touches.length !== 1 || panelEl.scrollTop > 0) return;
    if (e.target.closest('input, textarea, select, .leaflet-container')) return;
    begin(e.touches[0].clientY);
  }, { passive: true });
  panelEl.addEventListener('touchmove', (e) => {
    if (!drag) return;
    const y = e.touches[0].clientY;
    if (!drag.on && y < drag.y0) { drag = null; return; }   // scrolling the list up: leave it be
    if (move(y) && e.cancelable) e.preventDefault();
  }, { passive: false });
  panelEl.addEventListener('touchend', end);
  panelEl.addEventListener('touchcancel', end);
})();

// ================================================================== data
function applyRigs(data) {
  state.meta = data;
  state.rigs = data.rigs.filter((r) => r.lat != null);
  state.byId = new Map(state.rigs.map((r) => [r.id, r]));
  state.index = state.rigs.map((r) => ({ r, ix: indexRig(r) }));
}
// Rig data: GoToRig's live API (updated 4x a day), else the published file. Both are cached by
// the service worker, so the last list you saw still works with no signal.
async function fetchRigs(opts = {}) {
  for (const url of ['api/rigs', 'data/rigs.json']) {
    try {
      const r = await fetch(url, opts);
      if (r.ok && /json/.test(r.headers.get('content-type') || '')) {
        const d = await r.json();
        if (Array.isArray(d.rigs)) { if (url === 'api/rigs') state.server = true; return d; }
      }
    } catch { /* try the next one */ }
  }
  throw new Error('no rig data');
}
// Nicknames for roads, rigs and operators kept on the server (the built-in ones work without it).
const loadAliases = () => fetch('api/aliases').then((r) => (r.ok ? r.json() : null)).then((d) => d && applyAliases(d.aliases)).catch(() => 0);
async function loadData() {
  const [rigs, twp] = await Promise.all([
    fetchRigs().catch(() => null),
    fetch('data/dls-townships.json').then((r) => r.json()),
    loadAliases(),
  ]);
  loadTownships(twp);
  state.gridReady = true;
  if (rigs) applyRigs(rigs);
  drawRigs();
  route();
  announceMoves();
  if (state.server) {
    loadCheckins();
    fetch('api/config').then((r) => r.json()).then((c) => {
      state.config = c;
      showSupporter();
      if (locked('roads') && layersOn.roads) setLayer('roads', false);
      recheckPro();
      // Re-draw only pages that show these settings (never a site being edited: it would lose the typing).
      const shows = ['list', 'rig', 'signup', 'pro', 'tip'].includes(state.view.type) || (state.view.type === 'site' && c.pro?.features?.length && !state.view.edit && !panel().contains(document.activeElement));
      if ((c.ad || c.supporter?.on || c.pro || c.deals || c.tip || ['signup', 'pro', 'tip'].includes(state.view.type)) && shows && document.activeElement !== q) render();
      if (c.restore) { syncBackup(); if (state.view.type === 'sites' && !panel().contains(document.activeElement)) render(); }
    }).catch(() => { state.config = state.config || {}; if (state.view.type === 'signup') render(); });
  }
}
// Once per data update: tell the crew when a rig they saved has gone to a new well.
let announced = '';
function announceMoves() {
  if (locked('alerts')) return;
  const moves = rigMoves(state.sites, state.byId);
  const key = moves.map((m) => m.site.id + m.rig.date).join();
  if (!moves.length || key === announced) return;
  announced = key;
  toast(moves.length === 1 ? `${moves[0].rig.name} has moved to a new well (${moves[0].rig.loc || 'new spot'}). Open My sites to see it.`
    : `${moves.length} of your saved rigs have moved. Open My sites to see them.`, 7000);
}
// Back online, or back to the app after a while: get the newest data without being asked.
let lastSync = Date.now();
async function quietSync() {
  if (!navigator.onLine || Date.now() - lastSync < 5 * 60e3) return;
  lastSync = Date.now();
  try {
    const before = state.meta?.generated;
    const data = await fetchRigs({ cache: 'no-store' });
    loadAliases();
    loadCheckins();
    if (data.generated !== before) {
      applyRigs(data); drawRigs();
      if (state.view.type === 'list' && document.activeElement !== q) render();
      toast(`Rig data updated (${ago(data.generated)})`);
      setTimeout(announceMoves, 2600);
    }
  } catch { /* still offline */ }
}
addEventListener('online', () => { lastSync = 0; quietSync(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - lastSync > 60 * 60e3) quietSync(); });

// Refresh: newest published rig data + newest app version. The regulators' servers don't
// allow browsers to fetch their files directly, so the data comes from our own published copy.
let reloadOnNewVersion = false;
navigator.serviceWorker?.addEventListener('controllerchange', () => { if (reloadOnNewVersion) location.reload(); });
// Drawn, not a ↻ character: phones without that symbol in their main font spend up to a second
// hunting for one the first time the list is drawn.
const REFRESH_ICON = '<svg class="ico" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
async function refresh(btn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
  try {
    reloadOnNewVersion = true;
    const reg = await navigator.serviceWorker?.getRegistration();
    reg?.update().catch(() => {});
    const data = await fetchRigs({ cache: 'no-store' });
    loadAliases();
    loadCheckins();
    lastSync = Date.now();
    const before = state.meta?.generated;
    applyRigs(data);
    drawRigs();
    toast(data.generated !== before ? `New data: ${state.rigs.length} rigs (published ${ago(data.generated)})`
      : `Up to date. Latest data was published ${ago(data.generated)}`, 3500);
  } catch { toast('No connection. Showing the data saved on this phone.', 3500); }
  setTimeout(() => { reloadOnNewVersion = false; }, 8000);
  render();
}

let shown = null;               // rigs currently drawn (null = all visible)
// Drawing every pin is the slowest thing the app does on a phone, and the list is redrawn far more
// often than the pins change (every keystroke, every setting): only redraw when something did.
let drawn = { key: '', rigs: null };
function drawRigs(list = shown) {
  shown = list;
  const labels = map.getZoom() >= 10;
  const key = `${labels}|${state.filter}|${list ? list.map((r) => r.id).join() : '*'}`;
  if (key === drawn.key && drawn.rigs === state.rigs) return;
  drawn = { key, rigs: state.rigs };
  rigLayer.clearLayers();
  const markers = [];
  for (const r of list || visibleRigs()) {
    const f = freshness(r.date);
    const m = L.marker([r.lat, r.lon], {
      icon: L.divIcon({ className: `rig-pin ${f}`, html: '<span></span>', iconSize: [28, 28] }), fresh: f, keyboard: false,
    }).on('click', () => go({ type: 'rig', id: r.id }));
    if (labels) m.bindTooltip(esc(r.name), { permanent: true, direction: 'right', offset: [8, 0], className: 'rig-label' });
    else m.bindTooltip(esc(r.name), { direction: 'top', className: 'rig-label' });
    markers.push(m);
  }
  rigLayer.addLayers ? rigLayer.addLayers(markers) : markers.forEach((m) => rigLayer.addLayer(m));
}
let lastLabelState = false;
// The grid can't be drawn further out than zoom 9 (Alberta's service draws nothing): say so, quietly, when it's close.
function gridHint() { const z = map.getZoom(); $('#grid-hint').hidden = !layersOn.grid || z < 7 || z >= MIN_ZOOM.grid; }
map.on('zoomend', gridHint);
map.on('zoomend', () => { const l = map.getZoom() >= 10; if (l !== lastLabelState) { lastLabelState = l; drawRigs(); drawSites(); } });

const isVisible = (r) => { const f = state.filter; return f === 'all' || (f === 'AB' || f === 'BC' ? r.prov === f : r.contractor === f); };
const visibleRigs = () => state.rigs.filter(isVisible);

// ================================================================== search
const q = $('#q');
// Directions pasted into the search bar: keep their line breaks (the box flattens them) and start finding the site.
q.addEventListener('paste', (e) => {
  const t = e.clipboardData?.getData('text') || '';
  if (!looksLikeDirections(t) || parseLocation(t)) { state.pasted = null; return; }
  state.pasted = t;
  setTimeout(() => findSiteFromDirections(t), 0);
});
const flat = (t) => String(t || '').replace(/\s+/g, ' ').trim();
const searchText = () => (state.pasted && flat(state.pasted) === flat(q.value) ? state.pasted : q.value);
q.addEventListener('input', () => { $('#clear').hidden = !q.value; if (state.view.type !== 'list') state.view = { type: 'list' }; render(); });
$('#clear').addEventListener('click', () => { q.value = ''; $('#clear').hidden = true; go({ type: 'list' }); q.focus(); });
$('#search').addEventListener('submit', (e) => {
  e.preventDefault();
  hideKeyboard();
  const loc = parseLocation(q.value);
  if (loc) return goPlace(loc);
  if (looksLikeDirections(q.value)) return findSiteFromDirections(searchText());
  const hits = searchRigs(q.value);
  if (hits.length === 1) go({ type: 'rig', id: hits[0].id });
  else if (hits.length) {
    if (sheet.classList.contains('mini') || sheetTucked()) setSheet('');
    map.fitBounds(L.latLngBounds(hits.map((r) => [r.lat, r.lon])).pad(0.15), { maxZoom: 11 });
  }
});

// The phone keyboard covers the bottom half of the screen, which is where the results are.
// While it's up, the panel sits on top of it (visualViewport says how tall it is). It is put
// away on Enter, and as soon as the user touches the results or the map to read them.
const vv = window.visualViewport;
function fitKeyboard() {
  const h = vv ? vv.height : innerHeight;
  const kb = vv ? Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop)) : 0;
  const root = document.documentElement.style;
  root.setProperty('--kb', kb + 'px');
  root.setProperty('--vvh', Math.round(h) + 'px');
  document.body.classList.toggle('kb-open', kb > 80);
}
vv?.addEventListener('resize', fitKeyboard);
vv?.addEventListener('scroll', fitKeyboard);
fitKeyboard();
function hideKeyboard() {
  const el = document.activeElement;
  if (el === q || (el?.matches?.('input, textarea') && !panel().contains(el))) el.blur();
}
q.addEventListener('focus', () => { if (sheet.classList.contains('mini') || sheetTucked()) setSheet(''); });
q.addEventListener('blur', () => setTimeout(fitKeyboard, 300));   // some phones don't fire resize when it closes
// Touching the results (to scroll or pick one) or the map means "I'm done typing".
for (const ev of ['touchstart', 'wheel']) $('#panel').addEventListener(ev, () => { if (document.activeElement === q) q.blur(); }, { passive: true });
map.on('dragstart click', () => { if (document.activeElement === q) q.blur(); });

function searchRigs(text) {
  const newest = (a, b) => (b.r.date || '').localeCompare(a.r.date || '');
  const nearest = (a, b) => distKm(state.me, a.r) - distKm(state.me, b.r);
  const entries = state.index.filter((e) => isVisible(e.r));
  if (!queryTokens(text).length) return entries.sort(state.me ? nearest : newest).map((e) => e.r);
  return matchRigs(entries, text, state.me ? nearest : newest).map((e) => e.r);
}

// ================================================================== my sites
const siteById = (id) => state.sites.find((s) => s.id === id);
const siteNear = (p) => state.sites.find((s) => distKm(s, p) < 0.05);
function persist() {
  if (!saveSites(state.sites)) toast('Could not save: this browser’s storage is full or blocked', 4000);
  navigator.storage?.persist?.().catch(() => {});   // ask the browser not to evict our data
  drawSites();
  markDirty();   // email backup, if this phone is linked
}
function touch(site) { site.updated = Date.now(); persist(); }
function addSite(fields) {
  const s = cleanSite({ id: newId(), ...fields, updated: Date.now() });
  state.sites.push(s);
  persist();
  return s;
}

function drawSites() {
  sitesLayer.clearLayers();
  const labels = map.getZoom() >= 10;
  for (const s of state.sites) {
    const m = L.marker([s.lat, s.lon], {
      icon: L.divIcon({ className: 'site-pin', html: '★', iconSize: [30, 30], iconAnchor: [15, 15] }),
      title: s.name, zIndexOffset: 500, bubblingMouseEvents: false,
    }).on('click', () => go({ type: 'site', id: s.id }));
    m.bindTooltip(esc(s.name), { permanent: labels, direction: 'right', offset: [14, 0], className: 'rig-label site-label' });
    sitesLayer.addLayer(m);
  }
}

// Tap-the-map mode for setting a route step's point.
function startPick(site, i) {
  state.pick = { id: site.id, i };
  const bar = $('#pickbar');
  bar.querySelector('span').textContent = i < 0 ? 'Tap the map where the site is (Satellite helps)' : `Tap the map where step ${i + 1} happens`;
  bar.hidden = false;
  setSheet('mini');
}
function startRigPick(r) {
  state.pick = { kind: 'rig', id: r.id };
  const bar = $('#pickbar');
  bar.querySelector('span').textContent = `Tap the map where ${r.name} really is (switch to Satellite to see the lease)`;
  bar.hidden = false;
  setSheet('mini');
}
function endPick() { if (state.pick?.kind === 'dirsite') clearPartial(); state.pick = null; $('#pickbar').hidden = true; setSheet(''); }
$('#pickbar button').addEventListener('click', () => { endPick(); render(); });

// ================================================================== views
function go(view, { push = true } = {}) {
  if (state.pick) endPick();
  if (sheetTucked()) setSheet('');   // tucked away, then something new opens: show it
  state.view = view;
  if (push) {
    // A rig has its own address (/r/<id>: a real page, so it can be shared and found by search);
    // everything else lives after the # on the home page.
    const url = view.type === 'rig' ? `/r/${encodeURIComponent(view.id)}`
      : view.type === 'place' ? `/#q=${encodeURIComponent(view.query)}`
        : view.type === 'sites' ? '/#sites'
          : view.type === 'signup' ? '/#signup'
            : view.type === 'pro' ? '/#pro'
            : view.type === 'tip' ? '/#tip'
            : view.type === 'privacy' ? '/#privacy'
              : view.type === 'layers' ? '/#layers'
                : view.type === 'drive' ? `/#drive=${encodeURIComponent(view.id)}`
            : view.type === 'site' && !view.shared ? `/#site=${encodeURIComponent(view.id)}` : '/';
    if (location.pathname + location.hash !== url) history.pushState({ inApp: true }, '', url);
  }
  render();
}
// "‹ Back" inside the app; someone who came straight to this page (a search result, a shared
// link) goes to the rig list instead of back out of GoToRig.
const goBack = () => (history.state?.inApp ? history.back() : go({ type: 'list' }));
function goPlace(loc, query) {
  if (!state.gridReady && loc.type === 'dls') return toast('Loading grid…');
  const g = locate(loc);
  if (!g) return toast(loc.type === 'dls' && !loc.m ? 'Add the meridian, e.g. W5' : 'Location is outside the survey grid');
  go({ type: 'place', loc, g, query: query || q.value || g.label });
}
function route() {
  const raw = location.hash.slice(1);
  const h = decodeURIComponent(raw);
  const path = location.pathname.match(/^\/r\/([^/]+)\/?$/);
  if (path && !raw) {   // gotorig.ca/r/<id>
    const id = decodeURIComponent(path[1]);
    if (state.byId.has(id)) return go({ type: 'rig', id }, { push: false });
    history.replaceState(null, '', '/');
    toast('That rig isn’t on the current list. It may have finished its well; search for it by name.', 6000);
    return go({ type: 'list' }, { push: false });
  }
  if (h.startsWith('rig=') && state.byId.has(h.slice(4))) return go({ type: 'rig', id: h.slice(4) }, { push: false });
  if (h === 'sites') return go({ type: 'sites' }, { push: false });
  if (h === 'signup') return go({ type: 'signup' }, { push: false });
  if (h === 'pro') return go({ type: 'pro' }, { push: false });
  if (h === 'tip') return go({ type: 'tip' }, { push: false });
  if (raw.startsWith('pro=')) {   // the link in a Pro key email: gotorig.ca/#pro=GTR-…
    history.replaceState(null, '', '#pro');
    return go({ type: 'pro', key: h.slice(4) }, { push: false });
  }
  if (h === 'privacy') return go({ type: 'privacy' }, { push: false });
  if (h === 'layers') return go({ type: 'layers' }, { push: false });
  if (h.startsWith('site=') && siteById(h.slice(5))) return go({ type: 'site', id: h.slice(5) }, { push: false });
  if (h.startsWith('drive=') && siteById(h.slice(6))) return go({ type: 'drive', id: h.slice(6) }, { push: false });
  if (raw.startsWith('restore=')) {   // the link in an email-backup email
    const link = raw.slice(8);
    history.replaceState(null, '', '#sites');   // used once: don't try it again on reload
    linkFromEmail(link);
    return go({ type: 'sites' }, { push: false });
  }
  if (raw.startsWith('import=')) {
    const incoming = decodeMove(raw.slice(7));
    history.replaceState(null, '', location.pathname + location.search);   // don't import twice on reload
    if (incoming) {
      const { list, added, updated } = mergeSites(state.sites, incoming);
      state.sites = list;
      persist();
      toast(added || updated ? `Welcome to GoToRig! Brought over ${added + updated} saved site${added + updated === 1 ? '' : 's'} from novixel.ca.` : 'Welcome to GoToRig!', 6000);
      if (added || updated) return go({ type: 'sites' }, { push: false });
    }
    return go({ type: 'list' }, { push: false });
  }
  if (raw.startsWith('share=')) {
    const s = decodeShare(raw.slice(6));
    if (s) return go({ type: 'site', id: s.id, shared: s }, { push: false });
    toast('That shared link is damaged');
  }
  if (h.startsWith('q=')) {
    const text = h.slice(2), loc = parseLocation(text);
    q.value = text; $('#clear').hidden = false;
    if (loc) { const g = locate(loc); if (g) return go({ type: 'place', loc, g, query: text }, { push: false }); }
    return go({ type: 'list' }, { push: false });
  }
  go({ type: 'list' }, { push: false });
}
addEventListener('popstate', route);

const HOME_TITLE = 'GoToRig: find drilling rigs in Alberta and BC';
function render() {
  focusLayer.clearLayers();
  const v = state.view;
  const rig = v.type === 'rig' && state.byId.get(v.id);
  document.title = rig ? `${rig.name}: rig location | GoToRig` : HOME_TITLE;
  if (v.type !== 'drive') leaveDrive();
  if (v.type === 'drive') return renderDrive(siteById(v.id), v);
  if (v.type === 'rig') return renderRig(state.byId.get(v.id));
  if (v.type === 'place') return renderPlace(v);
  if (v.type === 'sites') return renderSites();
  if (v.type === 'signup') return renderSignup();
  if (v.type === 'pro') return renderPro(v);
  if (v.type === 'tip') return renderTip(v);
  if (v.type === 'privacy') return renderPrivacy();
  if (v.type === 'layers') return renderLayers();
  if (v.type === 'site') return renderSite(v.shared || siteById(v.id), v);
  renderList();
}
const panel = () => $('#panel');
const on = (sel, ev, fn) => panel().querySelectorAll(sel).forEach((el) => el.addEventListener(ev, (e) => fn(el, e)));

function renderList() {
  const text = q.value.trim();
  const loc = text ? parseLocation(text) : null;
  const hits = searchRigs(text);
  drawRigs(text ? hits : null);
  const contractors = [...new Set(state.rigs.map((r) => r.contractor))]
    .map((c) => [c, state.rigs.filter((r) => r.contractor === c).length]).sort((a, b) => b[1] - a[1]);
  const m = state.meta;
  let html = '';
  if (loc) {
    const g = locate(loc);
    html += `<button class="item goto" data-goto><span class="main"><div class="title">${g ? 'Go to ' + esc(g.label) : 'Not on the grid'}</div>
      <div class="sub">${loc.type === 'dls' && !loc.m ? 'Add a meridian (W4, W5, W6)' : g && !g.exact ? 'Estimated — outside Alberta survey data' : 'Show on map'}</div></span><span class="side">↵</span></button>`;
  }
  if (text && !loc && looksLikeDirections(text)) {
    const n = parseDirections(searchText()).length;
    html += `<button class="item goto" data-dirs><span class="main"><div class="title">🧭 Find the site from these directions</div>
      <div class="sub">${n} step${n === 1 ? '' : 's'} · follows them on the road map and saves the site</div></span><span class="side">↵</span></button>`;
  }
  if (!text) {
    html += `<div class="toprow">
      <button class="btn small" data-sites>★ My sites${state.sites.length ? ` (${state.sites.length})` : ''}${(() => { const n = locked('alerts') ? 0 : rigMoves(state.sites, state.byId).length; return n ? ` <span class="tag">${n} moved</span>` : ''; })()}</button>
      <button class="btn small" data-refresh>${REFRESH_ICON} Refresh data</button></div>`;
  }
  html += `<div class="meta"><span>${hits.length} rig${hits.length === 1 ? '' : 's'}${state.me ? ' · nearest first' : ''}</span>
    <span${m && ageDays(m.generated) > 2 ? ' class="old" title="Rig data is published daily. Tap Refresh data, or check with the site."' : ''}>${m ? (ageDays(m.generated) > 2 ? '⚠ ' : '') + 'Data from ' + ago(m.generated) : 'Loading…'}</span></div>`;
  html += `<div class="chips">${[['all', 'All'], ['AB', 'Alberta'], ['BC', 'BC'], ...contractors.slice(0, 14).map(([c, n]) => [c, `${c} ${n}`])]
    .map(([k, label]) => `<button class="chip ${state.filter === k ? 'on' : ''}" data-filter="${esc(k)}">${esc(label)}</button>`).join('')}</div>`;
  if (!hits.length && !loc) html += `<div class="empty">${state.rigs.length ? 'No rigs match. Try a rig number (“PD 534”), a company, or an LSD like 15-31-42-6 W5.' : 'Loading rigs…'}</div>`;
  const listKey = text + '|' + state.filter;
  if (state.listKey !== listKey) { state.listKey = listKey; state.listMax = LIST_STEP; }
  const shown = Math.min(hits.length, state.listMax, 150);
  html += '<ul class="list">' + hits.slice(0, shown).map(rigItem).join('') + '</ul>';
  if (hits.length > shown && shown < 150) html += `<div class="actions"><button class="btn wide" data-more>Show ${Math.min(hits.length, 150) - shown > LIST_STEP ? LIST_STEP + ' more' : 'all ' + Math.min(hits.length, 150)} (${hits.length} rigs)</button></div>`;
  else if (hits.length > 150) html += `<div class="empty">${hits.length - 150} more — refine your search</div>`;
  if (supporter()?.on && !signedUp() && !isPro() && localStorage.getItem(BAR_KEY)) {
    html += '<div class="actions"><button class="btn wide" data-signup-open>📬 Get GoToRig launch news</button></div>';
  }
  html += footer({ card: true, ad: true, near: map.getZoom() >= 8 ? { lat: map.getCenter().lat, lon: map.getCenter().lng } : null });
  panel().innerHTML = html;
  on('[data-goto]', 'click', () => loc && goPlace(loc, text));
  on('[data-dirs]', 'click', () => findSiteFromDirections(searchText()));
  on('[data-sites]', 'click', () => go({ type: 'sites' }));
  on('[data-more]', 'click', () => { const y = panel().scrollTop; state.listMax += LIST_STEP; render(); panel().scrollTop = y; });
  on('[data-signup-open]', 'click', () => go({ type: 'signup' }));
  on('[data-refresh]', 'click', (b) => refresh(b));
  on('[data-filter]', 'click', (b) => {
    state.filter = state.filter === b.dataset.filter ? 'all' : b.dataset.filter;
    render();
    const vis = visibleRigs();
    if (vis.length && state.filter !== 'all') map.fitBounds(L.latLngBounds(vis.map((r) => [r.lat, r.lon])).pad(0.1), { maxZoom: 10 });
  });
  bindRigItems();
}

const LIST_STEP = 40;   // rigs drawn at first; a long list is slow to lay out on a phone
function rigItem(r) {
  const d = state.me ? distKm(state.me, r) : null;
  const moved = rigFreshness(r).probablyMoved;
  return `<li><button class="item" data-rig="${esc(r.id)}">
    <span class="dot ${freshness(r.date)}"></span>
    <span class="main"><div class="title">${esc(r.name)}${moved ? ' <span class="tag">moved?</span>' : ''}</div>
      <div class="sub">${esc(r.operator || '')} · ${esc(r.loc || '')}</div></span>
    <span class="side">${d != null ? `<b>${fmtKm(d)}</b>${bearing(state.me, r)}` : `<b>${esc(r.prov)}</b>`}<br>${ago(r.date)}</span>
  </button></li>`;
}
function bindRigItems() { on('[data-rig]', 'click', (b) => go({ type: 'rig', id: b.dataset.rig })); }

/** The main Navigate button, kept on screen at the bottom of the panel (one-handed, in a truck). */
const navBar = (href, label = 'Navigate in Google Maps') =>
  `<div class="navbar"><a class="btn primary" href="${href}" target="_blank" rel="noopener">${label}</a></div>`;
function actionButtons(p, label) {
  const saved = siteNear(p);
  return `<div class="actions">
    <a class="btn" href="${gmapsView(p)}" target="_blank" rel="noopener">Open pin</a>
    <button class="btn" data-share>Share</button>
    <button class="btn" data-copy="${esc(label)}">Copy location</button>
    <button class="btn" data-copy="${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}">Copy lat/lon</button>
    ${saved ? `<button class="btn save on" data-open-site="${esc(saved.id)}">★ Saved: ${esc(saved.name)}</button>`
    : '<button class="btn save" data-save>☆ Save as my site</button>'}
  </div>`;
}
// On GoToRig's own server, share /r/<rig> so the chat shows a preview card; elsewhere the plain link.
function shareUrl() {
  const v = state.view;
  if (state.server && v.type === 'rig') return `${location.origin}/r/${encodeURIComponent(v.id)}`;
  return location.href;
}
function bindActions(title, saveFields) {
  on('[data-copy]', 'click', (b) => copyText(b.dataset.copy));
  on('[data-share]', 'click', () => shareLink(title, shareUrl()));
  on('[data-back]', 'click', goBack);
  on('[data-open-site]', 'click', (b) => go({ type: 'site', id: b.dataset.openSite }));
  on('[data-save]', 'click', () => {
    const s = addSite(saveFields);
    toast('Saved to My sites. Add notes or a route.', 3000);
    go({ type: 'site', id: s.id });
  });
}

// ---------------------------------------------------------------- crew corrections
// Sent to GoToRig for a person to check before anything changes (server/review.mjs). No account,
// no name; a hidden field and Cloudflare's check (when set up) keep bots out.
let turnstileLoad = null;
function loadTurnstile() {
  turnstileLoad ||= new Promise((ok, no) => {
    const el = Object.assign(document.createElement('script'), { src: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', async: true });
    el.onload = () => ok(globalThis.turnstile); el.onerror = no;
    document.head.append(el);
  });
  return turnstileLoad;
}
async function botCheck(box) {
  const key = state.config?.turnstileSiteKey;
  if (!key || !box) return null;
  try { const t = await loadTurnstile(); return t.render(box, { sitekey: key, size: 'flexible', theme: 'dark' }); } catch { return null; }
}
const correctionForm = (inner, send = 'Send to GoToRig') => `<form class="fix" data-fix>${inner}
    <input name="website" tabindex="-1" autocomplete="off" aria-hidden="true" class="hp">
    <div class="ts"></div>
    <div class="actions"><button class="btn primary" type="submit">${send}</button><button class="btn" type="button" data-fix-cancel>Cancel</button></div>
    <p class="hint">Checked by a person before it changes anything. Nothing about you is sent.</p></form>`;
async function sendCorrection(form, body, done) {
  const btn = form.querySelector('[type=submit]');
  btn.disabled = true; btn.textContent = 'Sending…';
  try {
    const id = form.dataset.ts;
    const r = await fetch('api/suggestions', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, website: form.website.value, turnstile: id != null ? globalThis.turnstile?.getResponse(id) : undefined }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `server said ${r.status}`);
    toast('Thanks! Sent for checking.', 3500);
    done?.();
  } catch (err) {
    toast(navigator.onLine ? `Not sent: ${err.message}` : 'No signal. Try again when you have some.', 5000);
    btn.disabled = false; btn.textContent = 'Try again';
  }
}
async function bindCorrection(onSend, onCancel) {
  const form = panel().querySelector('[data-fix]');
  if (!form) return;
  form.addEventListener('submit', (e) => { e.preventDefault(); onSend(form); });
  form.querySelector('[data-fix-cancel]').addEventListener('click', onCancel);
  const id = await botCheck(form.querySelector('.ts'));
  if (id != null) form.dataset.ts = id;
}

function renderRig(r) {
  if (!r) return go({ type: 'list' }, { push: false });
  const f = freshness(r.date);
  const p = { lat: r.lat, lon: r.lon };
  const d = state.me ? distKm(state.me, p) : null;
  const fr = rigFreshness(r);
  const movedNote = fr.probablyMoved ? `<div class="note moved">⚠ Probably moved. ${esc(fr.reason)} Check with the site before you drive.</div>` : '';
  const accNote = r.acc === 'pad'
    ? `<div class="note">Surface location for this well isn’t published yet. The rig is most likely on the same pad as its last well (${esc(r.padWell || 'earlier report')}); this well’s bottom-hole is ${esc(r.bottomHoleLoc || 'nearby')}.</div>`
    : r.acc === 'bottomhole'
    ? '<div class="note">Surface location not published yet. This is the well’s bottom-hole LSD, and the lease can be 1–3 km away. Check the satellite view.</div>' : '';
  const where = describePoint(r.lat, r.lon);
  const alt = r.prov === 'AB' || !where.dls ? '' : `<small>DLS ≈ ${esc(formatDLS(where.dls))}</small>`;
  const earlier = uniqueEvents(r.history || []).filter((h) => !sameEvent(h, r));   // not `history`: that's window.history
  panel().innerHTML = `<div class="card">
    <button class="back" data-back>‹ All rigs</button>
    <h2>${esc(r.name)}</h2>
    <div class="status" title="Freshness ${fr.score}/100"><span class="dot ${f}"></span>${esc(r.activity)} · ${ago(r.date)}${d != null ? ` · ${fmtKm(d)} ${bearing(state.me, p)}` : ''}</div>
    <div class="loc">${esc(r.loc || '')}<small>${r.acc === 'surface' ? 'Surface location' : r.acc === 'pad' ? 'Pad of its last well' : 'Bottom-hole location'} · ${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}</small>${alt}</div>
    ${movedNote}${accNote}${checkSlot(p, rigReach(r.acc), { rigId: r.id, label: `${r.name} · ${r.loc || ''}`, what: r.name })}${r.acc === 'crew' ? `<div class="note">Spot corrected by a crew ${ago(r.crewAt)}${r.crewNote ? `: “${esc(r.crewNote)}”` : ''}.</div>` : ''}
    ${actionButtons(p, r.loc || '')}
    ${state.server ? (state.view.fix ? correctionForm(`<div class="note">Send this as ${esc(r.name)}’s real spot: <b>${state.view.fix.lat.toFixed(5)}, ${state.view.fix.lon.toFixed(5)}</b></div>
      <label class="field">Anything to add? (optional)<input name="note" maxlength="300" placeholder="e.g. lease is on the north side of the road"></label>`)
    : '<div class="actions"><button class="btn" data-fix-rig>📍 Rig is somewhere else?</button></div>') : ''}
    <dl class="facts">
      <dt>Operator</dt><dd>${esc(r.operator)}</dd>
      <dt>Well</dt><dd>${esc(r.well)}</dd>
      ${r.uwi ? `<dt>UWI</dt><dd>${esc(r.uwi)}</dd>` : ''}
      ${r.licence ? `<dt>Licence</dt><dd>${esc(r.licence)}</dd>` : ''}
      ${r.wa ? `<dt>WA #</dt><dd>${esc(r.wa)}</dd>` : ''}
      ${r.field ? `<dt>AER office</dt><dd>${esc(r.field)}</dd>` : ''}
      <dt>Reported</dt><dd>${esc(r.date?.replace('T', ' '))}</dd>
      <dt>Contractor</dt><dd>${esc(r.contractorFull)}</dd>
    </dl>
    ${earlier.length ? `<h3>Earlier activity</h3><ul class="list hist">${earlier.map((h) => `<li><div class="item">
      <span class="dot ${freshness(h.date)}"></span><span class="main"><div class="sub" style="color:var(--text)">${esc(h.loc || '')}</div>
      <div class="sub">${esc(h.activity)} · ${esc(h.well)}</div></span><span class="side">${ago(h.date)}</span></div></li>`).join('')}</ul>` : ''}
    ${footer({ ad: true, near: p })}
    ${navBar(gmapsNav(p))}
  </div>`;
  bindActions(`${r.name} — ${r.loc}`, {
    name: `${r.name} · ${r.operator ? r.operator.replace(/\b(inc|ltd|ulc|corp|corporation|limited)\b\.?/gi, '').trim() : r.well}`,
    lat: r.lat, lon: r.lon, loc: r.loc || '', ...rigStamp(r),
    notes: `Well: ${r.well}${r.licence ? `\nLicence: ${r.licence}` : ''}${r.wa ? `\nWA: ${r.wa}` : ''}`,
  });
  on('[data-fix-rig]', 'click', () => startRigPick(r));
  const fix = state.view.fix;
  if (fix) L.circleMarker([fix.lat, fix.lon], { radius: 12, color: '#36d07c', weight: 3, fillOpacity: 0.3, interactive: false }).addTo(focusLayer);
  bindCorrection((form) => sendCorrection(form, { kind: 'rig-location', rigId: r.id, lat: fix.lat, lon: fix.lon, note: form.note.value },
    () => { delete state.view.fix; render(); }), () => { delete state.view.fix; render(); });
  L.circleMarker([r.lat, r.lon], { radius: 16, color: '#ff7a1a', weight: 3, fill: false, interactive: false }).addTo(focusLayer);
  const g = r.loc && locate(parseLocation(r.loc) || {});
  if (g?.ring) L.polygon(g.ring.map(([x, y]) => [y, x]), { color: '#ff7a1a', weight: 2, fillOpacity: 0.12, interactive: false }).addTo(focusLayer);
  flyTo(p, 14);
}

function renderPlace(v) {
  const { loc, g } = v;
  const p = { lat: g.lat, lon: g.lon };
  const where = describePoint(g.lat, g.lon);
  const other = [];
  if (loc.type !== 'dls' && where.dls) other.push(`DLS ${formatDLS(where.dls)}`);
  if (loc.type !== 'nts' && where.nts) other.push(`NTS ${formatNTS(where.nts)}`);
  const near = state.rigs.map((r) => ({ r, d: distKm(p, r) })).filter((x) => x.d < 25).sort((a, b) => a.d - b.d).slice(0, 5);
  const d = state.me ? distKm(state.me, p) : null;
  const name = v.well?.wells[0]?.name || v.fac?.[0]?.name || v.poi?.name || g.label;
  const looking = v.wellLookup && `Looking for ${[v.wellLookup.wells && 'a well', v.wellLookup.fac && 'a facility'].filter(Boolean).join(' or ')} here…`;
  panel().innerHTML = `<div class="card">
    <button class="back" data-back>‹ Rigs</button>
    ${v.well ? wellCard(v.well) : ''}${v.fac ? facCard(v.fac, !!v.well) : ''}${!v.well && !v.fac && v.poi ? poiCard(v.poi) : ''}
    ${looking ? `<div class="note">${looking}</div>` : v.wellMiss ? `<div class="note">${esc(v.wellMiss)}</div>` : ''}
    <div class="loc">${esc(g.label)}<small>${g.lat.toFixed(5)}, ${g.lon.toFixed(5)}${d != null ? ` · ${fmtKm(d)} ${bearing(state.me, p)} of you` : ''}</small>
      ${other.map((o) => `<small>${esc(o)}</small>`).join('')}</div>
    ${g.exact === false ? '<div class="note">Estimated from the surrounding survey grid (outside Alberta’s published data).</div>' : ''}
    ${loc.type === 'dls' && !loc.lsd ? '<div class="note">Centre of the ' + (loc.qs ? 'quarter' : 'section') + '. Add an LSD for a tighter spot.</div>' : ''}
    ${checkSlot(p, 300, { label: placeLabel(p.lat, p.lon), what: name })}
    ${actionButtons(p, g.label)}
    ${near.length ? `<h3>Rigs nearby</h3><ul class="list">${near.map(({ r }) => rigItem(r)).join('')}</ul>` : ''}
    ${footer()}
    ${navBar(gmapsNav(p))}
  </div>`;
  bindActions(name, { name, lat: g.lat, lon: g.lon, loc: g.label });
  bindRigItems();
  if (g.ring) L.polygon(g.ring.map(([x, y]) => [y, x]), { color: '#ff7a1a', weight: 2.5, fillOpacity: 0.15, interactive: false }).addTo(focusLayer);
  else L.circleMarker([g.lat, g.lon], { radius: 10, color: '#ff7a1a', weight: 3, fillOpacity: 0.3, interactive: false }).addTo(focusLayer);
  const zoom = loc.type === 'latlon' ? 15 : loc.type === 'nts' ? (loc.q ? 15 : 14) : loc.lsd ? 15 : loc.qs ? 14 : 13;
  flyTo(p, zoom);
  if (loc.type === 'dls' && navigator.onLine) refineExact(loc, v);
}

// A tapped well pad (layers.js): every well at that surface spot.
function wellCard(pad) {
  const n = pad.wells.length, shown = pad.wells.slice(0, 6), waiting = pad.wells.filter((w) => w.waiting).length;
  const copy = pad.wells[0].copy, src = copy ? `GoToRig’s copy of the ${COPY_SOURCE[copy] || 'regulator’s list'}` : pad.prov === 'ab' ? 'Government of Alberta energy map (GeoView)' : 'BC Energy Regulator';
  const dates = (w) => [w.drilled && `drilled ${w.drilled}`, w.spud && `spud ${w.spud}`, w.released && `rig released ${w.released}`,
    w.completed && `completed ${w.completed}`, !w.released && w.since && `status since ${w.since}`].filter(Boolean).map(esc).join(' · ');
  return `<div class="feature">
    <div class="kicker"><span class="swatch wells"></span>${n > 1 ? `${n} wells on this pad` : 'Well'} · ${pad.prov === 'ab' ? 'Alberta' : 'BC'}</div>
    <h2>${esc(pad.wells[0].name || pad.wells[0].id)}</h2>
    ${waiting ? `<div class="tags"><span class="tag new">${waiting === n ? 'Drilled, not completed yet' : `${waiting} of ${n} drilled, not completed yet`}</span></div>` : ''}
    <ul class="wells">${shown.map((w) => `<li class="${w.gone ? 'gone' : ''}"><b>${esc(w.id)}</b> ${esc(w.status)}${w.detail ? ` · ${esc(w.detail)}` : ''}
      <small>${esc(w.operator)}${dates(w) ? ` · ${dates(w)}` : ''}</small>${w.waiting ? '<small class="new">No completion on record yet</small>' : ''}</li>`).join('')}</ul>
    ${n > shown.length ? `<div class="hint">and ${n - shown.length} more on this pad</div>` : ''}
    <small class="src">Well data: ${src}. Check with the operator before you go.</small>
  </div>`;
}
// Tapped facilities (layers.js): under a well card ("At this site"), or on their own.
function facCard(list, underWell) {
  const shown = list.slice(0, 6), prov = list[0].prov;
  const copy = list[0].copy, src = copy ? `GoToRig’s copy of the ${COPY_SOURCE[copy] || 'regulator’s list'}` : prov === 'ab' ? 'Government of Alberta energy map (GeoView)' : 'BC Energy Regulator';
  return `<div class="feature">
    <div class="kicker"><span class="swatch fac"></span>${underWell ? 'Facilities at this site' : list.length > 1 ? `${list.length} facilities here` : 'Facility'} · ${prov === 'ab' ? 'Alberta' : 'BC'}</div>
    ${underWell ? '' : `<h2>${esc(list[0].name || list[0].type)}</h2>`}
    <ul class="wells">${shown.map((f) => `<li><b>${esc(f.type)}</b> ${esc(f.id)}${f.status ? ` · ${esc(f.status)}` : ''}
      <small>${esc(f.operator)}${f.since ? ` · ${prov === 'ab' ? 'licensed' : 'approved'} ${esc(f.since)}` : ''}</small>
      ${f.sour ? `<small class="sour">${f.h2s ? `H₂S on record: up to ${esc(f.h2s)}%` : 'Sour gas (H₂S) on record'}. Follow the site’s H₂S plan.</small>` : ''}</li>`).join('')}</ul>
    ${list.length > shown.length ? `<div class="hint">and ${list.length - shown.length} more here</div>` : ''}
    <small class="src">Facility data: ${src}. Check with the operator before you go.</small>
  </div>`;
}
// A tapped fuel stop, pullout or place to stay (OpenStreetMap; BC's rest area list).
function poiCard(p) {
  const from = p.bcRest ? 'From BC’s Ministry of Transportation rest area list.'
    : `From OpenStreetMap${p.layer === 'fuel' ? '; diesel, DEF and hours where someone has added them' : ''}.`;
  return `<div class="feature">
    <div class="kicker"><span class="swatch ${p.layer}"></span>${esc(p.type)}</div>
    <h2>${esc(p.name)}</h2>
    ${p.bits.length ? `<div class="tags">${p.bits.map((b) => `<span class="tag">${esc(b)}</span>`).join('')}</div>` : ''}
    ${p.phone ? `<a class="btn wide" href="tel:${esc(p.phone.replace(/[^+\d]/g, ''))}">Call ${esc(p.phone)}</a>` : ''}
    <small class="src">${from}
      ${p.osmUrl ? `<a href="${esc(p.osmUrl)}" target="_blank" rel="noopener">Wrong or closed? Fix it on OpenStreetMap</a>` : ''}</small>
  </div>`;
}

// ---------------------------------------------------------------- Map layers
const LAYER_INFO = {
  grid: ['Land grid (LSD / NTS)', 'Alberta’s townships, sections and LSDs; in BC, the Peace River Block’s townships, sections and quarters, and the NTS grid (map sheet, block, unit) everywhere else. Shows from zoom 9 in.', 'Government of Alberta · BC Energy Regulator (BCER Open Data Licence) · GoToRig keeps its own copy'],
  roads: ['Lease roads', 'Alberta’s access and facility roads and BC’s oil and gas roads, many of them missing from Google Maps. Dashed black: dry weather only; dashed blue: winter roads.', 'Government of Alberta · BC Energy Regulator (BCER Open Data Licence) · GoToRig keeps its own copy'],
  wells: ['Wells', 'Oil, gas and service wells in Alberta and BC: violet, abandoned ones small and grey. Big green dots: drilled in the last 12 months, no completion on record yet. Tap one for its licence (UWI or WA number), operator, status and dates.', 'Government of Alberta energy map (GeoView) · BC Energy Regulator (BCER Open Data Licence) · GoToRig keeps its own copy (AER ST37)'],
  fac: ['Facilities', 'Batteries, compressor stations, gas plants and other oil and gas facilities: teal squares. A red outline means the record lists sour gas (H₂S). Tap one for its type, operator and licence.', 'Government of Alberta energy map (GeoView) · BC Energy Regulator (BCER Open Data Licence) · GoToRig keeps its own copy (AER ST102)'],
  fuel: ['Fuel stops', 'Gas stations and truck stops. UFA, Co-op and cardlocks are the bigger dark dots. Tap one for diesel, DEF, truck access, 24-hour opening and phone, where known.', 'OpenStreetMap'],
  stop: ['Pullouts and rest stops', 'Rest areas, highway service stops, pullouts, brake checks and chain-up areas. BC rest areas show toilets, room for big trucks and season.', 'OpenStreetMap · BC Ministry of Transportation (OGL-BC)'],
  stay: ['Places to stay', 'Hotels, motels, B&Bs, hostels, RV parks and campgrounds. Work camps aren’t on OpenStreetMap, so they don’t show.', 'OpenStreetMap'],
};
function renderLayers() {
  const z = map.getZoom();
  panel().innerHTML = `<div class="card">
    <button class="back" data-back>‹ Rigs</button>
    <h2>Map layers</h2>
    <p class="lead">Tick what you want on the map. The rigs are always on.</p>
    <ul class="layer-list">${LAYERS.map((k) => {
    const [title, what, src] = LAYER_INFO[k];
    return `<li><label class="layer-row"><input type="checkbox" data-layer="${k}" ${layersOn[k] ? 'checked' : ''}>
      <span class="swatch ${k}" aria-hidden="true"></span>
      <span class="lr-text"><b>${title}${locked(k) ? ' ' + PRO_TAG : ''}</b><small>${what}</small><small class="src">${src}${z < MIN_ZOOM[k] ? ' · zoom in to see' : ''}</small>${serviceDown[k] ? `<small class="down">${esc(serviceDown[k])} isn’t answering right now. ${serviceCopy[k] ? 'Showing GoToRig’s own copy instead.' : 'It’s their server; try again later.'}</small>` : ''}</span></label></li>`;
  }).join('')}</ul>
    <p class="hint">Everything here is free public data. Roads, wells and facilities come straight from the governments’ map services;
      fuel, pullouts and places to stay load a few KB at a time for the area on screen.</p>
    ${footer()}
  </div>`;
  on('[data-back]', 'click', goBack);
  on('[data-layer]', 'change', (el) => setLayer(el.dataset.layer, el.checked, { tell: true }));
}

// ---------------------------------------------------------------- My sites list
function renderSites() {
  const list = [...state.sites].sort(state.me ? (a, b) => distKm(state.me, a) - distKm(state.me, b) : (a, b) => b.updated - a.updated);
  panel().innerHTML = `<div class="card">
    <button class="back" data-back>‹ Rigs</button>
    <h2>My sites</h2>
    <div class="meta"><span>${list.length} saved on this phone${state.me ? ' · nearest first' : ''}</span></div>
    ${list.length ? `<ul class="list">${list.map((s) => {
    const d = state.me ? distKm(state.me, s) : null;
    const n = s.route.steps.length;
    return `<li><button class="item" data-site="${esc(s.id)}"><span class="star" aria-hidden="true">★</span>
        <span class="main"><div class="title">${esc(s.name)}${!locked('alerts') && rigMove(s, state.byId.get(s.rigId)) ? ' <span class="tag">rig moved</span>' : ''}</div>
        <div class="sub">${esc(s.loc || `${s.lat.toFixed(4)}, ${s.lon.toFixed(4)}`)}${n ? ` · route, ${n} step${n === 1 ? '' : 's'}` : ''}${s.notes ? ' · notes' : ''}</div></span>
        <span class="side">${d != null ? `<b>${fmtKm(d)}</b>${bearing(state.me, s)}` : ''}</span></button></li>`;
  }).join('')}</ul>`
    : '<div class="empty">No saved sites yet. Open a rig or tap a spot on the map, then tap “☆ Save as my site”.</div>'}
    <div class="actions">
      <button class="btn" data-export ${list.length ? '' : 'disabled'}>Back up to a file</button>
      <button class="btn" data-import>Restore from a file</button>
    </div>
    <input type="file" accept=".json,application/json" data-file hidden>
    <p class="hint">Sites, notes and routes are stored in this browser on this phone${backupState()?.token ? ', with a copy in your email backup' : '. Nothing is uploaded'}.
      Clearing browser data removes them, so back up now and then. To send a site to your crew, open it and tap Share.</p>
    ${backupSection()}
  </div>`;
  on('[data-back]', 'click', () => go({ type: 'list' }));
  on('[data-site]', 'click', (b) => go({ type: 'site', id: b.dataset.site }));
  on('[data-export]', 'click', exportSites);
  on('[data-import]', 'click', () => panel().querySelector('[data-file]').click());
  on('[data-file]', 'change', (input) => importSites(input.files[0]));
  bindBackup();
  if (list.length) fitPoints(list.map((s) => [s.lat, s.lon]), 12);
}

function exportSites() {
  const blob = new Blob([JSON.stringify({ app: 'rigs', version: 1, exported: new Date().toISOString(), sites: state.sites }, null, 1)],
    { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(blob), download: `my-rig-sites-${new Date().toISOString().slice(0, 10)}.json`,
  });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function importSites(file) {
  if (!file) return;
  try {
    const j = JSON.parse(await file.text());
    const incoming = Array.isArray(j) ? j : Array.isArray(j?.sites) ? j.sites : [];
    const { list, added, updated } = mergeSites(state.sites, incoming);
    state.sites = list;
    persist();
    toast(added || updated ? `Restored: ${added} new, ${updated} updated` : 'Nothing new in that file', 3000);
  } catch { toast('That file isn’t a sites backup', 3000); }
  render();
}

// ---------------------------------------------------------------- one site
function renderSite(s, v) {
  if (!s) return go({ type: 'sites' }, { push: false });
  const shared = !!v.shared;
  const mine = shared ? siteById(s.id) : s;
  const steps = s.route.steps;
  const { starts, total } = odometer(steps);
  const pts = steps.filter((x) => x.lat != null).length;
  const d = state.me ? distKm(state.me, s) : null;
  const ro = shared ? 'readonly' : '';
  const edit = v.edit && !shared;
  const moved = shared || locked('alerts') ? null : rigMove(s, state.byId.get(s.rigId));

  const routeView = steps.length ? `<ol class="route">
      ${s.route.start ? `<li class="ends"><span class="km">${odo(0)}</span><span class="txt">Start: ${esc(s.route.start)}</span></li>` : ''}
      ${steps.map((st, i) => `<li><span class="km">${odo(starts[i])}</span><span class="txt"><b>${i + 1}.</b> ${esc(st.text)}
        ${st.km ? `<em${st.kmAuto ? ' title="Measured on the road map"' : ''}>${st.kmAuto ? '≈' : ''}${Math.round(st.km * 10) / 10} km</em>` : ''}</span>${st.lat != null ? `<span class="pinned" title="${st.auto ? 'Placed by the app from your directions' : 'Point set on map'}">${st.auto ? '◉' : '●'}</span>` : ''}</li>`).join('')}
      <li class="ends"><span class="km">${odo(total)}</span><span class="txt">Arrive: ${esc(s.name)}</span></li></ol>`
    : `<p class="hint">No route yet. Add the turns your crew has to take (compliance routes, road bans, the gate to use).
      Set a map point on each turn and Google Maps will be sent through them.</p>
      ${shared ? '' : '<div class="actions"><button class="btn wide" data-paste-open>📋 Paste or type directions</button></div>'}`;
  const autoBtn = steps.length && !shared ? `<button class="btn" data-auto>🧭 Place pins for me</button>` : '';
  const legs = pts ? routeLegs(s) : [];
  const a = v.auto;
  const review = a && !shared ? `<div class="review ${a.ok ? 'good' : 'warn'}">
      <b>${a.ok ? `Placed ${a.placed} pin${a.placed === 1 ? '' : 's'} by following your steps on the road map.` : 'Your steps don’t fit the road map yet, so no pins were changed.'}</b>
      ${a.ok ? '<p>Check each numbered pin on satellite before anyone drives it. Wrong one? Tap Edit, then “Set point” on that step.</p>' : ''}
      ${a.notes.length || a.alternatives ? `<ul>${a.notes.map((n) => `<li>${esc(n)}</li>`).join('')}
        ${a.alternatives ? `<li>Another way of reading these steps also reaches the site. Adding distances to steps without one makes it certain.</li>` : ''}</ul>` : ''}
      <div class="actions">
        ${!a.ok && a.pending?.pins.some(Boolean) ? '<button class="btn small" data-auto-use>Use these pins anyway</button>' : ''}
        <button class="btn small" data-sat>Satellite view</button>
        ${a.found ? '<button class="btn small" data-move-site>Move the ★</button>' : ''}
        <button class="btn small" data-auto-hide>Hide</button></div></div>` : '';

  const pasteBox = `<label class="field">Type or paste directions
      <textarea data-paste rows="4" placeholder="From Dawson Creek go 5 km then right 60 km then left 7 km to the cool road&#10;Down that road 5 km&#10;Right into site"></textarea></label>
    <button class="btn wide" data-paste-add>Add these as steps</button>`;
  const routeEdit = `${steps.length ? '' : pasteBox}<label class="field">Start from<input data-f="start" value="${esc(s.route.start)}" maxlength="200"
      placeholder="e.g. Dawson Creek, Hwy 97 &amp; Hwy 2"></label>
    <ol class="route edit">${steps.map((st, i) => `<li data-i="${i}">
      <span class="km" data-odo="${i}">${odo(starts[i])}</span>
      <div class="stepbox">
        <input data-step-text="${i}" value="${esc(st.text)}" maxlength="300" placeholder="e.g. Right on RR 64" aria-label="Step ${i + 1}">
        <div class="steptools">
          <label class="kmfield"><input data-step-km="${i}" type="number" inputmode="decimal" min="0" step="0.1" value="${st.km ?? ''}" placeholder="0" aria-label="Step ${i + 1} distance in km"> km</label>
          <button type="button" class="tool ${st.lat != null ? 'on' : ''}" data-pick="${i}">${st.lat != null ? (st.auto ? '◉ Auto pin' : '● Point set') : '📍 Set point'}</button>
          <button type="button" class="tool" data-up="${i}" aria-label="Move step ${i + 1} up" ${i ? '' : 'disabled'}>↑</button>
          <button type="button" class="tool" data-down="${i}" aria-label="Move step ${i + 1} down" ${i < steps.length - 1 ? '' : 'disabled'}>↓</button>
          <button type="button" class="tool" data-del="${i}" aria-label="Remove step ${i + 1}">✕</button>
        </div></div></li>`).join('')}</ol>
    <div class="actions"><button class="btn" data-add-step>+ Add a step</button>
      <button class="btn" data-clear-route ${steps.length ? '' : 'disabled'}>Clear route</button></div>
    ${steps.length ? pasteBox : ''}
    <p class="hint">Write them the way you'd tell a driver: “hwy 49 to BA road 24.5 km, turn right past the plant, right 0.2 km, left into lease”.
      Each turn becomes a step, and distances are added up as an odometer (“at km 65, turn left”).
      Then tap 🧭 <b>Place pins for me</b>: the app drives your steps on the OpenStreetMap road map and drops a pin past each turn.
      Or set each point yourself.</p>`;

  panel().innerHTML = `<div class="card">
    <button class="back" data-back>‹ ${shared ? 'Rigs' : 'My sites'}</button>
    ${shared ? `<div class="note">Shared with you. ${mine ? 'You already have this site; saving replaces your copy.' : 'Save it to keep it on this phone.'}</div>
      <div class="actions"><button class="btn primary" data-keep>★ ${mine ? 'Replace my copy' : 'Save to my sites'}</button></div>` : ''}
    <input class="title-input" data-f="name" value="${esc(s.name)}" maxlength="120" aria-label="Site name" ${ro}>
    <div class="loc">${esc(s.loc || '')}<small>${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}${d != null ? ` · ${fmtKm(d)} ${bearing(state.me, s)} of you` : ''}</small></div>
    ${moved ? `<div class="note moved">⚠ ${esc(moved.rig.name)} has moved${moved.newWell ? ' to a new well' : ''}: now at ${esc(moved.rig.loc || '')}, ${fmtKm(moved.km)} from this site (${esc(moved.rig.activity || 'reported')} ${ago(moved.rig.date)}).
      <div class="actions"><button class="btn small" data-rig="${esc(moved.rig.id)}">Show the new spot</button><button class="btn small" data-moved-ok>Got it</button></div></div>` : ''}
    <div class="actions">
      ${pts ? (legs.length === 1
      ? ''
      : legs.map((l, i) => `<a class="btn ${i ? '' : 'primary'}" href="${l.url}" target="_blank" rel="noopener">Leg ${i + 1} of ${legs.length}: pins ${l.from}–${l.to}${i === legs.length - 1 ? ' → site' : ''}</a>`).join(''))
        + `<a class="btn" href="${gmapsNav(s)}" target="_blank" rel="noopener">Direct, no route</a>`
    : ''}
      <a class="btn" href="${gmapsView(s)}" target="_blank" rel="noopener">Open pin</a>
      ${shared ? '' : '<button class="btn" data-drive>🛣 Lease road view</button>'}
      ${locked('cards') ? `<button class="btn" data-pro-open>Share site ${PRO_TAG}</button>` : '<button class="btn" data-share-site>Share site</button>'}
      <button class="btn" data-copy-dir>Copy as text</button>
      ${s.rigId && state.byId.has(s.rigId) ? `<button class="btn" data-rig="${esc(s.rigId)}">Rig: ${esc(state.byId.get(s.rigId).name)}</button>` : ''}
    </div>
    ${checkSlot(s, 400, { rigId: s.rigId, label: placeLabel(s.lat, s.lon), what: s.name })}
    ${!shared && drive.rec?.siteId === s.id ? '<div class="note rec">● Recording your drive to this site. Open the Lease road view to stop and save it.</div>' : ''}
    ${s.track ? `<div class="note">${shared ? 'Includes a drive recorded to this site' : 'Recorded drive'}: ${fmtKm(s.track.km)}${s.track.at ? `, ${dayText(s.track.at)}` : ''}. It's the blue line on the map.</div>` : ''}
    ${legs.length > 1 ? `<div class="note">Google Maps takes ${MAX_WAYPOINTS} stops per trip, so this route is split into ${legs.length} legs. Open the next leg when you reach its first pin.</div>` : ''}
    ${pts ? '<div class="note">If Google Maps opens in a browser instead of the app, it only follows the first 3 points.</div>' : ''}
    <h3>Notes</h3>
    <textarea class="notes" data-f="notes" rows="4" maxlength="5000" ${ro}
      placeholder="Gate code, site contact, check-in procedure, hazards, radio channel…">${esc(s.notes)}</textarea>
    <h3 class="routehead">Route${steps.length ? ` · ${odo(total)}` : ''}
      ${shared ? '' : `<button class="link" data-edit>${edit ? 'Done' : steps.length ? 'Edit' : 'Add a route'}</button>`}</h3>
    ${review}
    ${edit ? routeEdit : routeView}
    ${autoBtn || pts ? `<div class="actions">${autoBtn}${pts && !shared ? (locked('offline') ? `<button class="btn" data-pro-open>⬇ Save route for offline ${PRO_TAG}</button>` : '<button class="btn" data-offline>⬇ Save route for offline</button>') : ''}</div>` : ''}
    ${edit && state.server ? (v.teach ? correctionForm(`<h3>Teach GoToRig a nickname</h3>
      <label class="field">What is it?<select name="kind"><option value="road-name">A road</option><option value="rig-alias">A rig or contractor</option><option value="operator-alias">An oil company</option></select></label>
      <label class="field">What crews call it<input name="alias" maxlength="60" required placeholder="e.g. the Pincher"></label>
      <label class="field">What the map or sign calls it<input name="canonical" maxlength="80" required placeholder="e.g. Penny Pincher Rd"></label>
      <label class="field">Area (optional)<input name="region" maxlength="60" placeholder="e.g. Grande Prairie"></label>`, 'Send nickname')
      : '<div class="actions"><button class="btn" data-teach>🗣 Teach a road nickname</button></div>') : ''}
    ${shared ? '' : '<div class="actions"><button class="btn danger" data-delete>Delete site</button></div>'}
    ${!pts ? navBar(gmapsNav(s)) : legs.length === 1 ? navBar(legs[0].url, `Navigate via my route (${pts} turn${pts === 1 ? '' : 's'})`) : ''}
  </div>`;

  on('[data-back]', 'click', () => go({ type: shared ? 'list' : 'sites' }));
  on('[data-rig]', 'click', (b) => go({ type: 'rig', id: b.dataset.rig }));
  on('[data-copy-dir]', 'click', () => copyText(directionsText(s), 'Directions copied'));
  on('[data-drive]', 'click', () => go({ type: 'drive', id: s.id }));
  on('[data-moved-ok]', 'click', () => { Object.assign(s, rigStamp(moved.rig), { movedSeen: moved.rig.date }); touch(s); render(); });
  on('[data-offline]', 'click', (b) => offlineRoute(s, b));
  on('[data-teach]', 'click', () => { v.teach = true; render(); });
  if (v.teach) bindCorrection((form) => sendCorrection(form, { kind: form.kind.value, alias: form.alias.value, canonical: form.canonical.value, region: form.region.value },
    () => { v.teach = false; render(); }), () => { v.teach = false; render(); });
  on('[data-share-site]', 'click', () => shareLink(s.name, state.server
    ? `${location.origin}/s/?${new URLSearchParams({ t: s.name.slice(0, 80), l: (s.loc || '').slice(0, 80) })}#share=${encodeShare(s)}`
    : `${location.origin}/#share=${encodeShare(s)}`, `${s.name}: location, notes and route`));
  on('[data-keep]', 'click', () => {
    const copy = cleanSite({ ...s, updated: Date.now() });
    state.sites = [...state.sites.filter((x) => x.id !== copy.id), copy];
    persist();
    toast('Saved to My sites');
    history.replaceState(null, '', `#site=${encodeURIComponent(copy.id)}`);
    go({ type: 'site', id: copy.id }, { push: false });
  });

  drawSiteRoute(s, v);
  if (!v.fitted) { v.fitted = true; fitSite(s, v); }
  if (shared) return;

  // ---- editing (saved sites only). Inputs save as you type; no re-render, so focus stays put.
  let timer;
  const saveSoon = () => { clearTimeout(timer); timer = setTimeout(() => touch(s), 400); };
  const refreshOdo = () => {
    const o = odometer(s.route.steps);
    panel().querySelectorAll('[data-odo]').forEach((el) => { el.textContent = odo(o.starts[+el.dataset.odo]); });
  };
  on('[data-f]', 'input', (el) => {
    const f = el.dataset.f;
    if (f === 'start') s.route.start = el.value; else s[f] = el.value;
    saveSoon();
  });
  on('[data-f="name"]', 'change', (el) => { if (!el.value.trim()) { el.value = s.name = 'Saved site'; } touch(s); });
  on('[data-step-text]', 'input', (el) => { s.route.steps[+el.dataset.stepText].text = el.value; saveSoon(); });
  on('[data-step-text]', 'change', (el) => {         // "right 60 km" fills the km box if it's empty
    const st = s.route.steps[+el.dataset.stepText];
    const k = distanceIn(st.text);
    if (st.km == null && k != null) {
      st.km = k;
      panel().querySelector(`[data-step-km="${el.dataset.stepText}"]`).value = k;
      refreshOdo(); touch(s);
    }
  });
  on('[data-step-km]', 'input', (el) => {
    const k = parseFloat(el.value);
    s.route.steps[+el.dataset.stepKm].km = Number.isFinite(k) && k >= 0 ? k : null;
    s.route.steps[+el.dataset.stepKm].kmAuto = false;
    refreshOdo(); saveSoon();
  });
  const redraw = () => { touch(s); render(); };
  on('[data-edit]', 'click', () => { v.edit = !v.edit; render(); });
  on('[data-paste-open]', 'click', () => { v.edit = true; render(); setSheet('full'); panel().querySelector('[data-paste]')?.focus(); });
  on('[data-delete]', 'click', () => {
    if (!confirm(`Delete “${s.name}” and its notes and route? This can’t be undone.`)) return;
    state.sites = state.sites.filter((x) => x.id !== s.id);
    persist();
    go({ type: 'sites' });
  });
  on('[data-add-step]', 'click', () => {
    s.route.steps.push({ text: '', km: null, lat: null, lon: null });
    redraw();
    panel().querySelector(`[data-step-text="${s.route.steps.length - 1}"]`)?.focus();
  });
  on('[data-clear-route]', 'click', () => {
    if (confirm('Remove every step of this route?')) { s.route.steps = []; redraw(); }
  });
  on('[data-paste-add]', 'click', () => {
    const pasted = panel().querySelector('[data-paste]').value;
    const add = parseDirections(pasted);
    if (!add.length) return toast('Type some directions first');
    const room = 40 - s.route.steps.length;
    const warn = directionsWarnings(pasted, room);
    s.route.steps.push(...add.slice(0, room));
    redraw();
    const n = Math.min(add.length, room);
    toast(`Added ${n} step${n === 1 ? '' : 's'}.${warn.length ? ' ' + warn.join(' ') : ' Now set a map point on each turn, or tap 🧭.'}`, warn.length ? 9000 : 3500);
  });
  on('[data-del]', 'click', (b) => { s.route.steps.splice(+b.dataset.del, 1); redraw(); });
  on('[data-up]', 'click', (b) => { const i = +b.dataset.up; [s.route.steps[i - 1], s.route.steps[i]] = [s.route.steps[i], s.route.steps[i - 1]]; redraw(); });
  on('[data-down]', 'click', (b) => { const i = +b.dataset.down; [s.route.steps[i + 1], s.route.steps[i]] = [s.route.steps[i], s.route.steps[i + 1]]; redraw(); });
  on('[data-pick]', 'click', (b) => startPick(s, +b.dataset.pick));
  on('[data-auto]', 'click', (b) => autoPins(s, v, b));
  on('[data-auto-hide]', 'click', () => { v.auto = null; render(); });
  on('[data-move-site]', 'click', () => startPick(s, -1));
  on('[data-sat]', 'click', () => document.querySelector('[data-base="sat"]')?.click());
  on('[data-auto-use]', 'click', () => {
    applyPins(s, v.auto.pending);
    v.auto = { ...v.auto, ok: true, placed: v.auto.pending.pins.filter(Boolean).length, pending: null };
    touch(s); render();
  });
}

// ---------------------------------------------------------------- Lease road view
// For the last part of the trip, off the highway: your position on the lease roads layer, the
// site, the typed route by odometer, and a recording of the drive kept with the site (drive.js).
// The recording stays on this phone; it goes along only when the site is shared or backed up.
// A web page only gets your location while it's on screen, so this works with GoToRig in front.
const drive = {
  rec: loadRecording(),   // a recording in progress (survives a reload), for rec.siteId
  odo: loadOdometer(), wake: null, roadsAdded: false, saved: 0, live: null, err: '',
};
const dayText = (t) => new Date(t).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
const TRACK_STYLE = [{ color: '#fff', weight: 7, opacity: 0.85 }, { color: '#2563eb', weight: 4, opacity: 1 }];
/** A recorded drive in blue on a white casing (visible on satellite too); returns something to update it with. */
function drawTrack(lines, layer, faded = false) {
  const casing = L.polyline(lines, { ...TRACK_STYLE[0], opacity: faded ? 0.35 : TRACK_STYLE[0].opacity, interactive: false }).addTo(layer);
  const line = L.polyline(lines, { ...TRACK_STYLE[1], opacity: faded ? 0.45 : 1, interactive: false }).addTo(layer);
  return { setLatLngs: (l) => { casing.setLatLngs(l); line.setLatLngs(l); } };
}
async function wakeOn() {
  if (!navigator.wakeLock || (drive.wake && !drive.wake.released)) return;
  try { drive.wake = await navigator.wakeLock.request('screen'); } catch { /* battery saver, or not allowed */ }
}
document.addEventListener('visibilitychange', () => {   // the screen lock ends when you leave the page; take it back on return
  if (document.visibilityState === 'visible' && state.view.type === 'drive') wakeOn();
  if (document.visibilityState === 'hidden') keepRecording(true);   // the phone may close a page it put in the background
});
addEventListener('pagehide', () => keepRecording(true));
function leaveDrive() {
  if (drive.wake && !drive.wake.released) drive.wake.release().catch(() => {});
  drive.wake = null;
  if (drive.roadsAdded && !layersOn.roads) map.removeLayer(leaseRoads);
  drive.roadsAdded = false;
  drive.live = null;
}
function keepRecording(force) {
  if (!force && Date.now() - drive.saved < 5000) return;
  drive.saved = Date.now();
  if (drive.rec) saveRecording(drive.rec);
  if (drive.odo.last) saveOdometer(drive.odo);
}
function setOdometer(km) {
  drive.odo = newRecording(state.view.id); drive.odo.km = km;
  if (state.meFix) addFix(drive.odo, state.meFix, { keep: false });
  keepRecording(true);
  driveReadout();
}

function renderDrive(s, v) {
  if (!s) return go({ type: 'sites' }, { push: false });
  if (!map.hasLayer(leaseRoads)) { leaseRoads.addTo(map); drive.roadsAdded = true; }
  if (!v.fitted && sheet.classList.contains('full')) setSheet('');   // leave room for the map
  if (drive.odo.siteId !== s.id) drive.odo = newRecording(s.id);    // a trip to another site starts at km 0
  wakeOn();
  if (!startWatch()) drive.err = 'This browser can’t give GoToRig your location.';
  v.follow ??= true;
  const rec = drive.rec, other = rec && rec.siteId !== s.id ? siteById(rec.siteId) : null;
  const mine = rec && rec.siteId === s.id;
  const { starts } = odometer(s.route.steps);
  const steps = s.route.steps;

  panel().innerHTML = `<div class="card drive">
    <div class="drive-head"><button class="back" data-back>‹ ${esc(s.name)}</button><span>Lease road view</span></div>
    <div class="readout">
      <div><small>To the site</small><b data-to-site>…</b></div>
      <div><small>Trip km</small><b data-trip>${(Math.round(tripKm(drive.odo) * 10) / 10).toFixed(1)}</b></div>
    </div>
    <div class="next" data-next></div>
    <div class="note" data-gps>${drive.err ? esc(drive.err) : state.me ? '' : 'Finding you…'}</div>
    <div class="actions">
      ${other ? `<div class="note wide">You’re recording a drive to ${esc(other.name)}. Stop it there before recording this one.</div>
        <button class="btn wide" data-goto-rec>Go to ${esc(other.name)}</button>`
    : mine ? `<button class="btn primary stop" data-rec-stop>■ Stop and save to this site</button>
        <div class="note rec wide" data-rec>● Recording</div>`
      : `<button class="btn primary" data-rec-start>● Record this drive</button>`}
      <button class="btn small" data-reset>Reset km to 0</button>
      <button class="btn small" data-follow ${v.follow ? 'hidden' : ''}>◎ Follow me</button>
      ${mine ? '<button class="btn small" data-rec-discard>Discard recording</button>' : ''}
    </div>
    ${v.undo ? `<div class="note">${esc(v.undo.text)} <button class="link" data-undo>Undo</button></div>` : ''}
    ${s.track && !mine ? `<div class="note">Saved drive: ${fmtKm(s.track.km)}${s.track.at ? `, ${dayText(s.track.at)}` : ''} (the blue line).
      <button class="link" data-track-del>Delete it</button></div>` : ''}
    ${steps.length ? `<h3>Route by odometer</h3><p class="hint">At a turn? Tap it to set the trip km there.</p>
      <ol class="route drive-steps">${steps.map((st, i) => `<li><button type="button" class="steprow" data-at-step="${i}">
        <span class="km">${odo(starts[i])}</span><span class="txt"><b>${i + 1}.</b> ${esc(st.text)}</span></button></li>`).join('')}</ol>` : ''}
    <p class="hint">Lease roads stay on while this view is open (Alberta’s and the BC Energy Regulator’s, many missing from Google and OpenStreetMap).
      Start recording at the highway turn-off; the screen stays on. Keep GoToRig on screen while you drive: a phone only gives
      a web page your location while it’s in front. The recording stays on this phone, saved with the site, and goes along
      only if you share the site. Set it up before you roll.</p>
  </div>`;

  // map: the site, its pins, the saved drive and the one being recorded
  drawSiteRoute(s, { noTrack: true });
  drawTrack(trackLines(s.track), focusLayer, mine);
  drive.live = mine ? drawTrack(rec.segs.filter((x) => x.length), focusLayer) : null;
  if (!v.fitted) {
    v.fitted = true;
    if (state.me && v.follow) followMe(true);
    else fitSite(s);
  }
  driveReadout();

  on('[data-back]', 'click', goBack);
  on('[data-goto-rec]', 'click', () => go({ type: 'drive', id: other.id }));
  on('[data-rec-start]', 'click', () => {
    drive.rec = newRecording(s.id);
    if (state.me && state.meFix) addFix(drive.rec, state.meFix);
    keepRecording(true);
    v.undo = null;
    render();
  });
  on('[data-rec-stop]', 'click', () => {
    const track = makeTrack(drive.rec.segs);
    drive.rec = null; clearRecording();
    if (!track) { toast('Too short to keep (under 100 m). Nothing was saved.', 4000); return render(); }
    v.undo = s.track ? { text: `Saved, replacing the drive from ${s.track.at ? dayText(s.track.at) : 'before'}.`, track: s.track } : null;
    s.track = track; touch(s);
    toast(`Drive saved to ${s.name}: ${fmtKm(track.km)}`, 3500);
    render();
  });
  on('[data-rec-discard]', 'click', (b) => {
    if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Tap again to discard'; setTimeout(() => { b.textContent = 'Discard recording'; delete b.dataset.sure; }, 4000); return; }
    drive.rec = null; clearRecording(); render();
  });
  on('[data-track-del]', 'click', () => { v.undo = { text: 'Saved drive deleted.', track: s.track }; s.track = null; touch(s); render(); });
  on('[data-undo]', 'click', () => { s.track = v.undo.track; v.undo = null; touch(s); render(); });
  on('[data-reset]', 'click', () => setOdometer(0));
  on('[data-at-step]', 'click', (b) => {
    const i = +b.dataset.atStep;
    setOdometer(starts[i]);
    toast(`Trip km set to ${starts[i].toFixed(1)}: step ${i + 1}`);
  });
  on('[data-follow]', 'click', () => { v.follow = true; followMe(true); driveReadout(); });
}
map.on('dragstart', () => {   // moving the map yourself stops it following you
  if (state.view.type !== 'drive' || !state.view.follow) return;
  state.view.follow = false;
  const b = panel().querySelector('[data-follow]'); if (b) b.hidden = false;
});
function followMe(jump) {
  if (!state.me) return;
  const z = jump ? Math.max(map.getZoom(), 15) : map.getZoom(), narrow = innerWidth < 820;
  const target = map.unproject(map.project([state.me.lat, state.me.lon], z).add(narrow ? [0, sheet.offsetHeight / 2] : [-210, 0]), z);
  map.setView(target, z, { animate: !jump });
}
/** Update the numbers in place (no re-render on every GPS fix: buttons stay put under a thumb). */
function driveReadout() {
  const v = state.view;
  if (v.type !== 'drive') return;
  const s = siteById(v.id), p = panel(), set = (sel, html) => { const el = p.querySelector(sel); if (el) el.innerHTML = html; };
  if (!s) return;
  const trip = tripKm(drive.odo), { starts, total } = odometer(s.route.steps);
  set('[data-trip]', (Math.round(trip * 10) / 10).toFixed(1));
  if (state.me) {
    const d = distKm(state.me, s);
    set('[data-to-site]', d < 0.15 ? 'You’re there' : `${fmtKm(d)} <span>${bearing(state.me, s)}</span>`);
  }
  const acc = state.meFix?.accuracy;
  set('[data-gps]', drive.err ? esc(drive.err) : !state.me ? 'Finding you…'
    : acc > 50 ? `Weak GPS (±${Math.round(acc)} m): km and recording wait for a better fix.` : `GPS ±${Math.round(acc)} m${v.follow ? '' : ' · not following you (tap Follow me)'}`);
  if (s.route.steps.length) {
    const n = nextStep(starts, trip);
    const st = n && s.route.steps[n.i];
    const pin = st?.lat != null && state.me ? ` · pin ${fmtKm(distKm(state.me, st))} ${bearing(state.me, st)}` : '';
    set('[data-next]', n ? `<small>Next</small><b>${n.i + 1}. ${esc(st.text)}</b><span>at ${odo(starts[n.i])}, ${n.inKm < 0.05 ? 'now' : `in ${fmtKm(n.inKm)}`}${pin}</span>`
      : `<small>Every turn is behind you</small><span>Site at about ${odo(total)}${total > trip ? `, in ${fmtKm(total - trip)}` : ''}</span>`);
    p.querySelectorAll('[data-at-step]').forEach((b) => b.classList.toggle('on', +b.dataset.atStep === n?.i));
  }
  if (drive.rec?.siteId === s.id) set('[data-rec]', `● Recording · ${fmtKm(drive.rec.km)} · ${drive.rec.n} points`);
}

// ---- 🧭 Place pins for me: follow the typed steps on OpenStreetMap roads (follow.js)
let autoBusy = false, tick = null;
const paint = () => new Promise((ok) => setTimeout(ok, 30));   // let a label paint before a long search
/**
 * Lease roads for a route search from GoToRig's own copy (server/leaseroads.mjs), kept on the phone like the
 * others. null when the copy isn't ready (its first fill is still going) or can't be reached: then the
 * government's own service is asked, as before.
 */
async function roadsFromCopy(prov, box, kind) {
  const p = new URLSearchParams({ p: prov, k: kind, s: box[0].toFixed(3), w: box[1].toFixed(3), n: box[2].toFixed(3), e: box[3].toFixed(3) });
  const key = new URL(`./__roads/copy1/${p}`, location.href).href;
  const cache = await globalThis.caches?.open('rigs-roads').catch(() => null);
  const hit = await cache?.match(key);
  if (hit) return hit.json();
  try {
    const r = await fetch(`api/roads/in?${p}`, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) return null;
    const j = await r.json();
    if (!j.ready || !Array.isArray(j.items)) return null;
    const features = copyToFeatures(prov, j.items);
    await cache?.put(key, new Response(JSON.stringify(features), { headers: { 'content-type': 'application/json' } })).catch(() => {});
    return features;
  } catch { return null; }
}
/** Where followOnRoads gets its roads on the phone: each one cached on the phone (Cache Storage). */
function roadSources(start, dest, onBusy) {
  return {
    osm: (box) => fetchRoadsIn(box, start, dest || start, { onBusy }).then((x) => x.osm),
    ab: async (box, kind) => (await roadsFromCopy('ab', box, kind)) || fetchAbRoadsCached(box, { kind }),
    bc: async (box) => (await roadsFromCopy('bc', box, 'all')) || fetchBcRoadsCached(box),
  };
}
function applyPins(s, { pins, endKm }) {
  s.route.steps.forEach((st, i) => {
    const p = pins[i];
    if (p) { st.lat = p.lat; st.lon = p.lon; st.auto = true; } else if (st.auto) { st.lat = st.lon = null; st.auto = false; }
    // Steps typed without a distance ("hwy 49 to BA road") get the distance measured on the map.
    const nextKm = pins.slice(i + 1).find(Boolean)?.km ?? endKm;
    if (p && (st.km == null || st.kmAuto) && nextKm > p.km && pins[i + 1] !== undefined) { st.km = Math.round((nextKm - p.km) * 10) / 10; st.kmAuto = true; }
  });
}
async function autoPins(s, v, btn) {
  if (autoBusy) return;
  const steps = s.route.steps;
  if (!steps.length) return;
  const say = (t) => { btn.textContent = t; };
  autoBusy = true; btn.disabled = true;
  try {
    // Where the route starts: the "Start from" box, "From Dawson Creek ..." in step 1, or step 1's own pin.
    const startText = (s.route.start.trim() || stepIntent(steps[0].text).start || '').slice(0, 120);
    let start = null;
    let why = '';
    if (steps[0].lat != null && !steps[0].auto) start = [steps[0].lat, steps[0].lon];
    else if (startText) {
      say('Finding the start…');
      // "hwy 40 traffic circle", "Hwy 97 & Hwy 2": found on the road map near the site; a town: the place search.
      try { start = typedPoint(startText) || await findStart(startText, [s.lat, s.lon], parseLandmark(startText)); } catch (err) { why = err.message; }
    }
    if (!start && steps[0].lat != null) start = [steps[0].lat, steps[0].lon];
    if (!start) {
      toast(why ? `${why}. Check your signal, or set a point on step 1 where the route starts.`
        : startText ? `Couldn't find “${startText}” on the map. Set a point on step 1 where the route starts.`
          : 'Where does the route start? Type a town in “Start from”, or set a point on step 1.', 6000);
      return;
    }
    if (!s.route.start.trim() && startText) s.route.start = startText;
    if (distKm({ lat: start[0], lon: start[1] }, s) > 250) {
      toast('The start is over 250 km from the site. Start the route from the last town before the site.', 5000);
      return;
    }
    // Distances the app measured last time are not the crew's: follow only what was typed.
    const typed = steps.map((st) => (st.kmAuto ? { ...st, km: null } : st));
    const t0 = Date.now();
    say('Loading roads…');
    tick = setInterval(() => {
      const sec = Math.round((Date.now() - t0) / 1000);
      say(`Loading roads… ${sec} s`);
      if (sec === 15) toast('The free road map server is busy. Still trying (it can take a minute)…', 5000);
    }, 1000);
    const total = odometer(typed).total;
    const dest = [s.lat, s.lon];
    // OpenStreetMap, with Alberta's and BC's own road maps alongside (dirsearch.js).
    const r = await followOnRoads({ start, dest, steps: typed, box: routeBox(start, dest, total),
      ...roadSources(start, dest, (n) => toast(`${ROADS_BUSY}. Trying again (${n + 1} of 3)…`, 5000)),
      say: (t) => { clearInterval(tick); say(t); }, pause: paint });
    clearInterval(tick);
    const from = sourcesNote(r.sources);
    if (r.ok && from) r.notes = [from, ...r.notes];
    v.auto = { ok: r.ok, notes: r.notes, line: r.line, alternatives: r.alternatives, placed: r.pins.filter(Boolean).length, pending: r.ok ? null : r };
    if (r.ok) { applyPins(s, r); touch(s); }
    v.fitted = false;
    render();
  } catch (err) {
    toast(err.busy ? `${err.message}, even after trying again. Your steps are kept: tap 🧭 again in a minute.`
      : `Couldn't load the road map (${err.message}). Check your signal and try again.`, 6000);
  } finally {
    clearInterval(tick);
    autoBusy = false;
    if (btn.isConnected) { btn.disabled = false; btn.textContent = '🧭 Place pins for me'; }
  }
}

// ---------------------------------------------------------------- offline route
const OSM_TILE = ({ z, x, y }) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
async function offlineRoute(s, btn) {
  if (!navigator.onLine) return toast('You’re offline. Save the route while you have signal.', 4000);
  if (!globalThis.caches) return toast('This browser can’t keep maps offline.', 4000);
  const v = state.view;
  const pins = s.route.steps.filter((st) => st.lat != null).map((st) => [st.lat, st.lon]);
  const line = v.auto?.line?.length ? v.auto.line : [...pins, [s.lat, s.lon]];
  const spots = [...pins, [s.lat, s.lon]];
  const tracks = trackLines(s.track);   // the recorded drive: the real road, so its tiles are the ones you'll need
  const tiles = (opts) => { const seen = new Set(); return [line, ...tracks].flatMap((l) => routeTiles(l, opts)).filter((t) => { const k = `${t.z}/${t.x}/${t.y}`; return !seen.has(k) && seen.add(k); }); };
  const street = tiles({ spots }).map(OSM_TILE);
  const ab = spots.some(([la, lo]) => inAlberta(la, lo)), bc = spots.some(([la, lo]) => inBC(la, lo));
  const roadsOn = layersOn.roads || map.hasLayer(leaseRoads);
  const extra = ab || bc ? tiles({ zooms: [12, 13, 14], spotZooms: [15], spots }).flatMap((t) => [
    ...(ab ? [abGrid.getTileUrl(t)] : []), ...(bc ? [bcGrid.getTileUrl(t)] : []), ...(roadsOn && ab ? [abRoads.getTileUrl(t)] : []), ...(roadsOn && bc ? [bcRoads.getTileUrl(t)] : [])]) : [];
  // GoToRig's own grid copy for the same squares, so the grid shows with no signal even past the pictures saved.
  const gridKeys = new Set();
  if (ab || bc) for (const t of tiles({ zooms: [12] })) {
    const nw = map.unproject([t.x * 256, t.y * 256], t.z), se = map.unproject([(t.x + 1) * 256, (t.y + 1) * 256], t.z);
    for (const k of energyCellsFor(se.lat, nw.lng, nw.lat, se.lng)) gridKeys.add(k);
  }
  extra.push(...[...gridKeys].map((k) => new URL(`api/grid/${k}`, location.href).href));
  let urls = [...street, ...extra];
  if (urls.length > MAX_ROUTE_TILES) urls = [...street.slice(0, Math.max(0, MAX_ROUTE_TILES - extra.length)), ...extra].slice(0, MAX_ROUTE_TILES);
  btn.disabled = true;
  const r = await saveRouteOffline(urls, { onProgress: (d, n) => { btn.textContent = `Saving map… ${Math.round((100 * d) / n)}%`; } });
  btn.disabled = false;
  btn.textContent = '⬇ Save route for offline';
  toast(r.failed > urls.length / 3 ? `Saved ${r.saved + r.skipped} of ${urls.length} map pieces. Signal is weak: try again where it’s better.`
    : `Map saved along this route (${r.saved + r.skipped} pieces). It will show with no signal.${spots.length < 3 ? ' Place pins first for a better route.' : ''}`, 5000);
}

function drawSiteRoute(s, v = {}) {
  const pts = s.route.steps.map((st, i) => ({ ...st, n: i + 1 })).filter((st) => st.lat != null);
  if (!v.noTrack) drawTrack(trackLines(s.track), focusLayer);   // a drive recorded in the Lease road view: solid blue
  // The roads the app followed (only after 🧭, not saved): solid, so it reads as "the route".
  if (v.auto?.line?.length) {
    L.polyline(v.auto.line, { color: v.auto.ok ? '#ff7a1a' : '#e5484d', weight: 5, opacity: 0.85, interactive: false }).addTo(focusLayer);
    if (!v.auto.ok) {
      (v.auto.pending?.pins || []).forEach((p, i) => p && L.marker([p.lat, p.lon], { icon: L.divIcon({ className: 'step-pin pending', html: String(i + 1), iconSize: [26, 26], iconAnchor: [13, 13] }), interactive: false, keyboard: false }).addTo(focusLayer));
    }
  } else if (pts.length) {
    L.polyline([...pts.map((p) => [p.lat, p.lon]), [s.lat, s.lon]], { color: '#ff7a1a', weight: 4, opacity: 0.9, dashArray: '8 8', interactive: false })
      .addTo(focusLayer);
  }
  for (const p of pts) {
    L.marker([p.lat, p.lon], { icon: L.divIcon({ className: 'step-pin', html: String(p.n), iconSize: [26, 26], iconAnchor: [13, 13] }), interactive: false, keyboard: false })
      .addTo(focusLayer);
  }
  L.circleMarker([s.lat, s.lon], { radius: 18, color: '#ff7a1a', weight: 3, fill: false, interactive: false }).addTo(focusLayer);
}
function fitSite(s, v = {}) {
  const pts = s.route.steps.filter((st) => st.lat != null).map((st) => [st.lat, st.lon]);
  if (v.auto?.line?.length) pts.push(...v.auto.line.filter((_, i) => i % 10 === 0));
  for (const l of trackLines(s.track)) pts.push(...l.filter((_, i) => i % 5 === 0), l.at(-1));
  if (!pts.length) return flyTo(s, 14);
  fitPoints([...pts, [s.lat, s.lon]], 15);
}
/** Fit the map to points, keeping them clear of the search bar and the sheet / side panel. */
function fitPoints(latlngs, maxZoom, { top = null, bottom = null } = {}) {
  const narrow = innerWidth < 820;
  map.fitBounds(L.latLngBounds(latlngs), {
    paddingTopLeft: narrow ? [30, top ?? 80] : [430, top ?? 40], paddingBottomRight: narrow ? [30, bottom ?? sheet.offsetHeight + 20] : [40, 40], maxZoom,
  });
}

// When online, swap our estimated outline for the official ATS polygon (Alberta only).
async function refineExact(loc, v) {
  const layer = loc.lsd ? 20 : loc.qs ? 19 : 15;
  let where = `M=${loc.m} AND RGE=${loc.rge} AND TWP=${loc.twp} AND SEC=${loc.sec}`;
  if (loc.lsd) where += ` AND LS=${loc.lsd}`;
  if (loc.qs) where += ` AND QS='${loc.qs}'`;
  try {
    const url = `${ATS}/${layer}/query?where=${encodeURIComponent(where + " AND RA=' '")}&outSR=4326&geometryPrecision=6&f=geojson`;
    const j = await fetch(url, { signal: AbortSignal.timeout(4000) }).then((r) => r.json());
    if (state.view !== v || !j.features?.length) return;
    focusLayer.clearLayers();
    L.geoJSON(j, { style: { color: '#ff7a1a', weight: 2.5, fillOpacity: 0.15 }, interactive: false }).addTo(focusLayer);
  } catch { /* offline or slow: keep the estimate */ }
}

function flyTo(p, z) {
  const narrow = innerWidth < 820;
  // keep the target above the bottom sheet on phones / right of the side panel on desktop
  const target = map.unproject(map.project([p.lat, p.lon], z).add(narrow ? [0, sheet.offsetHeight / 2] : [-210, 0]), z);
  // Long animated flights download every in-between zoom level: slow and wasteful on
  // rural cell data. Only animate short hops.
  const near = map.getZoom() >= z - 3 && map.getBounds().pad(0.5).contains(target);
  if (near) map.flyTo(target, z, { duration: 0.5 });
  else map.setView(target, z, { animate: false });
}

// ---------------------------------------------------------------- launch supporter bar
// A slim bar across the top for the launch (server/supporter.mjs: SUPPORTER_BAR=off turns it off,
// DONATE_URL shows the Donate button). The map and everything else move down below it, so it
// covers nothing; it hides while the keyboard is up. Closing it is remembered on this phone.
const BAR_KEY = 'gotorig-supporter-v1', SIGNED_KEY = 'gotorig-signed-up';
const supporter = () => state.config?.supporter || null;
const signedUp = () => !!localStorage.getItem(SIGNED_KEY);
const donateUrl = () => (/^https:\/\//i.test(supporter()?.donateUrl || '') ? supporter().donateUrl : '');
function showSupporter() {
  const sp = supporter();
  let bar = $('#supporter');
  const want = !!(sp?.on && !signedUp() && !isPro() && !localStorage.getItem(BAR_KEY));   // Pro: no bar either
  if (want && !bar) {
    bar = Object.assign(document.createElement('div'), { id: 'supporter', className: 'supporter' });
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'GoToRig launch');
    bar.innerHTML = `<span class="sb-text"><b>GoToRig is free.</b> <span class="sb-more">Be one of the first to hear when it launches.</span></span>
      <button type="button" class="sb-btn" data-sb-signup>Sign up</button>
      ${donateUrl() ? `<a class="sb-btn sb-donate" href="${esc(donateUrl())}" target="_blank" rel="noopener">♥ Donate</a>` : ''}
      <button type="button" class="sb-close" data-sb-close aria-label="Close this bar">✕</button>`;
    document.body.prepend(bar);
    bar.querySelector('[data-sb-signup]').addEventListener('click', () => { hideKeyboard(); go({ type: 'signup' }); });
    const closeBar = () => { localStorage.setItem(BAR_KEY, new Date().toISOString()); showSupporter(); render(); };
    bar.querySelector('[data-sb-close]').addEventListener('click', closeBar);
    flickAway(bar, closeBar, { dirs: ['up', 'left', 'right'] });   // one flick and it's gone, same as ✕
  }
  if (!want && bar) bar.remove();
  document.body.classList.toggle('has-bar', want);
  map.invalidateSize();
}

function renderSignup() {
  const sp = supporter();
  // Opened straight from a link (gotorig.ca/#signup): wait for the server's settings first.
  if (state.server && state.config === undefined) { panel().innerHTML = '<div class="card"><div class="empty">Loading…</div></div>'; return; }
  if (!sp?.on) return go({ type: 'list' }, { push: false });
  const done = signedUp();
  panel().innerHTML = `<div class="card">
    <button class="back" data-back>‹ Rigs</button>
    <h2>Be one of the first</h2>
    <p class="lead">GoToRig is free for rig crews: find rigs, save your sites and routes, and get there. Leave your email and we’ll
      tell you when it launches and when something big is added.</p>
    ${done ? '<div class="note good">✓ You’re on the list. Thanks for being one of the first!</div>' : `
    <form class="signup" data-signup novalidate>
      <label class="field">Email<input name="email" type="email" inputmode="email" autocomplete="email" maxlength="254" required placeholder="you@example.com"></label>
      <input name="website" tabindex="-1" autocomplete="off" aria-hidden="true" class="hp">
      <div class="ts"></div>
      <button class="btn primary wide" type="submit" ${sp.signup ? '' : 'disabled'}>Sign me up</button>
    </form>`}
    <p class="hint">Only for GoToRig news: a few emails a year. Never shared or sold. Reply to any of them to be taken off the list.</p>
    ${donateUrl() ? `<a class="btn wide" href="${esc(donateUrl())}" target="_blank" rel="noopener">♥ Donate to keep GoToRig free</a>` : ''}
    ${footer()}
  </div>`;
  on('[data-back]', 'click', goBack);
  const form = panel().querySelector('[data-signup]');
  if (!form) return;
  botCheck(form.querySelector('.ts')).then((id) => { if (id != null) form.dataset.ts = id; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    const email = form.email.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { toast('That email address doesn’t look right.', 3500); form.email.focus(); return; }
    hideKeyboard();
    btn.disabled = true; btn.textContent = 'Signing you up…';
    try {
      const id = form.dataset.ts;
      const r = await fetch('api/signup', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, website: form.website.value, turnstile: id != null ? globalThis.turnstile?.getResponse(id) : undefined }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `server said ${r.status}`);
      localStorage.setItem(SIGNED_KEY, new Date().toISOString());
      toast('You’re on the list. Thanks!', 4000);
      showSupporter();
      render();
    } catch (err) {
      toast(navigator.onLine ? err.message : 'No signal. Try again when you have some.', 5000);
      btn.disabled = false; btn.textContent = 'Try again';
    }
  });
}

// ---------------------------------------------------------------- GoToRig Pro (off unless the server turns it on)
// server/money.mjs. Paid once, no subscription: Pro takes the ads off (the ad slot, deal spots and
// the Railway card) and opens every extra listed in PRO_FEATURES (none by default, so turning Pro on
// takes nothing away). Rig search, LSD/NTS, Navigate and My sites are always free. No accounts: a
// Pro key (emailed after paying) is checked once and kept on this phone. Keys never run out.
const PRO_KEY = 'gotorig-pro';
const PRO_TAG = '<span class="pro-tag">Pro</span>';
const PRO_EXTRAS = [
  ['offline', 'Save routes for offline: the map along your route, for when there’s no signal'],
  ['alerts', 'Rig-move alerts: know when a saved rig goes to a new well'],
  ['cards', 'Shared site cards: send a site, its route and notes to the crew'],
  ['roads', 'Lease roads on the map for the last mile'],
];
const proCfg = () => (state.config?.pro?.on ? state.config.pro : null);
const proSaved = () => { try { return JSON.parse(localStorage.getItem(PRO_KEY) || 'null'); } catch { return null; } };
/** Paid for Pro on this phone? (Kept even if Pro is later switched off: it was paid for.) */
const isPro = () => !!proSaved()?.key;
/** Is this extra behind Pro right now (Pro on, the extra listed, and no key on this phone)? */
const locked = (feature) => !!(proCfg()?.features?.includes(feature) && !isPro());
async function checkPro(key) {
  const r = await fetch('api/pro/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `server said ${r.status}`);
  return j;
}
// Once a week, when online, ask whether the key still works (it may have been turned off after a refund).
async function recheckPro() {
  const p = proSaved();
  if (!proCfg() || !p?.key || !navigator.onLine || Date.now() - (p.checked || 0) < 7 * 864e5) return;
  try {
    const j = await checkPro(p.key);
    if (j.ok) localStorage.setItem(PRO_KEY, JSON.stringify({ key: p.key, checked: Date.now() }));
    else if (/turned off|isn’t right/.test(j.error || '')) { localStorage.removeItem(PRO_KEY); toast(`GoToRig Pro is off on this phone: ${j.error}`, 6000); render(); }
  } catch { /* no signal or server busy: try again next time */ }
}
function renderPro(v) {
  const pro = proCfg();
  if (state.server && state.config === undefined) { panel().innerHTML = '<div class="card"><div class="empty">Loading…</div></div>'; return; }
  if (!pro) return go({ type: 'list' }, { push: false });
  const has = isPro();
  const extras = PRO_EXTRAS.filter(([k]) => pro.features.includes(k));
  panel().innerHTML = `<div class="card">
    <button class="back" data-back>‹ Rigs</button>
    <h2>GoToRig Pro</h2>
    <p class="price"><b>$${esc(pro.price)}</b> once <small>(CAD) · no subscription</small></p>
    <p class="lead">Pay once and GoToRig has no ads${extras.length ? ', with every feature open' : ''}. Free, always: rig search, LSD and NTS lookup, Navigate and My sites. No account, no ad tracking.</p>
    ${extras.length ? `<h3>Pro also opens</h3><ul class="prolist">${extras.map(([, t]) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
    ${has ? `<div class="note good">✓ GoToRig Pro is on for this phone. Thank you!</div>
        <p class="hint">Keep your key email: the same key turns Pro on for a new phone.</p>
        <div class="actions"><button class="btn" data-pro-forget>Remove the key from this phone</button></div>`
      : `${pro.checkout ? `<a class="btn primary wide" href="${esc(pro.checkout)}" target="_blank" rel="noopener">Get Pro for $${esc(pro.price)}</a>
        <p class="hint">Payment is on our payment provider’s page. We email you a Pro key to enter below. It never runs out.</p>`
        : `<div class="note">Pro isn’t for sale yet.${supporter()?.on ? ' Get launch news and you’ll hear when it is.' : ''}</div>
        ${supporter()?.on && !signedUp() ? '<div class="actions"><button class="btn wide" data-signup-open>📬 Get GoToRig launch news</button></div>' : ''}`}
      ${pro.keys ? `<form class="signup" data-pro-form novalidate>
        <label class="field">Have a Pro key?<input name="key" data-nomic autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="40" placeholder="GTR-…" value="${esc(v.key || '')}"></label>
        <button class="btn wide" type="submit">Use this key</button></form>` : ''}`}
    ${tipCfg() ? '<p class="tiplink"><a href="/#tip" data-tip-open>Leave a tip</a></p>' : ''}
    ${footer()}
  </div>`;
  on('[data-back]', 'click', goBack);
  on('[data-signup-open]', 'click', () => go({ type: 'signup' }));
  on('[data-pro-forget]', 'click', () => { localStorage.removeItem(PRO_KEY); render(); });
  const form = panel().querySelector('[data-pro-form]');
  if (!form) return;
  const use = async () => {
    const btn = form.querySelector('[type=submit]'), key = form.key.value.trim();
    if (!key) return form.key.focus();
    hideKeyboard();
    btn.disabled = true; btn.textContent = 'Checking…';
    try {
      const j = await checkPro(key);
      if (!j.ok) throw new Error(j.error);
      localStorage.setItem(PRO_KEY, JSON.stringify({ key, checked: Date.now() }));
      toast('GoToRig Pro is on. Thank you!', 4000);
      v.key = '';
      showSupporter();
      render();
    } catch (err) {
      toast(navigator.onLine ? err.message : 'No signal. Try again when you have some.', 5000);
      btn.disabled = false; btn.textContent = 'Use this key';
    }
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); use(); });
  if (v.key && !has) use();   // opened from the link in the key email
}

// ---------------------------------------------------------------- tips (only while TIP_URL is set)
// Kept out of the way on purpose: no bar, no prompt, no reminder. Only a small "Leave a tip" link at
// the bottom of the Pro page and in the footer's fine print, and gotorig.ca/#tip. Any amount, on the
// payment page; the box is optional. The idea comes to GoToRig with a reference that also goes on the
// tip link, so the two can be matched up. Nothing else about the tip comes here.
const tipCfg = () => (/^https:\/\//i.test(state.config?.tip?.url || '') ? state.config.tip : null);
function renderTip(v) {
  const tip = tipCfg();
  if (state.server && state.config === undefined) { panel().innerHTML = '<div class="card"><div class="empty">Loading…</div></div>'; return; }
  if (!tip) return go({ type: 'list' }, { push: false });
  v.ref = v.ref || newIdeaRef();
  panel().innerHTML = `<div class="card">
    <button class="back" data-back>‹ Back</button>
    <h2>Leave a tip</h2>
    <p class="lead">Any amount, from $1. It goes to keeping GoToRig running and to building what crews ask for.</p>
    ${tip.ideas ? `<label class="field">Something you’d like GoToRig to do? (optional)
      <textarea name="idea" maxlength="500" rows="3" placeholder="e.g. show camp locations">${esc(v.idea || '')}</textarea></label>
      <p class="hint">Only GoToRig reads it. Please leave out your email and phone number: they’re taken out.</p>` : ''}
    <a class="btn primary wide" href="${esc(tipLink(tip.url, v.ref))}" target="_blank" rel="noopener" data-tip-go>Tip GoToRig</a>
    <p class="hint">You pick the amount on our payment provider’s page.</p>
    ${footer()}
  </div>`;
  panel().scrollTop = 0;
  on('[data-back]', 'click', goBack);
  const box = panel().querySelector('[name=idea]');
  box?.addEventListener('input', () => { v.idea = box.value; });
  on('[data-tip-go]', 'click', () => {
    const idea = box?.value.trim();
    if (!idea) return;
    // Not waited on, so the payment page opens straight away; keepalive lets it finish if the page changes.
    fetch('api/ideas', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ref: v.ref, idea }) })
      .then((r) => { if (r.ok) toast('Thanks! Your idea is in.', 3000); }).catch(() => {});
    v.idea = ''; v.ref = newIdeaRef();   // a fresh reference for another tip
    box.value = '';
  });
}
// The tip links (Pro page, footer fine print).
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[data-tip-open]');
  if (!a || e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault(); hideKeyboard(); go({ type: 'tip' });
});

// Footer "GoToRig Pro" link and locked buttons, on every page.
panel().addEventListener('click', (e) => { if (e.target.closest('[data-pro-open]')) go({ type: 'pro' }); });

// ---------------------------------------------------------------- local deal spots (off unless the server turns them on)
// One card for a shop near the rig (or the middle of the map), plainly marked Sponsored. The phone
// picks it from the deal list it already has (public/deals.js): nothing about where anyone is, or
// what they look at, goes to the server or the shop. No counting, no ad network.
function dealSlot(near) {
  const deals = state.config?.deals;
  if (!near || !Array.isArray(deals) || !deals.length) return '';
  const d = pickDeal(deals, near);
  if (!d || !/^(https:|tel:|mailto:)/i.test(d.link || '')) return '';
  return `<a class="adslot dealspot" href="${esc(d.link)}" target="_blank" rel="sponsored noopener noreferrer">
    ${d.image ? `<img src="${esc(d.image)}" alt="" width="56" height="56" loading="lazy">` : ''}
    <span class="ad-text"><span class="ad-label">Sponsored · Deal near ${esc(d.areaName)}</span>
      <b>${esc(d.title)}</b><small>${d.text ? esc(d.text) + ' · ' : ''}${esc(d.shop)}</small></span></a>`;
}

// What GoToRig keeps and who else sees a visit. Keep it short, plain and true.
function renderPrivacy() {
  panel().innerHTML = `<div class="card privacy">
    <button class="back" data-back>‹ Rigs</button>
    <h2>Privacy</h2>
    <p class="lead">GoToRig needs no account and has no Google tag, no ad networks and no ad tracking.</p>
    <h3>On your phone</h3>
    <p>Your saved sites, routes, notes and settings stay in this browser on your phone. GoToRig doesn’t get a copy unless you turn on email backup.
      Your location, when you tap the locate button or open the Lease road view, is used on your phone to show where you are.
      A drive you record there is kept with that site on your phone, and goes to someone else only if you share the site.
      The 🎤 in text boxes uses your phone’s own speech to text (which, as with the keyboard’s mic, may send the sound to Google or
      Apple to turn it into words); the words go into the box on your phone, and GoToRig gets only what you then send, as with typing.</p>
    <h3>What GoToRig keeps</h3>
    <p>If you sign up for news: your email address and the date, used only for GoToRig news, never shared or sold.
      If you send a rig correction: what you sent. If you answer “Is this an active site?”: the site, your answer, any note
      you add (shown to everyone who opens that site), and a random number your phone made for GoToRig, so it can tell
      when three different phones agree. Your location is only used to check you’re near the site, and isn’t kept.
      If you leave a tip with an idea: the idea and a reference number that is also on the tip, so the two can be matched.
      If you back up with email: a copy of your saved sites, routes, recorded drives and map layer choices, and a scrambled
      form of your email that can’t be turned back into the address. Your address is only used to send you a code, when you type it.
      Deleting the backup (in My sites) removes it; a backup nobody uses for 2 years is deleted.
      GoToRig doesn’t store IP addresses.</p>
    <h3>Paying</h3>
    <p>GoToRig Pro and tips are paid on the payment provider’s page, not in GoToRig. GoToRig never sees your card.
      A Pro key is kept on your phone and checked with GoToRig about once a week; nothing about who you are is in it.</p>
    <h3>Visit counts</h3>
    <p>GoToRig uses Cloudflare Web Analytics to count visits and page load times. It uses no cookies and doesn’t follow you to other sites.</p>
    <h3>Maps and hosting</h3>
    <p>Map pictures come from OpenStreetMap, Esri and the Government of Alberta (and, with the lease roads, wells or facilities layers on,
      the BC Energy Regulator), and road data from OpenStreetMap services (and the Government of Alberta and the BC Energy Regulator).
      When you place pins or find a site from directions, the app asks GoToRig’s server for the roads in that area. The server gets
      them from OpenStreetMap and keeps them for 14 days, so the next search nearby is quick. It keeps the roads, not who asked or your route.
      Tapping the map with wells or facilities on asks those governments’ map services what is at that spot.
      All of these servers see the requests your phone makes, as with any website. GoToRig runs on Railway behind Cloudflare,
      which keep their usual short-lived server logs. Email backup codes are sent through Resend.</p>
    <h3>Contact</h3>
    <p>To have your email or anything you sent removed, or for any privacy question, email
      <a href="mailto:novixel@novixel.ca?subject=GoToRig%20privacy">novixel@novixel.ca</a>.</p>
    <p class="hint">Updated December 2026.</p>
    ${footer()}
  </div>`;
  panel().scrollTop = 0;   // opened from a footer: start at the top
  on('[data-back]', 'click', goBack);
}
// The Privacy link sits in the footer of every view.
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href="/#privacy"]');
  if (!a || e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault(); hideKeyboard(); go({ type: 'privacy' });
});

// GoToRig is hosted on Railway. The card is a plain link with the owner's referral code: no
// script, no tracking, shown only at the bottom of the rig list.
const REFERRAL = 'https://railway.com?referralCode=7ZdI2T';
const hostCard = () => `<a class="hostcard" href="${REFERRAL}" target="_blank" rel="noopener sponsored">
    <span class="hc-logo" aria-hidden="true">🚂</span>
    <span class="hc-text"><b>GoToRig runs on Railway</b><small>Building an app of your own? Sign up with our referral link: it helps keep GoToRig free.</small></span>
    <span class="hc-go" aria-hidden="true">›</span></a>`;
// One small ad slot (server/ads.mjs): off unless the server turns it on. Shown at the bottom of
// the rig list and of a rig's page, in the panel's flow: never over the map or the Navigate bar,
// never a pop-up. A plain link and our own image file: no ad network, no tracking, no counting.
function adSlot() {
  const a = state.config?.ad;
  if (!a?.title || !/^(https:|mailto:)/i.test(a.link || '')) return '';
  return `<a class="adslot" href="${esc(a.link)}" target="_blank" rel="sponsored noopener noreferrer">
    ${a.image ? `<img src="${esc(a.image)}" alt="" width="56" height="56" loading="lazy">` : ''}
    <span class="ad-text"><span class="ad-label">${esc(a.label || 'Ad')}${a.sponsor ? ' · ' + esc(a.sponsor) : ''}</span>
      <b>${esc(a.title)}</b>${a.text ? `<small>${esc(a.text)}</small>` : ''}</span></a>`;
}
function footer({ card = false, ad = false, near = null } = {}) {
  const m = state.meta;
  const pro = proCfg() ? `<button class="link prolink" data-pro-open>${isPro() ? '✓ GoToRig Pro' : 'GoToRig Pro'}</button> · ` : '';
  const free = !isPro();   // Pro (paid once) has no ads: no ad slot, deal spot or Railway card
  return `${ad && free ? dealSlot(near) || adSlot() : ''}${card && free ? hostCard() : ''}<div class="foot">${pro}<b>GoToRig</b> · free, no account, no ad tracking. <a href="/#privacy" data-privacy>Privacy</a>. Data: ${m ? esc(m.sources.AB) + '; ' + esc(m.sources.BC) : 'public regulator reports'}.
    Rig positions come from the regulators' spud and activity reports, not GPS, and can lag by a day or more.
    Lease roads may not be in Google Maps. Always confirm with your site supervisor.
    <span class="by">Made by <a href="https://novixel.ca/" rel="author">Novixel Labs</a> in Dawson Creek, BC.${tipCfg() ? ' <a href="/#tip" data-tip-open>Tip</a>.' : ''}</span></div>`;
}

// ================================================================== map tap → what LSD is this? (or set a route point)
map.on('click', (e) => {
  const { lat, lng } = e.latlng;
  if (state.pick?.kind === 'dirsite') {
    const p = state.pick;
    endPick();
    saveFoundSite(p.text, p.steps, p.ans, p.r, [lat, lng], false);
    return;
  }
  if (state.pick?.kind === 'rig') {
    const v = state.view;
    if (v.type === 'rig' && v.id === state.pick.id) v.fix = { lat, lon: lng };
    endPick();
    return render();
  }
  if (state.pick?.i === -1) {
    const s = siteById(state.pick.id);
    if (s) { s.lat = lat; s.lon = lng; s.loc = placeLabel(lat, lng); touch(s); toast('Site moved'); }
    endPick();
    return render();
  }
  if (state.pick) {
    const s = siteById(state.pick.id), st = s?.route.steps[state.pick.i];
    if (st) { st.lat = lat; st.lon = lng; st.auto = false; touch(s); toast(`Step ${state.pick.i + 1} point set`); }
    endPick();
    return render();
  }
  if (!state.gridReady) return;
  const z = map.getZoom();
  const look = { wells: layersOn.wells && z >= MIN_ZOOM.wells && navigator.onLine, fac: layersOn.fac && z >= MIN_ZOOM.fac && navigator.onLine };
  const v = { ...placeAt(lat, lng), wellLookup: look.wells || look.fac ? look : null };
  go(v);   // (this starts flying in, so the tap size below uses the zoom they tapped at)
  if (v.wellLookup) findOilfieldAt(v, lat, lng, z, look);
});
/** A place view at a point (the LSD around it, but navigating to the point itself). */
function placeAt(lat, lon) {
  const w = describePoint(lat, lon);
  const loc = w.dls ? { ...w.dls } : w.nts ? w.nts : { type: 'latlon', lat, lon };
  const g = locate(loc) || { lat, lon, label: `${lat.toFixed(5)}, ${lon.toFixed(5)}`, exact: true };
  return { type: 'place', loc, g: { ...g, lat, lon, ring: g.ring }, query: `${lat.toFixed(5)},${lon.toFixed(5)}` };
}
/** The drilled-not-completed dot (already on the map) within r metres of a point, if any: [lat, lon]. */
function nearestNewWell(lat, lon, r) {
  const k = Math.cos(lat * Math.PI / 180), max = (r / 111320) ** 2;
  let best = null, bd = max;
  for (const key of cellsFor(lat - 0.01, lon - 0.01, lat + 0.01, lon + 0.01)) {
    const rows = poiCells.new.get(key);
    for (const row of Array.isArray(rows) ? rows : []) {
      const d = (row[0] - lat) ** 2 + ((row[1] - lon) * k) ** 2;
      if (d < bd) { bd = d; best = [row[0], row[1]]; }
    }
  }
  return best;
}
/**
 * Ask the services of the province(s) the tap is in which wells and facilities are under it (a
 * thumb's width), then show the nearer: a well pad (with any facility on the same site) or a facility.
 */
async function findOilfieldAt(v, lat, lon, zoom, look) {
  const metresPerPx = 40075016.7 * Math.cos(lat * Math.PI / 180) / 2 ** (zoom + 8);
  const r = Math.max(15, 16 * metresPerPx);
  // A tap on a green (drilled, not completed) dot means that pad, even if another well is a little nearer the finger.
  const green = look.wells && nearestNewWell(lat, lon, r);
  if (green) [lat, lon] = green;
  const wq = wellQueries(lat, lon, r), fq = facilityQueries(lat, lon, r);
  const inside = ([[s, w], [n, e]]) => lat >= s && lat <= n && lon >= w && lon <= e;
  const ab = inside(AB_BOUNDS) && touchesAB(lat, lon, lat, lon), bc = inside(BC_BOUNDS) && touchesBC(lat, lon, lat, lon);
  // undefined: not asked; null: asked, no answer
  const get = (want, url) => (want ? fetch(url, { signal: AbortSignal.timeout(12000) }).then((x) => x.json()).then((j) => (j.error ? null : j)).catch(() => null) : undefined);
  // GoToRig's own copy, asked at the same time: it stands in for a province whose service doesn't answer.
  const own = (ab || bc) && (look.wells || look.fac)
    ? fetch(`api/energy/at?lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}&r=${Math.round(r)}&w=${look.wells ? 1 : 0}&f=${look.fac ? 1 : 0}`, { signal: AbortSignal.timeout(12000) })
      .then((x) => (x.ok ? x.json() : null)).catch(() => null)
    : null;
  const answers = await Promise.all([get(look.wells && ab, wq.ab), get(look.wells && bc, wq.bc), get(look.wells && bc, wq.bcLife), get(look.fac && ab, fq.ab), get(look.fac && bc, fq.bc), own]);
  if (state.view !== v) return;   // they've moved on
  const [abW, bcW, bcLife, abF, bcF, mine] = answers;
  const ours = (list, prov) => (mine?.[list] || []).filter((x) => x.prov === prov);
  const pad = nearestPad([...(abW ? parseWells('ab', abW) : ours('wells', 'ab')), ...(bcW ? addBcLife(parseWells('bc', bcW), bcLife) : ours('wells', 'bc'))], lat, lon);
  const facs = nearestFacilities([...(abF ? parseFacilities('ab', abF) : ours('facs', 'ab')), ...(bcF ? parseFacilities('bc', bcF) : ours('facs', 'bc'))], lat, lon);
  v.wellLookup = null;
  const asked = [abW, bcW, abF, bcF].filter((x) => x !== undefined);
  if (!pad && !facs.length) {
    v.wellMiss = asked.length && asked.every((x) => x === null) && !mine ? 'The government map services didn’t answer. Try again in a bit.' : '';
    return render();
  }
  // The pad if it's nearer the tap (or a facility sits on the same site, ~130 m: both show), else the facility.
  const fac = facs[0], sameSite = pad && fac && nearness(fac, pad.lat, pad.lon) < 0.0012 ** 2;
  const showPad = pad && (!fac || sameSite || nearness(pad, lat, lon) <= nearness(fac, lat, lon));
  const at = showPad ? pad : fac;
  Object.assign(v, placeAt(at.lat, at.lon), { wellLookup: null, well: showPad ? pad : null, fac: !showPad || sameSite ? facs : null });
  history.replaceState(history.state, '', `/#q=${encodeURIComponent(v.query)}`);
  render();
}

// ================================================================== my location
let watchId = null, meMarker = null, firstFix = true;
$('#locate').addEventListener('click', () => {
  if (!navigator.geolocation) return toast('Location not available');
  if (state.me && meMarker) {
    const w = describePoint(state.me.lat, state.me.lon);
    const loc = w.dls || w.nts || { type: 'latlon', lat: state.me.lat, lon: state.me.lon };
    const g = locate(loc);
    return go({ type: 'place', loc, g: { ...g, lat: state.me.lat, lon: state.me.lon }, query: `${state.me.lat.toFixed(5)},${state.me.lon.toFixed(5)}` });
  }
  toast('Finding you…');
  startWatch();
});
function startWatch() {
  if (!navigator.geolocation) return false;
  watchId ??= navigator.geolocation.watchPosition(gotFix, (err) => {
    const msg = err.code === 1 ? 'Location permission denied' : 'Could not get location';
    if (state.view.type === 'drive') { drive.err = err.code === 1 ? 'Location is off for GoToRig. Allow it in your browser’s site settings to use this view.' : 'Can’t get your location right now.'; driveReadout(); } else toast(msg);
    if (err.code === 1) { navigator.geolocation.clearWatch(watchId); watchId = null; }
  }, { enableHighAccuracy: true, maximumAge: 5000 });
  return true;
}
function gotFix(pos) {
  const { latitude: lat, longitude: lon, accuracy } = pos.coords;
  state.me = { lat, lon };
  state.meFix = { lat, lon, accuracy, t: pos.timestamp || Date.now() };
  drive.err = '';
  onFixForCheckin(state.meFix);
  if (drive.rec && addFix(drive.rec, state.meFix) === 'added') {
    drive.live?.setLatLngs(drive.rec.segs.filter((x) => x.length));
    if (drive.rec.n >= 20000) toast('This recording is full (about 200 km). Stop and save it.', 5000);
  }
  if (state.view.type === 'drive') addFix(drive.odo, state.meFix, { keep: false });
  if (drive.rec || state.view.type === 'drive') keepRecording();
  meLayer.clearLayers();
  L.circle([lat, lon], { radius: accuracy, color: '#4aa3ff', weight: 1, fillOpacity: 0.1, interactive: false }).addTo(meLayer);
  meMarker = L.circleMarker([lat, lon], { radius: 7, color: '#fff', weight: 2.5, fillColor: '#4aa3ff', fillOpacity: 1, interactive: false }).addTo(meLayer);
  $('#locate').classList.add('active');
  if (state.view.type === 'drive') {
    firstFix = false;
    if (state.view.follow) followMe(!state.view.followed);
    state.view.followed = true;
    driveReadout();
  } else if (firstFix) { firstFix = false; flyTo(state.me, 11); }
  if (state.view.type === 'list' || state.view.type === 'sites') render();
}

// ================================================================== the small card under the search bar
// Used to ask one quick thing ("Is this an active site?", "Where are we starting from?"). Never
// blocks the map; × closes it.
const ask = $('#ask');
function showAsk(html, onClose = null) {
  ask.innerHTML = `<button class="ask-x" data-ask-close aria-label="Close">×</button>${html}`;
  ask.hidden = false; delete ask.dataset.typed;
  ask.onclose = onClose;
  ask.querySelector('[data-ask-close]').addEventListener('click', () => hideAsk(true));
}
function hideAsk(closed = false) {
  const cb = ask.onclose;
  ask.hidden = true; ask.innerHTML = ''; ask.onclose = null;
  if (closed) cb?.();
}
// Every card (check-in, directions, "Were the directions right?") gets out of the way easily: one flick up
// or sideways sends it off, a tap outside closes it, same as ×. Once something is typed in it, a stray tap
// on the map won't throw that away (the flick and × still close it). While placing a site on the map the
// map taps are the point, so they don't close anything. Nor does one while a search is running (that would
// cancel it): swipe it or press × for that.
ask.addEventListener('input', () => { ask.dataset.typed = '1'; });
flickAway(ask, () => hideAsk(true));
tapOutside(ask, () => hideAsk(true), { when: () => !state.pick && !ask.dataset.typed && !ask.querySelector('[data-dir-say]'), ignore: [$('#toast'), $('#pickbar')] });
const placeLabel = (lat, lon) => { const w = describePoint(lat, lon); return w.dls ? formatDLS(w.dls) : w.nts ? formatNTS(w.nts) : ''; };

// ================================================================== site check-ins
// With location on, stopped for 2 minutes on or near a likely site (a rig on the list, a saved
// site, a well drilled but not completed): "Is this an active site?" with one-tap answers, then
// an optional note. Rules in checkin.js; the server keeps the answers (server/checkins.mjs).
const CHECK_COLOR = { drilling: '#ff7a1a', completion: '#4aa3ff', unknown: '#9aa3b2' };
const checkLayer = L.layerGroup().addTo(map);
const ASKED_KEY = 'gotorig-asked-v1', PHONE_KEY = 'gotorig-phone-v1';
const checkin = { rest: null, open: null, shownAt: 0 };
state.checkins = [];
function phoneId() {
  let id = localStorage.getItem(PHONE_KEY);
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id || '')) {
    const b = crypto.getRandomValues(new Uint8Array(18));
    id = btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    localStorage.setItem(PHONE_KEY, id);
  }
  return id;
}
async function loadCheckins() {
  if (!state.server) return;
  try {
    const r = await fetch('api/checkins');
    if (!r.ok) return;
    const j = await r.json();
    if (!Array.isArray(j.sites)) return;
    state.checkins = j.sites;
    drawCheckins(); fillCheckinSlots();
  } catch { /* offline: keep what we had */ }
}
// A ring around the spot: orange drilling, blue completion, grey unknown; dashed while it waits
// for 3 phones; faded grey when nobody confirmed it in 10 days.
function drawCheckins() {
  checkLayer.clearLayers();
  if (map.getZoom() < 8) return;
  const b = map.getBounds().pad(0.2);
  for (const c of state.checkins) {
    if (!b.contains([c.lat, c.lon])) continue;
    const grey = c.state === 'unsure' || c.state === 'old', col = grey ? '#7d8696' : CHECK_COLOR[c.status] || '#9aa3b2';
    L.circleMarker([c.lat, c.lon], { renderer: poiRenderer, radius: 17, color: col, weight: 3, opacity: grey ? 0.6 : 1,
      dashArray: c.state === 'potential' ? '5 4' : null, fillColor: col, fillOpacity: c.state === 'confirmed' ? 0.3 : 0.1 })
      .on('click', (e) => { L.DomEvent.stop(e); go(placeAt(c.lat, c.lon)); })
      .addTo(checkLayer);
  }
}
map.on('moveend', drawCheckins);
function checkinNear(p, reach) {
  let best = null, bd = Math.min(reach, 1500);
  for (const c of state.checkins) { const m = metresApart(p, c); if (m <= bd) { bd = m; best = c; } }
  return best;
}
/** The check-in block of a rig, site or place view (filled in again when check-ins load). */
const checkSlot = (p, reach, o = {}) => `<div class="checkin-slot" data-ck-lat="${p.lat}" data-ck-lon="${p.lon}" data-ck-reach="${reach}"
  data-ck-rig="${esc(o.rigId || '')}" data-ck-label="${esc(o.label || '')}" data-ck-what="${esc(o.what || '')}">${checkinInfo({ lat: p.lat, lon: p.lon }, reach)}</div>`;
function fillCheckinSlots() {
  panel().querySelectorAll('.checkin-slot').forEach((el) => { el.innerHTML = checkinInfo({ lat: +el.dataset.ckLat, lon: +el.dataset.ckLon }, +el.dataset.ckReach); });
}
function checkinInfo(p, reach) {
  const c = checkinNear(p, reach);
  const here = state.server && state.me && metresApart(state.me, p) <= Math.max(reach, 600);
  const btn = here ? '<button class="btn small" data-ck-ask>Are you here? Say what’s going on</button>' : '';
  if (!c) return btn ? `<div class="checkin none">${btn}</div>` : '';
  const name = STATUSES[c.status] || 'Unknown';
  const head = c.state === 'confirmed' ? `<b>${name}</b> · confirmed by ${CONFIRM} phones · ${ago(c.at)}`
    : c.state === 'potential' ? `<b>${name}?</b> · ${c.phones} of ${CONFIRM} phones so far · ${ago(c.at)}`
      : c.state === 'old' ? `<b>${name}</b> · confirmed, but ${ago(c.at)}`
        : `<b>Unsure</b> · “${name}” reported ${ago(c.at)}, nobody confirmed it`;
  const last = c.last ? `<div class="sub">Last confirmed: ${STATUSES[c.last.status] || c.last.status}, ${ago(c.last.at)}</div>` : '';
  const notes = c.notes?.length ? `<ul class="cknotes">${c.notes.map((n) => `<li>“${esc(n.text)}” <span>${ago(n.at)}</span></li>`).join('')}</ul>` : '';
  return `<div class="checkin ${esc(c.state)}" style="--ck:${c.state === 'unsure' || c.state === 'old' ? '#7d8696' : CHECK_COLOR[c.status] || '#9aa3b2'}">
    <div class="ckhead">Site check-in: ${head}</div>${last}${notes}${btn}</div>`;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-ck-ask]');
  if (!b) return;
  const d = b.closest('.checkin-slot').dataset, p = { lat: +d.ckLat, lon: +d.ckLon };
  openCheckin({ ...p, rigId: d.ckRig || null, label: d.ckLabel, what: d.ckWhat, m: state.me ? Math.round(metresApart(state.me, p)) : null });
});

// "Already asked here": closed = not again for a day; answered = not for 3 days.
const loadAsked = () => { try { return JSON.parse(localStorage.getItem(ASKED_KEY) || '{}') || {}; } catch { return {}; } };
function snooze(c, ms) {
  const m = loadAsked(), now = Date.now();
  for (const k of Object.keys(m)) if (!(m[k] > now)) delete m[k];
  m[askKey(c)] = now + ms;
  localStorage.setItem(ASKED_KEY, JSON.stringify(m));
}
const snoozed = (c) => (loadAsked()[askKey(c)] || 0) > Date.now();

function siteCandidates(me) {
  const out = [], near = (p, km) => Math.abs(p.lat - me.lat) < km / 111 && Math.abs(p.lon - me.lon) < km / 55;
  for (const r of state.rigs) if (near(r, 3)) out.push({ lat: r.lat, lon: r.lon, reach: rigReach(r.acc), rigId: r.id, label: `${r.name} · ${r.loc || ''}`.slice(0, 80), what: r.name });
  for (const s of state.sites) if (near(s, 1)) out.push({ lat: s.lat, lon: s.lon, reach: 400, rigId: s.rigId, label: placeLabel(s.lat, s.lon), what: s.name });
  for (const k of cellsFor(me.lat - 0.01, me.lon - 0.02, me.lat + 0.01, me.lon + 0.02)) {
    const rows = poiCells.new.get(k);
    if (rows === undefined && navigator.onLine) fetchCell('new', k);
    for (const row of Array.isArray(rows) ? rows : []) {
      if (near({ lat: row[0], lon: row[1] }, 1)) out.push({ lat: row[0], lon: row[1], reach: 300, label: placeLabel(row[0], row[1]), what: 'Well drilled, not completed yet' });
    }
  }
  return out;
}
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => { if (document.hidden) hiddenAt = Date.now(); });
function onFixForCheckin(fix) {
  checkin.rest = restAt(checkin.rest, fix);
  // Drove off without answering: put the question away.
  if (checkin.open?.auto && !ask.hidden && metresApart(fix, checkin.open) > 1500) hideAsk();
  checkStopped();
}
function checkStopped() {
  const f = state.meFix, now = Date.now();
  if (watchId == null || !f || !state.server || !navigator.onLine || !ask.hidden || document.hidden || now - hiddenAt < 20e3) return;
  if (f.accuracy > 150 || stoppedFor(checkin.rest, now) < STOP_MS || now - checkin.shownAt < 10 * 60e3) return;
  const c = likelySite(f, siteCandidates(f));
  if (c && !snoozed(c)) openCheckin({ ...c, auto: true });
}
setInterval(checkStopped, 30e3);

function openCheckin(c) {
  checkin.open = c; checkin.shownAt = Date.now();
  const away = c.m == null ? '' : c.m < 1000 ? ` · ${c.m} m away` : ` · ${fmtKm(c.m / 1000)} away`;
  showAsk(`<div class="ask-q">Is this an active site?</div>
    <div class="ask-sub">${esc(c.what || c.label || 'Near you')}${away}</div>
    <div class="ask-btns">${Object.entries(STATUSES).map(([k, t]) => `<button class="btn" data-ck="${k}">${t}</button>`).join('')}</div>`,
  () => snooze(c, c.auto ? 864e5 : 3600e3));
  ask.querySelectorAll('[data-ck]').forEach((b) => b.addEventListener('click', () => sendCheckin(c, b.dataset.ck, b)));
}
async function sendCheckin(c, status, btn) {
  if (!state.me) return toast('Waiting for your location…');
  ask.querySelectorAll('[data-ck]').forEach((b) => { b.disabled = true; });
  btn.textContent = 'Sending…';
  try {
    const r = await fetch('api/checkins', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      site: { lat: c.lat, lon: c.lon, rigId: c.rigId || null, label: c.label || '' }, me: { lat: state.me.lat, lon: state.me.lon }, status, phone: phoneId() }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Couldn’t send it (${r.status}). Try again in a bit.`);
    snooze(c, 3 * 864e5);
    const s = j.site;
    if (s) { state.checkins = state.checkins.filter((x) => x.id !== s.id).concat(s); drawCheckins(); fillCheckinSlots(); }
    const said = s?.state === 'confirmed' && s.status === status ? `That makes ${CONFIRM} phones: confirmed.`
      : `Saved as “potential” (${s?.phones || 1} of ${CONFIRM} phones needed to confirm).`;
    showAsk(`<div class="ask-q">Thanks! ${said}</div>
      <label class="ask-sub" for="ck-note">Any notes or instructions for the next crew? (optional)</label>
      <textarea id="ck-note" rows="2" maxlength="300" placeholder="e.g. use the north gate, check in at the shack, soft spot at km 12"></textarea>
      <div class="ask-btns two"><button class="btn primary" data-ck-note>Add note</button><button class="btn" data-ask-done>Done</button></div>
      <div class="ask-fine">Anyone who opens this site sees notes. Links, emails and phone numbers are taken out.</div>`);
    ask.querySelector('[data-ask-done]').addEventListener('click', () => hideAsk());
    ask.querySelector('[data-ck-note]').addEventListener('click', (e) => sendNote(j.id, e.currentTarget));
  } catch (err) {
    toast(err.message || 'Couldn’t send it. Check your signal.', 4500);
    ask.querySelectorAll('[data-ck]').forEach((b) => { b.disabled = false; b.textContent = STATUSES[b.dataset.ck]; });
  }
}
async function sendNote(id, btn) {
  const t = ask.querySelector('#ck-note'), note = t.value.trim();
  if (!note) return t.focus();
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const r = await fetch('api/checkins/note', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, phone: phoneId(), note }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Couldn’t save the note (${r.status}).`);
    hideAsk(); toast('Note added. Thanks!');
    loadCheckins();
  } catch (err) { toast(err.message, 4500); btn.disabled = false; btn.textContent = 'Add note'; }
}

// ================================================================== find a site from pasted directions
// Directions pasted (or typed) into the search bar: read the steps, ask for what's missing (where
// they start; how far before a turn when only highway km posts are given), drive them on the
// road map (follow.js, the same as "Place pins for me") and save the end as a new site.
let dirBusy = false;
function askDirections(text, steps, ans, gap) {
  const it = gap >= 0 ? stepIntent(steps[gap + 1].text) : null;
  const road = gap >= 0 ? (stepIntent(steps[gap].text).onto || 'that road') : '';
  const needStart = !ans.start && !ans.startAt;
  showAsk(`<div class="ask-q">Find the site from these directions</div>
    <div class="ask-sub">Read ${steps.length} step${steps.length === 1 ? '' : 's'}. ${needStart && gap >= 0 ? 'Two quick questions:' : 'One quick question:'}</div>
    ${needStart ? `<label class="ask-l" for="dir-start">Where are we starting from?</label>
      <div class="ask-row"><input id="dir-start" maxlength="120" placeholder="Town, or e.g. Hwy 40 traffic circle" value="${esc(ans.startGuess || '')}">
      <button class="btn small" data-dir-here>📍 Here</button></div>` : ''}
    ${gap >= 0 ? `<label class="ask-l" for="dir-km">How far on ${esc(road)} before you turn ${esc(it.side || '')} (step ${gap + 2})?</label>
      <div class="ask-row"><input id="dir-km" type="number" inputmode="decimal" min="0" step="0.1" placeholder="km"><button class="btn small" data-dir-skip>Not sure</button></div>
      ${/\bkm\s*#?\s*\d/i.test(steps[gap].text) ? '<div class="ask-fine">Highway km posts aren’t on the map, so the app needs the km from where you start.</div>' : ''}` : ''}
    <div class="ask-btns one"><button class="btn primary" data-dir-go>Find the site</button></div>`);
  const go2 = (extra = {}) => {
    const s = ask.querySelector('#dir-start'), k = ask.querySelector('#dir-km');
    const next = { ...ans, ...extra, km: { ...ans.km, ...extra.km } };
    if (s && !next.startAt) next.start = s.value.trim();
    if (k && gap >= 0 && next.km[gap] == null) { const v = parseFloat(k.value); if (Number.isFinite(v) && v > 0) next.km[gap] = v; }
    if (s && !next.start && !next.startAt) return s.focus();
    if (k && gap >= 0 && next.km[gap] == null) return k.focus();
    findSiteFromDirections(text, next);
  };
  ask.querySelector('[data-dir-go]').addEventListener('click', () => go2());
  ask.querySelectorAll('#dir-start, #dir-km').forEach((el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go2(); } }));
  ask.querySelector('[data-dir-skip]')?.addEventListener('click', () => go2({ km: { [gap]: 'skip' } }));
  ask.querySelector('[data-dir-here]')?.addEventListener('click', async (e) => {
    const b = e.currentTarget;
    if (!state.me) {
      if (!startWatch()) return toast('Location not available');
      b.textContent = 'Finding you…';
      for (let i = 0; i < 30 && !state.me; i++) await new Promise((r) => setTimeout(r, 500));
      if (!state.me) { b.textContent = '📍 Here'; return toast('Couldn’t get your location. Type a town instead.', 4000); }
    }
    go2({ startAt: [state.me.lat, state.me.lon], start: '' });
  });
}
/** A start typed as coordinates, an LSD or an NTS location: read here, no place search needed. */
function typedPoint(text) {
  const loc = parseLocation(text);
  if (!loc || (loc.type === 'dls' && !state.gridReady)) return null;
  const g = locate(loc);
  return g ? [g.lat, g.lon] : null;
}
async function findSiteFromDirections(text, ans = { km: {} }) {
  if (dirBusy) return;
  hideKeyboard();
  clearPartial();
  let steps = parseDirections(text);
  if (!steps.length) return toast('Couldn’t read any steps in that.');
  // Written from the lease out to town? Searching it as written would start in the wrong place.
  const rev = !ans.flipAsked && reversedSheet(steps);
  if (rev) return askFlip(text, steps, rev, ans);
  steps = readingsToKm(steps);
  for (const [i, km] of Object.entries(ans.km || {})) if (typeof km === 'number' && steps[i]) steps[i].km = km;
  const typedStart = stepIntent(steps[0].text).start;
  if (!ans.start && !ans.startAt && typedStart) ans = { ...ans, start: typedStart };
  // A step with no distance, then a turn: the first turn that way could be the wrong one.
  const gap = steps.findIndex((s, i) => i < steps.length - 1 && s.km == null && ans.km?.[i] == null && stepIntent(steps[i + 1].text).side);
  if ((!ans.start && !ans.startAt) || gap >= 0) return askDirections(text, steps, { ...ans, km: ans.km || {}, startGuess: ans.start || '' }, gap);

  dirBusy = true;
  const t0 = Date.now();
  let closed = false;   // they closed the card (×, a flick): stop, and don't pop anything else up
  const say = (msg) => showAsk(`<div class="ask-q">Finding the site…</div><div class="ask-sub" data-dir-say>${esc(msg)}</div>`, () => { dirBusy = false; closed = true; });
  let tick2 = 0, busyNote = '';
  try {
    const here = state.me ? [state.me.lat, state.me.lon] : [map.getCenter().lat, map.getCenter().lng];
    let start = ans.startAt;
    if (!start) {
      say(`Finding “${ans.start}”…`);
      start = typedPoint(ans.start) || await findStart(ans.start, here, parseLandmark(ans.start));
      if (!start) throw new Error(`Couldn’t find “${ans.start}” on the map. Try the nearest town or a highway junction.`);
    }
    const reach = searchReach(steps);
    if (reach > 200) throw new Error('That’s too far to search from one start. Start from the last town or highway turn before the site.');
    say('Loading roads…');
    tick2 = setInterval(() => { const el = ask.querySelector('[data-dir-say]'); if (el) el.textContent = `${busyNote || 'Loading roads…'} ${Math.round((Date.now() - t0) / 1000)} s`; }, 1000);
    const r = await followOnRoads({ start, dest: null, steps, box: routeBox(start, start, 2 * reach),
      ...roadSources(start, null, (n) => { busyNote = `The road map server is busy. Trying again (${n + 1} of 3)…`; }),
      say: (t) => { clearInterval(tick2); if (dirBusy) say(t); }, pause: paint });
    clearInterval(tick2);
    if (!dirBusy) return;   // closed while loading
    // A step that doesn't fit the map: no ★. Show how far the map goes and let them place it.
    if (!r.ok || !r.end) { dirBusy = false; return showPartial(text, steps, ans, r, start); }
    dirBusy = false; hideAsk();
    saveFoundSite(text, steps, ans, r, r.end, true);
  } catch (err) {
    if (closed) return;
    showAsk(`<div class="ask-q">Couldn’t find the site</div><div class="ask-sub">${esc(err.busy
      ? 'The free road map server is busy right now, even after trying 3 times. Your directions are still in the search bar, so try again in a minute.'
      : err.message || 'Check your signal and try again.')}</div>
      <div class="ask-btns two">${err.busy ? '<button class="btn primary" data-dir-retry>Try again</button>' : '<button class="btn" data-dir-again>Change the start</button>'}<button class="btn" data-ask-done>Close</button></div>`);
    ask.querySelector('[data-ask-done]').addEventListener('click', () => hideAsk());
    ask.querySelector('[data-dir-again]')?.addEventListener('click', () => askDirections(text, steps, { km: ans.km || {}, startGuess: ans.start || '', flipAsked: ans.flipAsked }, -1));
    ask.querySelector('[data-dir-retry]')?.addEventListener('click', () => { hideAsk(); findSiteFromDirections(text, ans); });
  } finally {
    clearInterval(tick2);
    dirBusy = false;
  }
}

/** "These look written from the lease out": flip them, or search them as written. */
function askFlip(text, steps, rev, ans) {
  const flipped = flipDirections(steps, rev.start);
  showAsk(`<div class="ask-q">Are these written from the lease out?</div>
    <div class="ask-sub">They seem to start at the site and end ${rev.start ? `in ${esc(rev.start)}` : 'at the highway or town'}. The app searches from the town end, so it can turn them around:</div>
    <ol class="ask-flip">${flipped.split('\n').map((l) => `<li>${esc(l)}</li>`).join('')}</ol>
    <div class="ask-btns two"><button class="btn primary" data-flip-yes>Flip them</button><button class="btn" data-flip-no>Use as written</button></div>`);
  ask.querySelector('[data-flip-yes]').addEventListener('click', () => { hideAsk(); findSiteFromDirections(flipped, { km: {}, flipAsked: true }); });
  ask.querySelector('[data-flip-no]').addEventListener('click', () => { hideAsk(); findSiteFromDirections(text, { ...ans, flipAsked: true }); });
}

// The part of the route the map could follow, while they place the site themselves.
const partialLayer = L.layerGroup().addTo(map);
function clearPartial() { partialLayer.clearLayers(); }
function showPartial(text, steps, ans, r, start) {
  clearPartial();
  const placed = r.pins.filter(Boolean).length;
  if (r.line.length) L.polyline(r.line, { color: '#e5484d', weight: 5, opacity: 0.85, interactive: false }).addTo(partialLayer);
  r.pins.forEach((p, i) => p && L.marker([p.lat, p.lon], { icon: L.divIcon({ className: 'step-pin pending', html: String(i + 1), iconSize: [26, 26], iconAnchor: [13, 13] }), interactive: false, keyboard: false }).addTo(partialLayer));
  const pts = [start, ...r.line.filter((_, i) => i % 10 === 0), ...r.pins.filter(Boolean).map((p) => [p.lat, p.lon])];
  const why = r.notes[0] || 'The road map doesn’t reach the end of these directions.';
  const fitted = r.failedStep ?? placed;   // steps that fit all the way
  showAsk(`<div class="ask-q">${r.unsure ? 'The map can’t place this site for sure' : fitted ? `The map fits ${fitted} of ${steps.length} steps` : 'These steps don’t fit the road map'}</div>
    <div class="ask-sub">${esc(why)}</div>
    <div class="ask-sub">No ★ was saved. ${r.line.length ? (r.unsure ? 'The red line is the map’s best guess. ' : 'The red line is as far as the map goes. ') : ''}If you know where the site is, place it yourself (Satellite helps).</div>
    <div class="ask-btns two"><button class="btn primary" data-dir-place>Place the site</button><button class="btn" data-ask-done>Close</button></div>`, () => clearPartial());
  // The route in the space left between this card and the bottom sheet.
  setSheet('mini');
  // (A lowered sheet is slid down, not shorter: measure where its top edge is once it has moved.)
  if (pts.length > 1) setTimeout(() => fitPoints(pts, 14, { top: ask.getBoundingClientRect().bottom + 12, bottom: innerHeight - sheet.getBoundingClientRect().top + 12 }), 450);
  ask.querySelector('[data-ask-done]').addEventListener('click', () => { hideAsk(); clearPartial(); });
  ask.querySelector('[data-dir-place]').addEventListener('click', () => {
    hideAsk();
    state.pick = { kind: 'dirsite', text, steps, ans, r };
    const bar = $('#pickbar');
    bar.querySelector('span').textContent = 'Tap the map where the site is (Satellite helps)';
    bar.hidden = false;
    setSheet('mini');
  });
}

/** Save a site found from directions: at the end of the route (found), or where they tapped. */
function saveFoundSite(text, steps, ans, r, [lat, lon], found) {
  const s = addSite({ name: 'Site from directions', lat, lon, loc: placeLabel(lat, lon), notes: text.slice(0, 5000),
    route: { start: ans.startAt ? '' : ans.start, steps: steps.map(({ text: t, km }) => ({ text: t, km, lat: null, lon: null })) } });
  applyPins(s, { pins: r.pins, endKm: found ? r.endKm : undefined });
  if (ans.startAt && s.route.steps[0] && s.route.steps[0].lat == null) { s.route.steps[0].lat = ans.startAt[0]; s.route.steps[0].lon = ans.startAt[1]; }
  touch(s);
  q.value = ''; $('#clear').hidden = true; state.pasted = null;
  const placed = r.pins.filter(Boolean).length;
  const from = sourcesNote(r.sources);
  const notes = found
    ? ['The ★ is where the directions end. Check it on satellite before anyone drives it, and move it if it’s off. You can rename the site above.',
      ...(from ? [from] : []), ...r.notes.filter((n) => !/site pin covers it|from the site/.test(n))]
    : [`You placed the ★. ${placed ? `Pins 1–${r.pins.findLastIndex(Boolean) + 1} follow the road map; set the rest yourself if you know them.` : 'Set a point on each turn if you know them.'}`,
      ...r.notes.slice(0, 1)];
  if (found && r.alternatives) notes.push('Another reading of these steps ends somewhere else. Adding the missing distances makes it certain.');
  go({ type: 'site', id: s.id, auto: { ok: true, found: true, notes, line: r.line, alternatives: 0, placed, pending: null } });
}

// ================================================================== back up with email (no account)
// public/restore.js, server/restore.mjs. Everything stays on the phone as before; the email only
// links a copy on GoToRig's server so a new phone can get it back. Linking: type the email, get a
// 6-digit code and a link, use either. A linked phone sends its saved sites (routes, notes,
// recorded drives) and map layers a few seconds after they change. Only shown when the server has
// email backup switched on.
const BACKUP_KEY = 'gotorig-backup-v1';   // { token, email (masked), version, at, dirty }
const backupState = () => { try { return JSON.parse(localStorage.getItem(BACKUP_KEY) || 'null'); } catch { return null; } };
const setBackupState = (b) => { try { b ? localStorage.setItem(BACKUP_KEY, JSON.stringify(b)) : localStorage.removeItem(BACKUP_KEY); } catch { /* blocked */ } };
const backupOn = () => !!state.config?.restore;
const myPayload = () => makePayload(state.sites, layersOn, localStorage.getItem('rigs-base') === 'sat' ? 'sat' : 'map');
// Called from persist(), setLayer() and the base-map buttons. Hoisted, and reads storage directly,
// because those run while the app is still starting up.
function markDirty() {
  let b;
  try { b = JSON.parse(localStorage.getItem('gotorig-backup-v1') || 'null'); } catch { return; }
  if (!b?.token) return;
  b.dirty = true;
  try { localStorage.setItem('gotorig-backup-v1', JSON.stringify(b)); } catch { return; }
  clearTimeout(markDirty.timer);
  markDirty.timer = setTimeout(() => syncBackup(), 8000);
}
async function restoreApi(step, body) {
  const r = await fetch(`api/restore/${step}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ...j };
}
/** Bring a backup into this phone: sites merge (the newer edit wins); a restore also takes its map layers. */
function applyBackup(data, { layers = false } = {}) {
  const d = cleanPayload(data);
  if (!d) return 0;
  const { list, added, updated } = mergeSites(state.sites, d.sites);
  if (added || updated) { state.sites = list; saveSites(state.sites); drawSites(); }
  if (layers) {
    for (const k of LAYERS) if (typeof d.layers[k] === 'boolean' && d.layers[k] !== layersOn[k]) setLayer(k, d.layers[k]);
    if ((localStorage.getItem('rigs-base') || 'map') !== d.base) document.querySelector(`[data-base="${d.base}"]`)?.click();
  }
  return added + updated;
}
let syncing = null;
/** Send this phone's data if it changed. Another phone saved in between → merge its copy, then send. */
async function syncBackup({ force = false } = {}) {
  const b = backupState();
  if (!b?.token || !backupOn() || !navigator.onLine || (!b.dirty && !force)) return;
  if (syncing) return syncing;
  syncing = (async () => {
    for (let i = 0; i < 3; i++) {
      const r = await restoreApi('push', { token: b.token, base: b.version, data: myPayload() });
      if (r.status === 200) { setBackupState({ ...b, version: r.version, at: Date.now(), dirty: false }); return true; }
      if (r.status === 409) { applyBackup(r.data); b.version = r.version; continue; }
      if (r.status === 401) { setBackupState(null); toast('Email backup is off on this phone. Link it again in My sites.', 6000); return false; }
      throw new Error(r.error || `server said ${r.status}`);
    }
    return false;
  })().catch(() => false).finally(() => { syncing = null; if (state.view.type === 'sites') render(); });
  return syncing;
}
window.addEventListener('online', () => syncBackup());

/** A code or link worked: this phone is linked. Bring in any saved copy, then send the merged one. */
async function linked(r, email) {
  const had = r.data?.sites?.length ? applyBackup(r.data, { layers: true }) : 0;
  setBackupState({ token: r.token, email: email ? maskEmail(email) : '', version: r.version, at: 0, dirty: true });
  state.backupAsk = null;
  await syncBackup({ force: true });
  toast(had ? `Restored ${had} saved site${had === 1 ? '' : 's'} from your backup. This phone is backed up now.` : 'This phone is backed up with your email now.', 6000);
  go({ type: 'sites' });
}
async function linkFromEmail(link) {
  for (let i = 0; i < 60 && state.server && state.config === undefined; i++) await new Promise((r) => setTimeout(r, 250));   // settings still loading
  if (!backupOn()) { toast('Email backup isn’t available right now. Try the link again later.', 5000); return go({ type: 'sites' }, { push: false }); }
  toast('Checking your link…', 2000);
  const r = await restoreApi('verify', { link }).catch(() => ({ status: 0, error: 'No signal. Try the link again when you have some.' }));
  if (r.status === 200) return linked(r, '');
  toast(r.error || 'That link didn’t work. Ask for a new code.', 6000);
  go({ type: 'sites' }, { push: false });
}

/** The "Back up with email" part of My sites. */
function backupSection() {
  if (!backupOn()) return '';
  const b = backupState(), ask = state.backupAsk;
  if (b?.token) {
    const when = b.at ? ago(new Date(b.at).toISOString()) : '';
    return `<div class="backup"><h3>Backed up with email</h3>
      <p class="hint">✓ Linked to ${esc(b.email || 'your email')}${b.dirty ? ' · waiting to save' : when ? ` · saved ${esc(when)}` : ''}.
        On a new phone, open My sites and type the same email to get everything back.</p>
      <div class="actions"><button class="btn" data-bk-now>Back up now</button><button class="btn" data-bk-stop>Stop and delete the backup</button></div></div>`;
  }
  if (ask?.sent) {
    return `<div class="backup"><h3>Back up with email</h3>
      <form data-bk-code novalidate><label class="field">We sent a 6-digit code to ${esc(ask.email)}. Type it here, or tap the link in the email on this phone.
        <input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="123 456" required></label>
        <div class="actions"><button class="btn primary" type="submit">Link this phone</button><button class="btn" type="button" data-bk-back>Use a different email</button></div></form>
      <p class="hint">Not there? Check junk mail. Codes work for 30 minutes.</p></div>`;
  }
  return `<div class="backup"><h3>Back up with email</h3>
    <p class="hint">Keep your sites, routes and map layers if you lose or change phones. No account or password: we email you a code.
      Everything stays on this phone too.</p>
    <form data-bk-email novalidate><label class="field">Your email<input name="email" type="email" autocomplete="email" maxlength="254" placeholder="you@example.ca" value="${esc(ask?.email || '')}" required></label>
      <input name="website" tabindex="-1" autocomplete="off" class="hp" aria-hidden="true">
      <button class="btn wide" type="submit">Send me a code</button></form>
    <p class="hint">Got a new phone? Do the same here to get your sites back.</p></div>`;
}
function bindBackup() {
  const fe = panel().querySelector('[data-bk-email]');
  fe?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (fe.website.value) return;
    const email = cleanEmail(fe.email.value);
    if (!email) { toast('That email address doesn’t look right.', 3000); return fe.email.focus(); }
    hideKeyboard();
    const btn = fe.querySelector('[type=submit]');
    btn.disabled = true; btn.textContent = 'Sending…';
    const r = await restoreApi('start', { email }).catch(() => ({ status: 0, error: 'No signal. Try again when you have some.' }));
    if (r.status === 200) { state.backupAsk = { email, sent: true }; render(); }
    else { toast(r.error || 'The email couldn’t be sent.', 5000); btn.disabled = false; btn.textContent = 'Send me a code'; }
  });
  const fc = panel().querySelector('[data-bk-code]');
  fc?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = cleanCode(fc.code.value);
    if (!code) { toast('Type the 6-digit code from the email.', 3000); return fc.code.focus(); }
    hideKeyboard();
    const btn = fc.querySelector('[type=submit]');
    btn.disabled = true; btn.textContent = 'Checking…';
    const r = await restoreApi('verify', { email: state.backupAsk.email, code }).catch(() => ({ status: 0, error: 'No signal. Try again when you have some.' }));
    if (r.status === 200) return linked(r, state.backupAsk.email);
    toast(r.error || 'That didn’t work.', 5000);
    btn.disabled = false; btn.textContent = 'Link this phone';
  });
  on('[data-bk-back]', 'click', () => { state.backupAsk = { email: state.backupAsk?.email || '' }; render(); });
  on('[data-bk-now]', 'click', async () => { toast('Backing up…', 1500); toast(await syncBackup({ force: true }) ? 'Backed up' : 'Couldn’t back up right now. It will try again.', 3000); });
  on('[data-bk-stop]', 'click', async () => {
    if (!confirm('Delete the backup from GoToRig and stop backing up? Your sites stay on this phone. Other phones linked to this email stop backing up too.')) return;
    const b = backupState();
    const r = await restoreApi('delete', { token: b?.token }).catch(() => ({ status: 0 }));
    if (r.status === 200 || r.status === 401) { setBackupState(null); toast('Backup deleted. Your sites are still on this phone.', 4000); render(); }
    else toast(r.error || 'No signal. Try again when you have some.', 4000);
  });
}

// ================================================================== boot
drawSites();
render();
loadData().catch((e) => { console.error(e); toast('Could not load data'); });
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
