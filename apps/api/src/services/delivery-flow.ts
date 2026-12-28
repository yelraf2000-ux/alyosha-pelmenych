import {
  FAVOURITES_HEAD_START_MINUTES,
  formatAmd,
  formatDistance,
  fullAddress,
  NOVICE_MAX_ORDER_AMD,
  PICKUP_LATE_MINUTES,
  UNCLAIMED_ALERT_MINUTES,
  type AdminDelivery,
  type DeliveryOfferInput,
} from '@alyosha/shared';
import { and, eq, isNull, lte, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { couriers, deliveries, orders } from '../db/schema';
import type { BuyerBot, Keyboard } from './buyer-bot';
import { courierByTelegram, type CourierBot } from './couriers';
import {
  acceptDelivery,
  addTrailPoint,
  cancelDelivery,
  carriedBy,
  completeDeliveryByOwner,
  deliverWithCode,
  describeOffer,
  getDelivery,
  isSharingLocation,
  markFeesPaid,
  offerDelivery,
  pickUpDelivery,
  pinsOf,
  promoteIfEarned,
  releaseDelivery,
  addDeliveryNote,
  notesOf,
  removeDeliveryNote,
  setNoteMessage,
  type NoteRow,
  saveCourierLocation,
  savePins,
  type AcceptResult,
  type DeliverResult,
  type DeliveryRow,
  type MapPin,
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

/** How long a map pin in a chat may keep moving; a delivery is long over by then. */
const PIN_LIVE_SECONDS = 4 * 60 * 60;
/** A live location shared «until I turn it off» has no end; this far ahead is as good. */
const FOREVER_MS = 365 * 24 * 60 * 60 * 1000;

const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const nameOf = (courier: Pick<CourierRow, 'firstName' | 'lastName'>) => escape(`${courier.firstName ?? ''} ${courier.lastName ?? ''}`.trim());
const minutesAgo = (now: Date, minutes: number) => new Date(now.getTime() - minutes * 60_000);

export const DELIVERY_TEXTS = {
  taken: 'Этот заказ уже взял другой курьер.',
  busy: 'Сначала довезите заказ, который уже взяли: новичок берёт по одному.',
  tooBig: `Этот заказ дороже ${formatAmd(NOVICE_MAX_ORDER_AMD)}: такие берут проверенные курьеры.`,
  notApproved: 'Брать заказы могут только подтверждённые курьеры.',
  takeButton: '✅ Взять заказ',
  cabinetButton: '📋 Открыть кабинет',
  howToShare:
    'Включите трансляцию геопозиции: в этом чате нажмите 📎 → «Геопозиция» → «Транслировать геопозицию» и выберите срок не меньше часа. Покупатель увидит вас на карте.',
  sharingOn: '📍 Геопозиция транслируется. Спасибо! Выключите её, когда закончите доставки.',
  sharingOff: 'Трансляция геопозиции выключена.',
  promoted: '⭐ <b>Вы теперь проверенный курьер.</b>\nМожно брать несколько заказов сразу и заказы на любую сумму.',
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

/**
 * Writes the offer to those who may take it. An order for one courier goes to him. An order for
 * everyone goes to the owner's favourites while it is theirs alone, and to `audience` otherwise:
 * `others` are the couriers the favourites' head start kept waiting. A novice is not told about
 * an order too large for him. `except`: the courier who has just given the order back.
 */
async function sendOffer(db: Db, bots: Bots, row: DeliveryRow, audience: 'everyone' | 'others' = 'everyone', except?: number): Promise<void> {
  if (!bots.courier) return;
  const offer = await describeOffer(db, row);
  const approved = await db.select().from(couriers).where(eq(couriers.status, 'approved'));
  const people = approved.filter((courier) => {
    if (row.onlyCourierId !== null) return courier.id === row.onlyCourierId;
    if (courier.id === except) return false;
    if (courier.level === 'novice' && offer.goodsAmd > NOVICE_MAX_ORDER_AMD) return false;
    if (row.widenedAt === null) return courier.isFavourite;
    return audience === 'others' ? !courier.isFavourite : true;
  });

  const { pickupAddress } = await getSettings(db);
  const text = [
    offer.personal ? `🛵 <b>Заказ ${offer.orderNumber} для вас</b>` : `🛵 <b>Новый заказ ${offer.orderNumber}</b>`,
    ...(pickupAddress ? [`Забрать: ${escape(pickupAddress)}`] : []),
    `Куда: ${offer.area ? escape(offer.area) : 'уточняется'}`,
    ...(offer.distanceM !== null ? [`Расстояние: <b>${formatDistance(offer.distanceM)}</b> от магазина по дороге`] : []),
    `Вознаграждение: <b>${formatAmd(offer.feeAmd)}</b>`,
    ...(offer.freeForBuyer ? ['Доставка для покупателя бесплатная: вознаграждение платит магазин.'] : []),
    '',
    ...offer.items.map((item) => `• ${escape(item.name)} × ${item.qty}`),
    '',
    'Адрес и телефон покупателя покажем после того, как вы возьмёте заказ.',
  ].join('\n');
  const keyboard: Keyboard = [[{ text: DELIVERY_TEXTS.takeButton, data: `a:${row.id}` }], ...(cabinetKeyboard(bots.courier) ?? [])];
  for (const person of people) void bots.courier.send(person.telegramUserId, text, keyboard);
}

// ---------- The moving pin on the map ----------

/** Starts or moves the pins that show a carried order's courier to its buyer and to the owner. */
async function movePins(db: Db, bots: Bots, row: DeliveryRow, lat: number, lng: number): Promise<void> {
  const shop = bots.shop;
  if (!shop) return;
  const pins = pinsOf(row);
  if (pins.length > 0) {
    for (const pin of pins) void shop.moveLiveLocation(pin.chatId, pin.messageId, lat, lng);
    return;
  }
  const order = await orderOf(db, row);
  const chats = [...new Set([...(order.telegramChatId !== null ? [order.telegramChatId] : []), ...shop.adminChatIds])];
  const started: MapPin[] = [];
  for (const chatId of chats) {
    const messageId = await shop.sendLiveLocation(chatId, lat, lng, PIN_LIVE_SECONDS);
    if (messageId !== null) started.push({ chatId, messageId });
  }
  await savePins(db, row.id, started);
}

/** The delivery is over, one way or another: its pins stop moving. */
async function stopPins(db: Db, bots: Bots, row: DeliveryRow): Promise<void> {
  const pins = pinsOf(row);
  if (pins.length === 0) return;
  for (const pin of pins) void bots.shop?.stopLiveLocation(pin.chatId, pin.messageId);
  await savePins(db, row.id, []);
}

interface LocationMessage {
  date?: unknown;
  from?: { id?: unknown };
  chat?: { id?: unknown; type?: unknown };
  location?: { latitude?: unknown; longitude?: unknown; live_period?: unknown };
}

/**
 * A location in the delivery bot's chat: the first message of a live location, or one of its
 * updates (Telegram sends those as edits of that message). A live one carries `live_period`;
 * its last update, when the courier stops sharing or the time runs out, does not.
 */
export async function handleCourierLocation(db: Db, bots: Bots, message: LocationMessage, now = new Date()): Promise<void> {
  const chatId = message.chat?.id;
  const { latitude: lat, longitude: lng, live_period: period } = message.location ?? {};
  if (typeof chatId !== 'number' || message.chat?.type !== 'private' || message.from?.id !== chatId) return;
  if (typeof lat !== 'number' || typeof lng !== 'number' || Math.abs(lat) > 90 || Math.abs(lng) > 180) return;
  const courier = await courierByTelegram(db, chatId);
  if (typeof courier === 'string') return;

  // The period counts from when the message was first sent.
  const sentAt = typeof message.date === 'number' ? message.date * 1000 : now.getTime();
  const liveUntil = typeof period === 'number' && period > 0 ? new Date(Math.min(sentAt + period * 1000, now.getTime() + FOREVER_MS)) : null;
  const wasSharing = isSharingLocation(courier, now);
  const saved = await saveCourierLocation(db, courier.id, { lat, lng, liveUntil }, now);
  if (!saved) return;
  const sharing = isSharingLocation(saved, now);

  if (sharing && !wasSharing) void bots.courier?.send(chatId, DELIVERY_TEXTS.sharingOn);
  // A single pin dropped into the chat is not a broadcast: he is told how to start one.
  if (!sharing && !wasSharing) void bots.courier?.send(chatId, DELIVERY_TEXTS.howToShare);
  if (!sharing && wasSharing) void bots.courier?.send(chatId, DELIVERY_TEXTS.sharingOff);

  if (!sharing) return;
  for (const row of await carriedBy(db, courier.id)) {
    await addTrailPoint(db, row.id, lat, lng, now);
    await movePins(db, bots, row, lat, lng);
  }
}

// ---------- The owner's steps ----------

export async function offerAndTell(db: Db, bots: Bots, orderId: number, input: DeliveryOfferInput): Promise<OfferResult> {
  const result = await offerDelivery(db, orderId, input);
  if (result.ok) await sendOffer(db, bots, result.row);
  return result;
}

/** A note goes to the courier as a message of its own, remembered so that it can be taken back. */
async function sendNote(db: Db, bots: Bots, courier: CourierRow, orderNumber: string, note: NoteRow): Promise<void> {
  const messageId = (await bots.courier?.sendNote(courier.telegramUserId, `📝 <b>${orderNumber}</b>, от магазина: ${escape(note.text)}`)) ?? null;
  await setNoteMessage(db, note.id, messageId);
}

/** The notes' messages leave the chat of a courier who no longer has the order. */
async function takeNotesBack(db: Db, bots: Bots, courier: CourierRow, deliveryId: number): Promise<void> {
  for (const note of await notesOf(db, deliveryId)) {
    if (note.messageId === null) continue;
    void bots.courier?.remove(courier.telegramUserId, note.messageId);
    await setNoteMessage(db, note.id, null);
  }
}

/** The owner wrote one more note: the courier who has the order reads it at once. False: the delivery is over, or full of notes. */
export async function addNoteAndTell(db: Db, bots: Bots, id: number, text: string): Promise<boolean> {
  const added = await addDeliveryNote(db, id, text);
  if (!added) return false;
  const courier = await courierOf(db, added.row.courierId);
  if (courier) await sendNote(db, bots, courier, (await orderOf(db, added.row)).publicNumber, added.note);
  return true;
}

/** The owner took a note away: its message leaves the courier's chat as well. */
export async function removeNoteAndTell(db: Db, bots: Bots, id: number, noteId: number): Promise<boolean> {
  const removed = await removeDeliveryNote(db, id, noteId);
  if (!removed) return false;
  const courier = await courierOf(db, removed.row.courierId);
  if (courier && removed.note.messageId !== null) void bots.courier?.remove(courier.telegramUserId, removed.note.messageId);
  return true;
}

/** The courier who had the order, if anyone, is told it is off. */
export async function tellCancelled(db: Db, bots: Bots, row: DeliveryRow): Promise<void> {
  await stopPins(db, bots, row);
  const courier = await courierOf(db, row.courierId);
  if (!courier) return;
  const order = await orderOf(db, row);
  void bots.courier?.send(courier.telegramUserId, `❌ Заказ ${order.publicNumber} отменён магазином. Везти его не нужно.`);
}

/** The shop has packed the order: the courier who took it, and has not picked it up yet, hears it is ready. */
export async function tellPacked(db: Db, bots: Bots, orderId: number): Promise<void> {
  const [row] = await db
    .select()
    .from(deliveries)
    .where(and(eq(deliveries.orderId, orderId), eq(deliveries.status, 'accepted')));
  const courier = row ? await courierOf(db, row.courierId) : null;
  if (!row || !courier) return;
  const order = await orderOf(db, row);
  void bots.courier?.send(courier.telegramUserId, `📦 Заказ ${order.publicNumber} собран: его можно забирать.`);
}

/** A delivery has just become «delivered»: its pins stop, and a novice may have earned his level. */
async function afterDelivered(db: Db, bots: Bots, row: DeliveryRow): Promise<void> {
  await stopPins(db, bots, row);
  if (row.courierId === null || !(await promoteIfEarned(db, row.courierId))) return;
  const courier = await courierOf(db, row.courierId);
  if (courier) void bots.courier?.send(courier.telegramUserId, DELIVERY_TEXTS.promoted);
}

/** The owner closed a delivery himself: the courier is told his part is over and what he earned. */
export async function tellClosedByOwner(db: Db, bots: Bots, row: DeliveryRow): Promise<void> {
  const courier = await courierOf(db, row.courierId);
  if (courier) {
    const order = await orderOf(db, row);
    void bots.courier?.send(courier.telegramUserId, `✅ Магазин закрыл доставку заказа ${order.publicNumber}. Вам начислено ${formatAmd(row.feeAmd)}.`);
  }
  await afterDelivered(db, bots, row);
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
  const result = await acceptAndTell(db, bots, courier, id);
  if (result.ok) return bot.answer(callback.id, 'Заказ ваш.');
  const why = result.error === 'busy' ? DELIVERY_TEXTS.busy : result.error === 'too_big' ? DELIVERY_TEXTS.tooBig : DELIVERY_TEXTS.taken;
  return bot.answer(callback.id, why, true);
}

export async function acceptAndTell(db: Db, bots: Bots, courier: CourierRow, id: number): Promise<AcceptResult> {
  const result = await acceptDelivery(db, courier.id, id);
  if (!result.ok) return result;
  const order = await orderOf(db, result.row);
  const settings = await getSettings(db);
  await bots.courier?.send(
    courier.telegramUserId,
    [
      `✅ <b>Заказ ${order.publicNumber} ваш.</b>`,
      `Забрать: ${escape(settings.pickupAddress)}`,
      `Доставить: ${escape(fullAddress(order.deliveryAddress, order.deliveryDetails))}`,
      `Покупатель: ${escape(order.customerName)}, ${escape(order.customerPhone)}`,
      ...(order.comment ? [`Комментарий покупателя: ${escape(order.comment)}`] : []),
      '',
      'Заказ оплачен: денег с покупателя не берите.',
      'Когда заберёте заказ в магазине, отметьте это в кабинете.',
      // Asked for before the pickup, so that he is not held up at the shop's door.
      ...(settings.courierTrackingRequired && !isSharingLocation(courier) ? ['', DELIVERY_TEXTS.howToShare] : []),
    ].join('\n'),
    cabinetKeyboard(bots.courier),
  );
  // What the shop wrote before anyone took the order: each note a message of its own, after the order's.
  for (const note of await notesOf(db, result.row.id)) await sendNote(db, bots, courier, order.publicNumber, note);
  tellOwner(bots, `🛵 <b>${order.publicNumber}</b>: курьер ${nameOf(courier)} взял заказ и едет за ним.`, order.id);
  return result;
}

export async function releaseAndTell(db: Db, bots: Bots, courier: CourierRow, id: number): Promise<boolean> {
  const row = await releaseDelivery(db, courier.id, id);
  if (!row) return false;
  const order = await orderOf(db, row);
  await takeNotesBack(db, bots, courier, row.id);
  tellOwner(bots, `↩️ <b>${order.publicNumber}</b>: курьер ${nameOf(courier)} отказался от заказа. Он снова предложен курьерам.`, order.id);
  await sendOffer(db, bots, row, 'everyone', courier.id);
  return true;
}

/** `need_location`: the owner requires a live location, and this courier is not sharing one. */
export async function pickUpAndTell(db: Db, bots: Bots, courier: CourierRow, id: number): Promise<true | 'gone' | 'need_location'> {
  const settings = await getSettings(db);
  if (settings.courierTrackingRequired && !isSharingLocation(courier)) {
    // Only for an order he really has: for anything else «gone» is the truth.
    const [mine] = await db
      .select({ id: deliveries.id })
      .from(deliveries)
      .where(and(eq(deliveries.id, id), eq(deliveries.courierId, courier.id), eq(deliveries.status, 'accepted')));
    return mine ? 'need_location' : 'gone';
  }
  const row = await pickUpDelivery(db, courier.id, id);
  if (!row) return 'gone';
  const order = await orderOf(db, row);
  if (!settings.deliveryCodeRequired) {
    // No code to pass on: the buyer who follows the order is only told it is on its way.
    if (order.telegramChatId !== null && bots.shop) {
      void bots.shop.send(order.telegramChatId, [`🛵 <b>Заказ ${order.publicNumber} в пути.</b>`, `Курьер: ${escape(courier.firstName ?? '')}.`].join('\n'));
    }
    tellOwner(bots, `📦 <b>${order.publicNumber}</b>: курьер ${nameOf(courier)} забрал заказ.`, order.id);
  } else if (order.telegramChatId !== null && bots.shop) {
    // The buyer gets the code where he follows the order; if he does not, the owner has to pass it on.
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
  // He is on the map from the first minute, not from his next move.
  if (isSharingLocation(courier) && courier.lastLat !== null && courier.lastLng !== null) {
    await addTrailPoint(db, row.id, courier.lastLat, courier.lastLng);
    await movePins(db, bots, row, courier.lastLat, courier.lastLng);
  }
  return true;
}

export async function deliverAndTell(db: Db, bots: Bots, courier: CourierRow, id: number, code: string | null): Promise<DeliverResult> {
  const result = await deliverWithCode(db, courier.id, id, code);
  if (result.ok) {
    const order = await orderOf(db, result.row);
    tellOwner(bots, `✅ <b>${order.publicNumber}</b>: доставлен, курьер ${nameOf(courier)}. К выплате ему: ${formatAmd(result.row.feeAmd)}.`, order.id);
    await afterDelivered(db, bots, result.row);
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

// ---------- What happens by the clock ----------

/**
 * Run every half a minute by the server. Each thing here happens once per delivery: the row is
 * marked in the same statement that finds it, so two runs cannot both act on it.
 *
 *  - an offer the favourites did not take in their head start goes to everyone else;
 *  - an offer nobody took is reported to the owner;
 *  - a courier late to pick an order up is reminded, and the owner told;
 *  - a courier whose required live location went off on the way is asked to turn it on, and the owner told.
 */
export async function sweepDeliveries(db: Db, bots: Bots, now = new Date()): Promise<void> {
  const widened = await db
    .update(deliveries)
    .set({ widenedAt: now })
    .where(
      and(
        eq(deliveries.status, 'offered'),
        isNull(deliveries.onlyCourierId),
        isNull(deliveries.widenedAt),
        lte(deliveries.offeredAt, minutesAgo(now, FAVOURITES_HEAD_START_MINUTES)),
      ),
    )
    .returning();
  for (const row of widened) await sendOffer(db, bots, row, 'others');

  const unclaimed = await db
    .update(deliveries)
    .set({ unclaimedAlertAt: now })
    .where(and(eq(deliveries.status, 'offered'), isNull(deliveries.unclaimedAlertAt), lte(deliveries.offeredAt, minutesAgo(now, UNCLAIMED_ALERT_MINUTES))))
    .returning();
  for (const row of unclaimed) {
    const order = await orderOf(db, row);
    tellOwner(
      bots,
      `⏳ <b>${order.publicNumber}</b>: за ${UNCLAIMED_ALERT_MINUTES} минут заказ никто не взял. Можно отменить доставку и отправить заново: с другим вознаграждением или одному курьеру.`,
      order.id,
    );
  }

  const late = await db
    .update(deliveries)
    .set({ lateAlertAt: now })
    .where(and(eq(deliveries.status, 'accepted'), isNull(deliveries.lateAlertAt), lte(deliveries.acceptedAt, minutesAgo(now, PICKUP_LATE_MINUTES))))
    .returning();
  for (const row of late) {
    const order = await orderOf(db, row);
    const courier = await courierOf(db, row.courierId);
    if (!courier) continue;
    void bots.courier?.send(
      courier.telegramUserId,
      `⏰ Заказ ${order.publicNumber} ждёт вас в магазине уже ${PICKUP_LATE_MINUTES} минут. Если не успеваете, откажитесь от него в кабинете.`,
      cabinetKeyboard(bots.courier),
    );
    tellOwner(
      bots,
      `⏰ <b>${order.publicNumber}</b>: курьер ${nameOf(courier)} взял заказ ${PICKUP_LATE_MINUTES} минут назад и до сих пор не забрал. Телефон: ${escape(courier.phone ?? '')}.`,
      order.id,
    );
  }

  if (!(await getSettings(db)).courierTrackingRequired) return;
  const notSharing = or(isNull(couriers.locationLiveUntil), lte(couriers.locationLiveUntil, now));
  const lost = await db
    .update(deliveries)
    .set({ trackingLostAt: now })
    .where(
      and(
        eq(deliveries.status, 'picked_up'),
        isNull(deliveries.trackingLostAt),
        sql`EXISTS (SELECT 1 FROM ${couriers} WHERE ${couriers.id} = ${deliveries.courierId} AND ${notSharing})`,
      ),
    )
    .returning();
  for (const row of lost) {
    const order = await orderOf(db, row);
    const courier = await courierOf(db, row.courierId);
    if (!courier) continue;
    void bots.courier?.send(courier.telegramUserId, `📍 Геопозиция выключилась, а заказ ${order.publicNumber} ещё в пути. ${DELIVERY_TEXTS.howToShare}`);
    tellOwner(bots, `📍 <b>${order.publicNumber}</b>: у курьера ${nameOf(courier)} выключилась геопозиция в пути. Телефон: ${escape(courier.phone ?? '')}.`, order.id);
  }
}
