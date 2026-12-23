// Back up with email, no account: shared by the app and the server (server/restore.mjs).
//
// What is backed up: the saved sites (with their routes, notes and recorded drives), the map layers
// ticked on and the base map. That's all. The phone keeps everything as before; the email only links
// a copy on GoToRig's server so a new phone can get it back with a code or link sent to that email.
import { cleanSite } from './sites.js';
import { LAYERS } from './layers.js';
import { cleanWatchList } from './rigwatch.js';

export const PAYLOAD_VERSION = 1;
export const MAX_BYTES = 1_000_000;        // a backup this big holds hundreds of sites with recorded drives
export const MAX_SITES = 2000;
export const CODE_RE = /^\d{6}$/;
export const LINK_RE = /^[A-Za-z0-9_-]{32,64}$/;   // the one-time part of the emailed link
export const TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;  // a linked phone's own key (kept on the phone)

/** A tidy email address (lower case), or null. */
export function cleanEmail(v) {
  const s = String(v || '').trim().toLowerCase();
  if (s.length > 254 || s.length < 6) return null;
  return /^[^\s@<>"'(),;:\\[\]]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(s) ? s : null;
}

/** "tristan@example.ca" -> "t•••n@example.ca", to show which email this phone is linked to. */
export function maskEmail(email) {
  const [u, d] = String(email || '').split('@');
  if (!u || !d) return '';
  return (u.length <= 2 ? u[0] + '•' : u[0] + '•••' + u.at(-1)) + '@' + d;
}

/** "123 456", "123-456" -> "123456", or null. */
export function cleanCode(v) {
  const s = String(v ?? '').replace(/[\s-]/g, '');
  return CODE_RE.test(s) ? s : null;
}

/** What gets backed up, cleaned: { v, sites, layers, base }, or null when it isn't a backup. */
export function cleanPayload(p) {
  if (!p || typeof p !== 'object' || !Array.isArray(p.sites)) return null;
  const sites = p.sites.slice(0, MAX_SITES).map(cleanSite).filter(Boolean);
  const layers = {};
  if (p.layers && typeof p.layers === 'object') for (const k of LAYERS) if (typeof p.layers[k] === 'boolean') layers[k] = p.layers[k];
  return { v: PAYLOAD_VERSION, sites, layers, base: p.base === 'sat' ? 'sat' : 'map', watch: cleanWatchList(p.watch) };
}

/** The phone's own data as a backup. */
export function makePayload(sites, layers, base, watch = []) {
  return cleanPayload({ sites, layers, base, watch });
}
