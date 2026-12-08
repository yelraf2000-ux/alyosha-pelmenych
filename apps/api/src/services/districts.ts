import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Which district of Yerevan (or town or village around it) a point is in: what the shop tells
 * couriers as «Куда» before one of them takes the order.
 *
 * The outlines are OpenStreetMap's, built into apps/api/data/yerevan-districts.json by
 * scripts/roads/districts.mjs; the districts carry the shop's own spelling (YEREVAN_DISTRICTS)
 * and come first in the file, so they win where a village's outline overlaps one.
 */
type Place = { name: string; rings: [number, number][][] };

const FILE = 'yerevan-districts.json';

/** Next to the road file when ROADS_FILE says where that is; otherwise apps/api/data, as the roads. */
function findFile(): string | null {
  const candidates = [
    process.env.ROADS_FILE && join(dirname(process.env.ROADS_FILE), FILE),
    fileURLToPath(new URL(`../../data/${FILE}`, import.meta.url)),
    fileURLToPath(new URL(`../data/${FILE}`, import.meta.url)),
  ].filter((file): file is string => Boolean(file));
  return candidates.find((file) => existsSync(file)) ?? null;
}

let places: Place[] | null = null;

/** Read once, at the first question. No file, or a broken one: no districts, and nothing else stops. */
function load(): Place[] {
  if (places) return places;
  try {
    const file = findFile();
    places = file ? (JSON.parse(readFileSync(file, 'utf8')) as Place[]) : [];
  } catch {
    places = [];
  }
  return places;
}

/** A ray to the east from the point crosses the outline an odd number of times when it is inside. */
function inside(ring: [number, number][], lng: number, lat: number): boolean {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) within = !within;
  }
  return within;
}

/** The district's name, or null for a point outside every outline the shop has. */
export function districtAt(point: { lat: number; lng: number } | null): string | null {
  if (!point) return null;
  return load().find((place) => place.rings.some((ring) => inside(ring, point.lng, point.lat)))?.name ?? null;
}
