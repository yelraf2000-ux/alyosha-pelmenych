// Builds apps/api/data/yerevan-districts.json: the outlines of Yerevan's twelve districts and of
// the towns and villages around it, so the API can say which one a buyer's pin is in
// (apps/api/src/services/districts.ts). Borders move rarely: run it when one does.
//
//   node scripts/roads/districts.mjs                  downloads the outlines from OpenStreetMap
//   node scripts/roads/districts.mjs outlines.json    uses an Overpass answer already on disk
//
// The data is © OpenStreetMap contributors, under the Open Database License.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = fileURLToPath(new URL('../../apps/api/data/yerevan-districts.json', import.meta.url));

/** The same box as the roads: Yerevan with its suburbs (south, west, north, east). */
const BOX = '40.05,44.35,40.29,44.67';
const QUERY = `[out:json][timeout:120];relation["boundary"="administrative"]["admin_level"~"^(5|6|7)$"](${BOX});out geom;`;
const MIRRORS = ['overpass-api.de', 'lz4.overpass-api.de', 'z.overpass-api.de', 'overpass.private.coffee', 'overpass.kumi.systems'];

/** The districts as the shop spells them (packages/shared/src/couriers.ts), by OpenStreetMap's Russian name. */
const DISTRICTS = {
  Кентрон: 'Кентрон',
  Арабкир: 'Арабкир',
  Аван: 'Аван',
  Ачапняк: 'Ачапняк',
  Давташен: 'Давташен',
  'Канакер-Зейтун': 'Канакер-Зейтун',
  'Малатия-Себастия': 'Малатия-Себастия',
  'Нор Норк': 'Нор Норк',
  'Норк Мараш': 'Норк-Мараш',
  Нубарашен: 'Нубарашен',
  Шенгавит: 'Шенгавит',
  Эребуни: 'Эребуни',
};

async function download() {
  for (const host of MIRRORS) {
    try {
      const response = await fetch(`https://${host}/api/interpreter`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'district-build/1.0' },
        body: `data=${encodeURIComponent(QUERY)}`,
        signal: AbortSignal.timeout(200_000),
      });
      const text = await response.text();
      if (response.ok && text.startsWith('{')) return JSON.parse(text);
      console.warn(`${host}: no data (HTTP ${response.status})`);
    } catch (error) {
      console.warn(`${host}: ${error.message}`);
    }
  }
  throw new Error('No OpenStreetMap mirror answered. Try again later.');
}

const key = (point) => `${point.lon},${point.lat}`;

/** An outline comes as pieces of border in no order; joins them end to end into closed rings. */
function rings(relation) {
  const pieces = relation.members
    .filter((member) => member.type === 'way' && member.role !== 'inner' && member.geometry?.length > 1)
    .map((member) => member.geometry);
  const done = [];
  while (pieces.length) {
    const ring = [...pieces.shift()];
    while (key(ring[0]) !== key(ring.at(-1))) {
      const end = key(ring.at(-1));
      const next = pieces.findIndex((piece) => key(piece[0]) === end || key(piece.at(-1)) === end);
      if (next < 0) break;
      const [piece] = pieces.splice(next, 1);
      ring.push(...(key(piece[0]) === end ? piece : [...piece].reverse()).slice(1));
    }
    // An outline that does not close runs out of the box: half a village is no use.
    if (key(ring[0]) === key(ring.at(-1)) && ring.length > 3) done.push(ring.map((point) => [point.lon, point.lat]));
  }
  return done;
}

/** Drops the points a line does not need (Douglas-Peucker), to about ten metres. */
function simplify(ring, tolerance = 0.0001) {
  const keep = new Uint8Array(ring.length);
  keep[0] = keep[ring.length - 1] = 1;
  const stack = [[0, ring.length - 1]];
  while (stack.length) {
    const [from, to] = stack.pop();
    const [ax, ay] = ring[from];
    const [bx, by] = ring[to];
    // A ring starts and ends at one point: then it is the distance from that point that counts.
    const length = Math.hypot(bx - ax, by - ay);
    let worst = 0;
    let at = -1;
    for (let i = from + 1; i < to; i += 1) {
      const far = length
        ? Math.abs((bx - ax) * (ay - ring[i][1]) - (ax - ring[i][0]) * (by - ay)) / length
        : Math.hypot(ring[i][0] - ax, ring[i][1] - ay);
      if (far > worst) [worst, at] = [far, i];
    }
    if (at > 0 && worst > tolerance) {
      keep[at] = 1;
      stack.push([from, at], [at, to]);
    }
  }
  return ring.filter((_, i) => keep[i]).map(([lng, lat]) => [Number(lng.toFixed(5)), Number(lat.toFixed(5))]);
}

const source = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], 'utf8')) : await download();

const places = [];
for (const relation of source.elements) {
  if (relation.type !== 'relation') continue;
  const name = relation.tags?.['name:ru'];
  const level = relation.tags?.admin_level;
  if (!name) continue;
  // Level 5 is both Yerevan's districts and the large communities around it: only the districts.
  const district = level === '5' ? DISTRICTS[name] : undefined;
  if (level === '5' && !district) continue;
  const outline = rings(relation).map((ring) => simplify(ring)).filter((ring) => ring.length > 3);
  if (!outline.length) continue;
  // Districts first: where a village's outline overlaps a district's, the district wins.
  places.push({ name: district ?? name, city: Boolean(district), rings: outline });
}
places.sort((a, b) => Number(b.city) - Number(a.city) || a.name.localeCompare(b.name, 'ru'));

const missing = Object.values(DISTRICTS).filter((name) => !places.some((place) => place.city && place.name === name));
if (missing.length) throw new Error(`No outline for: ${missing.join(', ')}`);

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(places.map(({ name, rings: outline }) => ({ name, rings: outline })))}\n`);
const points = places.reduce((sum, place) => sum + place.rings.reduce((n, ring) => n + ring.length, 0), 0);
console.log(`${places.length} places (${places.filter((place) => place.city).length} districts), ${points} points → ${OUT}`);
