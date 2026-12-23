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

/** The knock was done: editor off if it's on; else the fingerprint; a second knock soon after a miss shows the setup box. */
export async function open(a) {
  api = a;
  if (on) { on = false; api.cardHooks.tools = () => ''; api.cardHooks.bind = () => {}; api.render(); api.toast('Editor off'); return; }
  if (!window.PublicKeyCredential) return;
  if (Date.now() - missAt < 60_000) { missAt = 0; return setupBox(); }
  try { await sign('hello', {}); } catch { missAt = Date.now(); return; }
  on = true;
  api.cardHooks.tools = tools;
  api.cardHooks.bind = bind;
  api.render();
  api.toast('Editor on');
}

function setupBox() {
  const card = api.panel().querySelector('.card');
  if (!card || card.querySelector('[data-kset]')) return;
  card.insertAdjacentHTML('afterbegin', `<form class="kset" data-kset autocomplete="off"><input type="password" name="c" aria-label="…" autocomplete="off">
    <button class="btn small">›</button></form>`);
  const f = card.querySelector('[data-kset]');
  f.c.focus();
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = f.c.value.trim();
    f.remove();
    try { await register(code); api.toast('Passkey saved on this phone. Knock again to use it.', 5000); } catch { /* nothing to say */ }
  });
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function tools(r, d, e) {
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
