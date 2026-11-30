import {
  FAVOURITES_HEAD_START_MINUTES,
  PICKUP_LATE_MINUTES,
  UNCLAIMED_ALERT_MINUTES,
  type AdminCourier,
  type AdminOrder,
  type CourierHome,
} from '@alyosha/shared';
import { eq, sql } from 'drizzle-orm';
import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { couriers, deliveries, orders, settings } from '../src/db/schema';
import { DELIVERY_TEXTS, sweepDeliveries } from '../src/services/delivery-flow';
import {
  addProduct,
  adminCookie,
  createTestContext,
  orderBody,
  postOrder,
  TEST_ADMIN_CHAT,
  TEST_COURIER_WEBHOOK_SECRET,
  type TestContext,
} from './helpers';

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

const VAZGEN = 501;
const ANNA = 502;
const BUYER_CHAT = 7001;
const YEREVAN = { latitude: 40.1811, longitude: 44.5136 };

function asAdmin(options: InjectOptions) {
  return ctx.app.inject({ ...options, headers: { ...options.headers, cookie: adminCookie() } });
}
function asCourier(telegramId: number, options: InjectOptions) {
  return ctx.app.inject({ ...options, headers: { ...options.headers, 'x-telegram-init-data': `courier:${telegramId}` } });
}

async function addCourier(telegramUserId: number, firstName: string, values: Partial<typeof couriers.$inferInsert> = {}): Promise<number> {
  const [row] = await ctx.db
    .insert(couriers)
    .values({ telegramUserId, firstName, lastName: 'Тестов', district: 'Кентрон', transport: 'bicycle', phone: `+3749100${telegramUserId}`, status: 'approved', level: 'trusted', ...values })
    .returning({ id: couriers.id });
  return row!.id;
}

/** An order a courier brings; `priceAmd`: what one pack costs (two are ordered). */
async function addOrder({ linked = false, priceAmd = 2500 } = {}): Promise<number> {
  const product = await addProduct(ctx.db, { name: 'Пельмени', priceAmd });
  const response = await postOrder(ctx.app, orderBody([{ productId: product, qty: 2 }], { deliveryMethod: 'courier', deliveryAddress: 'ул. Абовяна, 1' }));
  expect(response.statusCode).toBe(201);
  const id = (await ctx.db.select({ id: orders.id }).from(orders).orderBy(orders.id)).at(-1)!.id;
  if (linked) await ctx.db.update(orders).set({ telegramChatId: BUYER_CHAT }).where(eq(orders.id, id));
  ctx.sent.buyer.length = 0;
  return id;
}

const offer = async (orderId: number, payload: Record<string, unknown> = {}) =>
  ((await asAdmin({ method: 'POST', url: `/api/admin/orders/${orderId}/delivery`, payload: { feeAmd: 1000, area: 'Кентрон', courierId: null, ...payload } })).json() as AdminOrder)
    .delivery!;
const getOrder = async (id: number) => (await asAdmin({ url: `/api/admin/orders/${id}` })).json() as AdminOrder;
const home = async (telegramId: number) => (await asCourier(telegramId, { url: '/api/courier/home' })).json() as CourierHome;
const step = (telegramId: number, deliveryId: number, action: string, payload?: Record<string, unknown>) =>
  asCourier(telegramId, { method: 'POST', url: `/api/courier/deliveries/${deliveryId}/${action}`, ...(payload && { payload }) });
const couriersList = async () => (await asAdmin({ url: '/api/admin/couriers' })).json() as AdminCourier[];

const toCourier = (chatId: number) => ctx.sent.courier.filter((message) => message.chatId === chatId).map((message) => message.text);
const toOwner = () => ctx.sent.buyer.filter((message) => message.chatId === TEST_ADMIN_CHAT).map((message) => message.text);
const minutesLater = (minutes: number) => new Date(Date.now() + minutes * 60_000 + 1000);
const sweep = (now?: Date) => sweepDeliveries(ctx.db, ctx.bots, now);

/** What Telegram sends the delivery bot when a courier shares, moves or stops a live location. */
function location(telegramId: number, point: { latitude: number; longitude: number; live_period?: number }, kind: 'message' | 'edited_message' = 'message') {
  return ctx.app.inject({
    method: 'POST',
    url: '/api/telegram/courier-webhook',
    headers: { 'x-telegram-bot-api-secret-token': TEST_COURIER_WEBHOOK_SECRET },
    payload: { [kind]: { message_id: 9, date: Math.floor(Date.now() / 1000), chat: { id: telegramId, type: 'private' }, from: { id: telegramId }, location: point } },
  });
}

const requireTracking = () => ctx.db.insert(settings).values({ key: 'courier_tracking_required', value: 'true' });

describe('favourites first', () => {
  it('gives the favourites a head start, then tells everyone else', async () => {
    await addCourier(VAZGEN, 'Вазген', { isFavourite: true });
    await addCourier(ANNA, 'Анна');
    const orderId = await addOrder();
    const delivery = await offer(orderId);

    expect(delivery.favouritesOnly).toBe(true);
    expect(ctx.sent.courier.map((message) => message.chatId)).toEqual([VAZGEN]);
    expect((await home(VAZGEN)).offers).toHaveLength(1);
    // For Anna the order does not exist yet, in the cabinet or by its button.
    expect((await home(ANNA)).offers).toEqual([]);
    expect((await step(ANNA, delivery.id, 'accept')).json()).toMatchObject({ error: 'taken' });

    // Before the head start is over nothing changes.
    await sweep(minutesLater(FAVOURITES_HEAD_START_MINUTES - 1));
    expect(ctx.sent.courier).toHaveLength(1);

    await sweep(minutesLater(FAVOURITES_HEAD_START_MINUTES));
    expect(ctx.sent.courier.map((message) => message.chatId)).toEqual([VAZGEN, ANNA]);
    expect((await getOrder(orderId)).delivery).toMatchObject({ favouritesOnly: false, status: 'offered' });
    expect((await home(ANNA)).offers).toHaveLength(1);

    // Told once: the next run finds nothing to do.
    await sweep(minutesLater(FAVOURITES_HEAD_START_MINUTES + 1));
    expect(ctx.sent.courier).toHaveLength(2);
    expect((await step(ANNA, delivery.id, 'accept')).statusCode).toBe(200);
  });

  it('a favourite who takes it in time leaves nothing to widen', async () => {
    await addCourier(VAZGEN, 'Вазген', { isFavourite: true });
    await addCourier(ANNA, 'Анна');
    const delivery = await offer(await addOrder());
    expect((await step(VAZGEN, delivery.id, 'accept')).statusCode).toBe(200);
    ctx.sent.courier.length = 0;
    await sweep(minutesLater(FAVOURITES_HEAD_START_MINUTES));
    expect(toCourier(ANNA)).toEqual([]);
  });

  it('with no favourites, or for one courier by name, there is no waiting', async () => {
    await addCourier(VAZGEN, 'Вазген');
    const anna = await addCourier(ANNA, 'Анна');
    expect(await offer(await addOrder())).toMatchObject({ favouritesOnly: false });
    expect(ctx.sent.courier.map((message) => message.chatId).sort()).toEqual([VAZGEN, ANNA]);

    await ctx.db.update(couriers).set({ isFavourite: true }).where(eq(couriers.telegramUserId, VAZGEN));
    ctx.sent.courier.length = 0;
    expect(await offer(await addOrder(), { courierId: anna })).toMatchObject({ favouritesOnly: false });
    expect(ctx.sent.courier.map((message) => message.chatId)).toEqual([ANNA]);
  });

  it('an order given back is for everyone at once', async () => {
    await addCourier(VAZGEN, 'Вазген', { isFavourite: true });
    await addCourier(ANNA, 'Анна');
    const delivery = await offer(await addOrder());
    await step(VAZGEN, delivery.id, 'accept');
    await step(VAZGEN, delivery.id, 'release');
    expect((await home(ANNA)).offers).toHaveLength(1);
  });
});

describe('what the owner is told by the clock', () => {
  it('an order nobody takes, once', async () => {
    await addCourier(VAZGEN, 'Вазген');
    await offer(await addOrder());

    await sweep(minutesLater(UNCLAIMED_ALERT_MINUTES - 1));
    expect(toOwner()).toEqual([]);
    await sweep(minutesLater(UNCLAIMED_ALERT_MINUTES));
    expect(toOwner()).toHaveLength(1);
    expect(toOwner()[0]).toContain(`за ${UNCLAIMED_ALERT_MINUTES} минут заказ никто не взял`);
    expect(ctx.sent.buyer[0]!.button).toMatchObject({ url: 'https://shop.test/admin/orders/1' });
    await sweep(minutesLater(UNCLAIMED_ALERT_MINUTES + 5));
    expect(toOwner()).toHaveLength(1);
  });

  it('nothing about an order that was taken in time', async () => {
    await addCourier(VAZGEN, 'Вазген');
    const delivery = await offer(await addOrder());
    await step(VAZGEN, delivery.id, 'accept');
    ctx.sent.buyer.length = 0;
    await sweep(minutesLater(UNCLAIMED_ALERT_MINUTES));
    expect(toOwner()).toEqual([]);
  });

  it('a courier late to the pickup: he is reminded, the owner told, and it is counted', async () => {
    await addCourier(VAZGEN, 'Вазген');
    const orderId = await addOrder();
    const delivery = await offer(orderId);
    await step(VAZGEN, delivery.id, 'accept');
    ctx.sent.buyer.length = 0;
    ctx.sent.courier.length = 0;

    await sweep(minutesLater(PICKUP_LATE_MINUTES - 1));
    expect(toOwner()).toEqual([]);
    await sweep(minutesLater(PICKUP_LATE_MINUTES));
    await sweep(minutesLater(PICKUP_LATE_MINUTES + 5));
    expect(toOwner()).toHaveLength(1);
    expect(toOwner()[0]).toContain('до сих пор не забрал');
    expect(toCourier(VAZGEN)).toHaveLength(1);
    expect(toCourier(VAZGEN)[0]).toContain('ждёт вас в магазине');

    expect((await getOrder(orderId)).delivery).toMatchObject({ late: true, status: 'accepted' });
    expect(await couriersList()).toMatchObject([{ lateCount: 1 }]);
    // The order stays his: the owner decides what to do about it.
    expect((await step(VAZGEN, delivery.id, 'picked-up')).statusCode).toBe(200);
  });
});

describe('a novice', () => {
  it('takes one order at a time', async () => {
    await addCourier(VAZGEN, 'Вазген', { level: 'novice' });
    const first = await offer(await addOrder());
    const second = await offer(await addOrder());

    expect((await step(VAZGEN, first.id, 'accept')).statusCode).toBe(200);
    expect((await home(VAZGEN)).offers).toMatchObject([{ id: second.id, blocked: 'busy' }]);
    const refused = await step(VAZGEN, second.id, 'accept');
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'busy' });

    // Free again once the first one is at the door.
    await step(VAZGEN, first.id, 'picked-up');
    await step(VAZGEN, first.id, 'delivered', { code: first.code });
    expect((await home(VAZGEN)).offers).toMatchObject([{ blocked: null }]);
    expect((await step(VAZGEN, second.id, 'accept')).statusCode).toBe(200);
  });

  it('ends up with one order even if he presses two at the same moment', async () => {
    await addCourier(VAZGEN, 'Вазген', { level: 'novice' });
    const first = await offer(await addOrder());
    const second = await offer(await addOrder());
    const answers = await Promise.all([step(VAZGEN, first.id, 'accept'), step(VAZGEN, second.id, 'accept')]);
    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);
    expect((await home(VAZGEN)).active).toHaveLength(1);
  });

  it('is not offered an order too large for one, and cannot take it', async () => {
    await addCourier(VAZGEN, 'Вазген', { level: 'novice' });
    await addCourier(ANNA, 'Анна');
    // Two packs at 12 000: more than a novice carries.
    const big = await offer(await addOrder({ priceAmd: 12_000 }));

    expect(ctx.sent.courier.map((message) => message.chatId)).toEqual([ANNA]);
    expect((await home(VAZGEN)).offers).toMatchObject([{ id: big.id, blocked: 'too_big' }]);
    expect((await step(VAZGEN, big.id, 'accept')).json()).toMatchObject({ error: 'too_big' });

    // The same from the button in the chat.
    await ctx.app.inject({
      method: 'POST',
      url: '/api/telegram/courier-webhook',
      headers: { 'x-telegram-bot-api-secret-token': TEST_COURIER_WEBHOOK_SECRET },
      payload: { callback_query: { id: 'cb', data: `a:${big.id}`, from: { id: VAZGEN } } },
    });
    expect(ctx.sent.courierAnswers.at(-1)).toBe(DELIVERY_TEXTS.tooBig);
    expect((await step(ANNA, big.id, 'accept')).statusCode).toBe(200);
  });

  it('may take anything the owner gives him by name', async () => {
    const vazgen = await addCourier(VAZGEN, 'Вазген', { level: 'novice' });
    const first = await offer(await addOrder());
    await step(VAZGEN, first.id, 'accept');

    const big = await offer(await addOrder({ priceAmd: 12_000 }), { courierId: vazgen });
    expect(toCourier(VAZGEN).some((text) => text.includes('для вас'))).toBe(true);
    expect((await home(VAZGEN)).offers).toMatchObject([{ id: big.id, personal: true, blocked: null }]);
    expect((await step(VAZGEN, big.id, 'accept')).statusCode).toBe(200);
    expect((await home(VAZGEN)).active).toHaveLength(2);
  });

  it('becomes trusted with his fifth delivery, and is told', async () => {
    const vazgen = await addCourier(VAZGEN, 'Вазген', { level: 'novice' });
    const deliver = async () => {
      const delivery = await offer(await addOrder());
      await step(VAZGEN, delivery.id, 'accept');
      await step(VAZGEN, delivery.id, 'picked-up');
      expect((await step(VAZGEN, delivery.id, 'delivered', { code: delivery.code })).statusCode).toBe(200);
    };

    for (let n = 0; n < 4; n += 1) await deliver();
    expect((await home(VAZGEN)).courier.level).toBe('novice');
    expect(toCourier(VAZGEN)).not.toContain(DELIVERY_TEXTS.promoted);

    await deliver();
    expect((await home(VAZGEN)).courier.level).toBe('trusted');
    expect(toCourier(VAZGEN).filter((text) => text === DELIVERY_TEXTS.promoted)).toHaveLength(1);

    // Made a novice again by the owner, he stays one: the sixth delivery is not the fifth.
    await asAdmin({ method: 'PATCH', url: `/api/admin/couriers/${vazgen}`, payload: { level: 'novice' } });
    await deliver();
    expect((await home(VAZGEN)).courier.level).toBe('novice');
  });

  it('counts a delivery the owner closed himself', async () => {
    await addCourier(VAZGEN, 'Вазген', { level: 'novice' });
    for (let n = 0; n < 5; n += 1) {
      const orderId = await addOrder();
      const delivery = await offer(orderId);
      await step(VAZGEN, delivery.id, 'accept');
      await asAdmin({ method: 'POST', url: `/api/admin/orders/${orderId}/delivery/complete` });
    }
    expect((await home(VAZGEN)).courier.level).toBe('trusted');
  });
});

describe('live location', () => {
  it('shows the courier to the buyer and the owner as a moving pin, from the pickup to the door', async () => {
    await addCourier(VAZGEN, 'Вазген');
    const orderId = await addOrder({ linked: true });
    const delivery = await offer(orderId);
    await step(VAZGEN, delivery.id, 'accept');
    ctx.sent.courier.length = 0;

    // He starts sharing before the pickup: noted, but nobody is shown anything yet.
    await location(VAZGEN, { ...YEREVAN, live_period: 3600 });
    expect(toCourier(VAZGEN)).toEqual([DELIVERY_TEXTS.sharingOn]);
    expect(ctx.sent.pins).toEqual([]);
    expect(await home(VAZGEN)).toMatchObject({ tracking: { required: false, live: true } });
    expect((await getOrder(orderId)).delivery!.courierLocation).toMatchObject({ lat: YEREVAN.latitude, lng: YEREVAN.longitude, live: true });

    // The pickup puts him on the map at once, for the buyer and the owner.
    await step(VAZGEN, delivery.id, 'picked-up');
    expect(ctx.sent.pins).toEqual([
      { action: 'start', chatId: BUYER_CHAT, messageId: 101, lat: YEREVAN.latitude, lng: YEREVAN.longitude },
      { action: 'start', chatId: TEST_ADMIN_CHAT, messageId: 102, lat: YEREVAN.latitude, lng: YEREVAN.longitude },
    ]);

    // Every move of his moves both pins; no new ones appear.
    await location(VAZGEN, { latitude: 40.19, longitude: 44.52, live_period: 3600 }, 'edited_message');
    expect(ctx.sent.pins.slice(2)).toEqual([
      { action: 'move', chatId: BUYER_CHAT, messageId: 101, lat: 40.19, lng: 44.52 },
      { action: 'move', chatId: TEST_ADMIN_CHAT, messageId: 102, lat: 40.19, lng: 44.52 },
    ]);
    // He is told that sharing is on only once.
    expect(toCourier(VAZGEN).filter((text) => text === DELIVERY_TEXTS.sharingOn)).toHaveLength(1);

    // The trail keeps where he was (the second point came seconds after the first: one is enough).
    const trail = await ctx.db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM delivery_points WHERE delivery_id = ${delivery.id}`);
    expect(trail.rows[0]!.n).toBe(1);

    // At the door the pins stop.
    await step(VAZGEN, delivery.id, 'delivered', { code: delivery.code });
    expect(ctx.sent.pins.slice(4)).toEqual([
      { action: 'stop', chatId: BUYER_CHAT, messageId: 101 },
      { action: 'stop', chatId: TEST_ADMIN_CHAT, messageId: 102 },
    ]);
    // Later moves are his own business.
    await location(VAZGEN, { latitude: 40.2, longitude: 44.53, live_period: 3600 }, 'edited_message');
    expect(ctx.sent.pins).toHaveLength(6);
  });

  it('starts the pins with his first move if he began sharing after the pickup', async () => {
    await addCourier(VAZGEN, 'Вазген');
    const delivery = await offer(await addOrder());
    await step(VAZGEN, delivery.id, 'accept');
    await step(VAZGEN, delivery.id, 'picked-up');
    expect(ctx.sent.pins).toEqual([]);

    await location(VAZGEN, { ...YEREVAN, live_period: 3600 });
    // The buyer has no bot: the owner alone sees him.
    expect(ctx.sent.pins).toEqual([{ action: 'start', chatId: TEST_ADMIN_CHAT, messageId: expect.any(Number), lat: YEREVAN.latitude, lng: YEREVAN.longitude }]);
  });

  it('stops the pins when the owner cancels the delivery', async () => {
    await addCourier(VAZGEN, 'Вазген');
    const orderId = await addOrder();
    const delivery = await offer(orderId);
    await step(VAZGEN, delivery.id, 'accept');
    await location(VAZGEN, { ...YEREVAN, live_period: 3600 });
    await step(VAZGEN, delivery.id, 'picked-up');
    await asAdmin({ method: 'DELETE', url: `/api/admin/orders/${orderId}/delivery` });
    expect(ctx.sent.pins.map((pin) => pin.action)).toEqual(['start', 'stop']);
  });

  it('knows when he stops sharing, and tells him how to share when he sends a single point', async () => {
    await addCourier(VAZGEN, 'Вазген');

    // A pin dropped into the chat is not a broadcast.
    await location(VAZGEN, YEREVAN);
    expect(toCourier(VAZGEN)).toEqual([DELIVERY_TEXTS.howToShare]);
    expect((await home(VAZGEN)).tracking.live).toBe(false);

    await location(VAZGEN, { ...YEREVAN, live_period: 3600 });
    expect((await home(VAZGEN)).tracking.live).toBe(true);
    // The last update of a live location carries no period: he has stopped it.
    await location(VAZGEN, YEREVAN, 'edited_message');
    expect(toCourier(VAZGEN).at(-1)).toBe(DELIVERY_TEXTS.sharingOff);
    expect((await home(VAZGEN)).tracking.live).toBe(false);
    expect((await couriersList())[0]!.location).toMatchObject({ live: false, lat: YEREVAN.latitude });
  });

  it('ignores locations from anyone who is not an approved courier, and nonsense', async () => {
    await addCourier(ANNA, 'Анна', { status: 'pending' });
    await location(ANNA, { ...YEREVAN, live_period: 3600 });
    await location(999, { ...YEREVAN, live_period: 3600 });
    await addCourier(VAZGEN, 'Вазген');
    await location(VAZGEN, { latitude: 400, longitude: 44, live_period: 3600 });
    expect(ctx.sent.courier).toEqual([]);
    expect((await couriersList()).every((courier) => courier.location === null)).toBe(true);
  });
});

describe('a required live location', () => {
  it('holds «Забрал заказ» until he shares one, and says how', async () => {
    await requireTracking();
    await addCourier(VAZGEN, 'Вазген');
    const delivery = await offer(await addOrder());
    ctx.sent.courier.length = 0;

    await step(VAZGEN, delivery.id, 'accept');
    // He is asked to share at once, not at the shop's door.
    expect(toCourier(VAZGEN)[0]).toContain(DELIVERY_TEXTS.howToShare);
    expect(await home(VAZGEN)).toMatchObject({ tracking: { required: true, live: false } });

    const held = await step(VAZGEN, delivery.id, 'picked-up');
    expect(held.statusCode).toBe(409);
    expect(held.json()).toMatchObject({ error: 'need_location' });
    expect((await home(VAZGEN)).active).toMatchObject([{ status: 'accepted' }]);
    // For an order that is not his, «gone» stays the answer.
    expect((await step(VAZGEN, 999, 'picked-up')).json()).toMatchObject({ error: 'gone' });

    await location(VAZGEN, { ...YEREVAN, live_period: 3600 });
    expect((await step(VAZGEN, delivery.id, 'picked-up')).statusCode).toBe(200);
  });

  it('tells the owner, once, when it goes off on the way, and counts it', async () => {
    await requireTracking();
    await addCourier(VAZGEN, 'Вазген');
    const orderId = await addOrder();
    const delivery = await offer(orderId);
    await step(VAZGEN, delivery.id, 'accept');
    await location(VAZGEN, { ...YEREVAN, live_period: 3600 });
    await step(VAZGEN, delivery.id, 'picked-up');
    ctx.sent.buyer.length = 0;
    ctx.sent.courier.length = 0;

    // Sharing: nothing to report.
    await sweep();
    expect(toOwner()).toEqual([]);

    // He stops it himself.
    await location(VAZGEN, YEREVAN, 'edited_message');
    await sweep();
    await sweep();
    expect(toOwner()).toHaveLength(1);
    expect(toOwner()[0]).toContain('выключилась геопозиция в пути');
    expect(toCourier(VAZGEN).at(-1)).toContain('Геопозиция выключилась');
    expect((await getOrder(orderId)).delivery).toMatchObject({ trackingLost: true });
    expect(await couriersList()).toMatchObject([{ trackingLostCount: 1 }]);

    // The code still closes the delivery: the food must not wait for a phone.
    expect((await step(VAZGEN, delivery.id, 'delivered', { code: delivery.code })).statusCode).toBe(200);
  });

  it('also when the time he chose to share for runs out', async () => {
    await requireTracking();
    await addCourier(VAZGEN, 'Вазген');
    const delivery = await offer(await addOrder());
    await step(VAZGEN, delivery.id, 'accept');
    await location(VAZGEN, { ...YEREVAN, live_period: 900 });
    await step(VAZGEN, delivery.id, 'picked-up');
    ctx.sent.buyer.length = 0;

    await sweep(minutesLater(14));
    expect(toOwner()).toEqual([]);
    await sweep(minutesLater(16));
    expect(toOwner()).toHaveLength(1);
  });

  it('is nobody\'s concern while the owner does not require it', async () => {
    await addCourier(VAZGEN, 'Вазген');
    const delivery = await offer(await addOrder());
    await step(VAZGEN, delivery.id, 'accept');
    expect((await step(VAZGEN, delivery.id, 'picked-up')).statusCode).toBe(200);
    ctx.sent.buyer.length = 0;
    await sweep(minutesLater(30));
    expect(toOwner()).toEqual([]);
  });
});

describe("what the shop counts about a courier", () => {
  it('orders given back, time to the door, and when he was last here', async () => {
    await addCourier(VAZGEN, 'Вазген');
    expect(await couriersList()).toMatchObject([{ releasedCount: 0, lateCount: 0, trackingLostCount: 0, avgDeliveryMinutes: null, lastSeenAt: null, location: null }]);

    const first = await offer(await addOrder());
    await step(VAZGEN, first.id, 'accept');
    await step(VAZGEN, first.id, 'release');
    await step(VAZGEN, first.id, 'accept');
    await step(VAZGEN, first.id, 'picked-up');
    // Twenty minutes on the road.
    await ctx.db.update(deliveries).set({ pickedUpAt: new Date(Date.now() - 20 * 60_000) }).where(eq(deliveries.id, first.id));
    await step(VAZGEN, first.id, 'delivered', { code: first.code });

    const [courier] = await couriersList();
    expect(courier).toMatchObject({ releasedCount: 1, deliveredCount: 1, avgDeliveryMinutes: 20 });
    expect(Date.now() - Date.parse(courier!.lastSeenAt!)).toBeLessThan(60_000);
  });
});
