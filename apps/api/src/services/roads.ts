import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// How far it is by road from the shop to a buyer: the number the delivery price goes by.
//
// The streets of Yerevan come from OpenStreetMap (© its contributors, Open Database License) and
// are packed into one file by scripts/roads/build.mjs. Routes are found here, in the server: no
// outside service, no key and no bill. The route is the one a driver would take, keeping to the
// bigger streets; what is reported is its length. It knows nothing of traffic, so it gives the
// same answer every time, a few percent under what Yandex Maps shows for its fastest route.

export interface Point {
  lat: number;
  lng: number;
}

/** Metres by road between two points; null when either is too far from any street in the file. */
export type RoadDistance = (from: Point, to: Point) => number | null;

/** Rough town speeds, km/h, in the order scripts/roads/build.mjs numbers the kinds of road. */
const SPEED = [70, 60, 50, 42, 34, 26, 22, 8, 8, 20];
/** A point further than this from every street is outside the city the file covers. */
const SNAP_LIMIT_M = 600;

const EARTH_M = 6371008.8;
const rad = (degrees: number) => (degrees * Math.PI) / 180;

export function straightMetres(a: Point, b: Point): number {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.sqrt(h));
}

/** Reads the road file into memory and answers distances from it. */
export function loadRoads(file: string): RoadDistance {
  const bytes = readFileSync(file);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nodes = view.getUint32(0, true);
  const edges = view.getUint32(4, true);
  let at = 8;
  const lat = new Float32Array(nodes);
  const lng = new Float32Array(nodes);
  for (let n = 0; n < nodes; n += 1, at += 4) lat[n] = view.getFloat32(at, true);
  for (let n = 0; n < nodes; n += 1, at += 4) lng[n] = view.getFloat32(at, true);
  const offsets = new Uint32Array(nodes + 1);
  for (let n = 0; n <= nodes; n += 1, at += 4) offsets[n] = view.getUint32(at, true);
  const end = new Uint32Array(edges);
  for (let e = 0; e < edges; e += 1, at += 4) end[e] = view.getUint32(at, true);
  const metres = new Float32Array(edges);
  // What a stretch costs the driver: its metres over the speed of its kind of street.
  const cost = new Float32Array(edges);
  for (let e = 0; e < edges; e += 1, at += 4) metres[e] = view.getFloat32(at, true);
  for (let e = 0; e < edges; e += 1, at += 1) cost[e] = metres[e]! / (SPEED[view.getUint8(at)] ?? 20);

  /** The street point nearest to a place, and how far off it is. */
  function nearest(point: Point): { node: number; metres: number } {
    // Flat-earth squares are enough to rank points inside one city.
    const shrink = Math.cos(rad(point.lat));
    let found = -1;
    let best = Infinity;
    for (let n = 0; n < nodes; n += 1) {
      const dLat = lat[n]! - point.lat;
      const dLng = (lng[n]! - point.lng) * shrink;
      const square = dLat * dLat + dLng * dLng;
      if (square < best) (best = square), (found = n);
    }
    return { node: found, metres: straightMetres(point, { lat: lat[found]!, lng: lng[found]! }) };
  }

  return (from, to) => {
    const start = nearest(from);
    const goal = nearest(to);
    if (start.metres > SNAP_LIMIT_M || goal.metres > SNAP_LIMIT_M) return null;

    // Dijkstra by cost; the metres of the best way to each point ride along.
    const best = new Float64Array(nodes).fill(Infinity);
    const along = new Float32Array(nodes);
    const heapCost: number[] = [0];
    const heapNode: number[] = [start.node];
    best[start.node] = 0;
    while (heapNode.length > 0) {
      const c = heapCost[0]!;
      const n = heapNode[0]!;
      // Pop the cheapest.
      const lastCost = heapCost.pop()!;
      const lastNode = heapNode.pop()!;
      if (heapNode.length > 0) {
        let i = 0;
        for (;;) {
          const left = 2 * i + 1;
          const right = left + 1;
          let smallest = -1;
          let smallestCost = lastCost;
          if (left < heapNode.length && heapCost[left]! < smallestCost) (smallest = left), (smallestCost = heapCost[left]!);
          if (right < heapNode.length && heapCost[right]! < smallestCost) smallest = right;
          if (smallest < 0) break;
          heapCost[i] = heapCost[smallest]!;
          heapNode[i] = heapNode[smallest]!;
          i = smallest;
        }
        heapCost[i] = lastCost;
        heapNode[i] = lastNode;
      }
      if (c > best[n]!) continue;
      if (n === goal.node) return along[n]! + start.metres + goal.metres;
      for (let e = offsets[n]!; e < offsets[n + 1]!; e += 1) {
        const next = end[e]!;
        const nextCost = c + cost[e]!;
        if (nextCost >= best[next]!) continue;
        best[next] = nextCost;
        along[next] = along[n]! + metres[e]!;
        // Push.
        let i = heapNode.length;
        heapCost.push(nextCost);
        heapNode.push(next);
        while (i > 0) {
          const parent = (i - 1) >> 1;
          if (heapCost[parent]! <= nextCost) break;
          heapCost[i] = heapCost[parent]!;
          heapNode[i] = heapNode[parent]!;
          i = parent;
        }
        heapCost[i] = nextCost;
        heapNode[i] = next;
      }
    }
    // A one-way pocket with no way out, or in: as good as no road.
    return null;
  };
}

/**
 * The road file: ROADS_FILE if set, otherwise apps/api/data, which is two levels up from this
 * file in development and one level up from the bundle in production. Null when there is none:
 * the shop then prices delivery the old way.
 */
export function findRoadsFile(): string | null {
  const candidates = [
    process.env.ROADS_FILE,
    fileURLToPath(new URL('../../data/yerevan-roads.bin', import.meta.url)),
    fileURLToPath(new URL('../data/yerevan-roads.bin', import.meta.url)),
  ].filter((file): file is string => Boolean(file));
  return candidates.find((file) => existsSync(file)) ?? null;
}
