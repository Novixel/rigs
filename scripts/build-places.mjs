// Bundled fallback for the fuel, pullout and places-to-stay layers (used until the database has its own copy).
//   node scripts/build-places.mjs                 ask Overpass (one query, a minute or two) and BC's rest area list
//   node scripts/build-places.mjs overpass.json   use a saved Overpass answer instead (BC's rest areas are still fetched)
import { readFile, writeFile } from 'node:fs/promises';
import { compactPlaces, fetchPlaces, fetchBcRest } from '../server/places.mjs';
import { fetchNewWells } from '../server/newwells.mjs';

const file = process.argv[2];
const p = file ? compactPlaces(JSON.parse(await readFile(file, 'utf8')).elements, undefined, await fetchBcRest({ log: console.log }))
  : await fetchPlaces({ log: console.log });
p.new = await fetchNewWells();   // drilled, not completed (Alberta and BC), today's
for (const k of ['fuel', 'stop', 'stay', 'new']) {
  const out = new URL(`../public/data/places-${k}.json`, import.meta.url);
  await writeFile(out, JSON.stringify(p[k]));
  console.log(`${k}: ${p[k].items.length} places`);
}
