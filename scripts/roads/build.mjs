// Builds apps/api/data/yerevan-roads.bin: the streets of Yerevan as a graph the API can find
// routes on (apps/api/src/services/roads.ts). Run it to refresh the roads, a few times a year:
//
//   node scripts/roads/build.mjs                 downloads the streets from OpenStreetMap
//   node scripts/roads/build.mjs streets.json    uses an Overpass answer already on disk
//
// The data is © OpenStreetMap contributors, under the Open Database License: the site says so
// where it shows a distance.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = fileURLToPath(new URL('../../apps/api/data/yerevan-roads.bin', import.meta.url));

/** Yerevan with its suburbs: south, west, north, east. */
const BOX = '40.05,44.35,40.29,44.67';
/** The kinds of road a car or a scooter uses, in the order the API's speed table lists them. */
export const KINDS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'road'];
const QUERY = `[out:json][timeout:170];way["highway"~"^(${KINDS.join('|')}|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$"](${BOX});out body;>;out skel qt;`;
const MIRRORS = ['overpass-api.de', 'z.overpass-api.de', 'lz4.overpass-api.de', 'overpass.private.coffee', 'overpass.kumi.systems'];

async function download() {
  for (const host of MIRRORS) {
    try {
      const response = await fetch(`https://${host}/api/interpreter`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'road-graph-build/1.0' },
        body: `data=${encodeURIComponent(QUERY)}`,
        signal: AbortSignal.timeout(300_000),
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

const R = 6371008.8;
const rad = (degrees) => (degrees * Math.PI) / 180;
function metresBetween(aLat, aLon, bLat, bLon) {
  const h = Math.sin(rad(bLat - aLat) / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(rad(bLon - aLon) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const data = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], 'utf8')) : await download();

const coords = new Map();
for (const element of data.elements) if (element.type === 'node') coords.set(element.id, [element.lat, element.lon]);

// Every bend and crossing is a node; every stretch between two is an edge, one for each
// direction a car may drive it.
const numberOf = new Map();
const lat = [];
const lon = [];
const from = [];
const to = [];
const metres = [];
const kind = [];
function node(id) {
  let n = numberOf.get(id);
  if (n === undefined) {
    const at = coords.get(id);
    if (!at) return -1;
    n = lat.length;
    numberOf.set(id, n);
    lat.push(at[0]);
    lon.push(at[1]);
  }
  return n;
}

for (const way of data.elements) {
  if (way.type !== 'way' || !way.nodes) continue;
  const tags = way.tags ?? {};
  // Closed to cars, or somebody's yard behind a gate.
  if (['no', 'private'].includes(tags.access) || ['no', 'private'].includes(tags.motor_vehicle) || tags.area === 'yes') continue;
  const k = KINDS.indexOf((tags.highway ?? '').replace('_link', ''));
  if (k < 0) continue;
  const oneway = tags.oneway;
  const forwardOnly = ['yes', 'true', '1'].includes(oneway) || (oneway === undefined && (tags.junction === 'roundabout' || tags.highway === 'motorway'));
  const backwardOnly = oneway === '-1' || oneway === 'reverse';
  for (let i = 0; i + 1 < way.nodes.length; i += 1) {
    const a = node(way.nodes[i]);
    const b = node(way.nodes[i + 1]);
    if (a < 0 || b < 0 || a === b) continue;
    const length = metresBetween(lat[a], lon[a], lat[b], lon[b]);
    if (!backwardOnly) from.push(a), to.push(b), metres.push(length), kind.push(k);
    if (!forwardOnly) from.push(b), to.push(a), metres.push(length), kind.push(k);
  }
}

// Only the largest connected piece is kept: a point is then always tied to a street one can
// drive away from, never to a cut-off scrap of road.
const neighbours = lat.map(() => []);
for (let e = 0; e < from.length; e += 1) neighbours[from[e]].push(to[e]), neighbours[to[e]].push(from[e]);
const piece = new Int32Array(lat.length).fill(-1);
let main = -1;
let mainSize = 0;
for (let start = 0, id = 0; start < lat.length; start += 1) {
  if (piece[start] !== -1) continue;
  let size = 0;
  const stack = [start];
  piece[start] = id;
  while (stack.length) {
    const n = stack.pop();
    size += 1;
    for (const m of neighbours[n]) if (piece[m] === -1) (piece[m] = id), stack.push(m);
  }
  if (size > mainSize) (mainSize = size), (main = id);
  id += 1;
}

const renumber = new Int32Array(lat.length).fill(-1);
let nodes = 0;
for (let n = 0; n < lat.length; n += 1) if (piece[n] === main) renumber[n] = nodes++;
const kept = [];
for (let e = 0; e < from.length; e += 1) if (piece[from[e]] === main) kept.push(e);
// Edges sorted by where they start: the file is then a list per node, with no index to build on load.
kept.sort((a, b) => renumber[from[a]] - renumber[from[b]]);

// The file, little-endian: nodes, edges; lat[nodes], lon[nodes] as float32; offsets[nodes + 1]
// as uint32 (node n's edges are offsets[n] … offsets[n + 1]); then per edge its end as uint32,
// its metres as float32, and its kind as one byte.
const edges = kept.length;
const bytes = 8 + nodes * 8 + (nodes + 1) * 4 + edges * 9;
const buffer = Buffer.alloc(bytes);
let at = 0;
buffer.writeUInt32LE(nodes, at), (at += 4);
buffer.writeUInt32LE(edges, at), (at += 4);
for (let n = 0; n < lat.length; n += 1) if (renumber[n] >= 0) buffer.writeFloatLE(lat[n], at), (at += 4);
for (let n = 0; n < lat.length; n += 1) if (renumber[n] >= 0) buffer.writeFloatLE(lon[n], at), (at += 4);
const offsets = new Uint32Array(nodes + 1);
for (const e of kept) offsets[renumber[from[e]] + 1] += 1;
for (let n = 0; n < nodes; n += 1) offsets[n + 1] += offsets[n];
for (let n = 0; n <= nodes; n += 1) buffer.writeUInt32LE(offsets[n], at), (at += 4);
for (const e of kept) buffer.writeUInt32LE(renumber[to[e]], at), (at += 4);
for (const e of kept) buffer.writeFloatLE(metres[e], at), (at += 4);
for (const e of kept) buffer.writeUInt8(kind[e], at), (at += 1);

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, buffer);
console.log(`${OUT}\n${nodes} points, ${edges} stretches of road, ${(bytes / 1e6).toFixed(1)} MB; ${lat.length - nodes} points on cut-off scraps left out.`);
