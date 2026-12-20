// One small ad slot, off unless ADS_ENABLED=1. It shows a single ad: a house ad
// (public/ads/house.json) or a sold one set in the AD_JSON variable, so it can be changed in
// Railway without a deploy. Kept deliberately plain:
// - no ad network, no script, no tracking pixel, no click counting;
// - the image must be one of our own files under /ads/, so showing the ad tells nobody else
//   that a phone looked at it;
// - only a short title and line of text, and a plain https (or mailto) link, opened with
//   rel="sponsored noopener".
// The app puts it at the bottom of the rig list and of a rig's page: never over the map or the
// Navigate button, never a pop-up.
import { readFileSync } from 'node:fs';

const on = (v) => /^(1|true|yes|on)$/i.test(String(v || '').trim());
const str = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '');

/** A clean ad, or null when it isn't fit to show. */
export function cleanAd(a) {
  if (!a || typeof a !== 'object') return null;
  const title = str(a.title, 60), text = str(a.text, 140), link = str(a.link, 300);
  if (!title || !/^(https:\/\/[^\s"'<>]+|mailto:[^\s"'<>]+)$/i.test(link)) return null;
  const image = str(a.image, 120);
  return {
    title, text, link,
    image: /^ads\/[a-z0-9._-]+\.(png|jpe?g|webp|svg)$/i.test(image) ? image : null,   // our own files only
    label: a.house ? 'GoToRig' : 'Ad',    // a sold ad always says so
    sponsor: str(a.sponsor, 60),
  };
}

/** The ad to show right now, or null (the default: ads are off). */
export function currentAd(env = process.env, houseFile = new URL('../public/ads/house.json', import.meta.url)) {
  if (!on(env.ADS_ENABLED)) return null;
  if (env.AD_JSON) {
    try { const sold = cleanAd(JSON.parse(env.AD_JSON)); if (sold) return sold; } catch { /* bad JSON: fall back to the house ad */ }
  }
  try { return cleanAd({ ...JSON.parse(readFileSync(houseFile, 'utf8')), house: true }); } catch { return null; }
}
