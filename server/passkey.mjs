// Passkeys (WebAuthn), checked with Node's own crypto: no outside packages.
// Registration takes "none" attestation (the phone isn't asked to prove its maker): who may register
// is decided by the one-time setup code instead (server/admin.mjs). Every sign-in must have user
// verification (the fingerprint), not just presence.
import { createHash, createPublicKey, verify, randomBytes } from 'node:crypto';

export const b64u = (b) => Buffer.from(b).toString('base64url');
export const unb64u = (s) => (typeof s === 'string' && /^[A-Za-z0-9_-]*$/.test(s) ? Buffer.from(s, 'base64url') : null);
const sha256 = (b) => createHash('sha256').update(b).digest();
export const newChallenge = () => b64u(randomBytes(32));

// ---------------------------------------------------------------- CBOR (only what WebAuthn uses)
/** Decode one CBOR item at off. Returns [value, nextOffset]. Byte strings come back as Buffers. */
export function cbor(buf, off = 0, depth = 0) {
  if (depth > 16) throw new Error('cbor too deep');
  if (off >= buf.length) throw new Error('cbor short');
  const ib = buf[off++], major = ib >> 5, info = ib & 31;
  let n;
  if (info < 24) n = info;
  else if (info === 24) { n = buf.readUInt8(off); off += 1; }
  else if (info === 25) { n = buf.readUInt16BE(off); off += 2; }
  else if (info === 26) { n = buf.readUInt32BE(off); off += 4; }
  else if (info === 27) { const v = buf.readBigUInt64BE(off); off += 8; if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('cbor big'); n = Number(v); }
  else throw new Error('cbor indefinite length');
  switch (major) {
    case 0: return [n, off];
    case 1: return [-1 - n, off];
    case 2: if (off + n > buf.length) throw new Error('cbor short'); return [buf.subarray(off, off + n), off + n];
    case 3: if (off + n > buf.length) throw new Error('cbor short'); return [buf.subarray(off, off + n).toString('utf8'), off + n];
    case 4: { if (n > 1000) throw new Error('cbor big'); const a = []; for (let i = 0; i < n; i++) { let v; [v, off] = cbor(buf, off, depth + 1); a.push(v); } return [a, off]; }
    case 5: {
      if (n > 1000) throw new Error('cbor big');
      const m = new Map();
      for (let i = 0; i < n; i++) { let k, v; [k, off] = cbor(buf, off, depth + 1); [v, off] = cbor(buf, off, depth + 1); m.set(k, v); }
      return [m, off];
    }
    case 6: return cbor(buf, off, depth + 1);   // a tag: take the value
    default: if (info === 20) return [false, off]; if (info === 21) return [true, off]; if (info === 22) return [null, off]; throw new Error('cbor type');
  }
}

/** Authenticator data: { rpIdHash, flags: { up, uv, at }, signCount, credId?, cose? }. */
export function authData(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 37) throw new Error('auth data short');
  const f = buf[32];
  const out = { rpIdHash: buf.subarray(0, 32), flags: { up: !!(f & 1), uv: !!(f & 4), at: !!(f & 64) }, signCount: buf.readUInt32BE(33) };
  if (out.flags.at) {
    let off = 37 + 16;   // aaguid
    const len = buf.readUInt16BE(off); off += 2;
    if (len < 16 || len > 1023 || off + len > buf.length) throw new Error('credential id');
    out.credId = buf.subarray(off, off + len); off += len;
    [out.cose] = cbor(buf, off);
  }
  return out;
}

/** A COSE public key as a JWK Node can use, with its algorithm. ES256, EdDSA and RS256 (what phones make). */
export function coseKey(m) {
  if (!(m instanceof Map)) throw new Error('key');
  const kty = m.get(1), alg = m.get(3);
  const u = (v) => (Buffer.isBuffer(v) ? b64u(v) : null);
  let jwk;
  if (kty === 2 && alg === -7 && m.get(-1) === 1) jwk = { kty: 'EC', crv: 'P-256', x: u(m.get(-2)), y: u(m.get(-3)) };
  else if (kty === 1 && alg === -8 && m.get(-1) === 6) jwk = { kty: 'OKP', crv: 'Ed25519', x: u(m.get(-2)) };
  else if (kty === 3 && alg === -257) jwk = { kty: 'RSA', n: u(m.get(-1)), e: u(m.get(-2)) };
  else throw new Error('key type not supported');
  if (Object.values(jwk).some((v) => v == null)) throw new Error('key');
  createPublicKey({ key: jwk, format: 'jwk' });   // throws when it isn't a real key
  return { jwk, alg };
}

function clientData(b64, type, want) {
  const raw = unb64u(b64);
  if (!raw || raw.length > 4096) throw new Error('client data');
  const c = JSON.parse(raw.toString('utf8'));
  if (c.type !== type) throw new Error('wrong type');
  if (c.challenge !== want.challenge) throw new Error('wrong challenge');
  if (!want.origins.includes(c.origin)) throw new Error('wrong origin');
  if (c.crossOrigin === true) throw new Error('cross origin');
  return raw;
}
function checkAuth(ad, want) {
  if (!ad.rpIdHash.equals(sha256(want.rpId))) throw new Error('wrong site');
  if (!ad.flags.up || !ad.flags.uv) throw new Error('fingerprint (user verification) required');
}

/**
 * A new passkey. cred: { clientDataJSON, attestationObject } (base64url, as the browser gave them).
 * want: { challenge, origins: [..], rpId }. Returns { id, jwk, alg, signCount }; throws when anything is off.
 */
export function verifyRegistration(cred, want) {
  clientData(cred?.clientDataJSON, 'webauthn.create', want);
  const att = unb64u(cred?.attestationObject);
  if (!att || att.length > 8192) throw new Error('attestation');
  const [obj] = cbor(att);
  if (!(obj instanceof Map) || !Buffer.isBuffer(obj.get('authData'))) throw new Error('attestation');
  const ad = authData(obj.get('authData'));
  checkAuth(ad, want);
  if (!ad.flags.at || !ad.credId) throw new Error('no credential');
  const { jwk, alg } = coseKey(ad.cose);
  return { id: b64u(ad.credId), jwk, alg, signCount: ad.signCount };
}

/**
 * A sign-in with a stored passkey. cred: { id, clientDataJSON, authenticatorData, signature } (base64url).
 * key: { jwk, alg, signCount }. Returns the new signCount; throws when anything is off.
 */
export function verifyAssertion(cred, key, want) {
  const cd = clientData(cred?.clientDataJSON, 'webauthn.get', want);
  const adRaw = unb64u(cred?.authenticatorData), sig = unb64u(cred?.signature);
  if (!adRaw || !sig || adRaw.length > 1024 || sig.length > 1024) throw new Error('assertion');
  const ad = authData(adRaw);
  checkAuth(ad, want);
  const pub = createPublicKey({ key: key.jwk, format: 'jwk' });
  const data = Buffer.concat([adRaw, sha256(cd)]);
  if (!verify(key.alg === -8 ? null : 'sha256', data, pub, sig)) throw new Error('bad signature');
  // A counter that doesn't go up means a copied key. Synced passkeys keep it at 0, which is allowed.
  if ((ad.signCount || key.signCount) && ad.signCount <= key.signCount) throw new Error('counter went back');
  return ad.signCount;
}
