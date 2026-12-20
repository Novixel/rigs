// A minimal S3 PUT with AWS Signature Version 4, for the Railway bucket that keeps backups.
// No SDK: one request type is all GoToRig needs.
import { createHash, createHmac } from 'node:crypto';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const hmac = (k, s) => createHmac('sha256', k).update(s).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/**
 * Sign a request (SigV4, service s3). headers: lower-case names; must include host.
 * Returns the Authorization header value.
 */
export function signV4({ method, path, query = '', headers, payloadHash, accessKeyId, secretAccessKey, region, amzDate }) {
  const date = amzDate.slice(0, 8);
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const canonical = [method, path, query, names.map((h) => `${h}:${String(headers[h]).trim()}\n`).join(''), names.join(';'), payloadHash].join('\n');
  const scope = `${date}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, date), region), 's3'), 'aws4_request');
  const sig = createHmac('sha256', key).update(toSign).digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}`;
}

/** The bucket settings from the environment (Railway bucket variables), or null if not set up. */
export function bucketFromEnv(env = process.env) {
  const b = { endpoint: env.S3_ENDPOINT, bucket: env.S3_BUCKET, region: env.S3_REGION || 'auto', accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY };
  return b.endpoint && b.bucket && b.accessKeyId && b.secretAccessKey ? b : null;
}

/** PUT one object. Virtual-host style (https://<bucket>.<endpoint host>/<key>), as Railway buckets use. */
export async function putObject(b, key, body, contentType = 'application/json', { fetchFn = fetch, now = new Date() } = {}) {
  const host = `${b.bucket}.${new URL(b.endpoint).host}`;
  const path = '/' + key.split('/').map(enc).join('/');
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const payloadHash = sha256(body);
  const headers = { host, 'content-type': contentType, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const authorization = signV4({ method: 'PUT', path, headers, payloadHash, accessKeyId: b.accessKeyId, secretAccessKey: b.secretAccessKey, region: b.region, amzDate });
  const r = await fetchFn(`https://${host}${path}`, { method: 'PUT', body, headers: { ...headers, authorization } });
  if (!r.ok) throw new Error(`bucket said ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return { key, bytes: Buffer.byteLength(body) };
}
