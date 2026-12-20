// The launch "supporter" bar: a slim top bar saying GoToRig is free, inviting people to sign up
// for launch news by email, with a donate button once a donation link is set.
//
// Railway variables on the web service:
//   SUPPORTER_BAR=off   turns the bar off (it's on when unset)
//   DONATE_URL=https://…  shows the Donate button (hidden while unset)
//
// Emails go in the signups table: the address and when, nothing else. No tracking, no IPs.
// The ops job lists the count, writes exports/signups.csv to the backups bucket, and deletes
// anyone listed in its OPS_FORGET variable.

const OFF = /^(0|off|false|no)$/i;

/** A donation link fit to show: https only, no spaces or quotes. Otherwise null. */
export function cleanDonateUrl(v) {
  const s = String(v || '').trim();
  return /^https:\/\/[^\s"'<>]+$/i.test(s) && s.length <= 300 ? s : null;
}

/** What the app gets in /api/config. signup: whether sign-ups can be stored right now. */
export function supporterConfig(env = process.env, dbReady = false) {
  return { on: !OFF.test(String(env.SUPPORTER_BAR ?? '').trim()), donateUrl: cleanDonateUrl(env.DONATE_URL), signup: !!dbReady };
}

/** A tidy email address (lower case), or null. Deliberately simple: the address gets a real email later anyway. */
export function cleanEmail(v) {
  const s = String(v || '').trim().toLowerCase();
  if (s.length > 254 || s.length < 6) return null;
  return /^[^\s@<>"'(),;:\\[\]]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(s) ? s : null;
}

/** "a@b.ca, c@d.ca" -> the clean addresses in it (for OPS_FORGET). */
export const emailList = (text) => [...new Set(String(text || '').split(/[,;\s]+/).map(cleanEmail).filter(Boolean))];
