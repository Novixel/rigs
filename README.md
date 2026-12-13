# Where Is This Rig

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

## How it works

```
public/            static site (no framework, no build step)
  index.html  app.js  style.css  sw.js
  geo.js           DLS + NTS engine (shared with the Node scripts)
  data/rigs.json           built by scripts/build-data.mjs
  data/dls-townships.json  built by scripts/build-grid.mjs
scripts/
  build-data.mjs   AER ST49 + ST1, BCER rig list + well layer  →  rigs.json   (~15 s)
  build-grid.mjs   Alberta ATS v4.1 townships  →  dls-townships.json      (rarely)
test/geo.test.mjs  checks the converters against official government coordinates
```

Data sources, formats and accuracy numbers are in [docs/RESEARCH.md](docs/RESEARCH.md).

## Run locally

Needs Node 20+. There are no dependencies to install.

```sh
npm run data     # fetch today's rig activity
npm start        # http://localhost:8080
npm test         # converter accuracy tests
```

## Deploy (free)

Live at **https://novixel.ca/rigs/**: GitHub repo `Novixel/rigs`, served as a GitHub Pages project site under
the `novixel.github.io` custom domain. All paths in the app are relative, so it works from any subfolder.

`.github/workflows/deploy.yml` runs daily at 16:37 UTC, after AER (~00:00 and ~07:00 UTC) and BC (~16:00 UTC)
have published. It also runs on every push and on demand from the Actions tab. It tests, rebuilds `rigs.json`, commits it
(that gives a day-by-day rig history and stops GitHub from disabling the schedule after 60 quiet days), and
deploys `public/`. One-time setup: **Settings → Pages → Source: GitHub Actions**.

**Current state (2026-12-13):** GitHub Actions is blocked on the account by a billing lock, so Pages is set to
*Deploy from a branch* → `gh-pages` / root instead, and that branch holds a copy of `public/`. To refresh the data by hand:

```sh
npm run publish:pages   # rebuild rigs.json, commit to main, push public/ to gh-pages
```

Once billing is fixed, switch back to the automatic daily workflow:
`gh api -X PUT repos/Novixel/rigs/pages -f build_type=workflow`, then run the workflow once from the Actions tab.

## Caveats

Rig positions come from regulator activity reports, not GPS. They can lag a day or more, and a rig whose last
report is weeks old may have moved (markers are grey after 10 days). About 16% of Alberta rigs
currently show the bottom-hole LSD because the surface location isn't published yet. The app says so when that happens.
Lease roads are often missing from Google Maps. Confirm directions with the site.
