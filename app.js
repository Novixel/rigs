import {
  loadTownships, parseLocation, locate, describePoint, formatDLS, formatNTS,
} from './geo.js';

/* global L */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const state = { rigs: [], byId: new Map(), meta: null, me: null, filter: 'all', view: { type: 'list' }, gridReady: false };

// ================================================================== map
const map = L.map('map', { zoomControl: false, preferCanvas: true, worldCopyJump: false, maxZoom: 19 })
  .setView([54.3, -116.5], 6);
const bases = {
  street: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }),
  sat: L.layerGroup([
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19, maxNativeZoom: 18, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
    }),
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19, maxNativeZoom: 18, opacity: 0.85,
    }),
  ]),
};
let base = bases.street.addTo(map);

// Alberta Township System grid, drawn by the Government of Alberta's public map service.
const ATS = 'https://geospatial.alberta.ca/titan/rest/services/base/alberta_township_system/MapServer';
const AtsLayer = L.TileLayer.extend({
  getTileUrl(c) {
    const span = 40075016.68557849 / 2 ** c.z, o = 20037508.342789244;
    const x0 = -o + c.x * span, y1 = o - c.y * span, px = 256 * Math.min(2, Math.ceil(devicePixelRatio || 1));
    return `${ATS}/export?bbox=${x0},${y1 - span},${x0 + span},${y1}&bboxSR=3857&imageSR=3857&size=${px},${px}&format=png32&transparent=true&f=image`;
  },
});
const grid = new AtsLayer('', { minZoom: 9, maxZoom: 19, className: 'ats', attribution: 'ATS grid © Government of Alberta' }).addTo(map);
map.attributionControl.setPrefix(false);

const rigLayer = L.layerGroup().addTo(map);
const focusLayer = L.layerGroup().addTo(map);
const meLayer = L.layerGroup().addTo(map);

document.querySelectorAll('[data-base]').forEach((b) => b.addEventListener('click', () => {
  map.removeLayer(base);
  base = bases[b.dataset.base].addTo(map);
  base.bringToBack?.();
  document.querySelectorAll('[data-base]').forEach((x) => x.classList.toggle('on', x === b));
  localStorage.setItem('rigs-base', b.dataset.base);
}));
$('#grid-toggle').addEventListener('click', (e) => {
  const on = !map.hasLayer(grid);
  on ? grid.addTo(map) : map.removeLayer(grid);
  e.currentTarget.classList.toggle('on', on);
});
if (localStorage.getItem('rigs-base') === 'sat') document.querySelector('[data-base="sat"]').click();

// ================================================================== helpers
const ageDays = (d) => (Date.now() - new Date(d).getTime()) / 864e5;
const freshness = (d) => { const a = ageDays(d); return a <= 3 ? 'fresh' : a <= 10 ? 'recent' : 'stale'; };
const COLORS = { fresh: '#36d07c', recent: '#f5b83d', stale: '#7d8696' };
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
const gmapsNav = (p) => `https://www.google.com/maps/dir/?api=1&destination=${p.lat.toFixed(6)},${p.lon.toFixed(6)}&travelmode=driving`;
const gmapsView = (p) => `https://www.google.com/maps/search/?api=1&query=${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 2200);
}
const sheet = $('#sheet');
const setSheet = (mode) => { sheet.classList.toggle('full', mode === 'full'); sheet.classList.toggle('mini', mode === 'mini'); };
$('#handle').addEventListener('click', () => setSheet(sheet.classList.contains('full') ? 'mini' : sheet.classList.contains('mini') ? '' : 'full'));

// ================================================================== data
async function loadData() {
  const [rigs, twp] = await Promise.all([
    fetch('data/rigs.json').then((r) => r.json()).catch(() => null),
    fetch('data/dls-townships.json').then((r) => r.json()),
  ]);
  loadTownships(twp);
  state.gridReady = true;
  if (rigs) {
    state.meta = rigs;
    state.rigs = rigs.rigs.filter((r) => r.lat != null);
    state.byId = new Map(state.rigs.map((r) => [r.id, r]));
  }
  drawRigs();
  route();
}

let shown = null;               // rigs currently drawn (null = all visible)
function drawRigs(list = shown) {
  shown = list;
  rigLayer.clearLayers();
  const labels = map.getZoom() >= 10;
  for (const r of list || visibleRigs()) {
    const f = freshness(r.date);
    const m = L.circleMarker([r.lat, r.lon], {
      radius: 8, weight: 2.5, color: '#0f1115', fillColor: COLORS[f], fillOpacity: 1,
    }).on('click', () => go({ type: 'rig', id: r.id }));
    if (labels) m.bindTooltip(esc(r.name), { permanent: true, direction: 'right', offset: [8, 0], className: 'rig-label' });
    else m.bindTooltip(esc(r.name), { direction: 'top', className: 'rig-label' });
    rigLayer.addLayer(m);
  }
}
let lastLabelState = false;
map.on('zoomend', () => { const l = map.getZoom() >= 10; if (l !== lastLabelState) { lastLabelState = l; drawRigs(); } });

function visibleRigs() {
  const f = state.filter;
  return state.rigs.filter((r) => f === 'all' || (f === 'AB' || f === 'BC' ? r.prov === f : r.contractor === f));
}

// ================================================================== search
const q = $('#q');
q.addEventListener('input', () => { $('#clear').hidden = !q.value; if (state.view.type !== 'list') state.view = { type: 'list' }; render(); });
$('#clear').addEventListener('click', () => { q.value = ''; $('#clear').hidden = true; go({ type: 'list' }); q.focus(); });
$('#search').addEventListener('submit', (e) => {
  e.preventDefault();
  q.blur();
  const loc = parseLocation(q.value);
  if (loc) return goPlace(loc);
  const hits = searchRigs(q.value);
  if (hits.length === 1) go({ type: 'rig', id: hits[0].id });
  else if (hits.length) map.fitBounds(L.latLngBounds(hits.map((r) => [r.lat, r.lon])).pad(0.15), { maxZoom: 11 });
});

function searchRigs(text) {
  const toks = text.toLowerCase().split(/\s+/).filter(Boolean);
  let list = visibleRigs();
  if (toks.length) {
    list = list.filter((r) => {
      const hay = `${r.name} ${r.contractorFull} ${r.operator} ${r.well} ${r.loc} ${r.uwi || ''} ${r.wa || ''} ${r.licence || ''} ${r.field || ''}`.toLowerCase();
      return toks.every((t) => hay.includes(t));
    });
  }
  if (state.me) list = list.map((r) => ({ r, d: distKm(state.me, r) })).sort((a, b) => a.d - b.d).map((x) => x.r);
  else if (!toks.length) list = [...list].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return list;
}

// ================================================================== views
function go(view, { push = true } = {}) {
  state.view = view;
  if (push) {
    const h = view.type === 'rig' ? `#rig=${encodeURIComponent(view.id)}`
      : view.type === 'place' ? `#q=${encodeURIComponent(view.query)}` : '#';
    if (location.hash !== h) history.pushState(null, '', h === '#' ? location.pathname + location.search : h);
  }
  render();
}
function goPlace(loc, query) {
  if (!state.gridReady && loc.type === 'dls') return toast('Loading grid…');
  const g = locate(loc);
  if (!g) return toast(loc.type === 'dls' && !loc.m ? 'Add the meridian, e.g. W5' : 'Location is outside the survey grid');
  go({ type: 'place', loc, g, query: query || q.value || g.label });
}
function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h.startsWith('rig=') && state.byId.has(h.slice(4))) return go({ type: 'rig', id: h.slice(4) }, { push: false });
  if (h.startsWith('q=')) {
    const text = h.slice(2), loc = parseLocation(text);
    q.value = text; $('#clear').hidden = false;
    if (loc) { const g = locate(loc); if (g) return go({ type: 'place', loc, g, query: text }, { push: false }); }
    return go({ type: 'list' }, { push: false });
  }
  go({ type: 'list' }, { push: false });
}
addEventListener('popstate', route);

function render() {
  focusLayer.clearLayers();
  const v = state.view;
  if (v.type === 'rig') return renderRig(state.byId.get(v.id));
  if (v.type === 'place') return renderPlace(v);
  renderList();
}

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
  html += `<div class="meta"><span>${hits.length} rig${hits.length === 1 ? '' : 's'}${state.me ? ' · nearest first' : ''}</span>
    <span>${m ? 'Updated ' + ago(m.generated) : 'Loading…'}</span></div>`;
  html += `<div class="chips">${[['all', 'All'], ['AB', 'Alberta'], ['BC', 'BC'], ...contractors.slice(0, 14).map(([c, n]) => [c, `${c} ${n}`])]
    .map(([k, label]) => `<button class="chip ${state.filter === k ? 'on' : ''}" data-filter="${esc(k)}">${esc(label)}</button>`).join('')}</div>`;
  if (!hits.length && !loc) html += `<div class="empty">${state.rigs.length ? 'No rigs match. Try a rig number, company, or an LSD like 15-31-42-6 W5.' : 'Loading rigs…'}</div>`;
  html += '<ul class="list">' + hits.slice(0, 150).map(rigItem).join('') + '</ul>';
  if (hits.length > 150) html += `<div class="empty">${hits.length - 150} more — refine your search</div>`;
  html += footer();
  $('#panel').innerHTML = html;
  $('#panel').querySelector('[data-goto]')?.addEventListener('click', () => loc && goPlace(loc, text));
  $('#panel').querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => {
    state.filter = state.filter === b.dataset.filter ? 'all' : b.dataset.filter;
    render();
    const vis = visibleRigs();
    if (vis.length && state.filter !== 'all') map.fitBounds(L.latLngBounds(vis.map((r) => [r.lat, r.lon])).pad(0.1), { maxZoom: 10 });
  }));
  bindRigItems();
}

function rigItem(r) {
  const d = state.me ? distKm(state.me, r) : null;
  return `<li><button class="item" data-rig="${esc(r.id)}">
    <span class="dot ${freshness(r.date)}"></span>
    <span class="main"><div class="title">${esc(r.name)}</div>
      <div class="sub">${esc(r.operator || '')} · ${esc(r.loc || '')}</div></span>
    <span class="side">${d != null ? `<b>${fmtKm(d)}</b>${bearing(state.me, r)}` : `<b>${esc(r.prov)}</b>`}<br>${ago(r.date)}</span>
  </button></li>`;
}
function bindRigItems() {
  $('#panel').querySelectorAll('[data-rig]').forEach((b) => b.addEventListener('click', () => go({ type: 'rig', id: b.dataset.rig })));
}

function actionButtons(p, label) {
  return `<div class="actions">
    <a class="btn primary" href="${gmapsNav(p)}" target="_blank" rel="noopener">Navigate in Google Maps</a>
    <a class="btn" href="${gmapsView(p)}" target="_blank" rel="noopener">Open pin</a>
    <button class="btn" data-share>Share</button>
    <button class="btn" data-copy="${esc(label)}">Copy location</button>
    <button class="btn" data-copy="${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}">Copy lat/lon</button>
  </div>`;
}
function bindActions(title) {
  $('#panel').querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); toast('Copied'); } catch { toast(b.dataset.copy); }
  }));
  $('#panel').querySelector('[data-share]')?.addEventListener('click', async () => {
    const url = location.href;
    if (navigator.share) { try { await navigator.share({ title, text: title, url }); } catch { /* cancelled */ } }
    else { await navigator.clipboard.writeText(url).catch(() => {}); toast('Link copied'); }
  });
  $('#panel').querySelector('[data-back]')?.addEventListener('click', () => (history.length > 1 ? history.back() : go({ type: 'list' })));
}

function renderRig(r) {
  if (!r) return go({ type: 'list' }, { push: false });
  const f = freshness(r.date);
  const p = { lat: r.lat, lon: r.lon };
  const d = state.me ? distKm(state.me, p) : null;
  const accNote = r.acc === 'bottomhole'
    ? '<div class="note">Surface location not published yet. This is the well’s bottom-hole LSD, and the lease can be 1–3 km away. Check the satellite view.</div>' : '';
  const where = describePoint(r.lat, r.lon);
  const alt = r.prov === 'AB' || !where.dls ? '' : `<small>DLS ≈ ${esc(formatDLS(where.dls))}</small>`;
  $('#panel').innerHTML = `<div class="card">
    <button class="back" data-back>‹ All rigs</button>
    <h2>${esc(r.name)}</h2>
    <div class="status"><span class="dot ${f}"></span>${esc(r.activity)} · ${ago(r.date)}${d != null ? ` · ${fmtKm(d)} ${bearing(state.me, p)}` : ''}</div>
    <div class="loc">${esc(r.loc || '')}<small>${r.acc === 'surface' ? 'Surface location' : 'Bottom-hole location'} · ${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}</small>${alt}</div>
    ${accNote}
    ${actionButtons(p, r.loc || '')}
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
    ${r.history?.length ? `<h3>Earlier activity</h3><ul class="list hist">${r.history.map((h) => `<li><div class="item">
      <span class="dot ${freshness(h.date)}"></span><span class="main"><div class="sub" style="color:var(--text)">${esc(h.loc || '')}</div>
      <div class="sub">${esc(h.activity)} · ${esc(h.well)}</div></span><span class="side">${ago(h.date)}</span></div></li>`).join('')}</ul>` : ''}
    ${footer()}
  </div>`;
  bindActions(`${r.name} — ${r.loc}`);
  L.circleMarker([r.lat, r.lon], { radius: 16, color: '#ff7a1a', weight: 3, fill: false }).addTo(focusLayer);
  const g = r.loc && locate(parseLocation(r.loc) || {});
  if (g?.ring) L.polygon(g.ring.map(([x, y]) => [y, x]), { color: '#ff7a1a', weight: 2, fillOpacity: 0.12 }).addTo(focusLayer);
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
  $('#panel').innerHTML = `<div class="card">
    <button class="back" data-back>‹ Rigs</button>
    <div class="loc">${esc(g.label)}<small>${g.lat.toFixed(5)}, ${g.lon.toFixed(5)}${d != null ? ` · ${fmtKm(d)} ${bearing(state.me, p)} of you` : ''}</small>
      ${other.map((o) => `<small>${esc(o)}</small>`).join('')}</div>
    ${g.exact === false ? '<div class="note">Estimated from the surrounding survey grid (outside Alberta’s published data).</div>' : ''}
    ${loc.type === 'dls' && !loc.lsd ? '<div class="note">Centre of the ' + (loc.qs ? 'quarter' : 'section') + '. Add an LSD for a tighter spot.</div>' : ''}
    ${actionButtons(p, g.label)}
    ${near.length ? `<h3>Rigs nearby</h3><ul class="list">${near.map(({ r }) => rigItem(r)).join('')}</ul>` : ''}
    ${footer()}
  </div>`;
  bindActions(g.label);
  bindRigItems();
  if (g.ring) L.polygon(g.ring.map(([x, y]) => [y, x]), { color: '#ff7a1a', weight: 2.5, fillOpacity: 0.15 }).addTo(focusLayer);
  else L.circleMarker([g.lat, g.lon], { radius: 10, color: '#ff7a1a', weight: 3, fillOpacity: 0.3 }).addTo(focusLayer);
  const zoom = loc.type === 'latlon' ? 15 : loc.type === 'nts' ? (loc.q ? 15 : 14) : loc.lsd ? 15 : loc.qs ? 14 : 13;
  flyTo(p, zoom);
  if (loc.type === 'dls' && navigator.onLine) refineExact(loc, v);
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
    L.geoJSON(j, { style: { color: '#ff7a1a', weight: 2.5, fillOpacity: 0.15 } }).addTo(focusLayer);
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

function footer() {
  const m = state.meta;
  return `<div class="foot">Data: ${m ? esc(m.sources.AB) + '; ' + esc(m.sources.BC) : 'public regulator reports'}.
    Rig positions come from the regulators' spud and activity reports, not GPS, and can lag by a day or more.
    Lease roads may not be in Google Maps. Always confirm with your site supervisor.</div>`;
}

// ================================================================== map tap → what LSD is this?
map.on('click', (e) => {
  if (!state.gridReady) return;
  const { lat, lng } = e.latlng;
  const w = describePoint(lat, lng);
  const loc = w.dls ? { ...w.dls } : w.nts ? w.nts : { type: 'latlon', lat, lon: lng };
  const g = locate(loc) || { lat, lon: lng, label: `${lat.toFixed(5)}, ${lng.toFixed(5)}`, exact: true };
  // navigate to the tapped point itself, not the LSD centre
  go({ type: 'place', loc, g: { ...g, lat, lon: lng, ring: g.ring }, query: `${lat.toFixed(5)},${lng.toFixed(5)}` });
});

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
  watchId ??= navigator.geolocation.watchPosition((pos) => {
    const { latitude: lat, longitude: lon, accuracy } = pos.coords;
    state.me = { lat, lon };
    meLayer.clearLayers();
    L.circle([lat, lon], { radius: accuracy, color: '#4aa3ff', weight: 1, fillOpacity: 0.1, interactive: false }).addTo(meLayer);
    meMarker = L.circleMarker([lat, lon], { radius: 7, color: '#fff', weight: 2.5, fillColor: '#4aa3ff', fillOpacity: 1 }).addTo(meLayer);
    $('#locate').classList.add('active');
    if (firstFix) { firstFix = false; flyTo(state.me, 11); }
    if (state.view.type === 'list') render();
  }, (err) => { toast(err.code === 1 ? 'Location permission denied' : 'Could not get location'); }, { enableHighAccuracy: true, maximumAge: 15000 });
});

// ================================================================== boot
render();
loadData().catch((e) => { console.error(e); toast('Could not load data'); });
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
