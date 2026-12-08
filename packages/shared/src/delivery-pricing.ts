// What delivery costs, by how far it is by road from the shop to the buyer.
//
// The owner sets bands: up to so many kilometres, so much. The band an order falls in is what
// the buyer pays for delivery (nothing above the free-delivery threshold). The courier is paid
// that price less the shop's share of it, which the owner may set for each band (and change for
// one order when he sends it out). Past the last band the shop does not deliver. The distance itself is worked
// out by the server (apps/api/src/services/roads.ts), never taken from the buyer's browser.

import { z } from 'zod';

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface DeliveryBand {
  /** The band covers every distance up to and including this many kilometres. */
  uptoKm: number;
  priceAmd: number;
  /** How much of the price the shop keeps; the courier is paid the rest. Left out: nothing. Never shown to buyers. */
  shopAmd?: number;
}

export interface DeliveryPricing {
  /** Where orders are picked up, as a point on the map; null until the owner has set it. */
  pickupPoint: GeoPoint | null;
  /** Nearest first. The last one's `uptoKm` is as far as the shop delivers. */
  bands: DeliveryBand[];
}

export const DELIVERY_BANDS_MAX = 12;

export const geoPointSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

export const deliveryPricingSchema = z.object({
  pickupPoint: geoPointSchema.nullable(),
  bands: z
    .array(
      z
        .object({
          uptoKm: z.number().positive().max(100),
          priceAmd: z.number().int().min(0).max(1_000_000),
          shopAmd: z.number().int().min(0).max(1_000_000).optional(),
        })
        // The shop cannot keep more than the delivery costs.
        .refine((band) => (band.shopAmd ?? 0) <= band.priceAmd),
    )
    .max(DELIVERY_BANDS_MAX)
    // Each band has to reach further than the one before it.
    .refine((bands) => bands.every((band, index) => index === 0 || band.uptoKm > bands[index - 1]!.uptoKm)),
});

/**
 * What the owner's page saves: the bands and the pin, and with them the address the pin stands
 * for, so that the two cannot drift apart. Left out, the address stays as it is.
 */
export const adminDeliveryPricingSchema = deliveryPricingSchema.extend({ pickupAddress: z.string().trim().min(1).max(200).optional() });
export type AdminDeliveryPricingInput = z.output<typeof adminDeliveryPricingSchema>;

/** What the owner's page shows. `roadsReady`: the server can measure a road. */
export type AdminDeliveryPricing = DeliveryPricing & { pickupAddress: string; roadsReady: boolean };

/** Whether delivery is priced by distance at all: it needs a starting point and at least one band. */
export function pricesByDistance(pricing: DeliveryPricing): boolean {
  return pricing.pickupPoint !== null && pricing.bands.length > 0;
}

/** The bands as buyers may see them: without the shop's share. */
export function publicBands(bands: readonly DeliveryBand[]): DeliveryBand[] {
  return bands.map(({ uptoKm, priceAmd }) => ({ uptoKm, priceAmd }));
}

/** What the courier is paid out of a delivery price, once the shop has kept its share. */
export function courierPay(priceAmd: number, shopAmd: number | null | undefined): number {
  return Math.max(0, priceAmd - Math.max(0, shopAmd ?? 0));
}

/** The band a road distance falls in; null past the last one. */
export function bandFor(bands: readonly DeliveryBand[], metres: number): DeliveryBand | null {
  return bands.find((band) => metres <= band.uptoKm * 1000) ?? null;
}

/**
 * What the shop answers for a point on the map: how far it is and what delivery there costs.
 * `too_far`: past the last band, or off every road the shop knows. `off`: delivery is not
 * priced by distance (no bands, no starting point, or no road data on the server).
 */
export type DeliveryQuote = { ok: true; distanceM: number; priceAmd: number } | { ok: false; error: 'too_far' | 'off' };

/** 3 240 → «3,2 км»; under a kilometre, «800 м». */
export function formatDistance(metres: number): string {
  if (metres < 1000) return `${Math.round(metres / 10) * 10} м`;
  return `${(metres / 1000).toFixed(1).replace('.', ',')} км`;
}
