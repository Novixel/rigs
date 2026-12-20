// Bundled fallback for the fuel and places-to-stay layers (used until the database has its own copy).
//   node scripts/build-places.mjs                 ask Overpass (one query, a minute or two)
//   node scripts/build-places.mjs overpass.json   use a saved Overpass answer instead
import { readFile, writeFile } from 'node:fs/promises';
import { compactPlaces, fetchPlaces } from '../server/places.mjs';

const file = process.argv[2];
const p = file ? compactPlaces(JSON.parse(await readFile(file, 'utf8')).elements) : await fetchPlaces({ log: console.log });
for (const k of ['fuel', 'stay']) {
  const out = new URL(`../public/data/places-${k}.json`, import.meta.url);
  await writeFile(out, JSON.stringify(p[k]));
  console.log(`${k}: ${p[k].items.length} places`);
}
