import { formatAmd, type AdminDelivery, type DeliveryOfferInput } from '@alyosha/shared';
import { and, eq, ne } from 'drizzle-orm';
import type { Db } from '../db/client';
import { couriers, orders } from '../db/schema';
import type { BuyerBot, Keyboard } from './buyer-bot';
import { courierByTelegram, type CourierBot } from './couriers';
import {
  acceptDelivery,
  cancelDelivery,
  completeDeliveryByOwner,
  deliverWithCode,
  describeOffer,
  getDelivery,
  markFeesPaid,
  offerDelivery,
  pickUpDelivery,
  releaseDelivery,
  type DeliverResult,
  type DeliveryRow,
  type OfferResult,
} from './deliveries';
import { changeOrderStatusAndTell } from './order-status';
import { getSettings } from './settings';

// A delivery's steps, each with its messages. Three parties hear about them, in two bots:
// couriers in the delivery bot; the owner (his admin chats) and the buyer in the shop's own.
// A bot that is not connected is simply silent: the step itself always happens.

export interface Bots {
  shop: BuyerBot | null;
  courier: CourierBot | null;
}

type CourierRow = typeof couriers.$inferSelect;

const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const nameOf = (courier: Pick<CourierRow, 'firstName' | 'lastName'>) => escape(`${courier.firstName ?? ''} ${courier.lastName ?? ''}`.trim());

export const DELIVERY_TEXTS = {
  taken: 'Этот заказ уже взял другой курьер.',
  notApproved: 'Брать заказы могут только подтверждённые курьеры.',
  takeButton: '✅ Взять заказ',
  cabinetButton: '📋 Открыть кабинет',
} as const;

/** The button that opens the courier's cabinet inside Telegram; nothing while the bot has no address for it. */
export function cabinetKeyboard(bot: CourierBot | null): Keyboard | undefined {
  return bot?.miniAppUrl ? [[{ text: DELIVERY_TEXTS.cabinetButton, webApp: bot.miniAppUrl }]] : undefined;
}

function tellOwner(bots: Bots, text: string, orderId: number): void {
  const keyboard: Keyboard | undefined = bots.shop?.adminUrl ? [[{ text: 'Открыть заказ', url: `${bots.shop.adminUrl}/orders/${orderId}` }]] : undefined;
  for (const chatId of bots.shop?.adminChatIds ?? []) void bots.shop?.send(chatId, text, keyboard);
}

async function orderOf(db: Db, row: DeliveryRow) {
  const [order] = await db.select().from(orders).where(eq(orders.id, row.orderId));
  return order!;
}

async function courierOf(db: Db, id: number | null): Promise<CourierRow | null> {
  if (id === null) return null;
  const [courier] = await db.select().from(couriers).where(eq(couriers.id, id));
  return courier ?? null;
}

/** Writes the offer to everyone who may take it; `except`: the courier who has just given it back. */
async function sendOffer(db: Db, bots: Bots, row: DeliveryRow, except?: number): Promise<void> {
  if (!bots.courier) return;
  const offer = await describeOffer(db, row);
  const people = await db
    .select({ id: couriers.id, chatId: couriers.telegramUserId })
    .from(couriers)
    .where(and(eq(couriers.status, 'approved'), row.onlyCourierId !== null ? eq(couriers.id, row.onlyCourierId) : ne(couriers.id, except ?? 0)));

  const text = [
    offer.personal ? `🛵 <b>Заказ ${offer.orderNumber} для вас</b>` : `🛵 <b>Новый заказ ${offer.orderNumber}</b>`,
    `Куда: ${offer.area ? escape(offer.area) : 'уточняется'}`,
    `Вознаграждение: <b>${formatAmd(offer.feeAmd)}</b>`,
    '',
    ...offer.items.map((item) => `• ${escape(item.name)} × ${item.qty}`),
    '',
    'Адрес и телефон покупателя покажем после того, как вы возьмёте заказ.',
  ].join('\n');
  const keyboard: Keyboard = [[{ text: DELIVERY_TEXTS.takeButton, data: `a:${row.id}` }], ...(cabinetKeyboard(bots.courier) ?? [])];
  for (const person of people) void bots.courier.send(person.chatId, text, keyboard);
}

// ---------- The owner's steps ----------

export async function offerAndTell(db: Db, bots: Bots, orderId: number, input: DeliveryOfferInput): Promise<OfferResult> {
  const result = await offerDelivery(db, orderId, input);
  if (result.ok) await sendOffer(db, bots, result.row);
  return result;
}

/** The courier who had the order, if anyone, is told it is off. */
export async function tellCancelled(db: Db, bots: Bots, row: DeliveryRow): Promise<void> {
  const courier = await courierOf(db, row.courierId);
  if (!courier) return;
  const order = await orderOf(db, row);
  void bots.courier?.send(courier.telegramUserId, `❌ Заказ ${order.publicNumber} отменён магазином. Везти его не нужно.`);
}

/** The owner closed a delivery himself: the courier is told his part is over and what he earned. */
export async function tellClosedByOwner(db: Db, bots: Bots, row: DeliveryRow): Promise<void> {
  const courier = await courierOf(db, row.courierId);
  if (!courier) return;
  const order = await orderOf(db, row);
  void bots.courier?.send(courier.telegramUserId, `✅ Магазин закрыл доставку заказа ${order.publicNumber}. Вам начислено ${formatAmd(row.feeAmd)}.`);
}

export async function cancelAndTell(db: Db, bots: Bots, id: number): Promise<AdminDelivery | null> {
  const row = await cancelDelivery(db, id);
  if (!row) return null;
  await tellCancelled(db, bots, row);
  return getDelivery(db, id);
}

/**
 * The owner closes a delivery without the code. The order becomes «Выполнен» with it, which also
 * tells the buyer; the courier is told his part is over and what he earned.
 */
export async function completeByOwnerAndTell(db: Db, bots: Bots, id: number): Promise<AdminDelivery | null> {
  const row = await completeDeliveryByOwner(db, id);
  if (!row) return null;
  await tellClosedByOwner(db, bots, row);
  await changeOrderStatusAndTell(db, bots, row.orderId, 'done');
  return getDelivery(db, id);
}

/** The owner paid a courier what he owed him. Answers the sum; 0 when nothing was owed. */
export async function payAndTell(db: Db, bots: Bots, courierId: number): Promise<number> {
  const paid = await markFeesPaid(db, courierId);
  const courier = paid > 0 ? await courierOf(db, courierId) : null;
  if (courier) void bots.courier?.send(courier.telegramUserId, `💸 Магазин отметил выплату: <b>${formatAmd(paid)}</b>.`);
  return paid;
}

// ---------- The courier's steps ----------

/** «Взять заказ» pressed under an offer in the delivery bot's chat. */
export async function handleTakeButton(db: Db, bots: Bots, callback: { id?: unknown; data?: unknown; from?: { id?: unknown } }): Promise<void> {
  const bot = bots.courier;
  const id = Number(/^a:(\d+)$/.exec(String(callback.data))?.[1]);
  if (!bot || typeof callback.id !== 'string' || typeof callback.from?.id !== 'number' || !Number.isInteger(id)) return;
  const courier = await courierByTelegram(db, callback.from.id);
  if (typeof courier === 'string') return bot.answer(callback.id, DELIVERY_TEXTS.notApproved, true);
  if (!(await acceptAndTell(db, bots, courier, id))) return bot.answer(callback.id, DELIVERY_TEXTS.taken, true);
  return bot.answer(callback.id, 'Заказ ваш.');
}

export async function acceptAndTell(db: Db, bots: Bots, courier: CourierRow, id: number): Promise<boolean> {
  const row = await acceptDelivery(db, courier.id, id);
  if (!row) return false;
  const order = await orderOf(db, row);
  const settings = await getSettings(db);
  void bots.courier?.send(
    courier.telegramUserId,
    [
      `✅ <b>Заказ ${order.publicNumber} ваш.</b>`,
      `Забрать: ${escape(settings.pickupAddress)}`,
      `Доставить: ${escape(order.deliveryAddress ?? '')}`,
      `Покупатель: ${escape(order.customerName)}, ${escape(order.customerPhone)}`,
      ...(order.comment ? [`Комментарий: ${escape(order.comment)}`] : []),
      '',
      'Заказ оплачен: денег с покупателя не берите.',
      'Когда заберёте заказ в магазине, отметьте это в кабинете.',
    ].join('\n'),
    cabinetKeyboard(bots.courier),
  );
  tellOwner(bots, `🛵 <b>${order.publicNumber}</b>: курьер ${nameOf(courier)} взял заказ и едет за ним.`, order.id);
  return true;
}

export async function releaseAndTell(db: Db, bots: Bots, courier: CourierRow, id: number): Promise<boolean> {
  const row = await releaseDelivery(db, courier.id, id);
  if (!row) return false;
  const order = await orderOf(db, row);
  tellOwner(bots, `↩️ <b>${order.publicNumber}</b>: курьер ${nameOf(courier)} отказался от заказа. Он снова предложен курьерам.`, order.id);
  await sendOffer(db, bots, row, courier.id);
  return true;
}

export async function pickUpAndTell(db: Db, bots: Bots, courier: CourierRow, id: number): Promise<boolean> {
  const row = await pickUpDelivery(db, courier.id, id);
  if (!row) return false;
  const order = await orderOf(db, row);
  // The buyer gets the code where he follows the order; if he does not, the owner has to pass it on.
  if (order.telegramChatId !== null && bots.shop) {
    void bots.shop.send(
      order.telegramChatId,
      [
        `🛵 <b>Заказ ${order.publicNumber} в пути.</b>`,
        `Курьер: ${escape(courier.firstName ?? '')}.`,
        `Код для курьера: <b>${row.code}</b>. Назовите его, когда получите заказ.`,
      ].join('\n'),
    );
    tellOwner(bots, `📦 <b>${order.publicNumber}</b>: курьер ${nameOf(courier)} забрал заказ. Код покупателю отправлен.`, order.id);
  } else {
    tellOwner(
      bots,
      `📦 <b>${order.publicNumber}</b>: курьер ${nameOf(courier)} забрал заказ.\nПокупатель бота не подключил: сообщите ему код <b>${row.code}</b>, ${escape(order.customerPhone)}.`,
      order.id,
    );
  }
  return true;
}

export async function deliverAndTell(db: Db, bots: Bots, courier: CourierRow, id: number, code: string): Promise<DeliverResult> {
  const result = await deliverWithCode(db, courier.id, id, code);
  if (result.ok) {
    const order = await orderOf(db, result.row);
    tellOwner(bots, `✅ <b>${order.publicNumber}</b>: доставлен, курьер ${nameOf(courier)}. К выплате ему: ${formatAmd(result.row.feeAmd)}.`, order.id);
    // «Выполнен» tells the buyer in the shop's usual words.
    await changeOrderStatusAndTell(db, bots, result.row.orderId, 'done');
  } else if (result.error === 'locked' && result.justLocked) {
    const order = await orderOf(db, result.row);
    tellOwner(
      bots,
      `⚠️ <b>${order.publicNumber}</b>: курьер ${nameOf(courier)} несколько раз ввёл неверный код. Свяжитесь с ним и закройте доставку сами, на странице заказа.`,
      order.id,
    );
  }
  return result;
}
