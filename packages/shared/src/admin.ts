// Types and helpers for the admin panel (SPEC §7). The input schemas are in admin-schemas.ts.

import type { AdminDelivery } from './couriers';
import type { Category, DeliveryMethod, OrderRecipe, Product, StockShortage } from './shop';

export const ORDER_STATUSES = ['new', 'confirmed', 'packed', 'done', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

// ---------- Views returned by the admin API ----------

/** A product as the admin sees it: with what only the owner needs. */
export interface AdminProduct extends Product {
  /** How many pieces one pack holds; null when not filled in. Never sent to the storefront. */
  piecesPerPack: number | null;
  /** Its sales count in «Продано пельменей» on the site: packs sold × `piecesPerPack`. */
  countInSold: boolean;
}

export interface AdminCategory extends Category {
  /** Products in it, hidden ones included. Only an empty category can be deleted. */
  productCount: number;
}

/** Returned after saving a product. */
export interface SaveProductResult {
  product: AdminProduct;
}

export interface AdminOrderSummary {
  id: number;
  publicNumber: string;
  status: OrderStatus;
  customerName: string;
  customerPhone: string;
  deliveryMethod: DeliveryMethod;
  totalAmd: number;
  itemsCount: number;
  /** The name of the buyer's own recipe, when the order has one. */
  recipeName: string | null;
  /** Some of it is made to order. */
  isPreorder: boolean;
  /** The owner's own note on the order; null when there is none. The buyer never sees it. */
  ownerNote: string | null;
  createdAt: string;
}

/** An order that carries «Свой рецепт», as the «Рецепты» page lists it. */
export interface AdminRecipeOrder {
  orderId: number;
  publicNumber: string;
  status: OrderStatus;
  customerName: string;
  createdAt: string;
  /** The order's own note for the owner: the same one its page shows. */
  ownerNote: string | null;
  recipe: OrderRecipe;
}

export interface AdminOrder extends AdminOrderSummary {
  customerTelegram: string | null;
  comment: string | null;
  deliveryAddress: string | null;
  deliveryDetails: string | null;
  itemsTotalAmd: number;
  /** Taken off the goods by `promoCode`; 0 without one. */
  discountAmd: number;
  promoCode: string | null;
  deliveryFeeAmd: number;
  /** Delivery is not in the total: the buyer pays the courier separately. */
  deliveryExtra: boolean;
  /** `preorderQty`: how many of `qty` were not in stock and are made to order. */
  items: { productId: number; name: string; priceAmd: number; qty: number; preorderQty: number }[];
  /** The buyer's own recipes; a price is part of `itemsTotalAmd` once the owner has named it. */
  recipes: OrderRecipe[];
  /** The buyer pressed Start in the shop's bot: status changes reach them in Telegram. */
  telegramLinked: boolean;
  /** Metres by road from the shop, when delivery was priced by distance; null otherwise. */
  deliveryDistanceM: number | null;
  /** The price of the delivery, from the band the distance fell in; null: the owner names it. */
  courierFeeAmd: number | null;
  /** How much of the delivery's price the shop keeps; the courier is paid the rest. null: nothing set. */
  deliveryShopAmd: number | null;
  /**
   * The district of Yerevan (or the town or village near it) the buyer's pin is in: what the
   * offer to couriers says as «Куда» unless the owner writes his own. null without a pin.
   */
  deliveryDistrict: string | null;
  /** The order's delivery by a courier, unless cancelled; null: none yet, one may be offered. */
  delivery: AdminDelivery | null;
  updatedAt: string;
}

/** A «Свой рецепт» request as the owner sees it. It has no price: he names one when he confirms. */
export interface AdminCustomOrder {
  id: number;
  publicNumber: string;
  status: OrderStatus;
  recipeName: string;
  base: string;
  modifiers: string[];
  spices: string[];
  weightGrams: number;
  customerName: string;
  customerPhone: string;
  customerTelegram: string | null;
  comment: string | null;
  /** The buyer pressed Start in the shop's bot: status changes reach them in Telegram. */
  telegramLinked: boolean;
  createdAt: string;
  /** What the owner charges for it, once he has named a price; null until then. */
  priceAmd: number | null;
  /** The owner's own note on the request; null when there is none. The buyer never sees it. */
  ownerNote: string | null;
}

export type ChangeOrderStatusResult =
  | { ok: true; order: AdminOrder }
  | { ok: false; error: 'not_found' }
  /** Reopening a cancelled order needs its items back, and they are no longer in stock. */
  | { ok: false; error: 'insufficient_stock'; shortages: StockShortage[] };

export interface TodayView {
  newOrders: number;
  confirmedOrders: number;
  /** «Собран»: packed and waiting to be handed over. */
  packedOrders: number;
  /** «Свой рецепт» requests nobody has answered yet. */
  newCustomOrders: number;
  /** Couriers whose application waits for the owner. */
  pendingCouriers: number;
  /** Total quantity per product across orders that are new or confirmed; a packed order is no longer counted. */
  totals: { productId: number; name: string; qty: number }[];
  /** «Свой рецепт» in those same orders: made to order, so each is listed by itself. */
  recipes: { id: number; orderId: number; recipeName: string; weightGrams: number }[];
}

/** The shop's clock: an order belongs to the day it was placed on in Yerevan. */
export const SHOP_TIME_ZONE = 'Asia/Yerevan';

/** The longest period the statistics are counted for at once. */
export const STATS_MAX_DAYS = 366;

export interface OrderCountAndSum {
  count: number;
  totalAmd: number;
}

/**
 * What happened to the orders placed between two days (both included, dates as YYYY-MM-DD in the
 * shop's time zone). Everything except `byStatus`, `cancelled` and the `cancelled` column of
 * `days` leaves cancelled orders out.
 */
export interface OrderStats {
  from: string;
  to: string;
  /** Every order placed in the period, whatever became of it. */
  placed: OrderCountAndSum;
  /** The ones that were not cancelled: the real sales. */
  kept: OrderCountAndSum;
  cancelled: OrderCountAndSum;
  byStatus: Record<OrderStatus, OrderCountAndSum>;
  pickupCount: number;
  courierCount: number;
  /** What was sold, most first. */
  products: { productId: number; name: string; qty: number; totalAmd: number }[];
  /** One line per day that had orders, oldest first. */
  days: { date: string; count: number; cancelledCount: number; totalAmd: number }[];
  /**
   * «Свой рецепт» requests in the period, cancelled ones left out. Only those the owner has put a
   * price on (`pricedCount`) are in `totalAmd`.
   */
  recipes: { count: number; pricedCount: number; totalAmd: number };
  /**
   * Orders placed with a promo code, cancelled ones left out: one line per code, most used first.
   * `totalAmd` is what those orders came to after their discount.
   */
  promoCodes: { code: string; count: number; discountAmd: number; totalAmd: number }[];
  /**
   * What the owner wrote down on «Склад» as spent on the days of the period, and on what (most
   * money first). The profit is the revenue — `kept.totalAmd` plus `recipes.totalAmd` — minus it.
   */
  expenses: { count: number; totalAmd: number; byName: { name: string; totalAmd: number }[] };
}

// ---------- «Склад»: expenses ----------

/** Kilograms, grams, litres, millilitres or pieces. */
export const EXPENSE_UNITS = ['kg', 'g', 'l', 'ml', 'pcs'] as const;
export type ExpenseUnit = (typeof EXPENSE_UNITS)[number];

export const EXPENSE_UNIT_LABELS: Record<ExpenseUnit, string> = { kg: 'кг', g: 'г', l: 'л', ml: 'мл', pcs: 'шт.' };

/** Something the owner paid for: «Говядина, 10 кг, 10 000 ֏». */
export interface Expense {
  id: number;
  name: string;
  qty: number;
  unit: ExpenseUnit;
  /** What was paid for all of it. */
  amountAmd: number;
  /** YYYY-MM-DD. */
  spentOn: string;
}

/** YYYY-MM-DD and a real calendar day. */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Today's date in the shop's time zone, as YYYY-MM-DD. */
export function shopToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: SHOP_TIME_ZONE }).format(now);
}

/** A date `days` away from `date` (YYYY-MM-DD in, YYYY-MM-DD out). */
export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** How many days the period covers, both ends included. */
export function daysInRange(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

// ---------- Helpers ----------

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/** "Пельмени с говядиной" → "pelmeni-s-govyadinoy". Returns '' when nothing usable is left. */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .split('')
    .map((char) => TRANSLIT[char] ?? char)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '');
}

/** The 400px variant of a product image stored by the API as `…-1000.webp`. */
export function smallImagePath(imagePath: string): string {
  return imagePath.replace(/-1000\.webp$/, '-400.webp');
}
