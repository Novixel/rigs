// Talk instead of type: a 🎤 button in every text box. "Being on the road, the last thing you want to
// do is sit there typing out a long list."
// It uses the phone's own speech to text (the browser's SpeechRecognition: Google's on Android, Apple's on
// iPhone), so it's free. GoToRig gets only the words, like typing; the sound goes to whoever runs the
// phone's speech to text, as with the keyboard's own mic. No speech to text on the phone (Firefox, some
// in-app browsers): no button, and typing works as always.

const Speech = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
export const canDictate = !!Speech;

/** Boxes worth talking into: free text. Not emails, codes, keys, numbers, hidden boxes, or anything marked data-nomic. */
export function wantsMic(el) {
  if (!el || el.dataset?.nomic != null || el.readOnly || el.disabled) return false;
  // hidden boxes (the spam trap that people never see) get nothing
  if (el.hidden || el.getAttribute('aria-hidden') === 'true' || el.getAttribute('tabindex') === '-1' || el.classList?.contains('hp')) return false;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName !== 'INPUT') return false;
  const type = (el.getAttribute('type') || 'text').toLowerCase();
  if (type !== 'text' && type !== 'search') return false;
  const im = (el.getAttribute('inputmode') || '').toLowerCase(), ac = (el.getAttribute('autocomplete') || '').toLowerCase();
  if (/numeric|decimal|tel|email/.test(im) || /one-time-code|email|tel/.test(ac)) return false;
  return true;
}

/** Words heard → the box: added after what's there (a space between), first letter up when the box was empty. */
export function joinSpoken(before, heard) {
  const h = String(heard || '').replace(/\s+/g, ' ').trim();
  if (!h) return before;
  const b = String(before || '');
  if (!b.trim()) return h[0].toUpperCase() + h.slice(1);
  return b.replace(/\s+$/, '') + ' ' + h;
}

let rec = null, recBtn = null;
function stop() { try { rec?.stop(); } catch { /* already stopped */ } }

function listen(btn, box, { toast = () => {}, lang = 'en-CA' } = {}) {
  if (rec) { const same = recBtn === btn; stop(); if (same) return; }
  let r;
  try { r = new Speech(); } catch { toast('Talking isn’t available here. You can type it.', 3500); return; }
  rec = r; recBtn = btn;
  r.lang = lang; r.interimResults = true; r.continuous = true; r.maxAlternatives = 1;
  const before = box.value;
  const max = +box.getAttribute('maxlength') || Infinity;
  btn.classList.add('on'); btn.setAttribute('aria-pressed', 'true'); btn.setAttribute('aria-label', 'Listening. Tap to stop');
  r.onresult = (e) => {
    if (!box.isConnected) { stop(); return; }   // the panel was redrawn: that box is gone
    const heard = [...e.results].map((x) => x[0].transcript).join(' ');
    box.value = joinSpoken(before, heard).slice(0, max);
    box.dispatchEvent(new Event('input', { bubbles: true }));   // the app reacts as if typed (search, saving)
  };
  r.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') toast('The microphone is blocked for GoToRig. Allow it in the browser’s site settings, or type it.', 5000);
    else if (e.error === 'network') toast('Talking needs signal (the phone turns it into words online). You can type it.', 4500);
    else if (e.error === 'audio-capture') toast('No microphone found. You can type it.', 3500);
  };
  r.onend = () => {
    if (rec === r) { rec = null; recBtn = null; }
    btn.classList.remove('on'); btn.setAttribute('aria-pressed', 'false'); btn.setAttribute('aria-label', 'Talk instead of typing');
    if (box.value !== before) box.dispatchEvent(new Event('change', { bubbles: true }));
  };
  try { r.start(); } catch { r.onend(); }
}

function micButton(box, opts) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'dict-mic'; b.setAttribute('aria-label', 'Talk instead of typing'); b.setAttribute('aria-pressed', 'false');
  b.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M6 11a6 6 0 0 0 12 0M12 17v4M8.5 21h7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  b.addEventListener('pointerdown', (e) => e.preventDefault());   // don't pull focus (or the keyboard) away from where it is
  b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); listen(b, box, opts); });
  return b;
}

/** Give one box its mic. Boxes in a row of their own get the button inside their right edge. */
function add(box, opts) {
  if (box.dataset.mic) return;
  box.dataset.mic = '1';
  const b = micButton(box, opts);
  if (box.closest('.search')) { box.after(b); return; }   // the search bar is a flex row: the mic sits beside the box
  const wrap = document.createElement('span');
  wrap.className = 'dict-wrap' + (box.tagName === 'TEXTAREA' ? ' area' : '');
  const cs = getComputedStyle(box);
  if (cs.display !== 'block' && cs.display !== 'inline-block' && box.parentElement && /flex|grid/.test(getComputedStyle(box.parentElement).display)) {
    wrap.style.flex = cs.flex; wrap.style.minWidth = '0';   // keep its share of a row (a step's text beside its km)
  }
  box.before(wrap);
  wrap.append(box, b);
  box.classList.add('has-mic');
}

/** Mics on every text box in root, now and whenever the app draws more. Returns a function that stops watching. */
export function micsEverywhere(root = document.body, opts = {}) {
  if (!canDictate) return () => {};
  const scan = (n) => {
    if (n.nodeType !== 1) return;
    if (wantsMic(n)) add(n, opts);
    n.querySelectorAll?.('input, textarea').forEach((x) => { if (wantsMic(x)) add(x, opts); });
  };
  scan(root);
  let queued = [], soon = 0;
  const mo = new MutationObserver((list) => {
    for (const m of list) for (const n of m.addedNodes) queued.push(n);
    soon ||= requestAnimationFrame(() => { soon = 0; const q = queued; queued = []; q.forEach(scan); });
  });
  mo.observe(root, { childList: true, subtree: true });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  return () => { mo.disconnect(); stop(); };
}
