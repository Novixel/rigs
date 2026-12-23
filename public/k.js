import { cleanCard } from './rigcard.js';
// Loaded only after the footer knock (app.js). Each change is its own passkey sign-in; the server
// checks it every time (server/admin.mjs), so this file opening is no way in by itself.
const enc = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const dec = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
let on = false, missAt = 0, api = null;

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, j };
}
/** Sign this one action with the passkey (the fingerprint prompt), then have the server do it. */
async function sign(action, args) {
  const o = await post('api/k/o', { for: 'act', action, args });
  if (!o.ok) throw new Error('no');
  const pk = { ...o.j.publicKey, challenge: dec(o.j.publicKey.challenge) };
  const c = await navigator.credentials.get({ publicKey: pk });
  const r = await post('api/k/a', { action, args, credential: { id: enc(c.rawId), clientDataJSON: enc(c.response.clientDataJSON),
    authenticatorData: enc(c.response.authenticatorData), signature: enc(c.response.signature) } });
  if (!r.ok) throw new Error(r.status === 400 ? r.j.error : 'Not done.');
  return r.j;
}
async function register(code) {
  const o = await post('api/k/o', { for: 'reg', code });
  if (!o.ok) throw new Error('no');
  const p = o.j.publicKey;
  const pk = { ...p, challenge: dec(p.challenge), user: { ...p.user, id: dec(p.user.id) }, excludeCredentials: p.excludeCredentials.map((x) => ({ ...x, id: dec(x.id) })) };
  const c = await navigator.credentials.create({ publicKey: pk });
  const r = await post('api/k/r', { code, credential: { clientDataJSON: enc(c.response.clientDataJSON), attestationObject: enc(c.response.attestationObject) } });
  if (!r.ok) throw new Error('no');
}

/** The knock was done: admin mode off if it's on; else the fingerprint; a second knock soon after a miss shows the setup box. */
let me = null;   // { role, label } from the server, while admin mode is on
export async function open(a) {
  api = a;
  if (on) return leave();
  if (!window.PublicKeyCredential) return;
  if (Date.now() - missAt < 60_000) { missAt = 0; return setupBox(); }
  let hello;
  try { hello = await sign('hello', {}); } catch { missAt = Date.now(); return; }
  on = true; me = { role: hello.role, label: hello.label };
  Object.assign(api.cardHooks, { tools, bind });
  Object.assign(api.adminHooks, { list, dir, bindDir, site, bindSite, views: { review: viewReview, admins: viewAdmins } });
  document.body.classList.add('admin-mode');
  document.querySelector('.top')?.insertAdjacentHTML('beforeend', `<button class="admin-badge" type="button" data-kout title="Leave admin mode">ADMIN</button>`);
  document.querySelector('[data-kout]')?.addEventListener('click', leave);
  api.render();
  api.toast(`Admin mode${me.label ? ` · ${me.label}` : ''}`);
}
function leave() {
  on = false; me = null;
  Object.assign(api.cardHooks, { tools: () => '', bind: () => {} });
  Object.assign(api.adminHooks, { list: () => '', dir: () => '', bindDir: () => {}, site: () => '', bindSite: () => {}, views: {} });
  document.body.classList.remove('admin-mode');
  document.querySelector('[data-kout]')?.remove();
  api.render();
  api.toast('Admin mode off');
}

/** The one box for a setup code (the owner's first phone) or an invite code (a new admin). No label on purpose. */
function setupBox() {
  const host = api.panel().querySelector('.card') || api.panel();
  if (host.querySelector('[data-kset]')) return;
  host.insertAdjacentHTML('afterbegin', `<form class="kset" data-kset autocomplete="off"><input type="password" name="c" aria-label="…" autocomplete="off">
    <button class="btn small">›</button></form>`);
  const f = host.querySelector('[data-kset]');
  f.c.focus();
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = f.c.value.trim();
    f.remove();
    try { await register(code); api.toast('Passkey saved on this phone. Knock again to use it.', 5000); } catch { /* nothing to say */ }
  });
}

// ---------------------------------------------------------------- admin mode: extra buttons in place
const fail = (e) => api.toast(e?.message && e.message !== 'no' ? e.message : 'Not done.', 4500);
function list() {
  return `<div class="toprow ktools"><button class="btn small" data-k-review>🛠 Review reports</button>
    ${me?.role === 'owner' ? '<button class="btn small" data-k-admins>👥 Admins</button>' : ''}</div>`;
}
document.addEventListener('click', (e) => {
  if (!on) return;
  if (e.target.closest?.('[data-k-review]')) api.go({ type: 'review' });
  else if (e.target.closest?.('[data-k-admins]')) api.go({ type: 'admins' });
});
const back = '<button class="back" data-kback>‹ Rigs</button>';
const bindBack = (el) => el.querySelector('[data-kback]')?.addEventListener('click', () => api.go({ type: 'list' }));
const where = (x) => (x.rigId && api.rigName(x.rigId)) || api.placeLabel(x.lat, x.lon) || `${(+x.lat).toFixed(4)}, ${(+x.lon).toFixed(4)}`;

// Everything waiting for a decision. Opening it is a fingerprint (it shows what isn't public yet);
// each decision is another.
let pending = null;
async function viewReview(v) {
  const el = api.panel();
  el.innerHTML = `<div class="card">${back}<h2>Review reports</h2><div data-kbody><div class="note">Checking your fingerprint…</div></div></div>`;
  bindBack(el);
  if (!v.loaded) {
    try { pending = await sign('pending', {}); v.loaded = true; } catch (e) { el.querySelector('[data-kbody]').innerHTML = '<div class="note">Not opened.</div>'; return fail(e); }
  }
  const p = pending, body = el.querySelector('[data-kbody]');
  if (!body) return;
  const btns = (attrs) => `<div class="actions two"><button class="btn small" ${attrs} data-dec="approve">✓ Approve</button><button class="btn small" ${attrs} data-dec="reject">✕ Reject</button></div>`;
  body.innerHTML = `
    <h3>Directions (${p.dirs.length})</h3>
    ${p.dirs.length ? p.dirs.map((s, i) => `<div class="kitem"><div class="title"><a href="#" data-kgo="${i}">${esc(where(s))}</a></div>
      ${s.issues.map((x) => `<div><b>${esc(x.label)}</b> <span class="muted">· ${x.phones} of 3 phones</span>
        ${x.texts.length ? `<ul class="cknotes">${x.texts.map((t) => `<li>“${esc(t.text)}”</li>`).join('')}</ul>` : ''}
        ${btns(`data-kdir="${x.ids.join(',')}"`)}</div>`).join('')}</div>`).join('') : '<div class="sub">Nothing waiting.</div>'}
    <h3>Site reports not confirmed yet (${p.sites.length})</h3>
    ${p.sites.length ? p.sites.map((s) => `<div class="kitem"><div class="title">${esc(s.label || where(s))}</div>
      <div class="sub">${esc(s.status)} · ${s.state === 'unsure' ? 'unsure' : `${s.phones} of 3 phones`}</div>
      ${(s.notes || []).length ? `<ul class="cknotes">${s.notes.map((n) => `<li data-note="${n.id}">“${esc(n.text)}”</li>`).join('')}</ul>` : ''}
      <div class="actions three">${['drilling', 'completion', 'unknown'].map((k) => `<button class="btn small" data-kconf="${s.id}" data-st="${k}">Confirm: ${k}</button>`).join('')}</div></div>`).join('') : '<div class="sub">Nothing waiting.</div>'}
    <h3>Crew corrections (${p.suggestions.length})</h3>
    ${p.suggestions.length ? p.suggestions.map((s) => `<div class="kitem"><div class="title">${esc(s.kind === 'rig-location' ? `${api.rigName(s.rigId) || s.rigId}: rig is somewhere else` : `${s.kind}: ${s.alias} → ${s.canonical}`)}</div>
      ${s.note ? `<div class="sub">“${esc(s.note)}”</div>` : ''}${s.lat != null ? `<div class="sub">${(+s.lat).toFixed(5)}, ${(+s.lon).toFixed(5)}</div>` : ''}
      ${btns(`data-ksug="${s.id}"`)}</div>`).join('') : '<div class="sub">Nothing waiting.</div>'}`;
  const done = (b, msg) => { const box = b.closest('.kitem > div, .kitem'); box.innerHTML = `<div class="sub">${esc(msg)}</div>`; };
  body.querySelectorAll('[data-kgo]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); const s = p.dirs[+a.dataset.kgo]; api.goPlace(s); }));
  body.querySelectorAll('[data-kdir]').forEach((b) => b.addEventListener('click', async () => {
    const ids = b.dataset.kdir.split(',').map(Number);
    try { await sign('dirDecide', { ids, decision: b.dataset.dec }); done(b, b.dataset.dec === 'approve' ? 'Approved: shows to everyone now.' : 'Rejected.'); p.dirs = p.dirs.map((s) => ({ ...s, issues: s.issues.filter((x) => x.ids.join(',') !== b.dataset.kdir) })); } catch (e) { fail(e); }
  }));
  body.querySelectorAll('[data-kconf]').forEach((b) => b.addEventListener('click', async () => {
    try { await sign('confirmSite', { siteId: +b.dataset.kconf, status: b.dataset.st }); done(b, `Confirmed: ${b.dataset.st}.`); api.reloadCheckins(); } catch (e) { fail(e); }
  }));
  body.querySelectorAll('[data-ksug]').forEach((b) => b.addEventListener('click', async () => {
    try { const r = await sign('suggestion', { id: +b.dataset.ksug, decision: b.dataset.dec }); done(b, r.message || 'Done.'); } catch (e) { fail(e); }
  }));
  body.querySelectorAll('li[data-note]').forEach((li) => {
    li.insertAdjacentHTML('beforeend', ' <button class="linkbtn" data-kh>Hide note</button>');
    li.querySelector('[data-kh]').addEventListener('click', async () => { try { await sign('hideNote', { id: +li.dataset.note }); li.remove(); } catch (e) { fail(e); } });
  });
}

// The owner's list of admins: add someone (a one-time code they type into the hidden box on their
// own phone, where they register their own passkey) or take someone's powers away.
async function viewAdmins(v) {
  const el = api.panel();
  el.innerHTML = `<div class="card">${back}<h2>Admins</h2><div data-kbody><div class="note">Checking your fingerprint…</div></div></div>`;
  bindBack(el);
  let list;
  try { list = (await sign('admins', {})).admins; } catch (e) { el.querySelector('[data-kbody]').innerHTML = '<div class="note">Not opened.</div>'; return fail(e); }
  const body = el.querySelector('[data-kbody]');
  body.innerHTML = `<ul class="list">${list.map((a) => `<li class="kitem"><div class="title">${esc(a.label || 'Owner')} <span class="tag">${a.role}</span></div>
      <div class="sub">${a.keys} passkey${a.keys === 1 ? '' : 's'}${a.lastUsed ? ` · last used ${api.ago(a.lastUsed)}` : ''}${a.invited ? ' · invite waiting' : ''}</div>
      ${a.role === 'admin' ? `<div class="actions two"><button class="btn small" data-kre="${a.id}" data-label="${esc(a.label)}">New invite code</button><button class="btn small" data-krm="${a.id}">Remove</button></div>` : ''}</li>`).join('')}</ul>
    <h3>Add an admin</h3>
    <form data-kinv class="kform"><label class="field">What you call them (no phone or email)<input name="label" maxlength="40" placeholder="e.g. Dave, night push"></label>
      <div class="actions"><button class="btn primary" type="submit">Make an invite code (fingerprint)</button></div></form>
    <div data-kcode></div>
    <div class="hint">Show them the knock. On their own phone they open GoToRig and do it twice (the first time there’s no passkey to find), type the code into the box that appears, and save a passkey with their fingerprint. A code works once, for 7 days. Admins can review and approve reports, edit cards and publish routes; only you can add or remove admins.</div>`;
  const showCode = (label, code) => {
    body.querySelector('[data-kcode]').innerHTML = `<div class="note">Invite code for <b>${esc(label)}</b> (shown once):<div class="kcode">${esc(code)}</div>
      <button class="btn small" data-kcopy>Copy</button></div>`;
    body.querySelector('[data-kcopy]').addEventListener('click', () => navigator.clipboard?.writeText(code).then(() => api.toast('Copied')));
  };
  body.querySelector('[data-kinv]').addEventListener('submit', async (e) => {
    e.preventDefault();
    const label = e.target.label.value.trim();
    if (!label) return api.toast('Give them a name first');
    try { const r = await sign('invite', { label }); showCode(label, r.code); e.target.reset(); } catch (err) { fail(err); }
  });
  body.querySelectorAll('[data-kre]').forEach((b) => b.addEventListener('click', async () => {
    try { const r = await sign('invite', { id: +b.dataset.kre, label: b.dataset.label }); showCode(b.dataset.label, r.code); } catch (e) { fail(e); }
  }));
  body.querySelectorAll('[data-krm]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Take this person’s admin powers away?')) return;
    try { await sign('removeAdmin', { id: +b.dataset.krm }); b.closest('li').remove(); api.toast('Removed'); } catch (e) { fail(e); }
  }));
}

// Directions box on rig pages and saved sites: see the reports still waiting here, approve or reject.
function dir() { return '<div class="ktools"><button class="btn small" data-kdirs>🛠 Direction reports here</button></div>'; }
function bindDir(el, p) {
  el.querySelector('[data-kdirs]')?.addEventListener('click', async (ev) => {
    const host = ev.target.closest('.ktools');
    let d;
    try { d = await sign('dirs', { lat: p.lat, lon: p.lon }); } catch (e) { return fail(e); }
    host.innerHTML = `${d.right ? `<div class="sub">${d.right} phone${d.right === 1 ? '' : 's'} said the directions were right.</div>` : ''}
      ${d.issues.length ? d.issues.map((x) => `<div class="kitem"><b>${esc(x.label)}</b> <span class="muted">· ${x.state === 'confirmed' ? (x.approved ? 'approved' : 'confirmed by 3 phones') : `${x.phones} of 3 phones`}</span>
        ${x.texts.length ? `<ul class="cknotes">${x.texts.map((t) => `<li>“${esc(t.text)}”</li>`).join('')}</ul>` : ''}
        <div class="actions two">${x.approved ? '' : `<button class="btn small" data-ids="${x.ids.join(',')}" data-dec="approve">✓ Approve</button>`}<button class="btn small" data-ids="${x.ids.join(',')}" data-dec="reject">✕ Reject</button></div></div>`).join('') : '<div class="sub">No problems reported here.</div>'}`;
    host.querySelectorAll('[data-ids]').forEach((b) => b.addEventListener('click', async () => {
      try { await sign('dirDecide', { ids: b.dataset.ids.split(',').map(Number), decision: b.dataset.dec }); b.closest('.kitem').innerHTML = `<div class="sub">${b.dataset.dec === 'approve' ? 'Approved' : 'Rejected'}.</div>`; api.refreshDirs(p); } catch (e) { fail(e); }
    }));
  });
}

// A saved site in admin mode: publish its route as the GoToRig route to that spot (everyone sees it,
// no 3 phones needed), or change or remove the one that's there. The site's own notes are never sent.
function site(s) {
  return `<div class="ktools"><button class="btn small" data-kroute>🛠 Publish this route for everyone</button></div>`;
}
function bindSite(el, s) {
  el.querySelector('[data-kroute]')?.addEventListener('click', async (ev) => {
    const host = ev.target.closest('.ktools');
    let cur = null;
    try { cur = (await (await fetch(`api/dirs?lat=${s.lat}&lon=${s.lon}`)).json()).route; } catch { /* none */ }
    const steps = s.route.steps.filter((x) => x.text);
    host.outerHTML = `<form class="kform" data-kpub>
      <div class="note">${cur ? `There’s a GoToRig route here already (${esc(cur.label || 'no name')}). Saving replaces it.` : 'Everyone who opens this spot will see this route and can save it.'}</div>
      <label class="field">Name<input name="label" maxlength="80" value="${esc(cur?.label || s.name)}"></label>
      <label class="field">Directions everyone sees${steps.length ? ` (plus this site’s ${steps.length} steps)` : ''}<textarea name="directions" rows="4" maxlength="2000" placeholder="e.g. From Wandering River, Hwy 63 north…">${esc(cur?.directions || s.route.start || '')}</textarea></label>
      <div class="hint">Your own notes on this site are not sent. No phone numbers, emails, gate codes or lock combos.</div>
      <div class="actions two"><button class="btn primary" type="submit">Publish (fingerprint)</button>${cur ? `<button class="btn" type="button" data-kunpub="${cur.id}">Remove it</button>` : '<button class="btn" type="button" data-kx>Cancel</button>'}</div></form>`;
    const f = el.querySelector('[data-kpub]');
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const args = { lat: s.lat, lon: s.lon, rigId: s.rigId || null, label: f.label.value, directions: f.directions.value,
        steps: steps.map((x) => ({ text: x.text, km: x.km, lat: x.lat, lon: x.lon })) };
      try { await sign('route', args); api.toast('Published'); api.refreshDirs(s); api.render(); } catch (err) { fail(err); }
    });
    f.querySelector('[data-kx]')?.addEventListener('click', () => api.render());
    f.querySelector('[data-kunpub]')?.addEventListener('click', async (e) => {
      try { await sign('removeRoute', { id: +e.target.dataset.kunpub }); api.toast('Removed'); api.refreshDirs(s); api.render(); } catch (err) { fail(err); }
    });
  });
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function tools(r, d, e) {
  if (!on) return '';
  if (e) return `<div class="actions ktools"><button class="btn small" data-kc-site="${d.earlier.indexOf(e)}">✎ ${e.card ? 'Correct' : 'Add a'} card for this site</button></div>`;
  return `<div class="actions ktools"><button class="btn small" data-kc>✎ ${d.site?.card ? 'Edit' : 'Add'} card</button>
    ${r.acc === 'crew' ? '<button class="btn small" data-kspot>Undo crew spot</button>' : ''}</div>`;
}
function form(card = {}, last = {}) {
  const f = (k, label, max, ph = '') => `<label class="field">${label}<input name="${k}" maxlength="${max}" value="${esc(card[k] || '')}" placeholder="${esc(ph)}"></label>`;
  const t = (k, label, max, ph) => `<label class="field">${label}<textarea name="${k}" maxlength="${max}" rows="4" placeholder="${esc(ph)}">${esc(card[k] || '')}</textarea></label>`;
  return `<form class="kform" data-kform>
    ${f('consultant', 'Consultant (names only)', 80, last.consultant || '')}${f('toolpush', 'Toolpush (names only)', 80, last.toolpush || '')}
    ${t('directions', 'Directions in', 1000, 'e.g. Hwy 63 N 40 km, left at the km 12 sign')}${t('notes', 'Site notes', 500, 'e.g. camp on the lease, radio ch 12')}
    <div class="hint">No phone numbers, emails, gate codes or lock combos: they’re taken out or refused.</div>
    <div class="actions"><button class="btn primary" type="submit">Save (fingerprint)</button><button class="btn" type="button" data-kx>Cancel</button></div></form>`;
}
function bind(el, r, d) {
  if (!el) return;
  const save = async (fm, args) => {
    const fields = Object.fromEntries(['consultant', 'toolpush', 'directions', 'notes'].map((k) => [k, fm[k].value]));
    const { error } = cleanCard(fields);   // the server checks again; this just saves a fingerprint on a refusal
    if (error) return api.toast(error, 5000);
    const btn = fm.querySelector('[type=submit]');
    btn.disabled = true;
    try { await sign('card', { rigId: r.id, ...args, fields }); api.toast('Card saved'); api.refreshCard(r); } catch (e) { api.toast(e.message === 'no' ? 'Not saved.' : e.message, 5000); btn.disabled = false; }
  };
  const openForm = (where, card, last, args) => {
    el.querySelector('[data-kform]')?.remove();
    where.insertAdjacentHTML('afterend', form(card, last));
    const fm = el.querySelector('[data-kform]');
    fm.addEventListener('submit', (ev) => { ev.preventDefault(); save(fm, args); });
    fm.querySelector('[data-kx]').addEventListener('click', () => fm.remove());
    fm.querySelector('input').focus();
  };
  el.querySelector('[data-kc]')?.addEventListener('click', (ev) => openForm(ev.target.closest('.ktools'), d.site?.card || {}, d.site?.lastNames || {}, {}));
  el.querySelectorAll('[data-kc-site]').forEach((b) => b.addEventListener('click', () => {
    const i = +b.dataset.kcSite, e = d.earlier[i];
    openForm(b.closest('.ktools'), e.card || {}, {}, e.card ? { cardId: e.card.id } : { site: i });
  }));
  el.querySelector('[data-kspot]')?.addEventListener('click', async () => {
    try { await sign('clearSpot', { rigId: r.id }); api.toast('Back to the regulator’s spot (shows on the next refresh)'); } catch { api.toast('Not done.'); }
  });
  // crew notes: take one down, or remove the whole report
  el.querySelectorAll('li[data-note]').forEach((li) => {
    li.insertAdjacentHTML('beforeend', ' <button class="linkbtn" data-kh>Hide note</button> <button class="linkbtn" data-kr>Remove report</button>');
    const id = +li.dataset.note;
    li.querySelector('[data-kh]').addEventListener('click', async () => { try { await sign('hideNote', { id }); li.remove(); } catch { api.toast('Not done.'); } });
    li.querySelector('[data-kr]').addEventListener('click', async () => { try { await sign('removeCheckin', { id }); li.remove(); } catch { api.toast('Not done.'); } });
  });
}
