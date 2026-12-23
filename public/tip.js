// Tips: any amount, with an optional "what would you like added?" box. Shared by the app and the
// server (server/money.mjs: TIP_URL). The phone makes a short reference for an idea, sends the idea
// to GoToRig with it, and puts the same reference on the tip link, so a tip and its idea can be
// matched up later. Nothing else about the tip comes to GoToRig: paying happens on the payment page.

/** "idea-" and 6 to 12 lower-case letters or digits. */
export const ideaRefOk = (v) => typeof v === 'string' && /^idea-[a-z0-9]{6,12}$/.test(v);

/** A new reference, e.g. "idea-k3x9q2ab". */
export function newIdeaRef(rand = Math.random) {
  let s = '';
  while (s.length < 8) s += Math.floor(rand() * 36).toString(36);
  return 'idea-' + s;
}

/** The tip link with the idea's reference on it. Stripe payment links keep it as client_reference_id;
 *  other links are left as they are. */
export function tipLink(url, ref) {
  if (!ideaRefOk(ref)) return url;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !/(^|\.)stripe\.com$/i.test(u.hostname)) return url;
    u.searchParams.set('client_reference_id', ref);
    return u.toString();
  } catch { return url; }
}
