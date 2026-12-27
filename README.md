# GoToRig

A free, fast rig locator and LSD / NTS converter for **Alberta and BC**, built only on public regulator data.

- **Find a rig**: search "Precision 309", "Ensign", an operator, or a licence/WA number. You see where it is, what it's doing,
  how fresh the report is, and earlier wells on the pad.
- **Find a location**: type an LSD (`15-31-42-6 W5`, `00/15-31-042-06W5/0`, `SE-31-42-6-W5`), a BC NTS location
  (`d-041-A/094-G-01`) or lat/lon.
- **What LSD am I in?** Tap the map, or tap the location button.
- **Navigate**: one tap opens Google Maps driving directions in the Google Maps app.
- **Works offline**: LSD/NTS conversion runs on the phone. The app shell, the grid, the last rig data and the map tiles you've viewed are cached.
  Install it from the browser menu ("Add to Home screen") and it behaves like an app.
- **Shareable links**: `…/#rig=PRECISION-309` or `…/#q=15-31-42-6 W5`. Text a link to the crew.
- **Forgiving search**: "PD 534", "pd534", "ovintiv 534", "ens 141" and small typos ("ovintive") all work. Field shorthand
  "<operator> E<number>" means Ensign: "Ovintiv E860" finds Ensign 860, and a bare "879" finds every rig 879. An exact rig number
  ranks first, and rigs that only contain the digits in a licence are dropped. Shorthand lives in `ALIASES` and `LETTER_PREFIX`
  in `public/search.js`.
- **My sites**: save any rig location, LSD or map spot with notes (gate codes, contacts, check-in). They're stored in this browser
  only (`localStorage`, key `rigs-sites-v1`). You can back up to or restore from a JSON file, and send a site to the crew as a link
  (`#share=…`). The whole site travels inside the link, so no server is needed.
- **Required routes**: each site can hold step-by-step directions ("right 60 km, then left 7 km to the cool road"), pasted or
  typed. Distances add up as an odometer. Tap the map to set a point on each turn, and **Navigate via my route** sends them to
  Google Maps as waypoints (Google takes up to 9, or 3 when it opens in a phone browser instead of the app).
- **Place pins for me** (🧭): reads directions written the way crews text them ("hwy 49 to BA road travel for 24.5km to
  Cabin rd. Turn right go past the plant…") and drives them along OpenStreetMap roads: stay on the road, count the km, take a
  turn on the stated side near that reading. Local nicknames (BA road, Cabin rd) don't need to be on any map; real names
  (Hwy 49, RR 115) add confidence. Every plausible reading is kept and the one that ends at the saved site wins. Pins go just
  past each turn so Google has to take that road; blank distances are filled in from the map (shown as ≈). It says when a
  turn can't be found (lease roads are often unmapped) or when the typed km disagree with the map. Roads come from OpenStreetMap
  through GoToRig's server (`server/roads.mjs`, `/api/roads`), which keeps each area's roads for 14 days in Postgres
  (`road_cache`, least-recently-used rows past `ROAD_CACHE_ROWS`, default 80, are dropped) so the next search nearby is quick.
  If the server can't help, the phone asks the free Overpass API itself (four mirrors, three rounds with a pause between, then
  a plain "busy, try again" message). Either way the answer is cached on the phone, so a re-run is instant.
  - Alberta's road map loads with OpenStreetMap from the start (numbered roads and named lease roads for the whole area);
    its unnamed lease roads load only around where a route stalls (`public/dirsearch.js`).
  - Named roads are signed, so they come first: "right on RR 92" turns at Range Road 92 even when the km point somewhere
    else, and the km only choose between roads with that number. If the map has no road by that number there, the turn
    the km point to is used and the notes say so. Frontage and service roads ("Highway 97 Frontage Road") are not the highway.
  - Km count along the current road from its turn: "From GP take Hwy 43 west 22 km" counts from where the shortest drive out
    of town meets Hwy 43 (the west end of 100 Ave), not from the nearest point of the highway (the bypass, 7 km north).
    The search for the next turn stays on that road. Short jogs (under 300 m) and short name changes (Road 219 through a
    piece called Road 212) are driven through.
  - Kilometres unless the sheet says miles. Shorthand: hiway, hwy43, rge rd, rng rd, twnshp, lft, rt, aprox, lse, kms.
    "Hwy 43 turns into Hwy 2" is a new name, not a turn.
  - Starts can be highway landmarks: "From the hwy 40 traffic circle" or "From Hwy 97 & Hwy 2" are found on the road map
    (the roundabout or junction nearest the site), with the place search as a fallback. "GP", "DC" and "FSJ" are towns.
  - "From", "out of", "outta", "leaving" all name the start. About 100 oilpatch towns in Alberta and northeast BC are built
    in (`TOWN_LIST` in `follow.js`, centres from OpenStreetMap), and a start typed as coordinates, an LSD or an NTS location
    is read on the phone, so the common starts need no place search (Nominatim, which refuses some networks).
  - A road named by its name ("Jack Fish Lake Road", the map's "Jackfish Lake Road") counts as signed, like a numbered
    one, when the map has a road called that.
  - "Continue straight on X for N km" is its own step and pin. Roundabouts count as one junction you drive straight through.
  - Local road names are matched to the map in `ROAD_ALIASES` (`public/follow.js`): Paul's Cut Across = Two Lakes Cut Across,
    the Pincher = Penny Pincher, Canfor = Canfor 2000 Rd, Gold Road = Gold Ck Rd.
  - Pasted text that stops mid-sentence ("…for 3km into") gets a "looks cut off" warning, and so do steps that don't fit.
  - When the best reading misses the site, only the pins that can still reach it are offered, with a note saying where the
    map runs out.
- **Long routes**: more than 9 pins are split into Google Maps legs ("Leg 1 of 3"), each ending on a pin.
- **Phone first**: built for 360–430 px screens and one hand. The Navigate button stays at the bottom of the panel, tap targets
  are at least 44 px, inputs are 16 px (no iOS zoom), and while the keyboard is up the results sit between the search box and
  the keyboard; it closes on Enter or as soon as you touch the results or the map. Rig data over 2 days old is flagged in amber.
- **Your rig moved**: a site saved from a rig remembers which well the rig was on. When the rig reports a new well, the app
  says so: a toast, "1 moved" on My sites, and a note on the site with **Show the new spot** / **Got it**.
- **Save route for offline**: on a site with pins, saves the street map along the route into its own cache, so the map draws
  with no signal. That's zoom 11–15, plus zoom 16 at each turn and the site, at most 700 tiles, along with the Alberta and BC grid.
  Satellite is not pre-fetched: Esri's terms don't allow offline saving outside ArcGIS, and OpenStreetMap's tile policy rules
  out bulk downloads at zoom 17+.
- **Lease road view** (🛣 on a saved site, `public/drive.js`): for the last part of the trip, off the highway. Your position
  on the lease roads layer (switched on while it's open), distance and direction to the site, a trip km counter, and the next
  typed turn by odometer (tap a step at that turn to set the km there). The screen stays on. **Record this drive** keeps the
  track, simplified to at most 600 points, with the site as a blue line; it is included in the site's share link, backups and
  the offline map, and stays on the phone otherwise. An unfinished recording survives a reload. A web page only gets your
  location while it's on screen, so this works with GoToRig in front, not behind Google Maps.
- **Find a site from directions**: paste written directions into the search bar ("north on Hwy 88 to km 226, right onto the
  lease road, km 20, km 35 bridge, left at km 41 ...") and the app follows them on the road map, the same way as **Place pins
  for me**, and saves where they end as a new site with the route. Lease-road km markers count as distances. If it needs more,
  a small card asks: where you're starting from (a town, a highway landmark, or 📍 Here), and how far before a turn when the
  directions only give a highway km post. Check the ★ on satellite; **Move the ★** fixes it.
  - A sheet written from the lease out ("From the lease right on RR 92 ... left on Hwy 43 back to GP") is spotted, and the
    card offers to flip it (roads in the other order, every left a right) before searching.
  - No ★ is saved when a step doesn't fit the map. The card shows the steps that fit as a red line and offers **Place the
    site**: tap the map, and the site is saved there with the pins that fit.
- **Site check-ins** (`public/checkin.js`, `server/checkins.mjs`): with location on, stopped for 2 minutes on or near a likely
  site (a rig on the list, a saved site, a well drilled but not completed), a small card asks "Is this an active site?":
  Drilling now, Completion or Unknown. One tap sends it, then an optional note for the next crew. Reports are "potential"
  until 3 different phones agree; the newest report wins for that spot; one nobody confirms within 10 days shows greyed
  out as unsure. Sites show a ring on the map (orange drilling, blue completion, dashed while unconfirmed) and a line in the
  rig, site or place card. A phone is told apart only by a random id it makes (kept as a hash); its location isn't kept.
  Notes are public, with links, emails and phone numbers taken out; the ops job lists them, and `OPS_HIDE_NOTES` takes one down.
- **Back up with email** (My sites; `public/restore.js`, `server/restore.mjs`, `server/mail.mjs`): no account and no
  password. Type an email, get a 6-digit code and a link (Resend), use either, and this phone is linked. A linked phone
  sends its saved sites (routes, notes, recorded drives) and map layer choices a few seconds after they change. On a new
  phone, do the same and everything comes back. Details below.
- **Map layers** (the **Layers** button, `public/layers.js`): tick what to show over the rigs. All off except the grid; choices
  are kept on the phone. Sources and licences: `docs/RESEARCH.md`.
  - **Land grid (LSD / NTS)**, from zoom 9 in (a small "Zoom in for the LSD grid" label at zoom 7–8): Alberta's ATS
    townships, sections and LSDs (Government of Alberta), and BC's grid from the BC Energy Regulator (`REFERENCE/GRID_EXT`,
    BCER Open Data Licence): Peace River Block townships, sections and quarters, and the NTS grid (map sheet, block, unit).
  - **Lease roads**: the Government of Alberta's access and facility roads and the BC Energy Regulator's oil and gas road
    permits, in one style. Both have far more lease roads than OpenStreetMap (Gold Ck Rd: ~90 km vs 2 km; a Montney sample in BC:
    102 of 224 km missing from OSM). When 🧭 can't fit a route on OpenStreetMap alone, it adds the province's roads (BC: not
    winter roads) and keeps the better result. Roads OSM already has are skipped, but their Alberta names are kept
    (`public/abroads.js`, `public/bcroads.js`).
  - **Wells** (Alberta GeoView, BCER), with big green dots on wells drilled in the last 12 months with no completion on
    record (a daily list on GoToRig's server, `server/newwells.mjs`; Alberta's from GeoView, or from AER's monthly ST37 list
    when GeoView doesn't answer, and each province keeps its old dots if its source is down). Tap a well for its pad: licence, operator, status, and in
    BC spud / rig release / completion dates.
  - **Facilities** (batteries, compressors, plants…; Alberta GeoView, BCER): red outline where the record lists sour gas (H₂S).
  - **GoToRig's own copy of the wells and facilities** (`server/energy.mjs`), so a government map server outage doesn't blank
    the map (AER's GeoView was down for days at Christmas 2026). The ingest service keeps every well licence and facility in
    Postgres: Alberta from AER's ST37 well list and ST102 facility shapefile (monthly files, checked daily), BC from the
    regulator's services (daily). The app draws the dots from it by map square (`/api/energy/<well|fac>/<cy>/<cx>`), in the
    same style, with the governments' own pictures on top when they answer; a tap uses the copy for a province whose service
    is down (`/api/energy/at`). Nothing is deleted: `energy_changes` keeps every addition, change (the fields, before and
    after), removal and return after the first fill, and `energy_runs` each refresh. About 715,000 sites, 330 MB.
    **AER data is free for non-commercial use with the AER named; commercial redistribution needs AER's written permission,
    so keep wells and facilities free if Pro or ads are ever turned on, or ask AER first.**
  - **GoToRig's own copy of the lease roads** (`server/leaseroads.mjs`): Alberta's access and facility roads (about 1.08
    million lines) and BC's oil and gas roads (about 10,500), kept in Postgres by the ingest service. Alberta's are taken in
    steps of up to 20 minutes a run (the first copy took about 4 minutes locally, 273 MB; a new copy of an unchanged
    service takes about a minute and writes nothing), again only when the service's count or newest edit
    changes (checked daily) or every 6 months; BC's weekly. The map draws them by square (`/api/roads/<cy>/<cx>`) under the
    governments' pictures, and the directions search reads them (`/api/roads/in`), asking the governments only until the
    first copy is in. A line's id is a hash of what it is, so the history (`energy_changes`, kind `road`) shows lines added,
    removed and back. Open Government Licence – Alberta and the BCER Open Data Licence both allow this with attribution.
  - **GoToRig's own copy of the land grid** (`server/gridcopy.mjs`, `public/landgrid.js`): Alberta's townships and sections
    (ATS) and BC's Peace River Block townships and sections and NTS blocks (BCER), about 280,000 outlines, 92 MB. Quarters,
    LSDs, NTS units and quarter units are split from them: a section's outline has a point at every LSD corner, a block's at
    every quarter-unit corner, so they land where the governments' grids put them (part sections at a meridian or the
    border are drawn as outlines only). Checked weekly, taken again only when a layer changes (a full copy takes about a
    minute; an unchanged one writes nothing). The map draws it under the governments' pictures in their colours, and its
    own labels only for a province whose grid service isn't answering; zoomed out it asks for townships and NTS blocks in
    1° × 2° squares (`/api/grid/t/<cy>/<cx>`), zoomed in for everything in a small square (`/api/grid/<cy>/<cx>`), and a
    route saved for offline keeps its squares. History in `energy_changes` (kind `grid`).
  - **Every copy's runs are on record** in `energy_runs`, the failed ones too (with the error), so the history shows when a
    government source was down; each ingest run's whole log is kept in `ingest_runs`.
  - **Fuel stops** (UFA, Co-op and cardlocks marked), **pullouts and rest stops** (with BC's highway rest areas) and **places to
    stay**: OpenStreetMap, refreshed weekly, sent by map square (`server/places.mjs`).
  - Each province's map pictures are only asked for on its side of the border, and nothing loads for a layer that's off.
- **Clusters**: crowded rigs show as one numbered bubble (Leaflet.markercluster) until zoom 10, where names appear.
- **Link previews**: on the GoToRig server, Share sends `/r/<rig>` and `/s/?t=…#share=…` links, which show a preview card in
  chats and then open the app. A site's notes and route stay in the `#share=` part, which browsers never send to a server.
- **Crew corrections**: "📍 Rig is somewhere else?" (tap the real spot on the map) and "🗣 Teach a road nickname" (in the route
  editor). Corrections are stored as pending and change nothing until someone approves them with `npm run review` (see below).
  There's no account and no IP is stored. A hidden field, a daily limit and Cloudflare Turnstile keep bots out. Turnstile
  runs only when `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET` are set.
- **Refresh data**: fetches the newest published `rigs.json` and app version. Browsers can't fetch the regulators' files directly
  (no CORS), so new data appears after the next publish.
- **Talk instead of type** (`public/dictate.js`): a mic button in every free-text box (search, site name and notes,
  route steps, the cards, the forms). Tap it and talk; the words go in after what is already typed, and the app treats
  them like typing. It uses the phone's own speech to text (free), so the sound goes to whoever runs that (Google on
  Android, Apple on iPhone), as with the keyboard's mic. Phones without it get no button; typing always works. Boxes
  for emails, codes, numbers and the Pro key get no mic (mark one `data-nomic` to leave it out).
- **Pop-ups that get out of the way** (`public/flick.js`): every card (check-in, directions, "Were the directions
  right?") flicks away up or sideways and closes with a tap outside it, same as ×. Once something is typed in a card a
  stray tap won't throw it away, and a running search isn't cancelled by a map tap. The sign-up strip flicks away too.
  The bottom panel flicks down to just its handle; tap or drag the handle to bring it back.

## How it works

```
public/            static site (no framework, no build step)
  index.html  app.js  style.css  sw.js
  geo.js           DLS + NTS engine (shared with the Node scripts)
  search.js        rig search: aliases, typo tolerance, ranking
  sites.js         My sites: storage, share links, directions parsing, Google waypoints and legs
  follow.js        directions -> pins: road graph from OpenStreetMap, beam search over the steps
  dirsearch.js     loads the roads for a route (OSM + Alberta + BC) and follows the steps on them
  abroads.js       Alberta access roads: overlay, fetch, merge into the OSM road set
  alerts.js        "your rig moved" for saved sites
  offline.js       map tiles along a route, saved for offline
  drive.js         Lease road view: GPS fixes -> recorded drive (encoded polyline), trip odometer, next turn
  checkin.js       site check-ins: status rules (3 phones, 10 days), stopped-near-a-site, note cleaning
  dictate.js       talk instead of type: a mic in every text box (the phone's own speech to text)
  flick.js         pop-ups that flick away or close with a tap outside
  energy.js        the map squares of GoToRig's well and facility copy (shared with the server)
  restore.js       back up with email: what's backed up, cleaned; email and code checks
  fresh.js         freshness score and "probably moved"
  aliases.js       road, rig and operator nicknames (built-in + from the server)
  vendor/          Leaflet 1.9.4, Leaflet.markercluster 1.5.3 (both MIT)
  data/rigs.json           built by scripts/build-data.mjs
  data/dls-townships.json  built by scripts/build-grid.mjs
server/            GoToRig server (Node + Postgres): static files, /api/*, link previews
  index.mjs  db.mjs  ingest.mjs (4x a day)  suggest.mjs  review.mjs  roads.mjs (road cache for route searches)
  energy.mjs zipread.mjs (well and facility copy)  copyfill.mjs (taking a map service's copy, in steps, with history)
  leaseroads.mjs (lease road copy)  gridcopy.mjs (land grid copy)
scripts/
  build-data.mjs   AER ST49 + ST1, BCER rig list + well layer  →  rigs.json   (~15 s)
  build-grid.mjs   Alberta ATS v4.1 townships  →  dls-townships.json      (rarely)
test/geo.test.mjs       checks the converters against official government coordinates
test/features.test.mjs  search ranking, directions parsing, share links, site storage
test/server.test.mjs    freshness, aliases, the server with no database (fallbacks, previews, limits)
test/extras.test.mjs    moved alerts, offline tiles, Alberta road merge (real roads for Excalibur 11), corrections
test/drive.test.mjs     Lease road view: polyline, simplifying, recording rules, the track in sites and share links, reloads
test/checkin.test.mjs   check-in status rules, what the server takes, finding a site from directions
test/energy.test.mjs    the well and facility copy: AER's spreadsheet zip and shapefile read with no packages, rows to sites, changes over time, squares
test/leaseroads.test.mjs  the lease road copy: line format, service answers to rows, a fill in steps across runs, history, the thin-list guard
test/landgrid.test.mjs  the land grid copy: sections into quarters and LSDs and blocks into units as the governments number them, big squares, a fill with history and failed runs
test/ux.test.mjs        which boxes get a mic, spoken words into a box, what counts as a flick or a tap
test/restore.test.mjs   email backup: what's backed up, the email, sending through Resend (no database needed)
test/dirsearch.test.mjs finding a site from directions: shorthand, miles, reversed sheets, named roads first, km from the
                        highway turn (fixture: OSM roads west of Grande Prairie along Hwy 43), frontage roads, the Road 219
                        jog, the road cache
test/follow.test.mjs    auto-pins on real roads (fixtures: OSM roads east of Dawson Creek, a real crew route to 16-18-077-10 W6;
                        south of Grande Prairie, crew routes to Excalibur 11 and Ensign 879, fetched with the app's own queries)
```

Data sources, formats and accuracy numbers are in [docs/RESEARCH.md](docs/RESEARCH.md).

## Run locally

Needs Node 20+.

```sh
npm install
npm run data     # fetch today's rig activity into public/data/rigs.json
npm start        # http://localhost:8080 (with no DATABASE_URL it serves the bundled rigs.json)
npm test         # all tests, no network needed
```

## GoToRig on Railway

Live at **https://gotorig.ca** (also https://gotorig.up.railway.app). Railway project `gotorig`:

- **web**: runs `npm start` (`server/index.mjs`), with deploy check `/api/ready`. The build runs `npm test`, so a
  failing test stops the deploy and the old version keeps running.
- **ingest**: runs `npm run ingest` on cron `15 1,8,13,17 * * *` (UTC). It loads AER ST49 + ST1 and BCER into Postgres.
- **Postgres**: private, with no public address; only services in the project can reach it.
- **ops**: runs `npm run ops` (`server/ops.mjs`) on cron `30 10 * * *` (UTC, daily). It's the housekeeping job, and it
  runs inside the project so it reaches the database over the private network. Each run:
  1. Carries out the review decisions in its `OPS_REVIEW` variable, e.g. `reject 3, approve 5`. A correction already
     decided is left alone, so a repeat run changes nothing.
  2. Lists the corrections still waiting, in the ops service's logs.
  3. Saves a backup of what can't be rebuilt (nicknames, corrections, approved rig spots, the licence memory) to the
     **backups** bucket as `backups/gotorig-YYYY-MM-DD.json`. Rig positions rebuild themselves at the next update, and
     Railway's own volume backups need the Pro plan.
- `/api/health` answers 503 when the last two updates failed, or nothing good has come in for 18 hours. Point any uptime
  monitor at it. A failed **ingest** or **ops** run also shows as a failed deployment in Railway, which emails the account
  owner.

Deploys come from GitHub: web, ingest and ops all follow `main`. Push to main and Railway builds (tests first). If a push
doesn't start a build, check that the Railway GitHub app can see `Novixel/rigs`. Until then, reconnecting a service's
source in Railway builds the latest `main`.

**Reviewing crew corrections:**
1. Railway → ops → Logs shows what's waiting, with numbers.
2. Set ops' `OPS_REVIEW` variable to your decisions, e.g. `approve 4, reject 5`.
3. ops → Run now, then read the result in its logs.
4. Clear `OPS_REVIEW` afterwards.

A backup file can be put back with `npm run backup -- restore <file>`, run from inside the project (download it from the
bucket first).

### Security and search engines

`server/web.mjs` sets the headers every response carries:
- A Content-Security-Policy that lists the only outside addresses the app uses: map tiles, road data, Turnstile and
  Cloudflare Web Analytics (`static.cloudflareinsights.com`, the cookieless visit counter Cloudflare adds to the page).
  Any other script a proxy or extension tries to add is blocked. No Google tag, no ad networks.
- HSTS, `X-Frame-Options: DENY`, nosniff, and a Permissions-Policy that allows location only for GoToRig itself.

The per-address limits (corrections, sign-ups, Pro keys) believe `CF-Connecting-IP` only when the request really came
through Cloudflare's servers, so nobody can dodge them by sending that header straight to Railway. The sign-up form
gives the same answer whether or not an address is already on the list. `/api/health` shows no error text; the
details stay in the ingest logs.

For search engines:
- `/robots.txt` and `/sitemap.xml` (the home page plus a page per rig, rebuilt from the current list).
- A title, description, canonical address and social preview (`public/icons/social.png`, 1200×630) on every page,
  and schema.org `WebApplication` data on the home page.
- Every rig has its own address, `gotorig.ca/r/<id>`, e.g. https://gotorig.ca/r/ENSIGN-879. It's the app itself,
  opened on that rig, with the rig's name, operator, location and last report in the title and opening text, so
  "Ensign 879 location" can find it. A rig that has left the list answers 404 (noindex) and opens the list.
- `gotorig.up.railway.app` sends people to `gotorig.ca` (the API still answers there), so search engines see one site.
- Shared site cards (`/s/`) are marked noindex.

**Settings that only the Cloudflare dashboard can change** (gotorig.ca's DNS is on Cloudflare, proxied):
1. **Web Analytics is on, on purpose.** Cloudflare adds its cookieless beacon to each page; the CSP allows it and the
   app's Privacy section (`gotorig.ca/#privacy`) says so. If it's ever turned off, nothing needs changing here.
2. **Caching → Browser Cache TTL → "Respect Existing Headers".** Cloudflare currently sends `max-age=14400` (4 h) for
   .js and .css, overriding GoToRig's `no-cache`, so a phone can mix old and new files for a few hours after a deploy.
3. **Add a `www` DNS record** (CNAME `www` → the target Railway shows for www.gotorig.ca). www.gotorig.ca doesn't
   resolve today.
4. Optional: Network Error Logging (the `NEL`/`Report-To` headers) is Cloudflare's own and can be left on or turned off.
5. Optional: Cloudflare's managed robots.txt adds its "content signals" text above GoToRig's robots.txt. That's fine
   either way.

Then add the site to Google Search Console (a DNS TXT record proves ownership, so no tag on the page) and submit
`https://gotorig.ca/sitemap.xml`.

### Back up with email (off until set up)

Everything stays on the phone as before. The email only links a copy on the server, so a new phone can get it back.

1. My sites → **Back up with email** → type an email → **Send me a code**. The email (from Resend) has a 6-digit code and
   a link, good once for 30 minutes. Type the code or tap the link on that phone. On an iPhone with GoToRig on the home
   screen, type the code: links open in Safari, which keeps its own storage.
2. The phone is linked: it sends its saved sites (with routes, notes and recorded drives), the map layers ticked on and the
   base map, 8 seconds after any change, and again when it gets signal back. Only the newest copy is kept (1 MB at most).
3. On a new phone, do the same with the same email. The copy comes back, sites merge (the newer edit of each wins), the
   map layers are set the same, and that phone is linked too. If two linked phones save at once, the second one merges
   the first one's copy before saving, so neither loses sites. A site deleted on one phone can come back that way.
4. **Stop and delete the backup** (My sites) deletes the copy and unlinks every phone on it. The sites stay on the phone.

What the server keeps: the copy, and an HMAC of the email (with `RESTORE_SECRET`), never the address. The address is
used to send the code at the moment it's typed, and that's all. Codes, links and phone keys are stored as hashes.
Limits: 5 codes a day per email, 5 wrong tries per code, and per connection 10 code requests, 30 checks and 600 saves
a day. The ops job deletes used-up codes and any backup nobody has saved or restored for 2 years. Backups are in the
daily database backup.

Web service variables (it's off until all are set and the database is up):

| Variable | What it does |
| --- | --- |
| `RESEND_API_KEY` | Resend's API key (`re_…`). Set it in Railway only, never in the repo |
| `RESTORE_SECRET` | 16+ random characters for the email hashes. **Changing it orphans every backup** |
| `MAIL_FROM` | Who it's from, default `GoToRig <backup@gotorig.ca>`. The domain must be verified in Resend |
| `MAIL_REPLY_TO` | Where replies go, default `novixel@novixel.ca` |

To check an email arrives and looks right: `RESEND_API_KEY=re_… node scripts/send-test-restore-email.mjs you@example.ca`
(a made-up code, so its link can't link a phone).

Email only: there is no text-message option. SMS costs money for every message (with a service like Twilio, around a cent a text plus
a monthly phone number).

### The launch supporter bar (on)

For the launch there's a slim bar across the very top: "GoToRig is free. Be one of the first to hear when it launches",
with a **Sign up** button and a ✕. It isn't a pop-up. The map, search box and panel all move down below it, so it covers
nothing, and it hides while the keyboard is up. Closing it is remembered on that phone; the rig list then shows a quiet
"Get GoToRig launch news" button instead. Signing up also hides it for good (`server/supporter.mjs`).

- **Turn it off:** set `SUPPORTER_BAR=off` on the web service. The bar, the sign-up page and `/api/signup` all go away;
  the addresses already collected stay in the database.
- **Donate button:** hidden until the web service has `DONATE_URL` set to an `https://` link (for example a Stripe
  Payment Link, Ko-fi or PayPal.Me). It then shows in the bar and on the sign-up page.
- **Where the emails go:** the `signups` table in Postgres (address and date, nothing else: no IP, no device, no
  tracking). Each daily ops run logs how many there are, writes the list to the backups bucket as
  `exports/signups.csv`, and includes it in the nightly backup.
- **Taking someone off:** put their address in ops' `OPS_FORGET` variable (comma-separated), run ops, then clear it.
  The sign-up page promises that a reply to any email gets someone removed.
- Sign-ups are limited to 6 a day per connection (counted in memory with a salted hash, never stored) and use the same
  bot check as corrections when Turnstile is set up.

### GoToRig Pro, tips and local deal spots (all off)

The two money ideas from the rig-app comparison are built in but **off**. Rig search, LSD/NTS lookup, Navigate and
My sites stay free whatever is set (`server/money.mjs`, `public/deals.js`). Nothing takes payments, and nothing tracks.

**GoToRig Pro** is paid once, with no subscription. It takes the ads off (the ad slot, deal spots and the Railway card,
plus the launch-news bar) and opens every extra listed in `PRO_FEATURES`. Web service variables:

| Variable | What it does |
| --- | --- |
| `PRO_ENABLED=on` | Shows the Pro page (`gotorig.ca/#pro`) and a small "GoToRig Pro" link in the footer |
| `PRO_PRICE` | The one-time price shown, CAD. **14.99 when unset: a placeholder, no price has been decided** |
| `PRO_CHECKOUT_URL` | The "Get Pro" button, e.g. a Stripe Payment Link (one-time price). Unset: the page says Pro isn't for sale yet |
| `PRO_FEATURES` | Which extras need Pro: any of `offline,alerts,cards,roads`. **Empty by default, so turning Pro on takes nothing away** |
| `PRO_SECRET` | Signs Pro keys (16+ characters). The ops service needs the same value |
| `PRO_REVOKED` | Key ids to stop accepting (after a refund, or a key posted online) |

The extras: `offline` (save a route's map for no signal), `alerts` (rig-move alerts), `cards` (sending a site card;
opening one someone sent stays free), `roads` (the Lease roads map layer; the route follower still uses the roads for
everyone). A locked extra shows a small "Pro" tag that opens the Pro page. It's never a pop-up.

There are no accounts. Someone pays through the checkout link, and you send them a Pro key:
1. Set ops' `OPS_PRO_ISSUE=1` (how many keys), then ops → Run now.
2. Copy the key and its link from ops' logs (`GTR-…`), and clear `OPS_PRO_ISSUE`.
3. Email the link: `https://gotorig.ca/#pro=GTR-…` turns Pro on with one tap.

Keys never run out, and the same key works on a new phone. The phone checks the key once (`POST /api/pro/check`),
remembers it, and checks again about once a week when online, so a key added to `PRO_REVOKED` stops working.
Only wrong keys count toward a limit of 10 a day per connection, so a camp sharing one connection isn't locked out.
A phone that has paid keeps Pro even if `PRO_ENABLED` is later turned off.

**Tips** (any amount, with an optional feature idea). Deliberately hard to find: no bar, prompt or reminder, only a
small "Leave a tip" link at the bottom of the Pro page, a "Tip" link in the footer's fine print, and `gotorig.ca/#tip`.

- `TIP_URL` (web service): the tip link, e.g. a Stripe Payment Link set to "customers choose what to pay" with a
  $1 minimum. Unset: no tip links anywhere.
- The tip page has an optional box, "Something you'd like GoToRig to do?" (500 characters; links, emails and phone
  numbers are taken out). Tapping "Tip GoToRig" sends the idea (`POST /api/ideas`, 10 a day per connection) and opens
  the tip link. The idea is stored with a reference like `idea-k3x9q2ab`, which also goes on a Stripe link as
  `client_reference_id`, so a tip and its idea can be matched in Stripe. An idea is saved even if the tip isn't finished.
- Ideas are never shown in the app. The ops job prints the latest 30 in its logs, and they're in the daily backup.
- `DONATE_URL` (the launch bar's ♥ Donate button) is separate and much more visible. Leave it unset to keep tipping quiet.

**Local deal spots** ($49 to $99 per area per month, sold by hand). Web service variables:

- `DEALS_ENABLED=on` shows them.
- `DEALS_JSON` holds the deals, and can be changed in Railway without a deploy:
  `[{"id":"gp-boots","area":"grande-prairie","category":"boots","shop":"Peace Country Boots","title":"20% off insulated boots","text":"This week, show the app at the till","link":"https://…","until":"2027-02-28"}]`
  - `area`: one of the towns in `public/deals.js` (Grande Prairie, Dawson Creek, Fort St. John, Fort Nelson,
    Peace River, High Level, Slave Lake, Whitecourt, Edson, Drayton Valley, Red Deer, Calgary, Medicine Hat,
    Lloydminster, Bonnyville, Fort McMurray), each covering about 100 km.
  - `category`: workwear, boots, tools, safety, tires, parts, fuel, hotel, camp or food.
  - `link`: https, `tel:` or `mailto:`. `image` (optional) goes in `public/deals/`.
  - `from` / `until` (optional) are dates.

One card shows, marked "Sponsored · Deal near Grande Prairie", below a rig's details or at the bottom of the rig list.
It is never on the map or the Navigate bar. When it shows, it takes the ad slot's place, so there's never more than one.
The whole list comes down with the app's settings and the phone picks the deal for the area on its own screen, so
nothing about where anyone is goes to the server or the shop. When an area has several deals, they take turns by day.
There are no clicks or views to report to a shop, because none are counted.

### The ad slot (off)

There's one small ad slot, at the bottom of the rig list and of a rig's page. It is never over the map or the Navigate bar,
and never a pop-up. It is **off** unless the web service has `ADS_ENABLED=1`. When on, it shows:

- the house ad in `public/ads/house.json` (it asks workwear and gear sellers to get in touch at `ads@gotorig.ca`; set that
  address up, or change the link, before turning ads on), or
- a sold ad from the `AD_JSON` variable, which you can change in Railway without a deploy, for example:
  `{"title":"Winter FR coveralls 20% off","text":"At the Grande Prairie store","link":"https://…","image":"ads/fr-gear.webp","sponsor":"…"}`.
  Put the image in `public/ads/` (56×56 px shown, so 112×112 for sharp phones).

There's no ad network, no script and no click counting. The image must be one of our own files, so showing an ad tells no
one else that a phone looked at it. A sold ad is always labelled "Ad", and the link opens with `rel="sponsored"`
(`server/ads.mjs`).

## The old static copy (novixel.ca/rigs, GitHub Pages)

**https://novixel.ca/rigs/** is the original static app: repo `Novixel/rigs`, branch `gh-pages`, under the
`novixel.github.io` custom domain. It still runs the old version and is left as it is while GoToRig is in beta.

When GoToRig takes over, `npm run publish:pages` replaces that branch with `pages-redirect/`. The redirect page:

- sends visitors to https://gotorig.ca, keeping `#rig=` / `#q=` / `#share=` links working;
- brings their saved sites with them once, in the link's `#import=` part (each website has its own browser storage);
- clears the old app's offline copy from their phone. It removes only the `rigs-*` caches, since novixel.ca is shared with
  other apps.

`.github/workflows/deploy.yml` (Pages from Actions) is from the static days. It is blocked by the account's billing lock and
not needed any more. Remove it, or don't switch Pages back to Actions, or it would publish `public/` over the redirect.

## Caveats

Rig positions come from regulator activity reports, not GPS. They can lag a day or more, and a rig whose last
report is weeks old may have moved (markers are grey after 10 days). About 16% of Alberta rigs
currently show the bottom-hole LSD because the surface location isn't published yet. The app says so when that happens.
Lease roads are often missing from Google Maps. Confirm directions with the site.
