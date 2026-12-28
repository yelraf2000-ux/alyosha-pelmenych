import {
  formatAmd,
  formatKg,
  recipeLabel,
  type AdminCustomOrder,
  type AdminOrder,
  DEFAULT_BOT_PICKUP_CONFIRMED,
  DEFAULT_BOT_PICKUP_PACKED,
  DEFAULT_BOT_TEXTS,
  type BotTextKey,
  type Settings,
} from '@alyosha/shared';
import { randomBytes } from 'node:crypto';
import { and, eq, ne, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { botUsers, customOrders, orders } from '../db/schema';
import { getOrder } from './admin-orders';
import { getCustomOrder } from './custom-orders';

/**
 * The shop's Telegram bot, as far as buyers are concerned.
 *
 * Telegram lets a bot write only to people who pressed Start in it, so a typed @username is not
 * enough. Every order therefore gets a secret token; the thank-you page links to
 * t.me/<bot>?start=<token>, and when the buyer presses Start there, Telegram tells us their chat
 * and the token. From then on the bot can write to that chat about that order.
 *
 * Whoever has pressed Start once is remembered by @username (`rememberBotUser`). A later order
 * placed with that username needs no link: it is tied to the chat at once (`linkByUsername`).
 */
export interface BuyerBot {
  /** The bot's username, without @. */
  username: string;
  /** What Telegram must send in X-Telegram-Bot-Api-Secret-Token with every update. */
  webhookSecret: string;
  /**
   * The chats the shop is run from (TELEGRAM_CHAT_ID: the owner's own chat, or a group of his).
   * New orders go there with action buttons, and only there do those buttons work.
   */
  adminChatIds: number[];
  /** The address of the admin panel, for the «Открыть в админке» button; null if there is none. */
  adminUrl: string | null;
  send: (chatId: number, text: string, keyboard?: Keyboard) => Promise<void>;
  /** Rewrites a message the bot sent earlier. */
  edit: (chatId: number, messageId: number, text: string, keyboard?: Keyboard) => Promise<void>;
  /** Answers a pressed button with a short notice (`alert`: as a pop-up). */
  answer: (callbackId: string, text: string, alert?: boolean) => Promise<void>;
  /**
   * Checks what a mini app opened from this bot says about who opened it (Telegram signs it with
   * the bot's token). The account's id, or null when the signature is wrong or too old.
   */
  verifyInitData: (initData: string) => number | null;
  /**
   * A pin on the map that can be moved for `seconds`: where the courier with an order is. Answers
   * the message's id, by which it is moved and stopped; null when Telegram refused.
   */
  sendLiveLocation: (chatId: number, lat: number, lng: number, seconds: number) => Promise<number | null>;
  moveLiveLocation: (chatId: number, messageId: number, lat: number, lng: number) => Promise<void>;
  stopLiveLocation: (chatId: number, messageId: number) => Promise<void>;
  /** The @username a private chat has now, without @; null when it has none or Telegram would not say. */
  chatUsername: (chatId: number) => Promise<string | null>;
}

/**
 * A button under a message: a link, an action that comes back to the shop as `data`, or a page
 * of the site opened inside Telegram as a mini app (`webApp`; private chats only).
 */
export type KeyboardButton = { text: string; url: string } | { text: string; data: string } | { text: string; webApp: string };
/** Rows of buttons. */
export type Keyboard = KeyboardButton[][];

/** Prefixes of the start parameter: which table the token belongs to. */
const ORDER = 'o';
const CUSTOM = 'r';

/** 22 characters of [A-Za-z0-9_-]: fits Telegram's 64-character start parameter. */
export function newNotifyToken(): string {
  return randomBytes(16).toString('base64url');
}

export function orderBotLink(bot: BuyerBot | null | undefined, token: string | null, kind: 'order' | 'custom'): string | null {
  if (!bot || !token) return null;
  return `https://t.me/${bot.username}?start=${kind === 'order' ? ORDER : CUSTOM}${token}`;
}

export type LinkedChat = { kind: 'order'; order: AdminOrder } | { kind: 'custom'; order: AdminCustomOrder };

/** Remembers that `chatId` wants to hear about the order behind a start parameter. */
export async function linkChat(db: Db, payload: string, chatId: number): Promise<LinkedChat | null> {
  const token = payload.slice(1);
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(token)) return null;

  if (payload.startsWith(ORDER)) {
    const [row] = await db
      .update(orders)
      .set({ telegramChatId: chatId })
      .where(eq(orders.notifyToken, token))
      .returning({ id: orders.id });
    const order = row ? await getOrder(db, row.id) : null;
    return order ? { kind: 'order', order } : null;
  }
  if (payload.startsWith(CUSTOM)) {
    const [row] = await db
      .update(customOrders)
      .set({ telegramChatId: chatId })
      .where(eq(customOrders.notifyToken, token))
      .returning({ id: customOrders.id });
    const order = row ? await getCustomOrder(db, row.id) : null;
    return order ? { kind: 'custom', order } : null;
  }
  return null;
}

/**
 * Notes who a private chat with the bot belongs to. `username` as Telegram gives it, without @;
 * a person who has none (or took it off) is forgotten, and a username that moved to another
 * account goes with it.
 */
export async function rememberBotUser(db: Db, chatId: number, username: string | null): Promise<void> {
  const name = username?.toLowerCase() ?? null;
  if (!name) {
    await db.delete(botUsers).where(eq(botUsers.chatId, chatId));
    return;
  }
  await db.delete(botUsers).where(and(eq(botUsers.username, name), ne(botUsers.chatId, chatId)));
  await db
    .insert(botUsers)
    .values({ chatId, username: name })
    .onConflictDoUpdate({ target: botUsers.chatId, set: { username: name, updatedAt: new Date() } });
}

/**
 * Fills the list from the past: every order whose buyer followed the link has their chat, and
 * Telegram says what @username that chat has now. Run when the server starts, so the people who
 * pressed Start before the list existed are known too. Chats already in the list are left alone;
 * answers how many were added.
 */
export async function fillBotUsers(db: Db, bot: Pick<BuyerBot, 'chatUsername'>): Promise<number> {
  const { rows } = await db.execute<{ chat_id: string | number }>(sql`
    SELECT chat_id FROM (
      SELECT telegram_chat_id AS chat_id FROM orders
      UNION
      SELECT telegram_chat_id AS chat_id FROM custom_orders
    ) AS linked
    -- Above zero: a person's own chat. Groups are below it.
    WHERE chat_id > 0 AND chat_id NOT IN (SELECT chat_id FROM bot_users)
    LIMIT 2000
  `);
  let added = 0;
  // One at a time: a few hundred questions at once is what Telegram cuts a bot off for.
  for (const row of rows) {
    const chatId = Number(row.chat_id);
    const username = (await bot.chatUsername(chatId))?.toLowerCase();
    if (!username) continue;
    // Never over someone who has written since: theirs is the newer word on whose name it is.
    const saved = await db.insert(botUsers).values({ chatId, username }).onConflictDoNothing().returning({ chatId: botUsers.chatId });
    added += saved.length;
  }
  return added;
}

/**
 * Ties a just placed order to the chat of the @username the buyer typed, if that account has ever
 * pressed Start in the bot. The chat, or null when the bot does not know the name.
 */
export async function linkByUsername(db: Db, kind: 'order' | 'custom', id: number, username: string | null): Promise<number | null> {
  if (!username) return null;
  const [known] = await db.select({ chatId: botUsers.chatId }).from(botUsers).where(eq(botUsers.username, username.replace(/^@/, '').toLowerCase()));
  if (!known) return null;
  if (kind === 'order') await db.update(orders).set({ telegramChatId: known.chatId }).where(eq(orders.id, id));
  else await db.update(customOrders).set({ telegramChatId: known.chatId }).where(eq(customOrders.id, id));
  return known.chatId;
}

export async function orderChatId(db: Db, id: number): Promise<number | null> {
  const [row] = await db.select({ chatId: orders.telegramChatId }).from(orders).where(eq(orders.id, id));
  return row?.chatId ?? null;
}

export async function customOrderChatId(db: Db, id: number): Promise<number | null> {
  const [row] = await db.select({ chatId: customOrders.telegramChatId }).from(customOrders).where(eq(customOrders.id, id));
  return row?.chatId ?? null;
}

// ---------- What the bot says ----------

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The button under every message: a chat with the owner himself. */
export function contactButton(settings: Pick<Settings, 'telegramContact' | 'telegramPublic'>): Keyboard | undefined {
  const username = settings.telegramContact || settings.telegramPublic;
  return username ? [[{ text: 'Написать Алёше', url: `https://t.me/${username}` }]] : undefined;
}

/**
 * One of the owner's texts (`Settings.bot…`), ready to send: escaped, {номер} and {рецепт} filled
 * in, and the first line in bold when there are several.
 */
export function botText(template: string, values: { номер?: string; рецепт?: string } = {}): string {
  const filled = escapeHtml(template.trim()).replace(/\{(номер|рецепт)\}/g, (_, key: 'номер' | 'рецепт') => escapeHtml(values[key] ?? ''));
  const lines = filled.split('\n');
  if (lines.length > 1 && lines[0]!.trim()) lines[0] = `<b>${lines[0]}</b>`;
  return lines.join('\n');
}

function preorderMark(item: { qty: number; preorderQty: number }): string {
  if (item.preorderQty === 0) return '';
  return item.preorderQty === item.qty ? ' (под заказ)' : ` (из них под заказ: ${item.preorderQty})`;
}

function orderLines(order: AdminOrder, settings: Pick<Settings, 'preorderNote'>): string[] {
  return [
    ...order.items.map(
      (item) => `• ${escapeHtml(item.name)} × ${item.qty} — ${formatAmd(item.priceAmd * item.qty)}${preorderMark(item)}`,
    ),
    ...(order.recipe
      ? [
          `• ${escapeHtml(recipeLabel(order.recipe))} — ${order.recipe.priceAmd === null ? 'цену сообщим' : formatAmd(order.recipe.priceAmd)}`,
        ]
      : []),
    ...(order.isPreorder ? [`⏳ Под заказ: ${escapeHtml(settings.preorderNote)}`] : []),
    '',
    ...(order.discountAmd > 0 ? [`Скидка по промокоду ${escapeHtml(order.promoCode ?? '')}: −${formatAmd(order.discountAmd)}`] : []),
    `<b>Итого: ${formatAmd(order.totalAmd)}${order.recipe && order.recipe.priceAmd === null ? ' + рецепт' : ''}${order.deliveryExtra ? ' + доставка' : ''}</b>`,
  ];
}

/** Sent when the owner names the price of the recipe in an order. */
export function recipePricedText(order: AdminOrder, settings: Pick<Settings, 'preorderNote'>): string {
  return ['🥟 <b>Цена вашего рецепта известна</b>', '', ...orderLines(order, settings)].join('\n');
}

type BotSettings = Pick<Settings, 'preorderNote' | BotTextKey>;

/** Sent when the buyer presses Start from the thank-you page. */
export function orderLinkedText(order: AdminOrder, settings: BotSettings): string {
  return [
    '🥟 <b>Мы получили ваш заказ</b>',
    '',
    ...orderLines(order, settings),
    '',
    order.status === 'new' ? botText(settings.botOrderReceived, { номер: order.publicNumber }) : orderStatusText(order, settings),
  ].join('\n');
}

/** Sent whenever the owner moves the order to another status; the words are his (`Settings.botOrder…`). */
export function orderStatusText(
  order: Pick<AdminOrder, 'status' | 'publicNumber' | 'deliveryMethod'>,
  settings: BotSettings,
): string {
  const values = { номер: order.publicNumber };
  switch (order.status) {
    case 'new':
      return 'Заказ снова в обработке. Мы свяжемся с вами.';
    case 'confirmed': {
      // The shop's own wording speaks of collecting or of delivery; the owner's own is used as he wrote it.
      const own = settings.botOrderConfirmed.trim() !== DEFAULT_BOT_TEXTS.botOrderConfirmed;
      const text = own || order.deliveryMethod === 'courier' ? settings.botOrderConfirmed : DEFAULT_BOT_PICKUP_CONFIRMED;
      return botText(text, values);
    }
    case 'packed': {
      // Same rule as «подтверждён»: the shop's own wording knows pickup from delivery, the owner's is his.
      const own = settings.botOrderPacked.trim() !== DEFAULT_BOT_TEXTS.botOrderPacked;
      const text = own || order.deliveryMethod === 'courier' ? settings.botOrderPacked : DEFAULT_BOT_PICKUP_PACKED;
      return botText(text, values);
    }
    case 'done':
      return botText(settings.botOrderDone, values);
    case 'cancelled':
      return botText(settings.botOrderCancelled, values);
  }
}

function recipeLines(order: AdminCustomOrder): string[] {
  const list = (options: string[]) => (options.length > 0 ? options.map(escapeHtml).join(', ') : '—');
  return [
    `«${escapeHtml(order.recipeName)}» — ${formatKg(order.weightGrams)}`,
    `Основа: ${escapeHtml(order.base)}`,
    `Начинка: ${list(order.modifiers)}`,
    `Специи: ${list(order.spices)}`,
  ];
}

export function customLinkedText(order: AdminCustomOrder, settings: BotSettings): string {
  return [
    '👩‍🍳 <b>Мы получили ваш рецепт</b>',
    '',
    ...recipeLines(order),
    '',
    order.status === 'new' ? botText(settings.botRecipeReceived, { рецепт: order.recipeName }) : customStatusText(order, settings),
  ].join('\n');
}

/** Once the owner has named a price, the confirmation carries it. */
export function customStatusText(order: Pick<AdminCustomOrder, 'status' | 'recipeName' | 'priceAmd'>, settings: BotSettings): string {
  const values = { рецепт: order.recipeName };
  switch (order.status) {
    case 'new':
      return `Рецепт «${escapeHtml(order.recipeName)}» снова в обработке. Мы свяжемся с вами.`;
    // An old request has no «Собран» step; should one get there, it reads as confirmed.
    case 'packed':
    case 'confirmed': {
      const text = botText(settings.botRecipeConfirmed, values);
      return order.priceAmd !== null ? `${text}\nЦена: <b>${formatAmd(order.priceAmd)}</b>` : text;
    }
    case 'done':
      return botText(settings.botRecipeDone, values);
    case 'cancelled':
      return botText(settings.botRecipeCancelled, values);
  }
}

/** For someone who opened the bot without coming from an order. */
export const WELCOME_TEXT = [
  'Здравствуйте! Это бот «Алёша Пельменыч».',
  'Он сообщает, как продвигается ваш заказ: оформите заказ на сайте и нажмите там «Получать уведомления в Telegram».',
].join('\n');

export const UNKNOWN_ORDER_TEXT = 'Не нашли такой заказ. Оформите заказ на сайте и нажмите «Получать уведомления в Telegram» ещё раз.';

/** The owner needs the number of his own chat once, to set TELEGRAM_CHAT_ID (README, "Telegram bot"). */
export function chatIdText(chatId: number): string {
  return `Номер этого чата: <code>${chatId}</code>`;
}
