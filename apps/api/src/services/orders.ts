import {
  calcDeliveryFee,
  isDeliveryExtra,
  MAX_RECIPES_PER_ORDER,
  optionLines,
  type OrderView,
  type PromoProblem,
  type StockShortage,
  type ValidOrder,
} from '@alyosha/shared';
import { eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { orderItems, orderRecipes, orders, products } from '../db/schema';
import { newNotifyToken } from './buyer-bot';
import { newDeliveryCode } from './delivery-code';
import { getDeliveryPricing, quoteBand, quoteDelivery } from './delivery-pricing';
import type { RoadDistance } from './roads';
import { evaluatePromo } from './promo-codes';
import { getSettings } from './settings';

export type PlaceOrderResult =
  /** `notifyToken`: the secret for the order's link to the Telegram bot (the route builds the link). */
  | { ok: true; id: number; order: OrderView; customer: OrderCustomer; notifyToken: string }
  | { ok: false; error: 'insufficient_stock'; shortages: StockShortage[] }
  | { ok: false; error: 'promo'; problem: PromoProblem }
  /** Past the last delivery band, or off the roads the shop knows. */
  | { ok: false; error: 'too_far' }
  /** The recipe names an option the shop does not offer (any more). */
  | { ok: false; error: 'recipe_unavailable' };

export interface OrderCustomer {
  name: string;
  phone: string;
  telegram: string | null;
  comment: string | null;
}

/**
 * Places an order without ever overselling (SPEC §6).
 *
 * Everything happens in one transaction. The product rows are locked with SELECT … FOR UPDATE,
 * so a second buyer ordering the same product waits here until the first transaction commits
 * and then sees the reduced stock. Rows are locked in id order, so two orders with the same
 * products in a different order cannot deadlock.
 *
 * A promo code is checked inside the same transaction, after the products, with its row locked
 * too: two buyers racing for a code's last use are served one after the other.
 *
 * With pre-orders on (the default), more than the stock is not a shortage: what is in stock is
 * taken from it, and the rest of the line is made to order (`preorderQty`). Stock never goes
 * below zero either way. A hidden product can never be ordered.
 *
 * «Свой рецепт» (`order.recipe`) rides along with the goods or alone. It takes no stock and has
 * no price yet, so it adds nothing to the sums here: the owner names its price afterwards.
 */
export async function placeOrder(db: Db, order: ValidOrder, roads: RoadDistance | null = null): Promise<PlaceOrderResult> {
  // The same product may come in twice; treat it as one line.
  const wanted = new Map<number, number>();
  for (const item of order.items) {
    wanted.set(item.productId, (wanted.get(item.productId) ?? 0) + item.qty);
  }
  const ids = [...wanted.keys()].sort((a, b) => a - b);

  return db.transaction(async (tx) => {
    const rows = ids.length
      ? await tx.select().from(products).where(inArray(products.id, ids)).orderBy(products.id).for('update')
      : [];
    const byId = new Map(rows.map((row) => [row.id, row]));
    const settings = await getSettings(tx);

    // Only what the shop offers right now; no bases at all is how the owner switches recipes off.
    const recipes = [...(order.recipes ?? []), ...(order.recipe ? [order.recipe] : [])].map((recipe) => ({
      ...recipe,
      modifiers: [...new Set(recipe.modifiers)],
      spices: [...new Set(recipe.spices)],
    }));
    if (recipes.length > MAX_RECIPES_PER_ORDER) return { ok: false, error: 'recipe_unavailable' };
    if (recipes.length > 0) {
      const offeredBases = optionLines(settings.customBases);
      const offeredModifiers = optionLines(settings.customModifiers);
      const offeredSpices = optionLines(settings.customSpices);
      for (const recipe of recipes) {
        if (
          !offeredBases.includes(recipe.base) ||
          recipe.modifiers.some((option) => !offeredModifiers.includes(option)) ||
          recipe.spices.some((option) => !offeredSpices.includes(option))
        ) {
          return { ok: false, error: 'recipe_unavailable' };
        }
      }
    }

    // A place the shop does not deliver to ends the order before any stock moves.
    if (order.deliveryMethod === 'courier' && order.deliveryPoint) {
      const reach = quoteDelivery(await getDeliveryPricing(tx), roads, order.deliveryPoint);
      if (!reach.ok && reach.error === 'too_far') return { ok: false, error: 'too_far' };
    }

    const shortages: StockShortage[] = [];
    for (const id of ids) {
      const product = byId.get(id);
      const available = product?.isActive ? product.stockQty : 0;
      const short = !product?.isActive || (!settings.preorderEnabled && wanted.get(id)! > available);
      if (short) shortages.push({ productId: id, name: product?.name ?? 'Товар', available });
    }
    if (shortages.length > 0) {
      return { ok: false, error: 'insufficient_stock', shortages };
    }

    const items = ids.map((id) => {
      const product = byId.get(id)!;
      const qty = wanted.get(id)!;
      const fromStock = Math.min(qty, product.stockQty);
      return { productId: id, name: product.name, priceAmd: product.priceAmd, qty, preorderQty: qty - fromStock };
    });
    const isPreorder = items.some((item) => item.preorderQty > 0);

    // Before any stock moves: a code that no longer works ends the order here, and nothing changed.
    // A recipe alone has nothing a code could take a discount from.
    let promo: { id: number; code: string; discountAmd: number } | null = null;
    if (order.promoCode && items.length > 0) {
      const lines = items.map((item) => ({ ...item, category: byId.get(item.productId)!.category }));
      const outcome = await evaluatePromo(tx, order.promoCode, lines, { lock: true });
      if (!outcome.ok) return { ok: false, error: 'promo', problem: outcome.problem };
      promo = { id: outcome.promo.id, code: outcome.promo.code, discountAmd: outcome.discountAmd };
    }

    for (const item of items) {
      const fromStock = item.qty - item.preorderQty;
      if (fromStock === 0) continue;
      await tx
        .update(products)
        .set({ stockQty: sql`${products.stockQty} - ${fromStock}`, updatedAt: new Date() })
        .where(eq(products.id, item.productId));
    }

    // Prices and the delivery fee are taken from the database, never from the request.
    const itemsTotalAmd = items.reduce((sum, item) => sum + item.priceAmd * item.qty, 0);
    const discountAmd = promo?.discountAmd ?? 0;
    // Free delivery goes by the goods before the discount: a promo code never costs the buyer it.
    // By distance when the buyer put a pin on the map and the shop has bands: the server measures
    // the road itself. Without either, the old way: the fixed fee from the settings, or «+ доставка».
    const quote =
      order.deliveryMethod === 'courier' && order.deliveryPoint ? quoteBand(await getDeliveryPricing(tx), roads, order.deliveryPoint) : null;
    const priced = quote?.ok ? quote : null;
    // The band's price is the courier's in full. The buyer pays it too, unless the order is large
    // enough for free delivery: then the shop pays the courier.
    const deliveryFeeAmd = priced
      ? itemsTotalAmd >= settings.freeDeliveryFromAmd
        ? 0
        : priced.priceAmd
      : calcDeliveryFee(order.deliveryMethod, itemsTotalAmd, settings);
    const deliveryExtra = priced ? false : isDeliveryExtra(order.deliveryMethod, itemsTotalAmd, settings);
    const totalAmd = itemsTotalAmd - discountAmd + deliveryFeeAmd;
    const deliveryAddress = order.deliveryMethod === 'courier' ? order.deliveryAddress : null;

    const deliveryDetails = order.deliveryMethod === 'courier' ? (order.deliveryDetails ?? null) : null;

    const notifyToken = newNotifyToken();
    // Known to the buyer from the first minute, whether or not he ever opens the bot.
    // No code while the owner has it switched off: the buyer is shown none.
    const deliveryCode = order.deliveryMethod === 'courier' && settings.deliveryCodeRequired ? newDeliveryCode() : null;
    const [created] = await tx
      .insert(orders)
      .values({
        notifyToken,
        deliveryCode,
        deliveryLat: priced ? order.deliveryPoint!.lat : null,
        deliveryLng: priced ? order.deliveryPoint!.lng : null,
        deliveryDistanceM: priced?.distanceM ?? null,
        courierFeeAmd: priced?.priceAmd ?? null,
        deliveryShopAmd: priced?.shopAmd ?? null,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        customerTelegram: order.customerTelegram,
        comment: order.comment,
        deliveryMethod: order.deliveryMethod,
        deliveryAddress,

        deliveryDetails,
        itemsTotalAmd,
        promoCodeId: promo?.id ?? null,
        promoCode: promo?.code ?? null,
        discountAmd,
        isPreorder,
        deliveryFeeAmd,
        deliveryExtra,
        totalAmd,
      })
      .returning({ id: orders.id, publicNumber: orders.publicNumber });

    if (items.length > 0) {
      await tx.insert(orderItems).values(
        items.map((item) => ({
          orderId: created!.id,
          productId: item.productId,
          productNameSnapshot: item.name,
          priceAmdSnapshot: item.priceAmd,
          qty: item.qty,
          preorderQty: item.preorderQty,
        })),
      );
    }
    // One row at a time, so their ids keep the order the buyer put them in.
    const savedRecipes: OrderView['recipes'] = [];
    for (const recipe of recipes) {
      const [row] = await tx.insert(orderRecipes).values({ orderId: created!.id, ...recipe }).returning({ id: orderRecipes.id });
      savedRecipes.push({ ...recipe, id: row!.id, priceAmd: null });
    }

    return {
      ok: true,
      id: created!.id,
      order: {
        publicNumber: created!.publicNumber,
        items,
        recipes: savedRecipes,
        itemsTotalAmd,
        discountAmd,
        promoCode: promo?.code ?? null,
        deliveryFeeAmd,
        deliveryExtra,
        totalAmd,
        deliveryMethod: order.deliveryMethod,
        deliveryAddress,

        deliveryDetails,
        isPreorder,
        telegramLink: null,
        deliveryCode,
      },
      notifyToken,
      customer: {
        name: order.customerName,
        phone: order.customerPhone,
        telegram: order.customerTelegram,
        comment: order.comment,
      },
    };
  });
}
