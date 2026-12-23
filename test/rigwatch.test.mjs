// Rigs you follow (public/rigwatch.js): when a followed rig counts as at a new site, and the list kept on the phone.
import { cleanWatch, cleanWatchList, watchStamp, watchMove, watchMoves, mergeWatch, loadWatch, saveWatch, WATCH_MAX } from '../public/rigwatch.js';
import { cleanPayload, makePayload } from '../public/restore.js';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  ' + detail : ''}`); if (!ok) failed++; };

const rig = { id: 'AKITA-29', name: 'Akita 29', lat: 56.2, lon: -112.1, loc: '07-12-079-11 W4M', date: '2026-12-01T08:00' };
const w = watchStamp(rig, 1000);
check('stamp: where it is now', w.id === 'AKITA-29' && w.lat === 56.2 && w.date === rig.date && w.at === 1000);
check('same report: not moved', watchMove(w, rig) === null);
check('newer report, same pad (400 m): not moved', watchMove(w, { ...rig, lat: 56.2036, date: '2026-12-09T08:00' }) === null);
const far = { ...rig, lat: 56.3, loc: '01-01-080-11 W4M', date: '2026-12-10T08:00' };
const m = watchMove(w, far);
check('newer report, 11 km away: moved', m && Math.abs(m.km - 11.1) < 0.2, JSON.stringify(m));
check('far but an older report: not moved', watchMove(w, { ...far, date: '2026-11-01T08:00' }) === null);
check('rig with no spot: not moved', watchMove(w, { ...far, lat: null }) === null);
check('rig gone from the data: not moved', watchMove(w, undefined) === null);
check('watchMoves: only the moved ones', watchMoves([w, watchStamp({ ...rig, id: 'X-1' })], new Map([['AKITA-29', far], ['X-1', { ...rig, id: 'X-1' }]])).length === 1);
const ack = watchStamp(far, 2000);
check('“Got it” moves the mark: no alert until it moves again', watchMove(ack, far) === null);

check('clean: bad id refused', cleanWatch({ ...w, id: '<script>' }) === null && cleanWatch({ ...w, id: '' }) === null);
check('clean: no spot refused', cleanWatch({ ...w, lat: 'x' }) === null);
check('clean: extra fields dropped, text capped', (() => { const c = cleanWatch({ ...w, email: 'a@b.c', name: 'n'.repeat(500) }); return !('email' in c) && c.name.length === 80; })());
check('list: duplicates dropped, capped', cleanWatchList([w, w, ...Array.from({ length: 80 }, (_, i) => ({ ...w, id: 'R' + i }))]).length === WATCH_MAX);
check('list: junk → empty', cleanWatchList('x').length === 0 && cleanWatchList(null).length === 0);

const merged = mergeWatch([w], [ack, watchStamp({ ...rig, id: 'B-2' })]);
check('merge: adds the other phone’s rigs, keeps the newer mark', merged.list.length === 2 && merged.added === 1 && merged.updated === 1 && merged.list.find((x) => x.id === 'AKITA-29').date === far.date);
check('merge: mine newer stays', mergeWatch([ack], [w]).list[0].date === far.date);

const mem = { d: {}, getItem(k) { return this.d[k] ?? null; }, setItem(k, v) { this.d[k] = String(v); } };
saveWatch([w, ack], mem);
check('save/load: round trip, one per rig', loadWatch(mem).length === 1);
mem.d['gotorig-watch-v1'] = '{bad json';
check('load: broken storage → empty', loadWatch(mem).length === 0);

const p = makePayload([], {}, 'map', [w, { id: 'bad id!' }]);
check('email backup carries the followed rigs, cleaned', p.watch.length === 1 && p.watch[0].id === 'AKITA-29');
check('older backups without them still load', cleanPayload({ sites: [] }).watch.length === 0);

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
