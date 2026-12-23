// Pop-ups that get out of the way: one easy flick sends a card off the screen, a tap outside closes it.
// "I want them there for someone that's using the app and wants to input it if they can. But if they
// don't want it there, it's just easy, get out of the way."

/**
 * Was this drag a flick away? dx, dy in px (screen: up is negative), ms how long it took.
 * A long enough drag, or a short quick one, along one of the allowed directions → that direction, else null.
 */
export function flickDecision({ dx, dy, ms, dirs = ['up', 'left', 'right'] }) {
  const t = Math.max(1, ms), ax = Math.abs(dx), ay = Math.abs(dy);
  const fast = (d, a) => a / t > 0.45 && a > 18 && d;   // a quick flick needs little distance
  if (ax > ay) {
    const dir = dx < 0 ? 'left' : 'right';
    if (dirs.includes(dir) && (ax > 80 || fast(dir, ax))) return dir;
  } else {
    const dir = dy < 0 ? 'up' : 'down';
    if (dirs.includes(dir) && (ay > 55 || fast(dir, ay))) return dir;
  }
  return null;
}

/** A tap (not a drag or a long press): moved under 10 px, under 600 ms. */
export const isTap = ({ dx, dy, ms }) => Math.hypot(dx, dy) < 10 && ms < 600;

/**
 * Let el be flicked away. It follows the finger; let go past the line (or flick) and it slides off and
 * onGone(dir) runs; otherwise it springs back. Drags that start in a text box don't count (that's typing),
 * and a drag that started on a button doesn't also press it.
 */
export function flickAway(el, onGone, { dirs = ['up', 'left', 'right'], skip = 'input, textarea, select' } = {}) {
  let d = null;
  const at = (x, y) => {
    const dx = dirs.includes('left') || dirs.includes('right') ? x : 0;
    const dy = (y < 0 && dirs.includes('up')) || (y > 0 && dirs.includes('down')) ? y : y * 0.25;   // resists the wrong way
    el.style.translate = `${dx}px ${dy}px`;
    el.style.opacity = String(Math.max(0.3, 1 - Math.hypot(dx, dy) / 400));
  };
  el.addEventListener('pointerdown', (e) => {
    if (e.button > 0 || e.target.closest(skip)) return;
    d = { id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: performance.now(), moving: false };
  });
  el.addEventListener('pointermove', (e) => {
    if (!d || e.pointerId !== d.id) return;
    const dx = e.clientX - d.x0, dy = e.clientY - d.y0;
    if (!d.moving && Math.hypot(dx, dy) < 8) return;
    if (!d.moving) { d.moving = true; el.setPointerCapture?.(e.pointerId); el.style.transition = 'none'; }
    at(dx, dy);
  });
  const end = (e) => {
    if (!d || e.pointerId !== d.id) return;
    const g = d; d = null;
    if (!g.moving) return;
    // the click that ends a drag shouldn't press the button it started on
    const eat = (c) => { c.stopPropagation(); c.preventDefault(); };
    el.addEventListener('click', eat, { capture: true, once: true });
    setTimeout(() => el.removeEventListener('click', eat, { capture: true }), 50);
    const dir = e.type === 'pointercancel' ? null : flickDecision({ dx: e.clientX - g.x0, dy: e.clientY - g.y0, ms: performance.now() - g.t0, dirs });
    el.style.transition = 'translate .18s ease-out, opacity .18s ease-out';
    if (!dir) { el.style.translate = ''; el.style.opacity = ''; return; }
    const far = { up: [0, -innerHeight], down: [0, innerHeight], left: [-innerWidth, 0], right: [innerWidth, 0] }[dir];
    el.style.translate = `${far[0]}px ${far[1]}px`; el.style.opacity = '0';
    setTimeout(() => { onGone(dir); el.style.transition = ''; el.style.translate = ''; el.style.opacity = ''; }, 180);
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

/**
 * Close el when someone taps outside it (a tap, not a pan of the map). That tap only closes it: it doesn't
 * also land on the map or a button underneath. when() says if it may close now.
 */
export function tapOutside(el, close, { when = () => true, ignore = [] } = {}) {
  let p = null;
  const inside = (t) => el.contains(t) || ignore.some((x) => x?.contains?.(t));
  document.addEventListener('pointerdown', (e) => {
    p = !el.hidden && !inside(e.target) && when() ? { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() } : null;
  }, true);
  document.addEventListener('pointerup', (e) => {
    if (!p || e.pointerId !== p.id) return;
    const g = p; p = null;
    if (!isTap({ dx: e.clientX - g.x, dy: e.clientY - g.y, ms: performance.now() - g.t }) || el.hidden || !when()) return;
    const eat = (c) => { c.stopPropagation(); c.preventDefault(); };
    document.addEventListener('click', eat, { capture: true, once: true });
    setTimeout(() => document.removeEventListener('click', eat, { capture: true }), 400);
    close();
  }, true);
}
