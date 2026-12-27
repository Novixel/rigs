# Free & open data for rig and LSD lookups (AB + BC)

Research notes, December 2026. Everything below was fetched and tested from this project's
scripts; anything I couldn't verify is marked **unverified**.

The paid "rig finder" apps are built on the same public regulator reports listed here.
The regulators publish which contractor and rig is on which well, every day, for free.

## What we use

| Need | Source | Format / access | Refresh | Notes |
|---|---|---|---|---|
| **AB: which rig is on which well** | AER **ST49** Daily Drilling Activity List<br>`https://static.aer.ca/prd/data/wells/SPUDMMDD.txt` | Fixed-width text, one file per day | Daily (posted overnight) | Columns: UWI, well name, **licence**, contractor BA ID, **contractor**, **rig number**, activity date/time, AER field centre, licensee, activity type (Drill to LD, Set Surface, Resumption, Re-entry, …). Files are overwritten yearly (`SPUD1213.txt` = last Dec 13 until tonight), so check the `Run Date` header. ~40–100 rows/day. Column widths change daily, so parse them from the dashed ruler line. |
| **AB: rig's surface location** | AER **ST1** Well Licences Issued<br>`https://static.aer.ca/prd/data/well-lic/WELLS{MON..SUN}.TXT` + archives `dwll2025.zip`, `dwll2026-MM.zip` | 5-line text records | Daily; monthly archive weeks later | Gives **surface location LSD** per licence. ST49's UWI is the *bottom-hole* location, which for horizontal wells can be 1–3 km from the lease, so we join ST49.licence → ST1.surface. Yearly zips contain nested monthly zips. Only the current week of dailies is online, so the build keeps its own copy to bridge the gap before the monthly archive appears. |
| **BC: which rig is on which well** | BCER **Rig Activity List** (BCOGC-2217)<br>`https://iris.bcogc.ca/rig_list/rig_activity_list.html` | Oracle Reports HTML (absolutely positioned divs) | Weekly window, regenerated on weekdays | WA #, well name, **rig name** ("ENSIGN 449"), activity (SPUD / DRILLING SUSPENDED / DRILLING RESUMED / RIG RELEASED), date. ~50 rows with rigs per week. |
| **BC: well coordinates** | BCER Well Surface Hole (Permitted)<br>`https://geoweb-ags.bc-er.ca/arcgis/rest/services/PASR/PASR_WELL_SURFACE_STATE_PT/MapServer/0` | ArcGIS REST, queryable, CORS open | Live | WA # → surface location string + lat/lon. 34.7k wells. `WELL_AUTHORITY_NUMBER` is a **string** (quote it). |
| **AB: LSD polygons (exact)** | Government of Alberta ATS v4.1 map service<br>`https://geospatial.alberta.ca/titan/rest/services/base/alberta_township_system/MapServer` | ArcGIS REST, CORS open, ~150 ms | Static | Layer 20 = LSD (M, RGE, TWP, SEC, LS), 19 = quarter, 15 = section, 7 = township. Query by attributes (forward) or by point (reverse). `/export` renders a labelled grid image → used as the map overlay. Open Government Licence – Alberta. Filter `RA=' '` to skip road-allowance strips. |
| **AB/BC DLS offline** | Built from the ATS township layer → `public/data/dls-townships.json` | 7,237 townships × 4 corners, ~100 KB gzipped | Rebuild only if ATS changes | Bilinear interpolation inside each township. Tested against official polygons: **median 18 m, p90 31 m** from the true LSD centroid. BC Peace River Block (W6M ranges past the border) is extrapolated along each township row: median 62 m from BCER well points, 97% point→LSD correct. |
| **BC grid (map overlay)** | BCER `REFERENCE/GRID_EXT/MapServer`<br>`https://geoweb-ags.bc-er.ca/arcgis/rest/services/REFERENCE/GRID_EXT/MapServer` | ArcGIS `/export`, CORS echoes the origin, ~1 s | Static | Layers: NTS 250K sheets (2), 50K map groups (3), PNG blocks (4), units (5); Peace River Block DLS townships (7), sections (8), quarter sections (9). No LSD level in BC. On the BCER open data portal as "Township Range DLS GRID", "Section DLS GRID", "Quarter Section DLS GRID", "NTS Mapsheet 250K Grid": BCER Open Data Licence (OGL-BC 2.0 based, credit required). Draws nothing useful past zoom 9 at phone scale, like ATS. |
| **BC NTS (offline)** | Pure math; the NTS/BCGS grid is defined in lat/long | — | — | series → map area (A–P, snaked) → sheet (1–16, snaked) → block (A–L, snaked) → unit (1–100, **every row runs E→W, not snaked**) → quarter (a=SE, b=SW, c=NW, d=NE). The grid is laid out on **NAD27**, so it needs a shift of about −0.0015° lon to match NAD83 data, fitted on 1,500 BCER wells. With it, 99.5% of wells land in their stated quarter unit. A letter before the unit number (`B-C041-A`) is a pad sequence letter: ignore it. |
| **Navigation** | Google Maps URLs (no API key, no cost) | `https://www.google.com/maps/dir/?api=1&destination=LAT,LON` | — | Opens the Google Maps **app** on Android/iOS directly. The Maps JavaScript/Directions APIs are not needed. |
| **Base maps** | OpenStreetMap tiles; Esri World Imagery + World Transportation | XYZ tiles | — | OSM's tile policy allows light use with attribution. For heavy traffic, move to a provider (e.g. MapTiler, Stadia, OpenFreeMap vector tiles). Esri imagery requires attribution; **unverified** whether high-volume commercial use needs an ArcGIS account. |

## Evaluated, not used (yet)

- **AER ST37 (List of Wells in Alberta)**: every well with licence + surface/bottom-hole, monthly.
  The Excel zip is 197 MB and the geodatabase 284 MB. It would close the remaining surface-location
  gaps for old re-entries; consider a monthly job.
- **`AB_SurfaceHole_Locations` ArcGIS service** (services.arcgis.com/xYjDUN35YwdCEcMm): licence → lat/lon,
  but last edited Aug 2022, so it's stale.
- **BCER Data Centre CSVs** (Well Index BCOGC-2555, Monthly Drilling Report BCOGC-2850, Drilling data BCOGC-41984):
  history/statistics, not current rig positions.
- **Commercial converters** (legallandconverter.com API, mapscaping, atsmap.netlify.app): they need accounts or have no
  documented API. We don't need them now.
- **CAOEC / rig-count reports**: aggregate counts, not per-rig locations.
- **Petrinex**: production volumes, not rig activity.

## Map layers (sources, December 2026)

| Layer | Source | Licence | Access | Notes |
|---|---|---|---|---|
| Lease roads, Alberta | Government of Alberta access and facility roads<br>`geospatial.alberta.ca/titan/rest/services/transportation/access_facility_roads/MapServer` | OGL – Alberta | ArcGIS export (pictures) + query (routing), CORS open | Far more lease roads than OSM. |
| Lease roads, BC | BC Energy Regulator road segment permits<br>`geoweb-ags.bc-er.ca/arcgis/rest/services/PASR/PASR_ROAD_SEGMENT_LN/MapServer/0` | BCER Open Data Licence (the same data is on DataBC as "Energy Regulator Road Segment Permits", OGL-BC) | ArcGIS export + query, CORS echoes the origin | 10,267 segments: long-term all-weather 5,750, existing traditional winter access 1,180, short-term low-grade 438, snow/ice, untyped. Montney sample (56.0–56.2 N, 121.0–121.4 W): 224 km, **102 km (46%) not on OSM**. Routing leaves winter roads out. |
| Wells | Alberta GeoView `Geoview/ERCB_Ext_PROD/MapServer/3`; BCER `PASR_WELL_SURFACE_STATE_PT` | Alberta: **licence of this service not confirmed** (GeoView manual says OGL-Alberta); BCER Open Data Licence | export + query | Alberta's export draws nothing when a layer filter uses `IN (…)` or `<>`: LIKE only. |
| Drilled, not completed | Alberta layer 3, `WELLTYPE LIKE 'Drilled and Cased%'` + drilled in the last 12 months; BCER `PASR_WELL_SURFACE_STATE_COMP_PT` (`LAST_RIG_RELS_DATE`, `LAST_COMPLTN_DATE`, spud, pad id) | as above | query, daily, by GoToRig's server | Dec 2026: 1,302 Alberta wells (915 pads), 122 BC wells (61 pads). Asking Alberta's export to draw these made its pictures 3–4× slower, so the server keeps the list instead. Alberta has 16,859 drilled-and-cased wells of all ages: the date window matters. |
| Facilities | Alberta layer 11 "Facility" (type, operator, licence date, sweet/sour code); BCER `PASR_FACILITY_PT` (type, status, max H2S %) | as wells | export + query | BC: 5,944 active, 1,810 with H2S on record. Some H2S figures are impossible as percentages (7,500): shown as "on record" without the number. Alberta's sour code is mostly blank: only "Y" is shown. |
| Fuel (UFA, Co-op, cardlocks) | OpenStreetMap `amenity=fuel` | ODbL | Overpass, weekly | 3,289 stations: 265 Co-op, 81 UFA, 164 cardlocks (name/brand), 566 with diesel tagged, **only 3 with DEF tagged**. |
| Pullouts and rest stops | OSM `highway=rest_area/services/emergency_bay`, `parking=layby`, `hgv=designated` parking, named brake checks / chain-ups / turnouts; BC Ministry of Transportation rest areas (DataBC `MOT_REST_AREAS_SP`) | ODbL; OGL-BC | Overpass + WFS, weekly | 844 stops: 391 rest areas (211 with BC's toilets / truck room / season), 282 pullouts, 136 service stops, 20 brake checks, 8 chain-ups, 7 truck parking. Alberta publishes no rest area dataset (open.alberta.ca searched). |
| Places to stay | OSM hotels, motels, guest houses, hostels, RV parks, campgrounds | ODbL | Overpass, weekly | Work camps have no consistent OSM tag. |

### GoToRig's own copy of wells and facilities (December 2026)

AER's GeoView map server (`gis.energy.gov.ab.ca`) answered 404 for everything from Dec 25, 2026; `gis.aer.ca` and
`gisservices.aer.ca` timed out. AER's file downloads kept working, so the copy is filled from them:

| Data | File | Updated | Rows (Dec 2026) | Notes |
|---|---|---|---|---|
| Alberta wells | ST37 "List of Wells in Alberta", `static.aer.ca/prd/documents/sts/st37/ST_37_Excel.zip` (197 MB), sheet `ST37_SH.xlsx` (surface holes) | monthly | 541,952 licences, 541,401 kept | One row per **licence** (GeoView has one per UWI): licence number, licensee, licence status and date, spud and final drill dates, H₂S category, surface LSD, surface lat/lon. The shapefile version was retired for a geodatabase; the Excel zip is read with no packages (7 s). Domestic water wells left out. |
| Alberta facilities | ST102 "Facility List" shapefile, `www.aer.ca/data/codes/ST102-SHP.zip` (14 MB), GCS_NAD83 points | monthly | 125,431 | Facility id, name, operator, sub-type, licence, licensee, status. **No sour flag** (GeoView's layer had one): Alberta facilities from the copy have no red outline. `ActiveFacility.txt` is daily but has no coordinates (LSD only). |
| BC wells, facilities | BCER `PASR_WELL_SURFACE_STATE_PT`, `PASR_FACILITY_PT` query, 2,000 at a time | daily | 34,724 wells, 11,729 facilities | Same fields as the taps. |

**AER terms** (aer.ca/copyright-and-disclaimer, read Dec 26, 2026): free to reproduce for personal and public
**non-commercial** use without asking, if the AER is named as the source and it isn't presented as official or endorsed.
"Reproduction of multiple copies … for the purposes of commercial redistribution is prohibited except with prior written
permission of the AER" (media@aer.ca). GoToRig is free today; if Pro, deals or ads go on, keep wells and facilities free or
ask AER first. BCER Open Data Licence allows any use with attribution.

### GoToRig's own copy of the lease roads (December 2026)

Following Tristan's "We shouldn't always rely on servers and services we need to ensure we have our own data": the lease
roads were the biggest map layer still drawn straight from government servers, and the directions search asked them too.

| Data | Service | Rows (Dec 2026) | Notes |
|---|---|---|---|
| Alberta access and facility roads | `geospatial.alberta.ca/titan/…/transportation/access_facility_roads/MapServer/0` | 1,076,398 | No bulk download (open.alberta.ca's "Others" link goes to Altalis; GeoDiscover points back to this service). Row numbers run to 4.7 million, so the copy lists them first (`returnIdsOnly`, 8.6 MB) and asks for runs of 2,000 (539 pages, 3 at a time: about 4 minutes for the first copy, 1,076,375 distinct lines, 273 MB in Postgres; a minute for a new copy of an unchanged service). Newest `UPDATE_DATE` 2025-07-02: it changes rarely, so the count, highest row number and newest edit are checked daily and a new copy taken only when they change (or every 6 months). Open Government Licence – Alberta. |
| BC oil and gas roads | BCER `PASR/PASR_ROAD_SEGMENT_LN/MapServer/0` | 10,271 segments | All "Approved": 5,754 all-weather (LTAW), 2,878 + 1,180 winter (SNIC, ETWA), 438 low-grade (STLG), 21 untyped. Weekly. BCER Open Data Licence. |

The green drilled-not-completed dots in Alberta come from GeoView when it answers, else from the same ST37 zip:
sheet `ST37_ Production_Strings.xlsx` (661,376 strings) has `Status_Mode` ("DRILLED AND CASED" on 16,139) and
`Final_Drill_Date` (an Excel day number), with the licence number to find the surface hole in `ST37_SH.xlsx`. A well counts
when every string is drilled and cased (or "Not Applicable"), drilled in the last 12 months, not a domestic water well:
1,026 wells on 721 pads in the Dec 3, 2026 file (GeoView's daily list had 1,302 wells on 915 pads earlier in December: the
file is a month behind, and a well with one string already producing is left out). Read with the wells copy (28 s instead
of 8), kept in kv `newwells:ab-st37`. GeoView's daily list had stopped refreshing by Dec 22 (404).

Still read live from others (Dec 2026): OpenStreetMap's
roads for route searches (cached 14 days on our server). The grid pictures still load on top of GoToRig's grid copy (below).

### GoToRig's own copy of the land grid (December 2026)

Tristan: "Yeah build a land grid and log things so we have a history of stuff". Only the outlines that carry everything
finer are kept; the rest is split from them, the way the governments' own layers are built.

| Data | Service | Rows (Dec 2026) | Notes |
|---|---|---|---|
| Alberta townships | ATS `base/alberta_township_system/MapServer/14` | 7,237 (7,261 outlines) | ~140 points each (they follow the road allowances). Max 1,000 rows a page. |
| Alberta sections | ATS layer 18, `RA = ' '` | 252,578 (of 756,369: the rest are road allowance strips, RS / RW / RI) | 16 points: 4 to a side, at the LSD corners (checked against layer 20's LSDs: LSD 1's corner matches to 1 m). Quarters (layer 19, 1.9 M) and LSDs (layer 20, 5.7 M) are split from them. 99.2% split cleanly; the rest are part sections at a meridian or the border, drawn as outlines. |
| BC Peace River Block townships, sections | BCER `REFERENCE/GRID_EXT/MapServer/7`, `/8` | 180, 5,536 | Sections have 16 points like Alberta's (96% split; the rest are cut). Quarters (layer 9, 21,827) split from them. |
| BC NTS blocks | GRID_EXT layer 4 | 13,976 (14,001 outlines) | 80 points: 20 to a side, at the quarter-unit corners. Units (layer 5, 1.37 M) and quarter units split from them (96%; blocks clipped by the Alberta border are drawn as outlines). |

The whole copy is about 92 MB and takes under a minute (24 s for an unchanged re-copy, which writes nothing). On screen the
governments' pictures show each part one zoom later than their scale ranges say: Alberta townships from 9 (labels 10–14),
sections 13, quarters 14, LSDs 15; BC Peace River Block sections 12; NTS sheets from 9, blocks 11, units 13 (numbers 14).
Their labels end up white with a black edge (the app inverts their pictures, `.ats`), and the copy is drawn the same way.

### Looked at, not used (licence)

- **BC Digital Road Atlas** (`WHSE_BASEMAPPING.DRA_DGTL_ROAD_ATLAS_MPAR_SP`): every road in BC, resource roads included.
  Same Montney sample: 751 km of resource / unclassified roads, **80% not on OSM**. Licence on the BC Data Catalogue:
  **Access Only**, so it needs GeoBC's permission before we show or use it. DataBC's WMS accepts our own style (`SLD_BODY`),
  so it would be a small change once allowed. The WFS doesn't send CORS headers for gotorig.ca (images work, data needs our server).
- **BC Forest Tenure road sections** (Forest Service Roads and road permits, `FTEN_ROAD_SECTION_LINES_SVW`): 61% of the
  sample not on OSM; also **Access Only**.
- **BCER facilities on DataBC** (`OG_FACILITY_LOCATNS_PERMIT_SP`) are Access Only there; the regulator's own service (used) is
  under its open data licence.
- **Petroleum development roads pre-2006**: Access Only, and nothing in the samples.

## For later (test before building)

- **Radio frequencies for roads and sites.** BC's resource roads use posted radio channels (RR / LADD channels on the
  km signs); BC publishes them as channel maps (PDF), not as data: the BC Data Catalogue has nothing under "radio" or
  "road channel". Alberta: nothing found either. Options: transcribe BC's channel maps (check their licence first), or let
  crews add a channel to a road through the existing corrections flow (reviewed before it shows). Test with crews which
  they'd trust.
- **Km markers.** Highways: BC Ministry of Transportation **Landmark Kilometre Inventory** (DataBC
  `MOT_LANDMARK_KM_INVENTORY_SP`, OGL-BC). Resource roads: the km signs crews quote ("km 34 on Cabin Rd") aren't published
  as data; the route follower already counts km from a road's start, so km ticks along a lease road could be drawn from
  that. A "km monitor" (live km from the last turn while driving) needs the app open on screen: see the next item.

## Our own destination tracking (option 1 built on branch `lease-road-view`; 2 not built)

Goal: learn the real last kilometres to sites, so 🧭 pins and lease-road routes get better, without tracking people.

Constraint: a web app can't follow GPS while Google Maps is on screen (browsers stop location in the background, iOS always).
So GoToRig can only record a drive while it's the app on screen.

1. **Drive the last part in GoToRig (no new data collected).** Google Maps gets the crew to the last highway pin; from there a
   "Lease road" view shows the province's lease roads, the pins and the crew's position, and records the track while open.
   The track is saved with the site on the phone and goes with Share like the pins do. Also the natural home for a km monitor.
   **Built (December 2026), `public/drive.js`:** fixes rougher than ±50 m, closer than 10 m or faster than 250 km/h are
   skipped; a silence of 30 s+ with a 300 m+ jump starts a new stretch (no line drawn through the bush). Saved as Google
   encoded polylines, simplified (Douglas-Peucker from 5 m up) to ≤ 600 points / 8,000 characters: a 1 km test drive is
   ~20 characters, a share link with it ~700. Screen Wake Lock keeps the screen on where the browser allows it.
2. **Send this route to improve GoToRig (opt-in, per route).** Uploads only the stretch from the last highway turn to the site
   (so where a drive starts never leaves the phone), with no account and no IP stored, reviewed like corrections. Needs a
   line in the privacy statement before it ships.
3. Counting "Navigate" taps on the server: not recommended. It is tracking, and 1 and 2 give better data.

## Gaps / ideas

- AB: ~16% of rigs currently fall back to the bottom-hole LSD. They are recent November licences, because the AER hasn't posted the
  November ST1 archive yet. These fill in automatically as the build accumulates daily files. ST37 would close the rest.
- AER ST1 "SURFACE CO-ORDINATES" (`S 351.3M W 345.6M`) are surveyed offsets, but their reference corner isn't the
  section corner (checked against several records). Once the convention is confirmed (AER Directive 056?), they would
  give ~metre-level surface points.
- BC NTS grid overlay on the map (BC Data Catalogue has an NTS/BCGS grid WMS: **unverified** layer name).
- Saskatchewan: the Ministry of Energy publishes daily drilling activity too; the same pattern would work.
- Rig *moves* (rig released → next spud) could become a "probably moving" status.
