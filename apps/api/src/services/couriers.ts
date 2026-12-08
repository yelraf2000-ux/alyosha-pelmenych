import {
  COURIER_DISTRICT_MAX,
  COURIER_NAME_MAX,
  COURIER_TRANSPORT_LABELS,
  COURIER_TRANSPORTS,
  YEREVAN_DISTRICTS,
  type AdminCourier,
  type CourierPatch,
} from '@alyosha/shared';
import { asc, eq, ne, sql } from 'drizzle-orm';
import sharp from 'sharp';
import type { Db } from '../db/client';
import { couriers, courierSelfies } from '../db/schema';
import type { Keyboard } from './buyer-bot';
import { courierHasDeliveries, courierStats, locationOf, NO_STATS, type CourierStats } from './deliveries';

/**
 * The delivery bot: a second Telegram bot, for couriers only (COURIER_BOT_TOKEN). Anyone may
 * start it. It asks six things, one at a time — first name, surname, district, transport, a selfie
 * and the account's own phone number — and hands the application to the owner, who approves or
 * refuses it in the admin («Курьеры»). The owner compares the selfie with the person at the
 * first pickup; no document is stored anywhere.
 */
export interface CourierBot {
  /** The bot's username, without @. */
  username: string;
  /** What Telegram must send in X-Telegram-Bot-Api-Secret-Token with every update. */
  webhookSecret: string;
  send: (chatId: number, text: string, keyboard?: Keyboard) => Promise<void>;
  /** A message that may have to be taken back: the id Telegram gave it, or null when it did not go. */
  sendNote: (chatId: number, text: string) => Promise<number | null>;
  /** Takes a message of the bot's own out of the chat. */
  remove: (chatId: number, messageId: number) => Promise<void>;
  /**
   * A message with one button under the input field that shares the account's phone number;
   * `button: null` takes that button away again.
   */
  sendContactRequest: (chatId: number, text: string, button: string | null) => Promise<void>;
  /** Answers a pressed button with a short notice. */
  answer: (callbackId: string, text: string, alert?: boolean) => Promise<void>;
  /** A file somebody sent to the bot; null when Telegram does not hand it over. */
  download: (fileId: string) => Promise<Buffer | null>;
  /** The address of the courier's cabinet, opened inside Telegram; null when there is none. */
  miniAppUrl: string | null;
  /** Who opened the cabinet: the account's id, or null when Telegram's signature is wrong or too old. */
  verifyInitData: (initData: string) => number | null;
}

type Row = typeof couriers.$inferSelect;
type Question = 'firstName' | 'lastName' | 'district' | 'transport' | 'selfie' | 'phone';

const SELFIE_MAX_PX = 640;

export const COURIER_TEXTS = {
  welcome: [
    '<b>Доставка «Алёша Пельменыч»</b>',
    'Здесь курьеры берут заказы магазина. Сначала короткая анкета: имя, фамилия, район, транспорт, ваше фото и номер телефона. Владелец посмотрит её и подтвердит.',
    '',
    'Отправляя анкету, вы соглашаетесь, что магазин хранит эти данные для работы с доставкой. Чтобы начать заново, отправьте /restart.',
  ].join('\n'),
  askFirstName: 'Как вас зовут? Напишите <b>имя</b>.',
  askLastName: 'Теперь <b>фамилию</b>.',
  askDistrict: 'В каком <b>районе</b> вы живёте? Выберите ниже или напишите свой.',
  askTransport: 'На чём вы будете возить заказы? Выберите <b>транспорт</b> кнопкой.',
  badTransport: 'Выберите транспорт одной из кнопок выше.',
  askSelfie: 'Пришлите <b>своё фото</b>: селфи, лицо хорошо видно. Владелец сверит его с вами при первой встрече.',
  askPhone: 'Последний шаг: нажмите кнопку ниже, чтобы отправить <b>свой номер телефона</b>.',
  phoneButton: '📱 Отправить мой номер',
  badName: `Напишите буквами, не длиннее ${COURIER_NAME_MAX} символов.`,
  badDistrict: 'Напишите название района словами или выберите кнопкой.',
  badSelfie: 'Нужно именно фото: откройте камеру в Telegram и пришлите селфи.',
  selfieFailed: 'Не получилось сохранить фото. Пришлите его ещё раз.',
  badPhone: 'Нужен ваш собственный номер: нажмите кнопку «Отправить мой номер» под полем ввода.',
  applied: '<b>Анкета отправлена.</b>\nВладелец посмотрит её и подтвердит. Мы напишем сюда, как только это случится.',
  pending: 'Ваша анкета на проверке. Мы напишем сюда, когда владелец её подтвердит.',
  approved: '<b>Вы подтверждены.</b>\nНовые заказы приходят сюда. Взятые заказы, история и заработок — в кабинете.',
  nowApproved: '✅ <b>Анкета подтверждена.</b>\nНовые заказы будут приходить сюда. Взятые заказы, история и заработок — в кабинете.',
  cabinetButton: '📋 Открыть кабинет',
  blocked: 'Доступ к доставке закрыт. Если это ошибка, свяжитесь с магазином.',
  staleButton: 'Эта кнопка устарела.',
} as const;

const districtKeyboard: Keyboard = (() => {
  const rows: Keyboard = [];
  YEREVAN_DISTRICTS.forEach((name, index) => {
    if (index % 2 === 0) rows.push([]);
    rows.at(-1)!.push({ text: name, data: `d:${index}` });
  });
  return rows;
})();

const transportKeyboard: Keyboard = COURIER_TRANSPORTS.map((transport) => [{ text: COURIER_TRANSPORT_LABELS[transport], data: `t:${transport}` }]);

async function findByTelegram(db: Db, telegramUserId: number): Promise<Row | null> {
  const [row] = await db.select().from(couriers).where(eq(couriers.telegramUserId, telegramUserId));
  return row ?? null;
}

async function hasSelfie(db: Db, courierId: number): Promise<boolean> {
  const [row] = await db.select({ id: courierSelfies.courierId }).from(courierSelfies).where(eq(courierSelfies.courierId, courierId));
  return Boolean(row);
}

/** The first thing the bot has not been told yet; null when the application is complete. */
async function nextQuestion(db: Db, courier: Row): Promise<Question | null> {
  if (!courier.firstName) return 'firstName';
  if (!courier.lastName) return 'lastName';
  if (!courier.district) return 'district';
  if (!courier.transport) return 'transport';
  if (!(await hasSelfie(db, courier.id))) return 'selfie';
  if (!courier.phone) return 'phone';
  return null;
}

async function ask(bot: CourierBot, chatId: number, question: Question): Promise<void> {
  if (question === 'firstName') return bot.send(chatId, COURIER_TEXTS.askFirstName);
  if (question === 'lastName') return bot.send(chatId, COURIER_TEXTS.askLastName);
  if (question === 'district') return bot.send(chatId, COURIER_TEXTS.askDistrict, districtKeyboard);
  if (question === 'transport') return bot.send(chatId, COURIER_TEXTS.askTransport, transportKeyboard);
  if (question === 'selfie') return bot.send(chatId, COURIER_TEXTS.askSelfie);
  return bot.sendContactRequest(chatId, COURIER_TEXTS.askPhone, COURIER_TEXTS.phoneButton);
}

async function update(db: Db, id: number, values: Partial<typeof couriers.$inferInsert>): Promise<Row> {
  const [row] = await db
    .update(couriers)
    .set({ ...values, updatedAt: new Date() })
    .where(eq(couriers.id, id))
    .returning();
  return row!;
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
/** Letters of any alphabet, with the spaces, dots, hyphens and apostrophes names have. */
const NAME = /^\p{L}[\p{L} .'’-]*$/u;

interface Update {
  message?: {
    text?: unknown;
    chat?: { id?: unknown; type?: unknown };
    from?: { id?: unknown; username?: unknown };
    photo?: { file_id?: unknown }[];
    contact?: { phone_number?: unknown; user_id?: unknown };
  };
  callback_query?: { id?: unknown; data?: unknown; from?: { id?: unknown } };
}

/**
 * Everything Telegram tells us about the delivery bot: a message to it, or a pressed button.
 * `onApplied` is called once an application is complete and waits for the owner.
 */
export async function handleCourierUpdate(
  db: Db,
  bot: CourierBot,
  body: unknown,
  onApplied: (courier: AdminCourier) => void,
): Promise<void> {
  const { message, callback_query: callback } = (body ?? {}) as Update;

  // A district or a transport chosen with a button. A button counts only while its own question is the one being asked.
  if (callback) {
    if (typeof callback.id !== 'string' || typeof callback.from?.id !== 'number') return;
    const courier = await findByTelegram(db, callback.from.id);
    const question = courier?.status === 'registering' ? await nextQuestion(db, courier) : null;
    const data = String(callback.data);
    const district = YEREVAN_DISTRICTS[Number(/^d:(\d+)$/.exec(data)?.[1] ?? -1)];
    const transport = COURIER_TRANSPORTS.find((name) => data === `t:${name}`);

    let saved: Row;
    if (courier && question === 'district' && district) {
      saved = await update(db, courier.id, { district });
      await bot.answer(callback.id, district);
    } else if (courier && question === 'transport' && transport) {
      saved = await update(db, courier.id, { transport });
      await bot.answer(callback.id, COURIER_TRANSPORT_LABELS[transport]);
    } else {
      return bot.answer(callback.id, COURIER_TEXTS.staleButton);
    }
    return ask(bot, saved.telegramUserId, (await nextQuestion(db, saved))!);
  }

  // Private chats only, and only the account's own messages.
  const chatId = message?.chat?.id;
  if (typeof chatId !== 'number' || message?.chat?.type !== 'private' || message.from?.id !== chatId) return;
  const username = typeof message.from.username === 'string' ? message.from.username : null;
  const text = typeof message.text === 'string' ? message.text.trim() : null;

  let courier = await findByTelegram(db, chatId);
  if (!courier) {
    await db.insert(couriers).values({ telegramUserId: chatId, telegramUsername: username }).onConflictDoNothing();
    await bot.send(chatId, COURIER_TEXTS.welcome);
    return ask(bot, chatId, 'firstName');
  }
  if (courier.telegramUsername !== username) courier = await update(db, courier.id, { telegramUsername: username });

  if (courier.status === 'blocked') return bot.send(chatId, COURIER_TEXTS.blocked);
  if (courier.status === 'approved') {
    return bot.send(chatId, COURIER_TEXTS.approved, bot.miniAppUrl ? [[{ text: COURIER_TEXTS.cabinetButton, webApp: bot.miniAppUrl }]] : undefined);
  }

  if (text === '/restart') {
    await db.delete(courierSelfies).where(eq(courierSelfies.courierId, courier.id));
    await update(db, courier.id, { firstName: null, lastName: null, district: null, transport: null, phone: null, status: 'registering' });
    return bot.sendContactRequest(chatId, COURIER_TEXTS.askFirstName, null);
  }
  if (courier.status === 'pending') return bot.send(chatId, COURIER_TEXTS.pending);

  const question = await nextQuestion(db, courier);
  if (!question) return;
  // /start and any other command: the same question again.
  if (text?.startsWith('/')) return ask(bot, chatId, question);

  if (question === 'firstName' || question === 'lastName') {
    const name = text ? oneLine(text) : '';
    if (!name || name.length > COURIER_NAME_MAX || !NAME.test(name)) return bot.send(chatId, COURIER_TEXTS.badName);
    courier = await update(db, courier.id, { [question]: name });
  } else if (question === 'district') {
    const district = text ? oneLine(text) : '';
    if (district.length < 2 || district.length > COURIER_DISTRICT_MAX) return bot.send(chatId, COURIER_TEXTS.badDistrict);
    courier = await update(db, courier.id, { district });
  } else if (question === 'transport') {
    // Buttons only: the owner sorts couriers by it, so it has to be one of the known kinds.
    return bot.send(chatId, COURIER_TEXTS.badTransport, transportKeyboard);
  } else if (question === 'selfie') {
    // Telegram sends a photo in several sizes, the largest last.
    const fileId = message.photo?.at(-1)?.file_id;
    if (typeof fileId !== 'string') return bot.send(chatId, COURIER_TEXTS.badSelfie);
    const image = await toSelfie(await bot.download(fileId));
    if (!image) return bot.send(chatId, COURIER_TEXTS.selfieFailed);
    await db.insert(courierSelfies).values({ courierId: courier.id, image }).onConflictDoUpdate({ target: courierSelfies.courierId, set: { image } });
  } else {
    const contact = message.contact;
    // Telegram fills in `user_id` itself: a forwarded or hand-picked contact has somebody else's.
    if (typeof contact?.phone_number !== 'string' || contact.user_id !== chatId) return bot.send(chatId, COURIER_TEXTS.badPhone);
    const digits = contact.phone_number.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) return bot.send(chatId, COURIER_TEXTS.badPhone);
    courier = await update(db, courier.id, { phone: `+${digits}`, status: 'pending' });
    await bot.sendContactRequest(chatId, COURIER_TEXTS.applied, null);
    onApplied(toAdminCourier(courier, true));
    return;
  }

  const next = await nextQuestion(db, courier);
  if (next) await ask(bot, chatId, next);
}

/** The picture as the owner will see it; null when it is not a picture. */
async function toSelfie(input: Buffer | null): Promise<Buffer | null> {
  if (!input) return null;
  try {
    return await sharp(input)
      .rotate()
      .resize({ width: SELFIE_MAX_PX, height: SELFIE_MAX_PX, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78 })
      .toBuffer();
  } catch {
    return null;
  }
}

/** The approved courier behind a Telegram account; why not, otherwise. */
export async function courierByTelegram(db: Db, telegramUserId: number): Promise<Row | 'not_registered' | 'pending' | 'blocked'> {
  const courier = await findByTelegram(db, telegramUserId);
  if (!courier) return 'not_registered';
  if (courier.status === 'blocked') return 'blocked';
  return courier.status === 'approved' ? courier : 'pending';
}

/** How fresh «last active» is kept: one write per courier in this long, however often his cabinet asks. */
const SEEN_EVERY_MS = 5 * 60_000;

export async function touchCourierSeen(db: Db, courier: Row, now = new Date()): Promise<void> {
  if (courier.lastSeenAt && now.getTime() - courier.lastSeenAt.getTime() < SEEN_EVERY_MS) return;
  await db.update(couriers).set({ lastSeenAt: now }).where(eq(couriers.id, courier.id));
}

// ---------- The owner's side ----------

function toAdminCourier(row: Row, selfie: boolean, stats: CourierStats = NO_STATS): AdminCourier {
  return {
    id: row.id,
    firstName: row.firstName ?? '',
    lastName: row.lastName ?? '',
    district: row.district ?? '',
    transport: row.transport,
    phone: row.phone ?? '',
    telegramUsername: row.telegramUsername,
    status: row.status === 'registering' ? 'pending' : row.status,
    level: row.level,
    isFavourite: row.isFavourite,
    idSeen: row.idSeen,
    ownerNote: row.ownerNote,
    hasSelfie: selfie,
    deliveredCount: stats.deliveredCount,
    activeCount: stats.activeCount,
    owedAmd: stats.owedAmd,
    releasedCount: row.releasedCount,
    lateCount: stats.lateCount,
    trackingLostCount: stats.trackingLostCount,
    avgDeliveryMinutes: stats.avgDeliveryMinutes,
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    location: locationOf(row),
    createdAt: row.createdAt.toISOString(),
    approvedAt: row.approvedAt?.toISOString() ?? null,
  };
}

const selfieExists = sql<boolean>`EXISTS (SELECT 1 FROM ${courierSelfies} WHERE ${courierSelfies.courierId} = ${couriers.id})`;

/** Everyone who finished the application, oldest first. Half-filled ones are not the owner's business yet. */
export async function listCouriers(db: Db): Promise<AdminCourier[]> {
  const rows = await db
    .select({ courier: couriers, selfie: selfieExists })
    .from(couriers)
    .where(ne(couriers.status, 'registering'))
    .orderBy(asc(couriers.id));
  const stats = await courierStats(db);
  return rows.map((row) => toAdminCourier(row.courier, row.selfie, stats.get(row.courier.id)));
}

export async function countPendingCouriers(db: Db): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(couriers)
    .where(eq(couriers.status, 'pending'));
  return row?.n ?? 0;
}

export async function getCourierSelfie(db: Db, id: number): Promise<Buffer | null> {
  const [row] = await db.select({ image: courierSelfies.image }).from(courierSelfies).where(eq(courierSelfies.courierId, id));
  return row?.image ?? null;
}

/**
 * The owner's changes to a courier. `statusChanged` says whether the courier has to be told.
 * Null when there is no such courier, or he has not finished the application.
 */
export async function patchCourier(
  db: Db,
  id: number,
  patch: CourierPatch,
): Promise<{ courier: AdminCourier; telegramUserId: number; statusChanged: boolean } | null> {
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(couriers).where(eq(couriers.id, id)).for('update');
    if (!before || before.status === 'registering') return null;

    const statusChanged = patch.status !== undefined && patch.status !== before.status;
    const [row] = await tx
      .update(couriers)
      .set({
        ...(patch.status !== undefined && { status: patch.status }),
        ...(statusChanged && patch.status === 'approved' && { approvedAt: before.approvedAt ?? new Date() }),
        ...(patch.level !== undefined && { level: patch.level }),
        ...(patch.transport !== undefined && { transport: patch.transport }),
        ...(patch.isFavourite !== undefined && { isFavourite: patch.isFavourite }),
        ...(patch.idSeen !== undefined && { idSeen: patch.idSeen }),
        ...(patch.note !== undefined && { ownerNote: patch.note || null }),
        updatedAt: new Date(),
      })
      .where(eq(couriers.id, id))
      .returning();
    const [selfie] = await tx.select({ id: courierSelfies.courierId }).from(courierSelfies).where(eq(courierSelfies.courierId, id));
    const stats = (await courierStats(tx, [id])).get(id);
    return { courier: toAdminCourier(row!, Boolean(selfie), stats), telegramUserId: row!.telegramUserId, statusChanged };
  });
}

/**
 * For good, the selfie with it. The same account may apply again from nothing. A courier who has
 * ever taken an order stays (`has_deliveries`): his deliveries are the shop's history, and he
 * can be blocked instead.
 */
export async function deleteCourier(db: Db, id: number): Promise<boolean | 'has_deliveries'> {
  if (await courierHasDeliveries(db, id)) return 'has_deliveries';
  const removed = await db.delete(couriers).where(eq(couriers.id, id)).returning({ id: couriers.id });
  return removed.length > 0;
}

/** What the owner's admin chats are told when an application comes in. */
export function courierAppliedText(courier: AdminCourier): string {
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return [
    '🛵 <b>Новый курьер ждёт подтверждения</b>',
    `${escape(courier.firstName)} ${escape(courier.lastName)}, ${escape(courier.district)}`,
    ...(courier.transport ? [COURIER_TRANSPORT_LABELS[courier.transport]] : []),
    courier.phone,
  ].join('\n');
}
