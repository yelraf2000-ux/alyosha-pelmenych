import { bandFor, formatDistance, type AdminOrder, type CourierHome, type DeliveryPricing, type GeoPoint } from '@alyosha/shared';
import type { InjectOptions } from 'fastify';
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { couriers, orders } from '../src/db/schema';
import { districtAt } from '../src/services/districts';
import { findRoadsFile, loadRoads } from '../src/services/roads';
import { addProduct, adminCookie, createTestContext, orderBody, postOrder, stockOf, type TestContext } from './helpers';

// Delivery priced by distance. The tests' city has no streets: the road between two points is
// the straight line (helpers.ts), and a point near the pole is off every road.

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});
beforeEach(async () => {
  await ctx.reset();
});
afterAll(async () => {
  await ctx.close();
});

const SHOP: GeoPoint = { lat: 40.159669, lng: 44.512142 };
/** About `km` kilometres north of the shop. */
const north = (km: number): GeoPoint => ({ lat: SHOP.lat + km / 111.195, lng: SHOP.lng });
const NOWHERE: GeoPoint = { lat: 85, lng: 44.5 };

const BANDS = [
  { uptoKm: 3, priceAmd: 800 },
  { uptoKm: 6, priceAmd: 1200 },
  { uptoKm: 10, priceAmd: 2000 },
];

function asAdmin(options: InjectOptions) {
  return ctx.app.inject({ ...options, headers: { ...options.headers, cookie: adminCookie() } });
}

const savePricing = (pricing: DeliveryPricing) => asAdmin({ method: 'PUT', url: '/api/admin/delivery-pricing', payload: pricing });
const quote = (point: unknown) => ctx.app.inject({ method: 'POST', url: '/api/delivery-quote', payload: point as object });

async function order(point: GeoPoint | null, qty = 1) {
  const product = await addProduct(ctx.db, { name: 'Пельмени', priceAmd: 2500, stockQty: 20 });
  const response = await postOrder(
    ctx.app,
    orderBody([{ productId: product, qty }], { deliveryMethod: 'courier', deliveryAddress: 'ул. Абовяна, 1', deliveryPoint: point }),
  );
  return { response, product };
}

const lastOrder = async () => (await ctx.db.select().from(orders)).at(-1)!;

describe('bandFor', () => {
  it('picks the first band that reaches, and none past the last', () => {
    expect(bandFor(BANDS, 0)?.priceAmd).toBe(800);
    expect(bandFor(BANDS, 3000)?.priceAmd).toBe(800);
    expect(bandFor(BANDS, 3200)?.priceAmd).toBe(1200);
    expect(bandFor(BANDS, 10_000)?.priceAmd).toBe(2000);
    expect(bandFor(BANDS, 10_001)).toBeNull();
    expect(bandFor([], 100)).toBeNull();
  });

  it('writes a distance the way a person reads it', () => {
    expect(formatDistance(3240)).toBe('3,2 км');
    expect(formatDistance(812)).toBe('810 м');
  });
});

describe("the owner's bands", () => {
  it('are kept, and need the owner to be signed in', async () => {
    expect((await ctx.app.inject({ url: '/api/admin/delivery-pricing' })).statusCode).toBe(401);
    expect((await asAdmin({ url: '/api/admin/delivery-pricing' })).json()).toEqual({ pickupPoint: null, bands: [], pickupAddress: '', roadsReady: true });

    const saved = await savePricing({ pickupPoint: SHOP, bands: BANDS });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ pickupPoint: SHOP, bands: BANDS, pickupAddress: '', roadsReady: true });
    expect((await ctx.app.inject({ url: '/api/delivery-pricing' })).json()).toEqual({ pickupPoint: SHOP, bands: BANDS });
  });

  it('are saved together with the address the pin stands for, which couriers read in the offer', async () => {
    const saved = await asAdmin({
      method: 'PUT',
      url: '/api/admin/delivery-pricing',
      payload: { pickupPoint: SHOP, bands: BANDS, pickupAddress: ' Ереван, проспект Тигран Мец, 59 ' },
    });
    expect(saved.json()).toMatchObject({ pickupAddress: 'Ереван, проспект Тигран Мец, 59' });
    expect((await ctx.app.inject({ url: '/api/settings' })).json()).toMatchObject({ pickupAddress: 'Ереван, проспект Тигран Мец, 59' });
    // Saved without an address, the address stays.
    await savePricing({ pickupPoint: SHOP, bands: [] });
    expect((await asAdmin({ url: '/api/admin/delivery-pricing' })).json()).toMatchObject({ pickupAddress: 'Ереван, проспект Тигран Мец, 59' });

    await ctx.db
      .insert(couriers)
      .values({ telegramUserId: 501, firstName: 'Вазген', lastName: 'Тестов', district: 'Кентрон', transport: 'bicycle', phone: '+37491000501', status: 'approved' });
    await order(null);
    ctx.sent.courier.length = 0;
    await asAdmin({ method: 'POST', url: `/api/admin/orders/${(await lastOrder()).id}/delivery`, payload: { feeAmd: 1000, area: 'Арабкир', courierId: null } });
    expect(ctx.sent.courier[0]!.text).toContain('Забрать: Ереван, проспект Тигран Мец, 59');
    const home = (await ctx.app.inject({ url: '/api/courier/home', headers: { 'x-telegram-init-data': 'courier:501' } })).json() as CourierHome;
    expect(home.pickupAddress).toBe('Ереван, проспект Тигран Мец, 59');
  });

  it('must each reach further than the one before', async () => {
    const wrong = await savePricing({ pickupPoint: SHOP, bands: [BANDS[1]!, BANDS[0]!] });
    expect(wrong.statusCode).toBe(400);
    expect((await savePricing({ pickupPoint: SHOP, bands: [{ uptoKm: 0, priceAmd: 500 }] })).statusCode).toBe(400);
  });
});

describe('a quote for a point on the map', () => {
  it('is off until there are bands and a shop point', async () => {
    expect((await quote(north(2))).json()).toEqual({ ok: false, error: 'off' });
    await savePricing({ pickupPoint: null, bands: BANDS });
    expect((await quote(north(2))).json()).toEqual({ ok: false, error: 'off' });
  });

  it('names the distance and the price of its band', async () => {
    await savePricing({ pickupPoint: SHOP, bands: BANDS });
    const near = (await quote(north(2))).json() as { ok: true; distanceM: number; priceAmd: number };
    expect(near.ok).toBe(true);
    expect(near.priceAmd).toBe(800);
    expect(near.distanceM).toBeGreaterThan(1950);
    expect(near.distanceM).toBeLessThan(2050);
    expect((await quote(north(4.5))).json()).toMatchObject({ ok: true, priceAmd: 1200 });
  });

  it('refuses a place past the last band, off the roads, or not a point at all', async () => {
    await savePricing({ pickupPoint: SHOP, bands: BANDS });
    expect((await quote(north(12))).json()).toEqual({ ok: false, error: 'too_far' });
    expect((await quote(NOWHERE)).json()).toEqual({ ok: false, error: 'too_far' });
    expect((await quote({ lat: 'north' })).statusCode).toBe(400);
  });

  it('is off on a server without road data', async () => {
    await savePricing({ pickupPoint: SHOP, bands: BANDS });
    const bare = await ctx.buildApp({ roads: null });
    expect((await bare.inject({ method: 'POST', url: '/api/delivery-quote', payload: north(2) })).json()).toEqual({ ok: false, error: 'off' });
    expect((await bare.inject({ url: '/api/delivery-pricing' })).json()).toEqual({ pickupPoint: SHOP, bands: [] });
    await bare.close();
  });
});

describe('an order priced by distance', () => {
  beforeEach(async () => {
    await savePricing({ pickupPoint: SHOP, bands: BANDS });
  });

  it("adds the band's price for the buyer and keeps it as the courier's fee", async () => {
    const { response } = await order(north(4.5));
    expect(response.statusCode).toBe(201);
    expect(response.json().order).toMatchObject({ itemsTotalAmd: 2500, deliveryFeeAmd: 1200, deliveryExtra: false, totalAmd: 3700 });

    const row = await lastOrder();
    expect(row.courierFeeAmd).toBe(1200);
    expect(row.deliveryDistanceM).toBeGreaterThan(4400);
    expect(row.deliveryDistanceM).toBeLessThan(4600);
    expect(row.deliveryLat).toBeCloseTo(north(4.5).lat, 6);
  });

  it('is free for the buyer above the threshold, and still owes the courier', async () => {
    const { response } = await order(north(2), 4);
    expect(response.json().order).toMatchObject({ itemsTotalAmd: 10_000, deliveryFeeAmd: 0, deliveryExtra: false, totalAmd: 10_000 });
    expect((await lastOrder()).courierFeeAmd).toBe(800);
  });

  it('is refused past the last band, and nothing leaves the shelf', async () => {
    const { response, product } = await order(north(12));
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ ok: false, error: 'too_far' });
    expect(await stockOf(ctx.db, product)).toBe(20);
  });

  it('is priced the old way when the buyer put no pin', async () => {
    const { response } = await order(null);
    expect(response.statusCode).toBe(201);
    expect(response.json().order).toMatchObject({ deliveryFeeAmd: 1000, totalAmd: 3500 });
    const row = await lastOrder();
    expect(row.courierFeeAmd).toBeNull();
    expect(row.deliveryDistanceM).toBeNull();
  });

  it("goes to couriers at the band's price, whatever was typed, with its distance", async () => {
    await ctx.db
      .insert(couriers)
      .values({ telegramUserId: 501, firstName: 'Вазген', lastName: 'Тестов', district: 'Кентрон', transport: 'bicycle', phone: '+37491000501', status: 'approved' });
    await order(north(4.5), 4);
    const id = (await lastOrder()).id;

    const seen = (await asAdmin({ url: `/api/admin/orders/${id}` })).json() as AdminOrder;
    expect(seen.courierFeeAmd).toBe(1200);
    expect(seen.deliveryDistanceM).toBeGreaterThan(4400);

    ctx.sent.courier.length = 0;
    const offered = await asAdmin({ method: 'POST', url: `/api/admin/orders/${id}/delivery`, payload: { feeAmd: 5, area: 'Арабкир', courierId: null } });
    expect(offered.statusCode).toBe(200);
    expect((offered.json() as AdminOrder).delivery).toMatchObject({ feeAmd: 1200 });

    const text = ctx.sent.courier.map((message) => message.text).join('\n');
    expect(text).toContain('4,5 км');
    expect(text).toContain('вознаграждение платит магазин');

    const home = (await ctx.app.inject({ url: '/api/courier/home', headers: { 'x-telegram-init-data': 'courier:501' } })).json() as CourierHome;
    expect(home.offers[0]).toMatchObject({ feeAmd: 1200 });
    expect(home.offers[0]!.distanceM).toBeGreaterThan(4400);
  });
});

describe("the shop's share of a delivery", () => {
  const SHARED = [
    { uptoKm: 3, priceAmd: 800 },
    { uptoKm: 6, priceAmd: 1500, shopAmd: 300 },
  ];
  const offer = (id: number, payload: object) => asAdmin({ method: 'POST', url: `/api/admin/orders/${id}/delivery`, payload });

  it('is kept with the bands, never more than the price, and never told to buyers', async () => {
    expect((await savePricing({ pickupPoint: SHOP, bands: [{ uptoKm: 3, priceAmd: 800, shopAmd: 900 }] })).statusCode).toBe(400);
    expect((await savePricing({ pickupPoint: SHOP, bands: SHARED })).json().bands).toEqual(SHARED);

    const seen = (await ctx.app.inject({ url: '/api/delivery-pricing' })).json();
    expect(seen.bands).toEqual([
      { uptoKm: 3, priceAmd: 800 },
      { uptoKm: 6, priceAmd: 1500 },
    ]);
    expect((await quote(north(4.5))).json()).toEqual({ ok: true, distanceM: expect.any(Number), priceAmd: 1500 });
  });

  it('comes off what the courier is offered, while the buyer pays the whole price', async () => {
    await savePricing({ pickupPoint: SHOP, bands: SHARED });
    const { response } = await order(north(4.5));
    expect(response.json().order).toMatchObject({ deliveryFeeAmd: 1500, totalAmd: 4000 });
    expect(await lastOrder()).toMatchObject({ courierFeeAmd: 1500, deliveryShopAmd: 300 });

    const sent = await offer(1, { feeAmd: 1, area: '', courierId: null });
    expect(sent.statusCode).toBe(200);
    expect((sent.json() as AdminOrder).delivery!.feeAmd).toBe(1200);
  });

  it("is the owner's to change for one order as he sends it out", async () => {
    await savePricing({ pickupPoint: SHOP, bands: SHARED });
    await order(north(4.5));
    const sent = (await offer(1, { feeAmd: 1, shopAmd: 500, area: '', courierId: null })).json() as AdminOrder;
    expect(sent.delivery!.feeAmd).toBe(1000);
    expect(sent.deliveryShopAmd).toBe(500);
    // The buyer's side does not move.
    expect(sent.deliveryFeeAmd).toBe(1500);
  });

  it('works for an order priced the old way too, and never takes more than the price', async () => {
    await order(null);
    await order(null);
    const first = (await offer(1, { feeAmd: 1500, shopAmd: 300, area: '', courierId: null })).json() as AdminOrder;
    expect(first.delivery!.feeAmd).toBe(1200);
    const second = (await offer(2, { feeAmd: 1000, shopAmd: 5000, area: '', courierId: null })).json() as AdminOrder;
    expect(second.delivery!.feeAmd).toBe(0);
    expect(second.deliveryShopAmd).toBe(1000);
  });
});

describe('the district of a pin', () => {
  it("is the one of Yerevan the point is in, in the shop's own spelling", () => {
    expect(districtAt({ lat: 40.1777, lng: 44.5126 })).toBe('Кентрон');
    expect(districtAt({ lat: 40.2054, lng: 44.5147 })).toBe('Арабкир');
    expect(districtAt({ lat: 40.2222, lng: 44.4871 })).toBe('Давташен');
    expect(districtAt({ lat: 40.1404, lng: 44.5383 })).toBe('Эребуни');
    expect(districtAt({ lat: 40.1968, lng: 44.565 })).toBe('Нор Норк');
  });

  it('is nothing far from the city, or without a point', () => {
    expect(districtAt({ lat: 40.5, lng: 44.5 })).toBeNull();
    expect(districtAt(null)).toBeNull();
  });

  it('comes with the order in the admin, and only when the buyer put a pin', async () => {
    await savePricing({ pickupPoint: SHOP, bands: BANDS });
    await order(north(1.5));
    await order(null);
    const [withPin, without] = await Promise.all([1, 2].map(async (id) => (await asAdmin({ url: `/api/admin/orders/${id}` })).json() as AdminOrder));
    expect(withPin!.deliveryDistrict).toBe('Кентрон');
    expect(without!.deliveryDistrict).toBeNull();
  });
});

describe('the road graph of the city', () => {
  const file = findRoadsFile();

  it.skipIf(!file || !existsSync(file))('measures a trip across Yerevan and refuses one from another town', () => {
    const roads = loadRoads(file!);
    // The shop to улица Абовяна, 1: about 2.8 km by road, and never less than the straight line.
    const metres = roads(SHOP, { lat: 40.1777, lng: 44.5126 });
    expect(metres).not.toBeNull();
    expect(metres!).toBeGreaterThan(2000);
    expect(metres!).toBeLessThan(4500);
    // Gyumri is not on this map.
    expect(roads(SHOP, { lat: 40.7894, lng: 43.8475 })).toBeNull();
  });
});
