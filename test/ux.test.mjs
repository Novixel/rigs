// Talk instead of type (public/dictate.js) and pop-ups that get out of the way (public/flick.js).
import { wantsMic, joinSpoken, canDictate } from '../public/dictate.js';
import { flickDecision, isTap } from '../public/flick.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  ' + detail : ''}`); if (!ok) failed++; };
const box = (tag, attrs = {}, extra = {}) => ({
  tagName: tag, dataset: attrs['data-nomic'] != null ? { nomic: '' } : {}, readOnly: false, disabled: false,
  getAttribute: (k) => (k in attrs ? attrs[k] : null), ...extra,
});

// ---------------------------------------------------------------- which boxes get a mic
check('mic: notes textarea', wantsMic(box('TEXTAREA')));
check('mic: plain text input (no type)', wantsMic(box('INPUT')));
check('mic: search box', wantsMic(box('INPUT', { type: 'search' })));
check('mic: not an email box', !wantsMic(box('INPUT', { type: 'email' })));
check('mic: not a phone number', !wantsMic(box('INPUT', { type: 'tel' })));
check('mic: not a number pad', !wantsMic(box('INPUT', { inputmode: 'numeric' })));
check('mic: not a one-time code', !wantsMic(box('INPUT', { autocomplete: 'one-time-code' })));
check('mic: not a checkbox', !wantsMic(box('INPUT', { type: 'checkbox' })));
check('mic: not a box marked data-nomic (the Pro key)', !wantsMic(box('INPUT', { 'data-nomic': '' })));
check('mic: not read-only', !wantsMic(box('TEXTAREA', {}, { readOnly: true })));
check('mic: not disabled', !wantsMic(box('INPUT', {}, { disabled: true })));
check('mic: not the hidden spam trap', !wantsMic(box('INPUT', { name: 'website', tabindex: '-1', 'aria-hidden': 'true' }, { classList: { contains: (c) => c === 'hp' } })));
check('mic: not a hidden box', !wantsMic(box('INPUT', {}, { hidden: true })));
check('mic: not a button', !wantsMic(box('BUTTON')));
check('mic: nothing → no', !wantsMic(null));
check('mic: no speech to text in node → no button', canDictate === false);

// ---------------------------------------------------------------- words into the box
check('words: empty box → first letter up', joinSpoken('', 'left at the cattle guard') === 'Left at the cattle guard');
check('words: added after what is typed', joinSpoken('North on 43', 'then left at the shop') === 'North on 43 then left at the shop');
check('words: no double space', joinSpoken('Gate on the right  ', ' 2 km ') === 'Gate on the right 2 km');
check('words: nothing heard leaves the box alone', joinSpoken('Keep this', '   ') === 'Keep this');
check('words: blank box of spaces counts as empty', joinSpoken('   ', 'hello') === 'Hello');

// ---------------------------------------------------------------- flick away
check('flick: long drag up → up', flickDecision({ dx: 4, dy: -70, ms: 400 }) === 'up');
check('flick: short quick flick up → up', flickDecision({ dx: 0, dy: -30, ms: 40 }) === 'up');
check('flick: long drag right → right', flickDecision({ dx: 120, dy: 10, ms: 500 }) === 'right');
check('flick: quick flick left → left', flickDecision({ dx: -40, dy: 5, ms: 60 }) === 'left');
check('flick: small slow nudge → stays', flickDecision({ dx: 20, dy: -15, ms: 300 }) === null);
check('flick: tiny twitch, even quick → stays', flickDecision({ dx: 0, dy: -10, ms: 10 }) === null);
check('flick: down not allowed by default (card is at the top)', flickDecision({ dx: 0, dy: 120, ms: 200 }) === null);
check('flick: down when asked for', flickDecision({ dx: 0, dy: 120, ms: 200, dirs: ['down'] }) === 'down');
check('flick: sideways only when asked for', flickDecision({ dx: 150, dy: 0, ms: 200, dirs: ['up'] }) === null);
check('flick: zero time does not divide by zero', flickDecision({ dx: 0, dy: -60, ms: 0 }) === 'up');

// ---------------------------------------------------------------- a tap outside
check('tap: still and short → tap', isTap({ dx: 2, dy: 3, ms: 120 }));
check('tap: dragging the map is not a tap', !isTap({ dx: 40, dy: 0, ms: 200 }));
check('tap: a long press is not a tap', !isTap({ dx: 0, dy: 0, ms: 900 }));

console.log(failed ? `\n${failed} FAILED` : '\nall ux checks passed');
process.exit(failed ? 1 : 0);
