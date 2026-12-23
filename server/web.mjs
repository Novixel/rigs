// What every GoToRig response carries (security headers), who is asking (for the rate limits), and
// the pages search engines read: robots.txt, sitemap.xml and one real page per rig (/r/<id>).
//
// No Google tag, no ad networks, no tracking. The one outside script allowed is Cloudflare Web Analytics
// (cookieless visit counts, added by Cloudflare's proxy and named in the app's privacy section). The
// Content-Security-Policy stops any other third-party script being slipped into the page.

export const SITE = 'https://gotorig.ca';

// Every outside address the app really uses: map tiles (OpenStreetMap, Esri satellite, the Alberta
// township grid and access roads, wells), road data for the route follower (Overpass mirrors, Nominatim),
// Cloudflare Turnstile (the bot check on forms, only when it's set up), and Cloudflare Web Analytics.
// Wells layer: the Government of Alberta's energy map service (GeoView) and the BC Energy Regulator's.
const WELLS = 'https://gis.energy.gov.ab.ca https://geoweb-ags.bc-er.ca';
const TILES = `https://tile.openstreetmap.org https://server.arcgisonline.com https://geospatial.alberta.ca ${WELLS}`;
const ROAD_DATA = 'https://overpass-api.de https://overpass.kumi.systems https://maps.mail.ru https://overpass.private.coffee https://nominatim.openstreetmap.org';
const TURNSTILE = 'https://challenges.cloudflare.com';
export const CF_ANALYTICS = 'https://static.cloudflareinsights.com';   // the script; it reports to /cdn-cgi/rum (same site)
const CF_ANALYTICS_REPORT = 'https://cloudflareinsights.com';           // where it reports if not proxied
export const CSP = [
  "default-src 'self'",
  `script-src 'self' ${TURNSTILE} ${CF_ANALYTICS}`,
  "style-src 'self' 'unsafe-inline'",   // the app sets a few style="" attributes when it draws
  `img-src 'self' data: blob: ${TILES}`,
  `connect-src 'self' ${TILES} ${ROAD_DATA} ${CF_ANALYTICS_REPORT}`,   // the service worker saves tiles for offline
  `frame-src ${TURNSTILE}`,
  "worker-src 'self'", "manifest-src 'self'", "font-src 'self'", "object-src 'none'",
  "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'", 'upgrade-insecure-requests',
].join('; ');

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'geolocation=(self), camera=(), microphone=(), payment=(), usb=(), browsing-topics=()',
  'Content-Security-Policy': CSP,
};

// ------------------------------------------------------------------ who is asking
// Railway puts the address that connected in X-Real-IP. Behind Cloudflare that's a Cloudflare
// server, and the visitor is in CF-Connecting-IP. Anyone can send CF-Connecting-IP straight to
// Railway, so it only counts when the connection really came from Cloudflare.
// https://www.cloudflare.com/ips-v4 and /ips-v6 (checked Dec 2026)
const CF_V4 = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18',
  '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14',
  '172.64.0.0/13', '131.0.72.0/22'];
const CF_V6 = ['2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'];

function v4(ip) {
  const p = String(ip).split('.');
  if (p.length !== 4 || p.some((x) => !/^\d{1,3}$/.test(x) || +x > 255)) return null;
  return p.reduce((n, x) => n * 256 + +x, 0);
}
function v6(ip) {
  let s = String(ip).toLowerCase();
  if (!/^[0-9a-f:]+$/.test(s) || (s.match(/::/g) || []).length > 1) return null;
  const [head, tail] = s.includes('::') ? s.split('::') : [s, null];
  const a = head ? head.split(':') : [], b = tail ? tail.split(':') : [];
  const groups = tail === null ? a : [...a, ...Array(8 - a.length - b.length).fill('0'), ...b];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.reduce((n, g) => (n << 16n) + BigInt(parseInt(g, 16)), 0n);
}
/** Is this address one of Cloudflare's? */
export function isCloudflare(ip) {
  const s = String(ip || '').trim().replace(/^::ffff:/i, '');
  const n4 = v4(s);
  if (n4 != null) return CF_V4.some((c) => { const [base, bits] = c.split('/'); const m = 2 ** (32 - +bits); return Math.floor(n4 / m) === Math.floor(v4(base) / m); });
  const n6 = v6(s);
  if (n6 == null) return false;
  return CF_V6.some((c) => { const [base, bits] = c.split('/'); const shift = BigInt(128 - +bits); return (n6 >> shift) === (v6(base) >> shift); });
}
/** The visitor's address, for the per-address limits (hashed, never stored). */
export function clientIp(req) {
  const h = req.headers || {};
  const peer = String(h['x-real-ip'] || req.socket?.remoteAddress || '').split(',')[0].trim().replace(/^::ffff:/i, '');
  const cf = String(h['cf-connecting-ip'] || '').trim();
  return cf && isCloudflare(peer) ? cf : peer;
}

// ------------------------------------------------------------------ search engines
export const ROBOTS = `User-agent: *
Allow: /
Disallow: /api/

Sitemap: ${SITE}/sitemap.xml
`;

const xml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const day = (d) => (/^\d{4}-\d{2}-\d{2}/.test(String(d || '')) ? String(d).slice(0, 10) : null);

/** sitemap.xml: the home page and a page for each rig on the current list. */
export function sitemapXml(rigs, generated) {
  const urls = [`  <url><loc>${SITE}/</loc>${day(generated) ? `<lastmod>${day(generated)}</lastmod>` : ''}<changefreq>hourly</changefreq><priority>1.0</priority></url>`];
  const seen = new Set();
  for (const r of rigs || []) {
    if (!r?.id || seen.has(r.id)) continue;
    seen.add(r.id);
    urls.push(`  <url><loc>${SITE}/r/${xml(encodeURIComponent(r.id))}</loc>${day(r.date) ? `<lastmod>${day(r.date)}</lastmod>` : ''}<changefreq>daily</changefreq></url>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

const attr = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const company = (s) => String(s || '').replace(/\b(inc|ltd|ulc|corp|corporation|limited)\b\.?/gi, '').replace(/\s+/g, ' ').trim();
const when = (d) => { const t = Date.parse(d); return Number.isFinite(t) ? new Date(t).toLocaleDateString('en-CA', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'America/Edmonton' }) : ''; };
const PROV = { AB: 'Alberta', BC: 'British Columbia' };

/** The <head> tags that say what a page is (between <!--seo--> and <!--/seo--> in index.html). */
export function seoHead({ title, desc, url, noindex = false }) {
  return `<!--seo-->
  <title>${attr(title)}</title>
  <meta name="description" content="${attr(desc)}">
  <link rel="canonical" href="${attr(url)}">${noindex ? '\n  <meta name="robots" content="noindex">' : ''}
  <meta property="og:site_name" content="GoToRig">
  <meta property="og:type" content="website">
  <meta property="og:url" content="${attr(url)}">
  <meta property="og:title" content="${attr(title)}">
  <meta property="og:description" content="${attr(desc)}">
  <meta property="og:image" content="${SITE}/icons/social.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="GoToRig: find drilling rigs in Alberta and BC">
  <meta property="og:locale" content="en_CA">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${attr(title)}">
  <meta name="twitter:description" content="${attr(desc)}">
  <meta name="twitter:image" content="${SITE}/icons/social.png">
  <!--/seo-->`;
}

/** What /r/<id> says about a rig, for its title, description and the text shown before the map loads. */
export function rigSeo(r) {
  const op = company(r.operator);
  const prov = PROV[r.prov] || 'Alberta and BC';
  const age = r.fresh && Number.isFinite(r.fresh.ageDays) ? Math.round(r.fresh.ageDays) : null;
  const status = [r.activity, when(r.date) && `reported ${when(r.date)}`].filter(Boolean).join(', ');
  const title = `${r.name}${op ? ` · ${op}` : ''}: rig location${r.loc ? ` ${r.loc}` : ''} | GoToRig`;
  const desc = `Where is ${r.name}? ${r.loc ? `At ${r.loc}` : 'Location'} in ${prov}${op ? ` for ${op}` : ''}${status ? ` (${status}${age != null ? `, ${age} d ago` : ''})` : ''}`
    + `${r.fresh?.probablyMoved ? '. It has probably moved since' : ''}. Map, directions and LSD lookup on GoToRig, free.`;
  const intro = `<div class="card intro">
        <h1>${attr(r.name)}</h1>
        <p class="lead">${[op && attr(op), r.loc && attr(r.loc), prov].filter(Boolean).join(' · ')}</p>
        <p>${status ? `${attr(status)}.` : ''}${r.fresh?.probablyMoved ? ' It has probably moved since; check with the site before you drive.' : ''}
          ${r.well ? `Well: ${attr(r.well)}.` : ''} Position from ${r.prov === 'BC' ? 'BC Energy Regulator' : 'Alberta Energy Regulator'} reports, not GPS.</p>
        <p><a href="/#rig=${attr(encodeURIComponent(r.id))}">Open ${attr(r.name)} on the map</a></p>
      </div>`;
  return { title, desc, intro };
}

/** index.html with another <head> block and opening text in the panel. */
export function appPage(indexHtml, { head, intro }) {
  let html = indexHtml.replace(/<!--seo-->[\s\S]*?<!--\/seo-->/, head);
  if (intro != null) html = html.replace(/<!--intro-->[\s\S]*?<!--\/intro-->/, `<!--intro-->${intro}<!--/intro-->`);
  return html.replace(/<!--ld-->[\s\S]*?<!--\/ld-->/, '');   // the site's structured data stays on the home page
}
