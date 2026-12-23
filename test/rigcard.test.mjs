// Rig cards (public/rigcard.js): what a card may hold, and a rig's sites over time.
import { cleanCard, cleanNames, looksLikeCode, siteHistory, cardAt, SAME_SITE_M } from '../public/rigcard.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  ' + detail : ''}`); if (!ok) failed++; };

// ---------------------------------------------------------------- names
check('names: letters, spaces, hyphens, apostrophes stay', cleanNames("  Dale O'Neil-Smith / Jo  ") === "Dale O'Neil-Smith / Jo");
check('names: digits and @ go', !/\d|@/.test(cleanNames('Dale 780-555-1234 dale@x.ca')));
check('names: what\'s left of a phone number goes too', cleanNames('Dale Smith 780-555-1234') === 'Dale Smith' && cleanNames('Dale (403) 555 1212 / Jo') === 'Dale / Jo');
check('names: accents stay', cleanNames('Zoë Bélanger') === 'Zoë Bélanger');
check('names: capped', cleanNames('a'.repeat(200)).length === 80);

// ---------------------------------------------------------------- codes
const codes = ['Gate code 4821', 'gate code is 1234#', 'code: 0099', 'combo 12-34-56 on the lock'.replace('12-34-56', '123456'), 'Lock is 5521',
  'gate 4821', 'pin 9087', 'keypad 2580 at the shack', 'password 77123', '4821 is the code', 'lock box 3344', 'Padlock: 1902'];
for (const t of codes) check(`code refused: “${t}”`, looksLikeCode(t));
const fine = ['Gate at 07-12-079-11 W4M, turn left', 'Gate is 2 km past the cattle guard', 'Go 23 km on RR 104 to the gate', 'Lock the gate behind you',
  'Call on ch 12 at km 45', 'Hwy 881 north 30 km, lease road at km 12.5', 'Gate on Range Road 104', 'Gate closes at 22:00', 'Twp Rd 790 east 3 km to gate',
  'Code of conduct: 10 km/h on lease'];
for (const t of fine) check(`directions kept: “${t}”`, !looksLikeCode(t));

// ---------------------------------------------------------------- a card edit
let c = cleanCard({ consultant: 'Bob Lee 403 555 1212', directions: 'Hwy 43 W 12 km, call 780-555-0000 or bob@x.com, see https://x.co' });
check('card: names lose numbers, text loses phones, emails and links', c.x && !/\d/.test(c.x.consultant) && /number removed/.test(c.x.directions)
  && /email removed/.test(c.x.directions) && /link removed/.test(c.x.directions) && /Hwy 43 W 12 km/.test(c.x.directions), JSON.stringify(c));
c = cleanCard({ notes: 'gate code 4455' });
check('card: a gate code is refused, not saved', c.error && !c.x);
c = cleanCard({ toolpush: '' });
check('card: an empty field clears it', c.x && c.x.toolpush === '');
check('card: nothing sent → error', !!cleanCard({}).error && !!cleanCard({ other: 'x' }).error);
check('card: non-text refused', !!cleanCard({ notes: { a: 1 } }).error);

// ---------------------------------------------------------------- sites over time
const rep = (date, loc, lat, lon, well = 'W') => ({ date, loc, lat, lon, well, activity: 'Drill' });
const A = [55.82977, -111.58158], A2 = [55.83341, -111.58158], B = [56.2, -112.1];   // A and A2: ~400 m apart, one pad
const h = siteHistory([
  rep('2026-11-21T01:00', '10-12', ...A2, 'w1'), rep('2026-11-23T02:45', '07-12', ...A, 'w2'), rep('2026-12-04T04:45', '10-12', ...A2, 'w3'),
  rep('2026-12-10T14:45', '07-12', ...A, 'w2'), rep('2026-12-10T14:45', '07-12', ...A, 'w2'),   // the same report twice
  rep('2026-12-15T03:00', 'B-loc', ...B, 'w9'), { ...rep('2026-12-16T03:00', 'B-loc', ...B, 'w9b'), operator: 'Ovintiv' },
]);
check('history: two sites, newest first', h.length === 2 && h[0].loc === 'B-loc' && h[1].loc === '07-12', JSON.stringify(h));
check('history: dates of each site', h[1].from === '2026-11-21T01:00' && h[1].to === '2026-12-10T14:45' && h[0].from === '2026-12-15T03:00');
check('history: repeats counted once, wells listed once', h[1].reports === 4 && h[1].wells.length === 3);
check('history: operator kept where known', h[0].operator === 'Ovintiv' && h[1].operator === '');
check('history: back to an old spot is a new visit', siteHistory([rep('2026-01-01', 'a', ...A), rep('2026-02-01', 'b', ...B), rep('2026-03-01', 'a', ...A)]).length === 3);
check('history: reports with no spot are skipped', siteHistory([{ date: '2026-01-01' }, null]).length === 0);
check('cardAt: nearest card within reach', cardAt([{ id: 1, lat: A[0], lon: A[1] }, { id: 2, lat: B[0], lon: B[1] }], { lat: A2[0], lon: A2[1] })?.id === 1
  && cardAt([{ id: 2, lat: B[0], lon: B[1] }], { lat: A[0], lon: A[1] }) === null && SAME_SITE_M === 1000);

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
