import {
  bandFor,
  deliveryPricingSchema,
  pricesByDistance,
  type DeliveryPricing,
  type DeliveryQuote,
  type GeoPoint,
} from '@alyosha/shared';
import { inArray } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { settings } from '../db/schema';
import type { RoadDistance } from './roads';
import { SETTING_KEYS } from './settings';

// The owner's delivery bands and the shop's point on the map. Kept in the `settings` table under
// two keys of their own, as JSON: they are a list and a point, not the one-line texts the
// settings page edits, and they have a page and an address of their own.

const KEYS = { bands: 'delivery_bands', pickupPoint: 'delivery_pickup_point' } as const;

const EMPTY: DeliveryPricing = { pickupPoint: null, bands: [] };

export async function getDeliveryPricing(db: Db | Tx): Promise<DeliveryPricing> {
  const rows = await db.select().from(settings).where(inArray(settings.key, Object.values(KEYS)));
  const byKey = new Map(rows.map((row) => [row.key, row.value]));
  try {
    const parsed = deliveryPricingSchema.safeParse({
      pickupPoint: JSON.parse(byKey.get(KEYS.pickupPoint) ?? 'null'),
      bands: JSON.parse(byKey.get(KEYS.bands) ?? '[]'),
    });
    return parsed.success ? parsed.data : EMPTY;
  } catch {
    // Something unreadable in the table: as good as not set.
    return EMPTY;
  }
}

export async function saveDeliveryPricing(db: Db, pricing: DeliveryPricing & { pickupAddress?: string }): Promise<DeliveryPricing> {
  await db.transaction(async (tx) => {
    for (const [key, value] of [
      [KEYS.pickupPoint, JSON.stringify(pricing.pickupPoint)],
      [KEYS.bands, JSON.stringify(pricing.bands)],
      // The address the pin stands for: what buyers and couriers read as the place to pick up.
      ...(pricing.pickupAddress ? ([[SETTING_KEYS.pickupAddress, pricing.pickupAddress]] as const) : []),
    ] as const) {
      await tx.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
    }
  });
  return getDeliveryPricing(db);
}

/** The same as `quoteDelivery`, with what only the shop may know: its own share of the price. */
export type BandQuote = { ok: true; distanceM: number; priceAmd: number; shopAmd: number } | { ok: false; error: 'too_far' | 'off' };

/** How far a point is from the shop by road, what delivery there costs, and the shop's share of it. */
export function quoteBand(pricing: DeliveryPricing, roads: RoadDistance | null, point: GeoPoint): BandQuote {
  if (!roads || !pricesByDistance(pricing)) return { ok: false, error: 'off' };
  const metres = roads(pricing.pickupPoint!, point);
  const band = metres === null ? null : bandFor(pricing.bands, metres);
  if (metres === null || !band) return { ok: false, error: 'too_far' };
  return { ok: true, distanceM: Math.round(metres), priceAmd: band.priceAmd, shopAmd: Math.min(band.shopAmd ?? 0, band.priceAmd) };
}

/** How far a point is from the shop by road, and what delivery there costs: what a buyer is told. */
export function quoteDelivery(pricing: DeliveryPricing, roads: RoadDistance | null, point: GeoPoint): DeliveryQuote {
  const quote = quoteBand(pricing, roads, point);
  return quote.ok ? { ok: true, distanceM: quote.distanceM, priceAmd: quote.priceAmd } : quote;
}
