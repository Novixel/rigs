// Sending email through Resend (resend.com), for the email backup's restore codes.
//
// Railway variables (web service):
//   RESEND_API_KEY=re_…    Resend's API key. Unset: no email is sent and email backup stays off.
//   MAIL_FROM="GoToRig <backup@gotorig.ca>"   who it's from. The domain must be verified in Resend.
//   MAIL_REPLY_TO=novixel@novixel.ca          where replies go (the public contact)
// The key is only ever read from the environment: never put it in the repo.

export const DEFAULT_FROM = 'GoToRig <backup@gotorig.ca>';
export const DEFAULT_REPLY_TO = 'novixel@novixel.ca';

export const mailReady = (env = process.env) => /^re_[A-Za-z0-9_]{8,}$/.test(String(env.RESEND_API_KEY || '').trim());

/** Send one email. Resolves to Resend's id; throws with Resend's reason when it refuses. */
export async function sendMail({ to, subject, text, html }, env = process.env, fetchFn = fetch) {
  if (!mailReady(env)) throw new Error('RESEND_API_KEY is not set');
  const r = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${String(env.RESEND_API_KEY).trim()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM || DEFAULT_FROM, to: [to], reply_to: env.MAIL_REPLY_TO || DEFAULT_REPLY_TO, subject, text, html }),
    signal: AbortSignal.timeout(10_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Resend said ${r.status}: ${j.message || j.name || 'no reason given'}`);
  return j.id;
}
