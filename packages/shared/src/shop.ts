import type { PromoProblem } from './promo';
// Types and rules shared by the storefront and the API (SPEC §5–6).
// Nothing here depends on zod, so the storefront bundle stays small; the schemas are in shop-schemas.ts.

// ---------- Domain types ----------

/**
 * A group of products in the catalog. The owner adds and names them in the admin.
 * Products point at one by `slug`; people read `name`.
 */
export interface Category {
  slug: string;
  name: string;
}

export const DELIVERY_METHODS = ['pickup', 'courier'] as const;
export type DeliveryMethod = (typeof DELIVERY_METHODS)[number];

export interface Product {
  id: number;
  slug: string;
  name: string;
  description: string;
  /** The slug of its `Category`. */
  category: string;
  priceAmd: number;
  weightLabel: string;
  stockQty: number;
  isNew: boolean;
  /** The owner's own labels on the product («Бест-селлер», «Острое»…), besides «Новинка». */
  badges: string[];
  isActive: boolean;
  sortOrder: number;
  imagePath: string | null;
  /** A short clip shown on the product page, or null. See `videoInfo`. */
  videoPath: string | null;
}

export interface Settings {
  aboutText: string;
  deliveryText: string;
  contactsText: string;
  pickupAddress: string;
  courierFeeAmd: number;
  freeDeliveryFromAmd: number;
  deliveryNote: string;
  heroTitle: string;
  heroSubtitle: string;
  phonePublic: string;
  telegramPublic: string;
  instagramUrl: string;
  tiktokUrl: string;
  /** The owner's own Telegram (username without @): where the bot's «Написать Алёше» button leads. */
  telegramContact: string;
  /** «Свой рецепт»: what a buyer may choose from, one option per line (see `optionLines`). */
  customBases: string;
  customModifiers: string;
  customSpices: string;
  /** A product that has run out can still be ordered, as a pre-order (see `PREORDER_MAX_QTY`). */
  preorderEnabled: boolean;
  /** A courier must be sharing his live location in the delivery bot before he may mark an order picked up. */
  courierTrackingRequired: boolean;
  /** The buyer's four digits close a delivery. Off: the courier closes it himself, and no buyer is shown a code. */
  deliveryCodeRequired: boolean;
  /** How long a pre-order takes, as buyers read it: «Будет готово через 2–3 дня». */
  preorderNote: string;
  /**
   * What the Telegram bot tells a buyer about their order and their «Свой рецепт» request, as the
   * owner wrote it. Empty in the database means the shop's own wording (`DEFAULT_BOT_TEXTS`).
   */
  botOrderReceived: string;
  botOrderConfirmed: string;
  /** «Собран»: the order is packed and waits for the courier or for the buyer. */
  botOrderPacked: string;
  botOrderDone: string;
  botOrderCancelled: string;
  botRecipeReceived: string;
  botRecipeConfirmed: string;
  botRecipeDone: string;
  botRecipeCancelled: string;
}

// ---------- Pre-orders ----------

export const DEFAULT_PREORDER_NOTE = 'Будет готово через 2–3 дня';
/** The most of one product a cart may hold once pre-orders are on: more than any stock. */
export const PREORDER_MAX_QTY = 99;

/** How many of a product a buyer may put in the cart: the stock, or more as a pre-order. */
export function orderableQty(product: Pick<Product, 'stockQty'>, settings: Pick<Settings, 'preorderEnabled'> | null): number {
  return settings?.preorderEnabled ? Math.max(product.stockQty, PREORDER_MAX_QTY) : Math.max(0, product.stockQty);
}

// ---------- Labels on products ----------

export const PRODUCT_BADGES_MAX = 3;
export const PRODUCT_BADGE_MAX_LENGTH = 24;

// ---------- The bot's messages to buyers ----------

/**
 * The shop's own wording. In a text the first line is shown in bold when there is more than one,
 * {номер} stands for the order's number and {рецепт} for the recipe's name.
 */
export const DEFAULT_BOT_TEXTS = {
  botOrderReceived: 'Скоро подтвердим его. Здесь будем сообщать, как он продвигается.',
  botOrderConfirmed: '✅ Заказ подтверждён.\nМы скоро напишем или позвоним вам, чтобы договориться о доставке и оплате.',
  botOrderPacked: '📦 Заказ собран.\nСкоро передадим его курьеру.',
  botOrderDone: '🎉 Заказ выполнен.\nСпасибо! Приятного аппетита.',
  botOrderCancelled: 'Заказ отменён. Если это ошибка, напишите нам.',
  botRecipeReceived: 'Мы свяжемся с вами, чтобы подтвердить заказ и назвать цену. Здесь будем сообщать, как он продвигается.',
  botRecipeConfirmed: '✅ Рецепт «{рецепт}» подтверждён.\nМы скоро напишем или позвоним вам. Пельмени будут готовы через 2–4 дня.',
  botRecipeDone: '🎉 Пельмени по рецепту «{рецепт}» готовы.\nСпасибо! Приятного аппетита.',
  botRecipeCancelled: 'Заказ по рецепту «{рецепт}» отменён. Если это ошибка, напишите нам.',
} as const satisfies Partial<Record<keyof Settings, string>>;

export type BotTextKey = keyof typeof DEFAULT_BOT_TEXTS;

/**
 * The shop's own confirmation for an order that is collected. Used instead of
 * `DEFAULT_BOT_TEXTS.botOrderConfirmed` for pickup orders, as long as the owner has not rewritten it.
 */
export const DEFAULT_BOT_PICKUP_CONFIRMED = '✅ Заказ подтверждён.\nМы скоро напишем или позвоним вам, чтобы договориться, когда вы его заберёте.';

/** The same for «Собран»: a pickup order is not waiting for a courier. */
export const DEFAULT_BOT_PICKUP_PACKED = '📦 Заказ собран.\nЕго можно забирать.';

// ---------- The rest of a delivery address ----------

/** What the checkout asks for besides the street and the house. All of it is optional. */
export interface AddressDetails {
  entrance: string;
  floor: string;
  flat: string;
  intercom: string;
}

/** «подъезд 2 · этаж 5 · кв. 17 · домофон 17К»; empty when nothing was filled in. */
export function formatAddressDetails(details: AddressDetails): string {
  const parts: [string, string][] = [
    ['подъезд', details.entrance],
    ['этаж', details.floor],
    ['кв.', details.flat],
    ['домофон', details.intercom],
  ];
  return parts
    .filter(([, value]) => value.trim() !== '')
    .map(([label, value]) => `${label} ${value.trim()}`)
    .join(' · ');
}

/** The street with the rest after it, for the places that show an address as one line. */
export function fullAddress(address: string | null | undefined, details: string | null | undefined): string {
  return [address, details].filter((part): part is string => Boolean(part)).join(' · ');
}

// ---------- «Свой рецепт»: пельмени made to the buyer's own recipe ----------

/** The smallest batch, the step it grows by and the largest one, in grams. */
export const CUSTOM_MIN_GRAMS = 2000;
export const CUSTOM_STEP_GRAMS = 500;
export const CUSTOM_MAX_GRAMS = 30_000;
export const CUSTOM_NAME_MAX = 40;

/** The lists the shop starts with (Алексей's own, 9 Oct 2026). He edits them in the settings. */
export const DEFAULT_CUSTOM_BASES = ['Говядина', 'Свинина', 'Свинина + говядина', 'Куриное бедро', 'Куриная грудка', 'Бедро + грудка'].join('\n');
export const DEFAULT_CUSTOM_MODIFIERS = [
  'Сливочное масло', 'Сливки', 'Шампиньоны', 'Сладкий перец', 'Острый перец', 'Кабачок', 'Морковь',
  'Репчатый лук', 'Жареный лук', 'Зелёный лук', 'Креветка', 'Чеснок', 'Кинза', 'Петрушка',
].join('\n');
export const DEFAULT_CUSTOM_SPICES = [
  'Меньше соли', 'Без соли', 'Чёрный перец', 'Кориандр', 'Паприка', 'Сушёный чеснок', 'Хмели-сунели', 'Итальянские травы',
].join('\n');

/** Options that cancel each other out: choosing one of a group unticks the others. */
export const CUSTOM_EXCLUSIVE_GROUPS: readonly (readonly string[])[] = [['Меньше соли', 'Без соли']];

/** What the «Свой рецепт» form sends. The server validates it with `customOrderSchema`. */
export interface CustomOrderInput {
  /** The buyer's name for the recipe; it goes on the package. */
  recipeName: string;
  base: string;
  modifiers: string[];
  spices: string[];
  weightGrams: number;
  customerName: string;
  customerPhone: string;
  customerTelegram: string | null;
  comment: string | null;
  /** Honeypot: must stay empty. */
  website?: string;
}

export type SubmitCustomOrderResult =
  | { ok: true; /** See `OrderView.telegramLink`. */ telegramLink: string | null; /** See `OrderView.telegramLinked`. */ telegramLinked?: boolean }
  | { ok: false; error: 'invalid' | 'rate_limited' | 'unavailable' };

/** The options written in a settings field, one per line: trimmed, without blanks or repeats. */
export function optionLines(text: string): string[] {
  return [...new Set(text.split('\n').map((line) => line.trim()).filter(Boolean))];
}

/** 2500 → «2,5 кг». */
export function formatKg(grams: number): string {
  return `${String(grams / 1000).replace('.', ',')} кг`;
}

/** The «Свой рецепт» part of an order as the buyer put it together. */
export interface RecipeInput {
  /** The buyer's name for the recipe; it goes on the package. */
  recipeName: string;
  base: string;
  modifiers: string[];
  spices: string[];
  weightGrams: number;
}

/** A recipe inside an order. It has no price on the site: the owner names one (`priceAmd`) afterwards. */
export interface OrderRecipe extends RecipeInput {
  id: number;
  priceAmd: number | null;
}

/** How many recipes one order may carry. */
export const MAX_RECIPES_PER_ORDER = 5;

/** Some recipe in the order still waits for the owner to name its price. */
export function hasUnpricedRecipe(recipes: readonly Pick<OrderRecipe, 'priceAmd'>[] | null | undefined): boolean {
  return (recipes ?? []).some((recipe) => recipe.priceAmd === null);
}

/** «Свой рецепт «Острые», 2 кг»: the recipe as one line among an order's goods. */
export function recipeLabel(recipe: Pick<RecipeInput, 'recipeName' | 'weightGrams'>): string {
  return `Свой рецепт «${recipe.recipeName}», ${formatKg(recipe.weightGrams)}`;
}

/** What the checkout form sends. The server validates it with `orderInputSchema`. */
export interface OrderInput {
  customerName: string;
  customerPhone: string;
  customerTelegram: string | null;
  comment: string | null;
  deliveryMethod: DeliveryMethod;
  deliveryAddress: string | null;
  /** Entrance, floor, flat and intercom as one line (`formatAddressDetails`). */
  deliveryDetails?: string | null;
  /** Where the buyer put the pin on the map, when delivery is priced by distance. */
  deliveryPoint?: { lat: number; lng: number } | null;
  /** Honeypot: real buyers never fill it. */
  website: string;
  /** May be empty when the order is a recipe alone. */
  items: { productId: number; qty: number }[];
  /** The buyer's own recipes, ordered with the goods or by themselves. */
  recipes?: RecipeInput[] | null;
  /** One recipe, as pages loaded before several were allowed still send it. */
  recipe?: RecipeInput | null;
  /** A promo code the buyer typed, if any. The server decides what it is worth. */
  promoCode?: string | null;
}

export interface OrderItemView {
  productId: number;
  name: string;
  priceAmd: number;
  qty: number;
  /** How many of `qty` were not in stock and are made to order. */
  preorderQty: number;
}

export interface OrderView {
  publicNumber: string;
  items: OrderItemView[];
  /** The buyer's own recipes in this order; a price is not in the sums until the owner names it. */
  recipes: OrderRecipe[];
  itemsTotalAmd: number;
  /** Taken off the goods by a promo code; 0 without one. */
  discountAmd: number;
  /** The code that gave the discount, as the shop knows it (upper case). */
  promoCode: string | null;
  deliveryFeeAmd: number;
  /** Delivery is not in the total: the buyer pays the courier separately (see `isDeliveryExtra`). */
  deliveryExtra: boolean;
  /** Goods, minus the discount, plus delivery. */
  totalAmd: number;
  deliveryMethod: DeliveryMethod;
  deliveryAddress: string | null;
  deliveryDetails: string | null;
  /** Some of it is made to order (see `OrderItemView.preorderQty`). */
  isPreorder: boolean;
  /**
   * Opens the shop's Telegram bot for this order: after pressing Start there, the buyer gets a
   * message at every change of the order's status. null while the bot is not connected.
   */
  telegramLink: string | null;
  /**
   * The @username the buyer typed has pressed Start in the bot before: the order is already tied
   * to that chat and the bot has written there, so the link is only a spare way in.
   */
  telegramLinked?: boolean;
  /**
   * Four digits the buyer tells the courier at the door; the courier cannot mark the order
   * delivered without them. null for an order the buyer collects himself.
   */
  deliveryCode: string | null;
}

export interface StockShortage {
  productId: number;
  name: string;
  available: number;
}

export type SubmitOrderResult =
  | { ok: true; order: OrderView }
  | { ok: false; error: 'insufficient_stock'; shortages: StockShortage[] }
  /** The promo code stopped working between the check and the order (it ran out, say). */
  | { ok: false; error: 'promo'; problem: PromoProblem }
  /** The address is past the last delivery band, or off the roads the shop knows. */
  | { ok: false; error: 'too_far' }
  /** The recipe names something the shop no longer offers (or «Свой рецепт» is switched off). */
  | { ok: false; error: 'recipe_unavailable' }
  | { ok: false; error: 'invalid' }
  | { ok: false; error: 'rate_limited' };

// ---------- Rules ----------

/**
 * Accepts Armenian numbers as +374XXXXXXXX, 374XXXXXXXX or 0XXXXXXXX,
 * and any other international number written with a leading +.
 * Returns the number in +XXXXXXXX form, or null if it is not a phone number.
 */
export function normalizePhone(raw: string): string | null {
  const value = raw.replace(/[\s\-()]/g, '');
  if (/^\+374\d{8}$/.test(value)) return value;
  if (/^374\d{8}$/.test(value)) return '+' + value;
  if (/^0\d{8}$/.test(value)) return '+374' + value.slice(1);
  if (/^\+(?!374)\d{9,15}$/.test(value)) return value;
  return null;
}

/** Returns the username without @, or null if it is not a valid Telegram username. */
export function normalizeTelegram(raw: string): string | null {
  const value = raw.trim().replace(/^@/, '');
  return /^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(value) ? value : null;
}

/** The name of a product's category, or its slug if the category is not in the list. */
export function categoryName(categories: readonly Category[], slug: string): string {
  return categories.find((category) => category.slug === slug)?.name ?? slug;
}

export function calcDeliveryFee(
  method: DeliveryMethod,
  itemsTotalAmd: number,
  settings: Pick<Settings, 'courierFeeAmd' | 'freeDeliveryFromAmd'>,
): number {
  if (method === 'pickup') return 0;
  return itemsTotalAmd >= settings.freeDeliveryFromAmd ? 0 : settings.courierFeeAmd;
}

/**
 * The shop has no fixed courier price (the fee in the settings is 0): below the free-delivery
 * threshold the buyer pays the courier separately, on top of the order. The site then shows
 * «+ доставка» where a fee would be, and the order's total is the goods alone.
 */
export function isDeliveryExtra(
  method: DeliveryMethod,
  itemsTotalAmd: number,
  settings: Pick<Settings, 'courierFeeAmd' | 'freeDeliveryFromAmd'>,
): boolean {
  return method === 'courier' && settings.courierFeeAmd === 0 && itemsTotalAmd < settings.freeDeliveryFromAmd;
}

const NBSP = String.fromCharCode(0xa0);

/**
 * Product videos are stored as `…/<id>-<width>x<height>.mp4` with a poster picture beside them.
 * Returns the poster's path and the frame size, or null for a path that is not in that form.
 */
export function videoInfo(videoPath: string): { poster: string; width: number; height: number } | null {
  const match = /-(\d+)x(\d+)\.mp4$/.exec(videoPath);
  if (!match) return null;
  return { poster: videoPath.replace(/\.mp4$/, '.webp'), width: Number(match[1]), height: Number(match[2]) };
}

/** 1640 → "1 640 ֏" (SPEC §5). */
export function formatAmd(amount: number): string {
  return amount.toString().replace(/\B(?=(\d{3})+(?!\d))/g, NBSP) + NBSP + '֏';
}

/** «Продано пельменей» at the top of the site: how many pieces have been sold. */
export interface SoldCount {
  pieces: number;
}
