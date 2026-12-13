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

## Gaps / ideas

- AB: ~16% of rigs currently fall back to the bottom-hole LSD. They are recent November licences, because the AER hasn't posted the
  November ST1 archive yet. These fill in automatically as the build accumulates daily files. ST37 would close the rest.
- AER ST1 "SURFACE CO-ORDINATES" (`S 351.3M W 345.6M`) are surveyed offsets, but their reference corner isn't the
  section corner (checked against several records). Once the convention is confirmed (AER Directive 056?), they would
  give ~metre-level surface points.
- BC NTS grid overlay on the map (BC Data Catalogue has an NTS/BCGS grid WMS: **unverified** layer name).
- Saskatchewan: the Ministry of Energy publishes daily drilling activity too; the same pattern would work.
- Rig *moves* (rig released → next spud) could become a "probably moving" status.
