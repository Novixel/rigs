// "Were the directions right?" (public/dirfix.js): what a report may hold, and when a fix takes effect.
import { cleanDirReport, dirSummary, shouldAskDirections, ISSUES, DIR_DAYS } from '../public/dirfix.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  ' + detail : ''}`); if (!ok) failed++; };
const site = { lat: 56.2, lon: -112.1 }, here = { lat: 56.201, lon: -112.1 };
const phone = 'abcdefghijklmnop';

let r = cleanDirReport({ site, me: here, ok: false, issue: 'turn', text: 'Right at km 14 not left. Call Bob 780-555-1234 or bob@x.ca https://x.co', phone });
check('report: phones, emails and links come out', r.x && /number removed/.test(r.x.text) && /email removed/.test(r.x.text) && /link removed/.test(r.x.text) && /Right at km 14/.test(r.x.text), JSON.stringify(r));
check('report: a gate code is refused', !!cleanDirReport({ site, me: here, ok: false, issue: 'other', text: 'gate code 4821', phone }).error);
check('report: must be at the site', !!cleanDirReport({ site, me: { lat: 56.4, lon: -112.1 }, ok: true, phone }).error);
check('report: yes needs no text, and keeps none', (() => { const x = cleanDirReport({ site, me: here, ok: true, text: 'hello', phone }).x; return x && x.text === '' && x.issue === ''; })());
check('report: unknown issue → other', cleanDirReport({ site, me: here, ok: false, issue: 'zzz', phone }).x.issue === 'other');
check('report: yes or no required', !!cleanDirReport({ site, me: here, ok: 'yes', phone }).error);
check('report: outside AB/BC refused', !!cleanDirReport({ site: { lat: 40, lon: -100 }, me: here, ok: true, phone }).error);
check('report: bad phone id refused', !!cleanDirReport({ site, me: here, ok: true, phone: 'x' }, (v) => v === phone).error);

const now = Date.UTC(2026, 11, 23), D = 864e5;
const rep = (id, ph, issue, days = 1, extra = {}) => ({ id, ok: !issue, issue: issue || '', text: issue ? `fix ${id}` : '', phone: ph, status: 'pending', at: now - days * D, ...extra });
let s = dirSummary([rep(1, 'a', 'turn'), rep(2, 'b', 'turn')], now);
check('2 phones, same problem: still pending (not shown to everyone)', s.issues[0].state === 'pending' && s.issues[0].phones === 2);
s = dirSummary([rep(1, 'a', 'turn'), rep(2, 'b', 'turn'), rep(3, 'c', 'turn')], now);
check('3 different phones, same problem: confirmed', s.issues[0].state === 'confirmed' && s.issues[0].phones === 3);
s = dirSummary([rep(1, 'a', 'turn'), rep(2, 'a', 'turn'), rep(3, 'a', 'turn')], now);
check('the same phone 3 times: still 1 phone', s.issues[0].state === 'pending' && s.issues[0].phones === 1);
s = dirSummary([rep(1, 'a', 'turn'), rep(2, 'b', 'distance'), rep(3, 'c', 'spot')], now);
check('3 phones, 3 different problems: none confirmed', s.issues.every((i) => i.state === 'pending') && s.issues.length === 3);
s = dirSummary([rep(1, 'a', 'turn', 1, { status: 'approved' })], now);
check('an admin approved it: confirmed with 1 phone', s.issues[0].state === 'confirmed' && s.issues[0].approved);
s = dirSummary([rep(1, 'a', 'turn', 1, { status: 'rejected' }), rep(2, 'b', 'turn'), rep(3, 'c', 'turn')], now);
check('a rejected report doesn’t count', s.issues[0].state === 'pending' && s.issues[0].phones === 2);
s = dirSummary([rep(1, 'a', 'turn', DIR_DAYS + 1), rep(2, 'b', 'turn'), rep(3, 'c', 'turn')], now);
check(`reports older than ${DIR_DAYS} days don’t count`, s.issues[0].phones === 2);
s = dirSummary([rep(1, 'a'), rep(2, 'b'), rep(3, 'a'), rep(4, 'c', 'turn')], now);
check('“right” counts different phones', s.right === 2 && s.issues.length === 1);
check('every issue has a label', Object.keys(ISSUES).length === 6 && dirSummary([rep(1, 'a', 'road')], now).issues[0].label === ISSUES.road);

const ds = { src: 'dirs', dirAsked: 0 };
check('ask: a site found from directions, sometimes', shouldAskDirections(ds, { now, roll: 0.1 }) && !shouldAskDirections(ds, { now, roll: 0.9 }));
check('ask: never for other sites', !shouldAskDirections({ src: '' }, { now, roll: 0 }));
check('ask: once per site', !shouldAskDirections({ ...ds, dirAsked: now - 9 * D }, { now, roll: 0 }));
check('ask: at most one a day', !shouldAskDirections(ds, { now, roll: 0, lastAskedAny: now - 3600e3 }) && shouldAskDirections(ds, { now, roll: 0, lastAskedAny: now - 2 * D }));

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
