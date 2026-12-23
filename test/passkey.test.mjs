// Passkeys (server/passkey.mjs): a pretend phone makes and uses a passkey, and every way it could be
// faked or replayed is refused.
import { generateKeyPairSync, createHash, sign as signWith } from 'node:crypto';
import { verifyRegistration, verifyAssertion, cbor, b64u } from '../server/passkey.mjs';

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  ' + detail : ''}`); if (!ok) failed++; };
const throws = (f) => { try { f(); return false; } catch { return true; } };
const sha = (b) => createHash('sha256').update(b).digest();

// A tiny CBOR writer (tests only).
function enc(v) {
  const head = (major, n) => n < 24 ? Buffer.from([major << 5 | n]) : n < 256 ? Buffer.from([major << 5 | 24, n]) : Buffer.from([major << 5 | 25, n >> 8, n & 255]);
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') { const b = Buffer.from(v); return Buffer.concat([head(3, b.length), b]); }
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [enc(k), enc(x)])]);
  throw new Error('enc');
}
const want = { challenge: 'abc', origins: ['https://gotorig.ca'], rpId: 'gotorig.ca' };

function phone(kind = 'ec') {
  const { publicKey, privateKey } = kind === 'ed' ? generateKeyPairSync('ed25519') : generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const cose = kind === 'ed' ? new Map([[1, 1], [3, -8], [-1, 6], [-2, Buffer.from(jwk.x, 'base64url')]])
    : new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]);
  const credId = Buffer.from('cred-' + kind + '-0123456789');
  let count = 0;
  const ad = (flags, rpId, extra = Buffer.alloc(0)) => { const c = Buffer.alloc(4); c.writeUInt32BE(count); return Buffer.concat([sha(rpId), Buffer.from([flags]), c, extra]); };
  return {
    create({ challenge = 'abc', origin = 'https://gotorig.ca', rpId = 'gotorig.ca', flags = 0x45, type = 'webauthn.create' } = {}) {
      const len = Buffer.alloc(2); len.writeUInt16BE(credId.length);
      const authData = ad(flags, rpId, Buffer.concat([Buffer.alloc(16), len, credId, enc(cose)]));
      return { clientDataJSON: b64u(JSON.stringify({ type, challenge, origin })), attestationObject: b64u(enc(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]))) };
    },
    get({ challenge = 'abc', origin = 'https://gotorig.ca', rpId = 'gotorig.ca', flags = 0x05, bump = 1, type = 'webauthn.get' } = {}) {
      count += bump;
      const a = ad(flags, rpId), cd = Buffer.from(JSON.stringify({ type, challenge, origin }));
      const sig = signWith(kind === 'ed' ? null : 'sha256', Buffer.concat([a, sha(cd)]), privateKey);
      return { id: b64u(credId), clientDataJSON: b64u(cd), authenticatorData: b64u(a), signature: b64u(sig) };
    },
  };
}

for (const kind of ['ec', 'ed']) {
  const p = phone(kind);
  const k = verifyRegistration(p.create(), want);
  check(`${kind}: a passkey is made`, k.id === b64u(Buffer.from('cred-' + kind + '-0123456789')) && k.jwk && k.alg === (kind === 'ed' ? -8 : -7));
  const n = verifyAssertion(p.get(), { ...k }, want);
  check(`${kind}: and signs in with the fingerprint`, n === 1);
  check(`${kind}: wrong challenge refused`, throws(() => verifyAssertion(p.get({ challenge: 'zzz' }), { ...k, signCount: 1 }, want)));
  check(`${kind}: another website refused`, throws(() => verifyAssertion(p.get({ origin: 'https://gotorig.ca.evil.com' }), { ...k, signCount: 2 }, want)));
  check(`${kind}: another site's passkey refused`, throws(() => verifyAssertion(p.get({ rpId: 'evil.com' }), { ...k, signCount: 3 }, want)));
  check(`${kind}: no fingerprint (presence only) refused`, throws(() => verifyAssertion(p.get({ flags: 0x01 }), { ...k, signCount: 4 }, want)));
  check(`${kind}: a registration can't be used to sign in`, throws(() => verifyAssertion(p.get({ type: 'webauthn.create' }), { ...k, signCount: 5 }, want)));
  check(`${kind}: counter going back refused (copied key)`, throws(() => verifyAssertion(p.get({ bump: 0 }), { ...k, signCount: 99 }, want)));
  const other = phone(kind);
  check(`${kind}: someone else's key refused`, throws(() => verifyAssertion(other.get({ bump: 50 }), { ...k, signCount: 6 }, want)));
  const g = p.get();
  const tampered = Buffer.from(g.authenticatorData, 'base64url'); tampered[33] ^= 1;
  check(`${kind}: tampered data refused`, throws(() => verifyAssertion({ ...g, authenticatorData: b64u(tampered) }, { ...k, signCount: 0 }, want)));
}
const p = phone();
check('register: no fingerprint refused', throws(() => verifyRegistration(p.create({ flags: 0x41 }), want)));
check('register: wrong origin refused', throws(() => verifyRegistration(p.create({ origin: 'http://gotorig.ca' }), want)));
check('register: wrong challenge refused', throws(() => verifyRegistration(p.create({ challenge: 'x' }), want)));
check('register: sign-in data refused', throws(() => verifyRegistration(p.create({ type: 'webauthn.get' }), want)));
check('cbor: junk refused, not crashed', throws(() => cbor(Buffer.from([0x5f]))) && throws(() => cbor(Buffer.from([0x59, 0xff, 0xff]))) && throws(() => verifyRegistration({ clientDataJSON: '!!', attestationObject: 'x' }, want)));
check('cbor: deep nesting refused', throws(() => cbor(Buffer.from(Array(40).fill(0x81)))));
export { phone };
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exitCode = failed ? 1 : 0;
