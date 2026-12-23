// Back up with email (public/restore.js, server/restore.mjs, server/mail.mjs): the parts that need
// no database. The database steps (code → link → second phone → merge → delete) were run against an
// in-memory Postgres (pg-mem) while building; they need a real one to run here.
import { cleanEmail, maskEmail, cleanCode, cleanPayload, makePayload, MAX_SITES } from '../public/restore.js';
import { restoreEmail, restoreReady, emailHash } from '../server/restore.mjs';
import { mailReady, sendMail, DEFAULT_FROM, DEFAULT_REPLY_TO } from '../server/mail.mjs';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  ' + detail : ''}`); if (!ok) failed++; };

check('email: tidied, junk refused', cleanEmail(' Crew@Example.CA ') === 'crew@example.ca' && cleanEmail('nope') === null && cleanEmail('a@b') === null);
check('email: masked for the screen', maskEmail('tristan@example.ca') === 't•••n@example.ca' && maskEmail('ab@x.ca') === 'a•@x.ca' && maskEmail('') === '');
check('code: spaces and dashes forgiven, 6 digits only', cleanCode('123 456') === '123456' && cleanCode('123-456') === '123456' && cleanCode('12345') === null && cleanCode('abcdef') === null);

const site = { id: 'a1', name: 'Pad 7', lat: 55.1, lon: -118.8, updated: 1000, route: { start: 'Hwy 43', steps: [{ text: 'left at km 12', km: 12 }] } };
const p = cleanPayload({ sites: [site, { junk: true }], layers: { fuel: true, stay: 'yes', bogus: true }, base: 'sat', extra: 'dropped' });
check('payload: sites cleaned, junk dropped', p.sites.length === 1 && p.sites[0].name === 'Pad 7' && p.sites[0].route.steps.length === 1, JSON.stringify(p));
check('payload: only real layer choices, base map, nothing else', JSON.stringify(p.layers) === '{"fuel":true}' && p.base === 'sat' && !('extra' in p), JSON.stringify(p));
check('payload: not a backup', cleanPayload(null) === null && cleanPayload({ sites: 'x' }) === null && cleanPayload({}) === null);
check('payload: capped', cleanPayload({ sites: Array.from({ length: MAX_SITES + 5 }, (_, i) => ({ ...site, id: 'n' + i })) }).sites.length === MAX_SITES);
check('payload: from the phone', makePayload([site], { grid: true }, 'map').layers.grid === true);

const m = restoreEmail('042917', 'https://gotorig.ca/#restore=abc');
check('email text: code spaced, link, how long, what to do if not asked', m.subject === 'Your GoToRig code: 042 917' && m.text.includes('042 917') && m.text.includes('https://gotorig.ca/#restore=abc')
  && /30 minutes/.test(m.text) && /didn't ask/.test(m.text) && m.html.includes('href="https://gotorig.ca/#restore=abc"'));
check('email html: no images or outside requests', !/<img|src=|https?:\/\/(?!gotorig\.ca)/i.test(m.html.replace(/href="[^"]*"/g, '')));

check('off without a Resend key or a long enough secret', !restoreReady({}) && !restoreReady({ RESTORE_SECRET: 'x'.repeat(20) }) && !restoreReady({ RESEND_API_KEY: 're_abcdefghij', RESTORE_SECRET: 'short' })
  && restoreReady({ RESEND_API_KEY: 're_abcdefghij', RESTORE_SECRET: 'x'.repeat(20) }));
check('a Resend key looks like re_…', mailReady({ RESEND_API_KEY: 're_abcdefghij' }) && !mailReady({ RESEND_API_KEY: 'sk-123' }) && !mailReady({}));
const env = { RESTORE_SECRET: 'x'.repeat(20) };
check('email hash: the same address, the same hash; not the address', emailHash('a@b.ca', env) === emailHash('a@b.ca', env) && emailHash('a@b.ca', env) !== emailHash('c@b.ca', env)
  && !emailHash('a@b.ca', env).includes('a@b') && emailHash('a@b.ca', env) !== emailHash('a@b.ca', { RESTORE_SECRET: 'y'.repeat(20) }));

let req;
const fakeFetch = async (url, o) => { req = { url, ...o, body: JSON.parse(o.body) }; return { ok: true, json: async () => ({ id: 'em_1' }) }; };
const id = await sendMail({ to: 'a@b.ca', subject: 's', text: 't', html: 'h' }, { RESEND_API_KEY: 're_abcdefghij' }, fakeFetch);
check('send: Resend API, key in the header only, from and reply-to', id === 'em_1' && req.url === 'https://api.resend.com/emails' && req.headers.authorization === 'Bearer re_abcdefghij'
  && req.body.from === DEFAULT_FROM && req.body.reply_to === DEFAULT_REPLY_TO && req.body.to[0] === 'a@b.ca' && !JSON.stringify(req.body).includes('re_abc'), JSON.stringify(req.body));
const refuse = async () => ({ ok: false, status: 403, json: async () => ({ message: 'The gotorig.ca domain is not verified' }) });
let err = '';
try { await sendMail({ to: 'a@b.ca', subject: 's', text: 't' }, { RESEND_API_KEY: 're_abcdefghij' }, refuse); } catch (e) { err = e.message; }
check('send: Resend’s reason comes back when it refuses', /403: The gotorig.ca domain is not verified/.test(err), err);
err = '';
try { await sendMail({ to: 'a@b.ca' }, {}, fakeFetch); } catch (e) { err = e.message; }
check('send: no key, no send', /not set/.test(err));

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
