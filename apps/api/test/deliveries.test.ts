import { formatAmd, type AdminCourier, type AdminOrder, type CourierHistory, type CourierHome } from '@alyosha/shared';
import { eq } from 'drizzle-orm';
import type { InjectOptions } from 'fastify';
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { couriers, orders, settings } from '../src/db/schema';
import { formatOrderMessage } from '../src/notify';
import { DELIVERY_TEXTS } from '../src/services/delivery-flow';
import { verifyInitData } from '../src/telegram';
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

function asAdmin(options: InjectOptions) {
  return ctx.app.inject({ ...options, headers: { ...options.headers, cookie: adminCookie() } });
}

/** A request from the cabinet opened by Telegram account `telegramId`. */
function asCourier(telegramId: number, options: InjectOptions) {
  return ctx.app.inject({ ...options, headers: { ...options.headers, 'x-telegram-init-data': `courier:${telegramId}` } });
}

async function addCourier(telegramUserId: number, firstName: string, status: 'approved' | 'pending' | 'blocked' = 'approved'): Promise<number> {
  const [row] = await ctx.db
    .insert(couriers)
    .values({ telegramUserId, firstName, lastName: 'Тестов', district: 'Кентрон', transport: 'bicycle', phone: `+3749100${telegramUserId}`, status })
    .returning({ id: couriers.id });
  return row!.id;
}

/** An order to be brought by a courier; `linked`: its buyer follows it in the shop's bot. */
async function addOrder(linked = false): Promise<number> {
  const product = await addProduct(ctx.db, { name: 'Пельмени', priceAmd: 2500 });
  const response = await postOrder(
    ctx.app,
    orderBody([{ productId: product, qty: 2 }], { deliveryMethod: 'courier', deliveryAddress: 'ул. Абовяна, 1, кв. 5', comment: 'Домофон 5' }),
  );
  expect(response.statusCode).toBe(201);
  const id = (await ctx.db.select({ id: orders.id }).from(orders)).at(-1)!.id;
  if (linked) await ctx.db.update(orders).set({ telegramChatId: BUYER_CHAT }).where(eq(orders.id, id));
  ctx.sent.buyer.length = 0;
  return id;
}

const offer = (orderId: number, payload: Record<string, unknown> = {}) =>
  asAdmin({ method: 'POST', url: `/api/admin/orders/${orderId}/delivery`, payload: { feeAmd: 1000, area: 'Кентрон', courierId: null, ...payload } });

const getOrder = async (id: number) => (await asAdmin({ url: `/api/admin/orders/${id}` })).json() as AdminOrder;
const home = async (telegramId: number) => (await asCourier(telegramId, { url: '/api/courier/home' })).json() as CourierHome;
const step = (telegramId: number, deliveryId: number, action: string, payload?: Record<string, unknown>) =>
  asCourier(telegramId, { method: 'POST', url: `/api/courier/deliveries/${deliveryId}/${action}`, ...(payload && { payload }) });

const toCourier = (chatId: number) => ctx.sent.courier.filter((message) => message.chatId === chatId).map((message) => message.text);
const toOwner = () => ctx.sent.buyer.filter((message) => message.chatId === TEST_ADMIN_CHAT).map((message) => message.text);
const toBuyer = () => ctx.sent.buyer.filter((message) => message.chatId === BUYER_CHAT).map((message) => message.text);

describe('a delivery, from the offer to the door', () => {
  it('goes to every approved courier, to the first who takes it, and closes with the buyer\'s code', async () => {
    await addCourier(VAZGEN, 'Вазген');
    await addCourier(ANNA, 'Анна');
    await addCourier(503, 'Ждущий', 'pending');
    const orderId = await addOrder(true);

    // Offered: both approved couriers hear, with nothing about the buyer.
    const offered = await offer(orderId);
    expect(offered.statusCode).toBe(200);
    const delivery = (offered.json() as AdminOrder).delivery!;
    expect(delivery).toMatchObject({ status: 'offered', feeAmd: 1000, area: 'Кентрон', courier: null, onlyCourier: null, feePaid: false });
    expect(delivery.code).toMatch(/^\d{4}$/);
    expect(ctx.sent.courier.map((message) => message.chatId).sort()).toEqual([VAZGEN, ANNA]);
    const offerMessage = ctx.sent.courier[0]!;
    expect(offerMessage.text).toContain('Новый заказ A-0001');
    expect(offerMessage.text).toContain('Пельмени × 2');
    expect(offerMessage.text).not.toContain('Абовяна');
    expect(offerMessage.text).not.toContain('+37491123456');
    expect(offerMessage.keyboard).toEqual([
      [{ text: DELIVERY_TEXTS.takeButton, data: `a:${delivery.id}` }],
      [{ text: DELIVERY_TEXTS.cabinetButton, webApp: 'https://shop.test/courier' }],
    ]);

    // Both see it in the cabinet, still without an address.
    const before = await home(VAZGEN);
    expect(before.offers).toEqual([expect.objectContaining({ id: delivery.id, orderNumber: 'A-0001', feeAmd: 1000, area: 'Кентрон', personal: false })]);
    expect(JSON.stringify(before)).not.toContain('Абовяна');
    expect(before.active).toEqual([]);

    // Vazgen is first; Anna is too late.
    ctx.sent.courier.length = 0;
    const accepted = await step(VAZGEN, delivery.id, 'accept');
    expect(accepted.statusCode).toBe(200);
    expect((accepted.json() as CourierHome).active).toMatchObject([
      { id: delivery.id, status: 'accepted', address: 'ул. Абовяна, 1, кв. 5', customerPhone: '+37491123456', comment: 'Домофон 5', codeAttemptsLeft: 5 },
    ]);
    expect(toCourier(VAZGEN)[0]).toContain('Заказ A-0001 ваш');
    expect(toCourier(VAZGEN)[0]).toContain('ул. Абовяна, 1, кв. 5');
    expect(toOwner().at(-1)).toContain('курьер Вазген Тестов взял заказ');

    const late = await step(ANNA, delivery.id, 'accept');
    expect(late.statusCode).toBe(409);
    expect(late.json()).toMatchObject({ error: 'taken' });
    expect((await home(ANNA)).offers).toEqual([]);

    // The code does nothing before the pickup.
    expect((await step(VAZGEN, delivery.id, 'delivered', { code: delivery.code })).statusCode).toBe(409);

    // Picked up: the buyer gets the code in the shop's bot.
    expect((await step(VAZGEN, delivery.id, 'picked-up')).statusCode).toBe(200);
    expect(toBuyer().at(-1)).toContain(`Код для курьера: <b>${delivery.code}</b>`);
    expect(toOwner().at(-1)).toContain('забрал заказ. Код покупателю отправлен');
    // No way back once the food is in his hands.
    expect((await step(VAZGEN, delivery.id, 'release')).statusCode).toBe(409);

    // A wrong code is counted; the right one closes the delivery and the order.
    const wrongCode = delivery.code === '0000' ? '1111' : '0000';
    const wrong = await step(VAZGEN, delivery.id, 'delivered', { code: wrongCode });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json()).toMatchObject({ error: 'wrong_code', attemptsLeft: 4 });

    const done = await step(VAZGEN, delivery.id, 'delivered', { code: delivery.code });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({
      active: [],
      history: [{ orderNumber: 'A-0001', feeAmd: 1000, feePaid: false }],
      totals: { delivered: 1, owedAmd: 1000, paidAmd: 0 },
    });
    // The past keeps nothing of the buyer.
    expect(JSON.stringify(done.json())).not.toContain('Абовяна');

    const order = await getOrder(orderId);
    expect(order.status).toBe('done');
    expect(order.delivery).toMatchObject({ status: 'delivered', courier: { name: 'Вазген Тестов' } });
    expect(order.delivery!.deliveredAt).not.toBeNull();
    expect(toOwner().some((text) => text.includes(`доставлен, курьер Вазген Тестов. К выплате ему: ${formatAmd(1000)}`))).toBe(true);
    // «Выполнен» reaches the buyer in the shop's usual words.
    expect(toBuyer().length).toBeGreaterThanOrEqual(2);
  });

  it('can be taken with the button under the offer in the chat', async () => {
    await addCourier(VAZGEN, 'Вазген');
    await addCourier(ANNA, 'Анна');
    await addCourier(503, 'Ждущий', 'pending');
    const delivery = (await offer(await addOrder())).json().delivery;
    const press = (telegramId: number) =>
      ctx.app.inject({
        method: 'POST',
        url: '/api/telegram/courier-webhook',
        headers: { 'x-telegram-bot-api-secret-token': TEST_COURIER_WEBHOOK_SECRET },
        payload: { callback_query: { id: 'cb', data: `a:${delivery.id}`, from: { id: telegramId } } },
      });

    await press(503);
    expect(ctx.sent.courierAnswers.at(-1)).toBe(DELIVERY_TEXTS.notApproved);
    await press(VAZGEN);
    expect(ctx.sent.courierAnswers.at(-1)).toBe('Заказ ваш.');
    await press(ANNA);
    expect(ctx.sent.courierAnswers.at(-1)).toBe(DELIVERY_TEXTS.taken);
    expect((await home(VAZGEN)).active).toHaveLength(1);
  });

  it('gives the order to exactly one of two couriers who press at the same moment', async () => {
    await addCourier(VAZGEN, 'Вазген');
    await addCourier(ANNA, 'Анна');
    const delivery = (await offer(await addOrder())).json().delivery;
    const answers = await Promise.all([step(VAZGEN, delivery.id, 'accept'), step(ANNA, delivery.id, 'accept')]);
    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);
  });

  it('offered to one courier, is for him alone', async () => {
    const vazgen = await addCourier(VAZGEN, 'Вазген');
    await addCourier(ANNA, 'Анна');
    const offered = await offer(await addOrder(), { courierId: vazgen });
    const delivery = (offered.json() as AdminOrder).delivery!;
    expect(delivery.onlyCourier).toEqual({ id: vazgen, name: 'Вазген Тестов' });

    expect(ctx.sent.courier.map((message) => message.chatId)).toEqual([VAZGEN]);
    expect(ctx.sent.courier[0]!.text).toContain('для вас');
    expect((await home(ANNA)).offers).toEqual([]);
    expect((await step(ANNA, delivery.id, 'accept')).statusCode).toBe(409);
    expect((await home(VAZGEN)).offers).toMatchObject([{ personal: true }]);
    expect((await step(VAZGEN, delivery.id, 'accept')).statusCode).toBe(200);
  });

  it('given back before the pickup, goes on offer again to the others', async () => {
    await addCourier(VAZGEN, 'Вазген');
    await addCourier(ANNA, 'Анна');
    const orderId = await addOrder();
    const delivery = (await offer(orderId)).json().delivery;
    await step(VAZGEN, delivery.id, 'accept');
    ctx.sent.courier.length = 0;

    expect((await step(VAZGEN, delivery.id, 'release')).statusCode).toBe(200);
    expect((await getOrder(orderId)).delivery).toMatchObject({ status: 'offered', courier: null, acceptedAt: null });
    expect(toOwner().at(-1)).toContain('отказался от заказа');
    // Anna is told again; Vazgen, who has just said no, is not.
    expect(ctx.sent.courier.map((message) => message.chatId)).toEqual([ANNA]);
    expect((await step(ANNA, delivery.id, 'accept')).statusCode).toBe(200);
  });

  it('locks after five wrong codes: only the owner can close it then', async () => {
    await addCourier(VAZGEN, 'Вазген');
    const orderId = await addOrder();
    const delivery = (await offer(orderId)).json().delivery;
    await step(VAZGEN, delivery.id, 'accept');
    await step(VAZGEN, delivery.id, 'picked-up');
    // The buyer has no bot: the owner is asked to pass the code on.
    expect(toOwner().at(-1)).toContain(`сообщите ему код <b>${delivery.code}</b>`);

    const wrongCode = delivery.code === '0000' ? '1111' : '0000';
    for (const left of [4, 3, 2, 1]) {
      expect((await step(VAZGEN, delivery.id, 'delivered', { code: wrongCode })).json()).toMatchObject({ error: 'wrong_code', attemptsLeft: left });
    }
    const fifth = await step(VAZGEN, delivery.id, 'delivered', { code: wrongCode });
    expect(fifth.statusCode).toBe(409);
    expect(fifth.json()).toMatchObject({ error: 'locked' });
    expect(toOwner().at(-1)).toContain('несколько раз ввёл неверный код');
    const warnings = toOwner().length;

    // Even the right code is refused now, and the owner is not told twice.
    expect((await step(VAZGEN, delivery.id, 'delivered', { code: delivery.code })).json()).toMatchObject({ error: 'locked' });
    expect(toOwner()).toHaveLength(warnings);
    expect((await home(VAZGEN)).active).toMatchObject([{ codeAttemptsLeft: 0 }]);
    expect((await getOrder(orderId)).delivery).toMatchObject({ status: 'picked_up', codeLocked: true });

    // The owner closes it himself.
    ctx.sent.courier.length = 0;
    const closed = await asAdmin({ method: 'POST', url: `/api/admin/orders/${orderId}/delivery/complete` });
    expect(closed.statusCode).toBe(200);
    expect(closed.json()).toMatchObject({ status: 'done', delivery: { status: 'delivered', codeLocked: false } });
    expect(toCourier(VAZGEN)).toEqual([`✅ Магазин закрыл доставку заказа A-0001. Вам начислено ${formatAmd(1000)}.`]);
  });

  it.each([
    ['letters', { code: 'abcd' }],
    ['three digits', { code: '123' }],
    ['nothing', {}],
  ])('refuses %s for a code without counting an attempt', async (_name, payload) => {
    await addCourier(VAZGEN, 'Вазген');
    const delivery = (await offer(await addOrder())).json().delivery;
    await step(VAZGEN, delivery.id, 'accept');
    await step(VAZGEN, delivery.id, 'picked-up');
    expect((await step(VAZGEN, delivery.id, 'delivered', payload)).statusCode).toBe(400);
    expect((await home(VAZGEN)).active).toMatchObject([{ codeAttemptsLeft: 5 }]);
  });
});

describe('the owner and a delivery', () => {
  it('offers only an open order that a courier brings, once, to a courier who works', async () => {
    const vazgen = await addCourier(VAZGEN, 'Вазген');
    const blocked = await addCourier(ANNA, 'Анна', 'blocked');
    const orderId = await addOrder();

    expect((await offer(orderId, { feeAmd: -1 })).statusCode).toBe(400);
    expect((await offer(orderId, { feeAmd: 10.5 })).statusCode).toBe(400);
    expect((await offer(orderId, { courierId: blocked })).json()).toMatchObject({ error: 'no_courier' });
    expect((await offer(orderId, { courierId: 999 })).json()).toMatchObject({ error: 'no_courier' });
    expect((await offer(999)).statusCode).toBe(404);

    expect((await offer(orderId, { courierId: vazgen, area: '' })).json().delivery).toMatchObject({ area: null });
    expect((await offer(orderId)).json()).toMatchObject({ error: 'delivery_exists' });

    // A pickup order has no courier; a finished one neither.
    const product = await addProduct(ctx.db);
    await postOrder(ctx.app, orderBody([{ productId: product, qty: 1 }]));
    const pickupId = (await ctx.db.select({ id: orders.id }).from(orders)).at(-1)!.id;
    expect((await offer(pickupId)).json()).toMatchObject({ error: 'not_courier' });

    const closedId = await addOrder();
    await asAdmin({ method: 'PATCH', url: `/api/admin/orders/${closedId}`, payload: { status: 'done' } });
    expect((await offer(closedId)).json()).toMatchObject({ error: 'order_closed' });
  });

  it('calls a delivery off, tells the courier, and may offer the order again', async () => {
    await addCourier(VAZGEN, 'Вазген');
    const orderId = await addOrder();
    const first = (await offer(orderId)).json().delivery;
    await step(VAZGEN, first.id, 'accept');
    ctx.sent.courier.length = 0;

    const cancelled = await asAdmin({ method: 'DELETE', url: `/api/admin/orders/${orderId}/delivery` });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json()).toMatchObject({ status: 'new', delivery: null });
    expect(toCourier(VAZGEN)).toEqual(['❌ Заказ A-0001 отменён магазином. Везти его не нужно.']);
    expect((await home(VAZGEN)).active).toEqual([]);
    expect((await step(VAZGEN, first.id, 'picked-up')).statusCode).toBe(409);
    expect((await asAdmin({ method: 'DELETE', url: `/api/admin/orders/${orderId}/delivery` })).statusCode).toBe(409);

    const second = (await offer(orderId, { feeAmd: 1500 })).json().delivery;
    expect(second.id).not.toBe(first.id);
    expect(second).toMatchObject({ status: 'offered', feeAmd: 1500 });
  });

  it('a cancelled order takes its delivery with it; a finished one closes it', async () => {
    await addCourier(VAZGEN, 'Вазген');

    const cancelledId = await addOrder();
    const first = (await offer(cancelledId)).json().delivery;
    await step(VAZGEN, first.id, 'accept');
    ctx.sent.courier.length = 0;
    await asAdmin({ method: 'PATCH', url: `/api/admin/orders/${cancelledId}`, payload: { status: 'cancelled' } });
    expect((await getOrder(cancelledId)).delivery).toBeNull();
    expect(toCourier(VAZGEN)).toEqual(['❌ Заказ A-0001 отменён магазином. Везти его не нужно.']);

    // «Выполнен» pressed by the owner while a courier has the order: the courier is paid for it.
    const doneId = await addOrder();
    const second = (await offer(doneId)).json().delivery;
    await step(VAZGEN, second.id, 'accept');
    await asAdmin({ method: 'PATCH', url: `/api/admin/orders/${doneId}`, payload: { status: 'done' } });
    expect((await getOrder(doneId)).delivery).toMatchObject({ status: 'delivered' });
    expect((await home(VAZGEN)).totals).toMatchObject({ delivered: 1, owedAmd: 1000 });

    // …and while nobody has taken it: there is nobody to pay.
    const untakenId = await addOrder();
    await offer(untakenId);
    await asAdmin({ method: 'PATCH', url: `/api/admin/orders/${untakenId}`, payload: { status: 'done' } });
    expect((await getOrder(untakenId)).delivery).toBeNull();
    expect((await home(VAZGEN)).offers).toEqual([]);
  });

  it('follows the order from the buttons in the owner\'s Telegram chat too', async () => {
    await addCourier(VAZGEN, 'Вазген');
    const orderId = await addOrder();
    const delivery = (await offer(orderId)).json().delivery;
    await step(VAZGEN, delivery.id, 'accept');
    ctx.sent.courier.length = 0;

    await ctx.app.inject({
      method: 'POST',
      url: '/api/telegram/webhook',
      headers: { 'x-telegram-bot-api-secret-token': 'test-webhook-secret' },
      payload: { callback_query: { id: 'cb', data: `o:${orderId}:x`, message: { message_id: 1, chat: { id: TEST_ADMIN_CHAT } } } },
    });
    expect((await getOrder(orderId)).status).toBe('cancelled');
    expect(toCourier(VAZGEN)).toHaveLength(1);
  });

  it('shows what is on its way and counts what each courier is owed, until it is paid', async () => {
    const vazgen = await addCourier(VAZGEN, 'Вазген');
    await addCourier(ANNA, 'Анна');
    const couriersList = async () => (await asAdmin({ url: '/api/admin/couriers' })).json() as AdminCourier[];

    for (const fee of [1000, 1500]) {
      const delivery = (await offer(await addOrder(), { feeAmd: fee })).json().delivery;
      await step(VAZGEN, delivery.id, 'accept');
      await step(VAZGEN, delivery.id, 'picked-up');
      await step(VAZGEN, delivery.id, 'delivered', { code: delivery.code });
    }
    const third = (await offer(await addOrder(), { feeAmd: 700 })).json().delivery;
    await step(VAZGEN, third.id, 'accept');

    expect((await asAdmin({ url: '/api/admin/deliveries' })).json()).toMatchObject([{ id: third.id, status: 'accepted', courier: { name: 'Вазген Тестов' } }]);
    expect(await couriersList()).toMatchObject([
      { firstName: 'Вазген', deliveredCount: 2, activeCount: 1, owedAmd: 2500 },
      { firstName: 'Анна', deliveredCount: 0, activeCount: 0, owedAmd: 0 },
    ]);

    ctx.sent.courier.length = 0;
    const paid = await asAdmin({ method: 'POST', url: `/api/admin/couriers/${vazgen}/pay` });
    expect(paid.json()).toEqual({ ok: true, paidAmd: 2500 });
    expect(toCourier(VAZGEN)).toEqual([`💸 Магазин отметил выплату: <b>${formatAmd(2500)}</b>.`]);
    expect((await couriersList())[0]).toMatchObject({ owedAmd: 0, deliveredCount: 2 });
    expect(await home(VAZGEN)).toMatchObject({ totals: { delivered: 2, owedAmd: 0, paidAmd: 2500 }, history: [{ feePaid: true }, { feePaid: true }] });

    // Nothing owed: nothing paid, nobody written to.
    ctx.sent.courier.length = 0;
    expect((await asAdmin({ method: 'POST', url: `/api/admin/couriers/${vazgen}/pay` })).json()).toEqual({ ok: true, paidAmd: 0 });
    expect(ctx.sent.courier).toEqual([]);

    // He has brought orders: he stays in the shop's history.
    const refused = await asAdmin({ method: 'DELETE', url: `/api/admin/couriers/${vazgen}` });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'has_deliveries' });
  });

  it('needs the admin session', async () => {
    const orderId = await addOrder();
    for (const options of [
      { method: 'POST', url: `/api/admin/orders/${orderId}/delivery`, payload: { feeAmd: 1, area: '', courierId: null } },
      { method: 'DELETE', url: `/api/admin/orders/${orderId}/delivery` },
      { method: 'POST', url: `/api/admin/orders/${orderId}/delivery/complete` },
      { method: 'GET', url: '/api/admin/deliveries' },
      { method: 'POST', url: '/api/admin/couriers/1/pay' },
    ] as InjectOptions[]) {
      expect((await ctx.app.inject(options)).statusCode).toBe(401);
    }
  });
});

describe("the courier's cabinet", () => {
  it('opens only for an approved courier, by what Telegram says about who opened it', async () => {
    await addCourier(VAZGEN, 'Вазген');
    await addCourier(ANNA, 'Анна', 'pending');
    await addCourier(503, 'Тигран', 'blocked');

    expect((await ctx.app.inject({ url: '/api/courier/home' })).statusCode).toBe(401);
    expect((await ctx.app.inject({ url: '/api/courier/home', headers: { 'x-telegram-init-data': 'forged' } })).statusCode).toBe(401);
    expect((await asCourier(999, { url: '/api/courier/home' })).json()).toMatchObject({ error: 'not_registered' });
    expect((await asCourier(ANNA, { url: '/api/courier/home' })).json()).toMatchObject({ error: 'pending' });
    expect((await asCourier(503, { url: '/api/courier/home' })).json()).toMatchObject({ error: 'blocked' });
    expect((await asCourier(ANNA, { method: 'POST', url: '/api/courier/deliveries/1/accept' })).statusCode).toBe(403);

    const ok = await asCourier(VAZGEN, { url: '/api/courier/home' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ courier: { firstName: 'Вазген', level: 'novice' }, offers: [], active: [], history: [] });
    expect((await asCourier(VAZGEN, { url: '/api/courier/unknown' })).statusCode).toBe(404);
  });

  it('shuts at once for a courier the owner blocks', async () => {
    const vazgen = await addCourier(VAZGEN, 'Вазген');
    expect((await asCourier(VAZGEN, { url: '/api/courier/home' })).statusCode).toBe(200);
    await asAdmin({ method: 'PATCH', url: `/api/admin/couriers/${vazgen}`, payload: { status: 'blocked' } });
    expect((await asCourier(VAZGEN, { url: '/api/courier/home' })).statusCode).toBe(403);
  });

  it('never shows one courier another one\'s order', async () => {
    await addCourier(VAZGEN, 'Вазген');
    await addCourier(ANNA, 'Анна');
    const delivery = (await offer(await addOrder())).json().delivery;
    await step(VAZGEN, delivery.id, 'accept');

    expect(JSON.stringify(await home(ANNA))).not.toContain('Абовяна');
    for (const action of ['release', 'picked-up']) expect((await step(ANNA, delivery.id, action)).statusCode).toBe(409);
    await step(VAZGEN, delivery.id, 'picked-up');
    expect((await step(ANNA, delivery.id, 'delivered', { code: delivery.code })).statusCode).toBe(409);
    expect((await home(VAZGEN)).active).toMatchObject([{ status: 'picked_up', codeAttemptsLeft: 5 }]);
  });

  it('is off while the delivery bot is not connected', async () => {
    const app = await ctx.buildApp({ courierBot: null });
    const response = await app.inject({ url: '/api/courier/home', headers: { 'x-telegram-init-data': `courier:${VAZGEN}` } });
    expect(response.statusCode).toBe(503);
  });
});

describe('signing in to the admin from Telegram', () => {
  const login = (initData: unknown) => ctx.app.inject({ method: 'POST', url: '/api/admin/telegram-login', payload: { initData } });

  it("lets in the account of the owner's own admin chat and nobody else", async () => {
    const ok = await login(`admin:${TEST_ADMIN_CHAT}`);
    expect(ok.statusCode).toBe(200);
    const cookie = String(ok.headers['set-cookie']).split(';')[0]!;
    expect((await ctx.app.inject({ url: '/api/admin/me', headers: { cookie } })).statusCode).toBe(200);

    for (const initData of ['admin:12345', 'forged', '', 42]) {
      const refused = await login(initData);
      expect(refused.statusCode).toBe(401);
      expect(refused.headers['set-cookie']).toBeUndefined();
    }
  });

  it('is closed while the shop bot is not connected', async () => {
    const app = await ctx.buildApp({ buyerBot: null });
    const response = await app.inject({ method: 'POST', url: '/api/admin/telegram-login', payload: { initData: `admin:${TEST_ADMIN_CHAT}` } });
    expect(response.statusCode).toBe(401);
  });
});

describe("Telegram's signature on a mini app", () => {
  const TOKEN = '123456:TEST-TOKEN';
  const NOW = 1_800_000_000_000;

  /** What Telegram hands a mini app: the fields, signed the way its documentation says. */
  function sign(fields: Record<string, string>, token = TOKEN): string {
    const checkString = Object.entries(fields)
      .map(([key, value]) => `${key}=${value}`)
      .sort()
      .join('\n');
    const key = createHmac('sha256', 'WebAppData').update(token).digest();
    const hash = createHmac('sha256', key).update(checkString).digest('hex');
    return new URLSearchParams({ ...fields, hash }).toString();
  }
  const fields = (overrides: Record<string, string> = {}) => ({
    auth_date: String(NOW / 1000 - 60),
    query_id: 'AAH',
    user: JSON.stringify({ id: 501, first_name: 'Вазген', username: 'vazgen' }),
    ...overrides,
  });

  it('names the account when the signature is right', () => {
    expect(verifyInitData(TOKEN, sign(fields()), NOW)).toBe(501);
  });

  it.each([
    ['another bot signed it', sign(fields(), '999:OTHER')],
    ['a field was changed afterwards', sign(fields()).replace('501', '777')],
    ['it is older than a day', sign(fields({ auth_date: String(NOW / 1000 - 90_000) }))],
    ['there is no user', sign({ auth_date: String(NOW / 1000 - 60) })],
    ['the user is not JSON', sign(fields({ user: 'vazgen' }))],
    ['there is no hash', new URLSearchParams(fields()).toString()],
    ['the hash is not a hash', `${new URLSearchParams(fields()).toString()}&hash=zz`],
    ['it is empty', ''],
    ['it is enormous', 'a='.padEnd(5000, 'x')],
  ])('answers nobody when %s', (_name, initData) => {
    expect(verifyInitData(TOKEN, initData, NOW)).toBeNull();
  });
});

describe('the way there, in Yandex Maps', () => {
  it('builds a route link from two typed addresses, adding the city where it is missing', async () => {
    const { yandexRouteUrl } = await import('@alyosha/shared');
    const url = new URL(yandexRouteUrl('проспект Тигран Мец, 59', ' ул. Абовяна, 1 '));
    expect(url.origin + url.pathname).toBe('https://yandex.com/maps/');
    expect(url.searchParams.get('rtext')).toBe('Ереван, проспект Тигран Мец, 59~Ереван, ул. Абовяна, 1');
    expect(url.searchParams.get('rtt')).toBe('auto');
    // An address that names the city keeps its own spelling; no start means «from where I am».
    expect(new URL(yandexRouteUrl(null, 'Yerevan, Abovyan 1')).searchParams.get('rtext')).toBe('~Yerevan, Abovyan 1');
  });

  it('builds the embeddable maps the same way: one address found, or a route between two', async () => {
    const { yandexPlaceWidgetUrl, yandexRouteWidgetUrl } = await import('@alyosha/shared');
    const place = new URL(yandexPlaceWidgetUrl('ул. Абовяна, 1'));
    expect(place.origin + place.pathname).toBe('https://yandex.com/map-widget/v1/');
    expect(Object.fromEntries(place.searchParams)).toEqual({ mode: 'search', text: 'Ереван, ул. Абовяна, 1', z: '16' });
    // Nothing typed yet: the city, not a search for nothing.
    expect(Object.fromEntries(new URL(yandexPlaceWidgetUrl('  ')).searchParams)).toEqual({ ll: '44.5136,40.1811', z: '12' });
    const route = new URL(yandexRouteWidgetUrl('Ереван, проспект Тигран Мец, 59', 'ул. Туманяна, 10'));
    expect(Object.fromEntries(route.searchParams)).toEqual({ mode: 'routes', rtext: 'Ереван, проспект Тигран Мец, 59~Ереван, ул. Туманяна, 10', rtt: 'auto' });
  });
});

describe("the courier's code, from the first minute", () => {
  it('is made with a courier order, shown to its buyer, and is the code of its delivery', async () => {
    await addCourier(VAZGEN, 'Вазген');
    const product = await addProduct(ctx.db);
    const placed = await postOrder(ctx.app, orderBody([{ productId: product, qty: 1 }], { deliveryMethod: 'courier', deliveryAddress: 'ул. Абовяна, 1' }));
    expect(placed.statusCode).toBe(201);
    const shown = placed.json().order.deliveryCode as string;
    expect(shown).toMatch(/^\d{4}$/);

    const orderId = (await ctx.db.select({ id: orders.id }).from(orders)).at(-1)!.id;
    const delivery = (await offer(orderId)).json().delivery;
    expect(delivery.code).toBe(shown);

    // Called off and sent out again: the buyer's code stays the one he was shown.
    await asAdmin({ method: 'DELETE', url: `/api/admin/orders/${orderId}/delivery` });
    expect((await offer(orderId)).json().delivery.code).toBe(shown);

    await step(VAZGEN, delivery.id + 1, 'accept');
    await step(VAZGEN, delivery.id + 1, 'picked-up');
    expect((await step(VAZGEN, delivery.id + 1, 'delivered', { code: shown })).statusCode).toBe(200);
  });

  it('is not made for an order the buyer collects himself', async () => {
    const product = await addProduct(ctx.db);
    const placed = await postOrder(ctx.app, orderBody([{ productId: product, qty: 1 }]));
    expect(placed.json().order.deliveryCode).toBeNull();
  });

  it('an order from before the code was made with it still gets one when it is sent out', async () => {
    await addCourier(VAZGEN, 'Вазген');
    const orderId = await addOrder();
    await ctx.db.update(orders).set({ deliveryCode: null }).where(eq(orders.id, orderId));
    expect((await offer(orderId)).json().delivery.code).toMatch(/^\d{4}$/);
  });
});

describe("the shop's notes for the courier", () => {
  const addNote = (orderId: number, note: string) => asAdmin({ method: 'POST', url: `/api/admin/orders/${orderId}/delivery/notes`, payload: { note } });
  const removeNote = (orderId: number, noteId: number) => asAdmin({ method: 'DELETE', url: `/api/admin/orders/${orderId}/delivery/notes/${noteId}` });
  const notesTo = (chatId: number) => ctx.sent.courier.filter((message) => message.chatId === chatId && message.messageId !== undefined);

  it('are a list: each a message of its own to the courier who has the order, and taken back with it', async () => {
    await addCourier(VAZGEN, 'Вазген');
    const orderId = await addOrder();
    expect((await offer(orderId, { note: '  Заказ в двух пакетах ' })).statusCode).toBe(200);
    const delivery = (await getOrder(orderId)).delivery!;
    expect(delivery.notes.map((note) => note.text)).toEqual(['Заказ в двух пакетах']);
    // Not in the offer: the notes are for whoever takes the order.
    expect(toCourier(VAZGEN).join('\n')).not.toContain('двух пакетах');

    // Written before anyone took it: it waits.
    expect((await addNote(orderId, 'Заморозка')).statusCode).toBe(200);
    expect(notesTo(VAZGEN)).toHaveLength(0);

    expect((await step(VAZGEN, delivery.id, 'accept')).statusCode).toBe(200);
    expect(notesTo(VAZGEN).map((message) => message.text)).toEqual([
      expect.stringContaining('от магазина: Заказ в двух пакетах'),
      expect.stringContaining('от магазина: Заморозка'),
    ]);
    expect((await home(VAZGEN)).active[0]).toMatchObject({ shopNotes: [{ text: 'Заказ в двух пакетах' }, { text: 'Заморозка' }], comment: 'Домофон 5' });

    // One more on the way: it reaches him at once.
    const third = await addNote(orderId, 'Позвони покупателю за 5 минут');
    const notes = (third.json() as AdminOrder).delivery!.notes;
    expect(notes.map((note) => note.text)).toEqual(['Заказ в двух пакетах', 'Заморозка', 'Позвони покупателю за 5 минут']);
    expect(notesTo(VAZGEN)).toHaveLength(3);
    const sentThird = notesTo(VAZGEN)[2]!;

    // Removed here, removed in his chat.
    const removed = await removeNote(orderId, notes[2]!.id);
    expect((removed.json() as AdminOrder).delivery!.notes).toHaveLength(2);
    expect(ctx.sent.courierRemoved).toEqual([{ chatId: VAZGEN, messageId: sentThird.messageId }]);
    expect((await home(VAZGEN)).active[0]!.shopNotes).toHaveLength(2);
    expect((await removeNote(orderId, notes[2]!.id)).statusCode).toBe(409);

    expect((await addNote(orderId, '   ')).statusCode).toBe(400);
    expect((await addNote(orderId, 'x'.repeat(301))).statusCode).toBe(400);
  });

  it('leave the chat of a courier who gave the order up, and go to the next one', async () => {
    await addCourier(VAZGEN, 'Вазген');
    await addCourier(ANNA, 'Анна');
    const orderId = await addOrder();
    await offer(orderId, { note: 'Заказ в двух пакетах' });
    const delivery = (await getOrder(orderId)).delivery!;
    await step(VAZGEN, delivery.id, 'accept');
    const first = notesTo(VAZGEN)[0]!;

    expect((await step(VAZGEN, delivery.id, 'release')).statusCode).toBe(200);
    expect(ctx.sent.courierRemoved).toEqual([{ chatId: VAZGEN, messageId: first.messageId }]);

    await step(ANNA, delivery.id, 'accept');
    expect(notesTo(ANNA).map((message) => message.text)).toEqual([expect.stringContaining('Заказ в двух пакетах')]);
  });

  it('are closed with the delivery', async () => {
    await addCourier(VAZGEN, 'Вазген');
    const orderId = await addOrder();
    await offer(orderId);
    await asAdmin({ method: 'DELETE', url: `/api/admin/orders/${orderId}/delivery` });
    expect((await addNote(orderId, 'Поздно')).statusCode).toBe(409);
  });
});

describe("a courier's history for the owner", () => {
  const history = async (courierId: number) => (await asAdmin({ url: `/api/admin/couriers/${courierId}/history` })).json() as CourierHistory;

  /** An order Vazgen takes, and brings to the door unless told otherwise. */
  async function bring(fee: number, deliver = true): Promise<number> {
    const orderId = await addOrder();
    await offer(orderId, { feeAmd: fee });
    const delivery = (await getOrder(orderId)).delivery!;
    expect((await step(VAZGEN, delivery.id, 'accept')).statusCode).toBe(200);
    if (deliver) {
      await step(VAZGEN, delivery.id, 'picked-up');
      expect((await step(VAZGEN, delivery.id, 'delivered', { code: delivery.code })).statusCode).toBe(200);
    }
    return orderId;
  }

  it('lists the orders he took and groups what he was paid into payouts', async () => {
    const vazgen = await addCourier(VAZGEN, 'Вазген');
    await ctx.db.update(couriers).set({ level: 'trusted' }).where(eq(couriers.id, vazgen));
    expect((await ctx.app.inject({ url: `/api/admin/couriers/${vazgen}/history` })).statusCode).toBe(401);
    expect((await asAdmin({ url: '/api/admin/couriers/9999/history' })).statusCode).toBe(404);

    const first = await bring(1000);
    const second = await bring(1500);
    let seen = await history(vazgen);
    expect(seen).toMatchObject({ owedAmd: 2500, paidAmd: 0, paidThisMonthAmd: 0, payouts: [] });
    expect(seen.deliveries.map((one) => [one.orderId, one.status, one.feePaidAt])).toEqual([
      [second, 'delivered', null],
      [first, 'delivered', null],
    ]);
    expect(seen.deliveries[0]).toMatchObject({ feeAmd: 1500, area: 'Кентрон', address: 'ул. Абовяна, 1, кв. 5', minutes: 0 });

    // The first payout covers both; a later delivery is a payout of its own.
    expect((await asAdmin({ method: 'POST', url: `/api/admin/couriers/${vazgen}/pay` })).json()).toMatchObject({ paidAmd: 2500 });
    const third = await bring(800);
    await asAdmin({ method: 'POST', url: `/api/admin/couriers/${vazgen}/pay` });
    // One he is still carrying, and one the shop called off: in the list, and owed nothing.
    const fourth = await bring(700, false);
    const fifth = await bring(600, false);
    await asAdmin({ method: 'DELETE', url: `/api/admin/orders/${fifth}/delivery` });

    seen = await history(vazgen);
    expect(seen).toMatchObject({ owedAmd: 0, paidAmd: 3300, paidThisMonthAmd: 3300 });
    expect(seen.payouts.map((payout) => [payout.amountAmd, payout.deliveries.map((one) => one.orderId).sort()])).toEqual([
      [800, [third]],
      [2500, [first, second].sort()],
    ]);
    expect(seen.deliveries.map((one) => [one.orderId, one.status])).toEqual([
      [fifth, 'cancelled'],
      [fourth, 'accepted'],
      [third, 'delivered'],
      [second, 'delivered'],
      [first, 'delivered'],
    ]);
    expect(seen.courier).toMatchObject({ id: vazgen, deliveredCount: 3 });
  });

  it('does not hold an order he gave back', async () => {
    const vazgen = await addCourier(VAZGEN, 'Вазген');
    const orderId = await addOrder();
    await offer(orderId);
    const delivery = (await getOrder(orderId)).delivery!;
    await step(VAZGEN, delivery.id, 'accept');
    await step(VAZGEN, delivery.id, 'release');
    const seen = await history(vazgen);
    expect(seen.deliveries).toEqual([]);
    expect(seen.courier.releasedCount).toBe(1);
  });
});

describe('the code at the door, switched off by the owner', () => {
  const codeSwitch = (on: boolean) =>
    ctx.db
      .insert(settings)
      .values({ key: 'delivery_code_required', value: String(on) })
      .onConflictDoUpdate({ target: settings.key, set: { value: String(on) } });

  it('shows the buyer no code, and the courier closes the delivery with one press', async () => {
    await codeSwitch(false);
    await addCourier(VAZGEN, 'Вазген');
    const product = await addProduct(ctx.db, { name: 'Пельмени', priceAmd: 2500 });
    const placed = await postOrder(ctx.app, orderBody([{ productId: product, qty: 1 }], { deliveryMethod: 'courier', deliveryAddress: 'ул. Абовяна, 1' }));
    expect(placed.statusCode).toBe(201);
    expect(placed.json().order.deliveryCode).toBeNull();
    const orderId = (await ctx.db.select({ id: orders.id }).from(orders)).at(-1)!.id;
    await ctx.db.update(orders).set({ telegramChatId: BUYER_CHAT }).where(eq(orders.id, orderId));
    ctx.sent.buyer.length = 0;

    const delivery = (await offer(orderId)).json().delivery;
    expect(delivery.code).toBeNull();
    await step(VAZGEN, delivery.id, 'accept');
    expect((await home(VAZGEN)).active).toMatchObject([{ codeRequired: false }]);

    expect((await step(VAZGEN, delivery.id, 'picked-up')).statusCode).toBe(200);
    expect(toBuyer().at(-1)).toContain('в пути');
    expect(toBuyer().join('\n')).not.toContain('Код');
    expect(toOwner().at(-1)).toMatch(/забрал заказ\.$/);

    const done = await step(VAZGEN, delivery.id, 'delivered', {});
    expect(done.statusCode).toBe(200);
    expect((await getOrder(orderId)).delivery).toMatchObject({ status: 'delivered' });
    expect((await getOrder(orderId)).status).toBe('done');
  });

  it('applies at once to an order already on the road, a locked one too, and comes back when switched on', async () => {
    await addCourier(VAZGEN, 'Вазген');
    const orderId = await addOrder();
    const delivery = (await offer(orderId)).json().delivery;
    await step(VAZGEN, delivery.id, 'accept');
    await step(VAZGEN, delivery.id, 'picked-up');
    const wrongCode = delivery.code === '0000' ? '1111' : '0000';
    for (let i = 0; i < 5; i += 1) await step(VAZGEN, delivery.id, 'delivered', { code: wrongCode });
    expect((await getOrder(orderId)).delivery).toMatchObject({ codeLocked: true });

    // Switched on again in between: nothing closes without the code.
    await codeSwitch(true);
    expect((await step(VAZGEN, delivery.id, 'delivered', {})).statusCode).toBe(400);

    await codeSwitch(false);
    expect((await getOrder(orderId)).delivery).toMatchObject({ code: null, codeLocked: false });
    expect((await step(VAZGEN, delivery.id, 'delivered', {})).statusCode).toBe(200);
    expect((await getOrder(orderId)).delivery).toMatchObject({ status: 'delivered' });
  });
});

describe('«Собран» and the rest of the address', () => {
  it('tells the buyer and the courier the order is packed, takes it out of what is left to hand out, and still lets it be delivered', async () => {
    await addCourier(VAZGEN, 'Вазген');
    const product = await addProduct(ctx.db, { name: 'Пельмени', priceAmd: 2500 });
    const placed = await postOrder(
      ctx.app,
      orderBody([{ productId: product, qty: 2 }], {
        deliveryMethod: 'courier',
        deliveryAddress: 'ул. Абовяна, 1',
        deliveryDetails: 'подъезд 2 · этаж 5 · кв. 17 · домофон 17К',
      }),
    );
    expect(placed.statusCode).toBe(201);
    expect(placed.json().order).toMatchObject({ deliveryAddress: 'ул. Абовяна, 1', deliveryDetails: 'подъезд 2 · этаж 5 · кв. 17 · домофон 17К' });
    const orderId = (await ctx.db.select({ id: orders.id }).from(orders)).at(-1)!.id;
    await ctx.db.update(orders).set({ telegramChatId: BUYER_CHAT }).where(eq(orders.id, orderId));
    // The owner's message carries the whole address.
    expect(formatOrderMessage(await getOrder(orderId))).toContain('ул. Абовяна, 1 · подъезд 2 · этаж 5 · кв. 17 · домофон 17К');
    ctx.sent.buyer.length = 0;

    const today = async () => (await asAdmin({ url: '/api/admin/today' })).json();
    expect(await today()).toMatchObject({ newOrders: 1, packedOrders: 0, totals: [{ qty: 2 }] });

    // A courier takes it: only now does he see the address, with the rest on its own line.
    const delivery = (await offer(orderId)).json().delivery;
    expect(JSON.stringify(await home(VAZGEN))).not.toContain('подъезд');
    await step(VAZGEN, delivery.id, 'accept');
    expect((await home(VAZGEN)).active).toMatchObject([{ address: 'ул. Абовяна, 1', addressDetails: 'подъезд 2 · этаж 5 · кв. 17 · домофон 17К', orderPacked: false }]);
    expect(toCourier(VAZGEN).join('\n')).toContain('Доставить: ул. Абовяна, 1 · подъезд 2');

    // Packed: the buyer and the courier hear, and the goods are no longer among what is left to hand out.
    ctx.sent.courier.length = 0;
    const packed = await asAdmin({ method: 'PATCH', url: `/api/admin/orders/${orderId}`, payload: { status: 'packed' } });
    expect(packed.statusCode).toBe(200);
    expect(packed.json()).toMatchObject({ ok: true, order: { status: 'packed' } });
    expect(toBuyer().at(-1)).toContain('Заказ собран');
    expect(toBuyer().at(-1)).toContain('курьеру');
    expect(toCourier(VAZGEN)).toEqual(['📦 Заказ A-0001 собран: его можно забирать.']);
    expect(await today()).toMatchObject({ newOrders: 0, confirmedOrders: 0, packedOrders: 1, totals: [] });
    expect((await home(VAZGEN)).active).toMatchObject([{ orderPacked: true }]);

    // The delivery goes on as before.
    await step(VAZGEN, delivery.id, 'picked-up');
    expect((await step(VAZGEN, delivery.id, 'delivered', { code: delivery.code })).statusCode).toBe(200);
    expect((await getOrder(orderId)).status).toBe('done');
  });

  it('words «Собран» for a pickup order as ready to collect, and a packed order can still be offered to couriers', async () => {
    const product = await addProduct(ctx.db, { name: 'Пельмени', priceAmd: 2500 });
    await postOrder(ctx.app, orderBody([{ productId: product, qty: 1 }]));
    const pickupId = (await ctx.db.select({ id: orders.id }).from(orders)).at(-1)!.id;
    await ctx.db.update(orders).set({ telegramChatId: BUYER_CHAT }).where(eq(orders.id, pickupId));
    ctx.sent.buyer.length = 0;
    await asAdmin({ method: 'PATCH', url: `/api/admin/orders/${pickupId}`, payload: { status: 'packed' } });
    expect(toBuyer().at(-1)).toContain('можно забирать');

    await addCourier(VAZGEN, 'Вазген');
    const courierId = await addOrder();
    await asAdmin({ method: 'PATCH', url: `/api/admin/orders/${courierId}`, payload: { status: 'packed' } });
    expect((await offer(courierId)).statusCode).toBe(200);
  });
});
