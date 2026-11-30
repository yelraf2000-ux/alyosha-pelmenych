import {
  DELIVERY_CODE_ATTEMPTS,
  type AdminDelivery,
  type CourierHome,
  type CourierJob,
  type CourierOffer,
  type DeliveryOfferInput,
  type Settings,
} from '@alyosha/shared';
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { randomInt } from 'node:crypto';
import type { Db, Tx } from '../db/client';
import { couriers, deliveries, orderItems, orders } from '../db/schema';

// Deliveries: an order handed to a courier. This file is the rules and the database; who is told
// what, and in which bot, is in delivery-flow.ts.
//
// The owner offers an order (to every approved courier, or to one), the first courier to accept
// has it, he marks it picked up, and at the door the buyer tells him a four-digit code: only the
// right code lets him mark it delivered. Until the pickup he may give the order back; the owner
// may cancel or close a delivery at any point.

export type DeliveryRow = typeof deliveries.$inferSelect;
type CourierRow = typeof couriers.$inferSelect;

/** How many finished deliveries the courier's cabinet lists. */
const HISTORY_SHOWN = 30;

const LIVE = ['offered', 'accepted', 'picked_up'] as const;
const isLive = inArray(deliveries.status, [...LIVE]);

const fullName = (courier: Pick<CourierRow, 'firstName' | 'lastName'>) => `${courier.firstName ?? ''} ${courier.lastName ?? ''}`.trim();

async function toAdminDelivery(db: Db | Tx, row: DeliveryRow): Promise<AdminDelivery> {
  const [order] = await db.select({ publicNumber: orders.publicNumber }).from(orders).where(eq(orders.id, row.orderId));
  const ids = [row.courierId, row.onlyCourierId].filter((id): id is number => id !== null);
  const people = ids.length > 0 ? await db.select().from(couriers).where(inArray(couriers.id, ids)) : [];
  const courier = people.find((person) => person.id === row.courierId);
  const only = people.find((person) => person.id === row.onlyCourierId);
  return {
    id: row.id,
    orderId: row.orderId,
    orderNumber: order?.publicNumber ?? '',
    status: row.status,
    feeAmd: row.feeAmd,
    area: row.area,
    code: row.code,
    codeLocked: row.status === 'picked_up' && row.codeAttempts >= DELIVERY_CODE_ATTEMPTS,
    courier: courier ? { id: courier.id, name: fullName(courier), phone: courier.phone ?? '' } : null,
    onlyCourier: only ? { id: only.id, name: fullName(only) } : null,
    feePaid: row.feePaidAt !== null,
    offeredAt: row.offeredAt.toISOString(),
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
    pickedUpAt: row.pickedUpAt?.toISOString() ?? null,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
  };
}

/** The order's delivery that is not cancelled; null when there is none (and one may be offered). */
export async function getOrderDelivery(db: Db | Tx, orderId: number): Promise<AdminDelivery | null> {
  const [row] = await db
    .select()
    .from(deliveries)
    .where(and(eq(deliveries.orderId, orderId), ne(deliveries.status, 'cancelled')));
  return row ? toAdminDelivery(db, row) : null;
}

export async function getDelivery(db: Db, id: number): Promise<AdminDelivery | null> {
  const [row] = await db.select().from(deliveries).where(eq(deliveries.id, id));
  return row ? toAdminDelivery(db, row) : null;
}

/** Everything on offer or on its way, oldest first: what the owner watches. */
export async function listLiveDeliveries(db: Db): Promise<AdminDelivery[]> {
  const rows = await db.select().from(deliveries).where(isLive).orderBy(asc(deliveries.id));
  return Promise.all(rows.map((row) => toAdminDelivery(db, row)));
}

export type OfferResult =
  | { ok: true; delivery: AdminDelivery; row: DeliveryRow }
  /** not_courier: the buyer collects it himself; order_closed: done or cancelled; already: it has a delivery. */
  | { ok: false; error: 'not_found' | 'not_courier' | 'order_closed' | 'already' | 'no_courier' };

export async function offerDelivery(db: Db, orderId: number, input: DeliveryOfferInput): Promise<OfferResult> {
  return db.transaction(async (tx) => {
    // The lock makes two offers of one order wait for each other.
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
    if (!order) return { ok: false, error: 'not_found' };
    if (order.deliveryMethod !== 'courier') return { ok: false, error: 'not_courier' };
    if (order.status !== 'new' && order.status !== 'confirmed') return { ok: false, error: 'order_closed' };
    if (await getOrderDelivery(tx, orderId)) return { ok: false, error: 'already' };

    if (input.courierId !== null) {
      const [courier] = await tx.select({ status: couriers.status }).from(couriers).where(eq(couriers.id, input.courierId));
      if (courier?.status !== 'approved') return { ok: false, error: 'no_courier' };
    }

    const [row] = await tx
      .insert(deliveries)
      .values({
        orderId,
        feeAmd: input.feeAmd,
        area: input.area || null,
        onlyCourierId: input.courierId,
        code: String(randomInt(0, 10_000)).padStart(4, '0'),
      })
      .returning();
    return { ok: true, delivery: await toAdminDelivery(tx, row!), row: row! };
  });
}

/** The owner calls a delivery off. Null when there is nothing left to call off. */
export async function cancelDelivery(db: Db | Tx, id: number): Promise<DeliveryRow | null> {
  const [row] = await db
    .update(deliveries)
    .set({ status: 'cancelled', cancelledAt: new Date() })
    .where(and(eq(deliveries.id, id), isLive))
    .returning();
  return row ?? null;
}

/**
 * The owner closes a delivery himself: the buyer lost the code, or the courier's phone died.
 * Only one a courier has taken; an order still on offer has nobody to be delivered by.
 */
export async function completeDeliveryByOwner(db: Db | Tx, id: number): Promise<DeliveryRow | null> {
  const [row] = await db
    .update(deliveries)
    .set({ status: 'delivered', deliveredAt: new Date() })
    .where(and(eq(deliveries.id, id), inArray(deliveries.status, ['accepted', 'picked_up'])))
    .returning();
  return row ?? null;
}

/** The order was cancelled: its delivery goes with it. */
export async function cancelDeliveryOfOrder(db: Db, orderId: number): Promise<DeliveryRow | null> {
  const [live] = await db.select({ id: deliveries.id }).from(deliveries).where(and(eq(deliveries.orderId, orderId), isLive));
  return live ? cancelDelivery(db, live.id) : null;
}

/**
 * The order was marked done by the owner: a delivery a courier has taken counts as delivered,
 * one nobody took is called off.
 */
export async function closeDeliveryOfOrder(db: Db, orderId: number): Promise<{ row: DeliveryRow; delivered: boolean } | null> {
  const [live] = await db.select().from(deliveries).where(and(eq(deliveries.orderId, orderId), isLive));
  if (!live) return null;
  if (live.status === 'offered') {
    const row = await cancelDelivery(db, live.id);
    return row ? { row, delivered: false } : null;
  }
  const row = await completeDeliveryByOwner(db, live.id);
  return row ? { row, delivered: true } : null;
}

// ---------- The courier's side ----------

/** The first courier whose request gets here has the order; for everyone after him it is null. */
export async function acceptDelivery(db: Db, courierId: number, id: number): Promise<DeliveryRow | null> {
  const [row] = await db
    .update(deliveries)
    .set({ status: 'accepted', courierId, acceptedAt: new Date(), codeAttempts: 0 })
    .where(
      and(
        eq(deliveries.id, id),
        eq(deliveries.status, 'offered'),
        or(isNull(deliveries.onlyCourierId), eq(deliveries.onlyCourierId, courierId)),
      ),
    )
    .returning();
  return row ?? null;
}

/** The courier gives an order back before he has picked it up: it is on offer again, to everyone. */
export async function releaseDelivery(db: Db, courierId: number, id: number): Promise<DeliveryRow | null> {
  const [row] = await db
    .update(deliveries)
    .set({ status: 'offered', courierId: null, onlyCourierId: null, acceptedAt: null, offeredAt: new Date() })
    .where(and(eq(deliveries.id, id), eq(deliveries.courierId, courierId), eq(deliveries.status, 'accepted')))
    .returning();
  return row ?? null;
}

export async function pickUpDelivery(db: Db, courierId: number, id: number): Promise<DeliveryRow | null> {
  const [row] = await db
    .update(deliveries)
    .set({ status: 'picked_up', pickedUpAt: new Date() })
    .where(and(eq(deliveries.id, id), eq(deliveries.courierId, courierId), eq(deliveries.status, 'accepted')))
    .returning();
  return row ?? null;
}

export type DeliverResult =
  | { ok: true; row: DeliveryRow }
  /** locked: too many wrong codes, now and before; `justLocked`: this attempt was the last one. */
  | { ok: false; error: 'not_found' }
  | { ok: false; error: 'wrong_code'; attemptsLeft: number; row: DeliveryRow }
  | { ok: false; error: 'locked'; justLocked: boolean; row: DeliveryRow };

/** At the door: the buyer's code closes the delivery. A wrong one is counted. */
export async function deliverWithCode(db: Db, courierId: number, id: number, code: string): Promise<DeliverResult> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(deliveries)
      .where(and(eq(deliveries.id, id), eq(deliveries.courierId, courierId), eq(deliveries.status, 'picked_up')))
      .for('update');
    if (!row) return { ok: false, error: 'not_found' };
    if (row.codeAttempts >= DELIVERY_CODE_ATTEMPTS) return { ok: false, error: 'locked', justLocked: false, row };

    if (code !== row.code) {
      const [counted] = await tx
        .update(deliveries)
        .set({ codeAttempts: row.codeAttempts + 1 })
        .where(eq(deliveries.id, id))
        .returning();
      const attemptsLeft = DELIVERY_CODE_ATTEMPTS - counted!.codeAttempts;
      return attemptsLeft > 0
        ? { ok: false, error: 'wrong_code', attemptsLeft, row: counted! }
        : { ok: false, error: 'locked', justLocked: true, row: counted! };
    }

    const [done] = await tx
      .update(deliveries)
      .set({ status: 'delivered', deliveredAt: new Date() })
      .where(eq(deliveries.id, id))
      .returning();
    return { ok: true, row: done! };
  });
}

async function itemsOf(db: Db, orderIds: number[]): Promise<Map<number, { name: string; qty: number }[]>> {
  const map = new Map<number, { name: string; qty: number }[]>();
  if (orderIds.length === 0) return map;
  const rows = await db.select().from(orderItems).where(inArray(orderItems.orderId, orderIds)).orderBy(asc(orderItems.id));
  for (const row of rows) {
    const list = map.get(row.orderId) ?? [];
    list.push({ name: row.productNameSnapshot, qty: row.qty });
    map.set(row.orderId, list);
  }
  return map;
}

/** What an offer says before anyone took it: no address and nothing about the buyer. */
export async function describeOffer(db: Db, row: DeliveryRow): Promise<CourierOffer> {
  const [order] = await db.select({ publicNumber: orders.publicNumber }).from(orders).where(eq(orders.id, row.orderId));
  return {
    id: row.id,
    orderNumber: order?.publicNumber ?? '',
    feeAmd: row.feeAmd,
    area: row.area,
    items: (await itemsOf(db, [row.orderId])).get(row.orderId) ?? [],
    personal: row.onlyCourierId !== null,
    offeredAt: row.offeredAt.toISOString(),
  };
}

/** Everything the courier's cabinet shows. */
export async function courierHome(db: Db, courier: CourierRow, settings: Settings): Promise<CourierHome> {
  const rows = await db
    .select({ delivery: deliveries, order: orders })
    .from(deliveries)
    .innerJoin(orders, eq(orders.id, deliveries.orderId))
    .where(
      or(
        // On offer to him, or to everyone.
        and(eq(deliveries.status, 'offered'), or(isNull(deliveries.onlyCourierId), eq(deliveries.onlyCourierId, courier.id))),
        // His own.
        and(eq(deliveries.courierId, courier.id), inArray(deliveries.status, ['accepted', 'picked_up'])),
      ),
    )
    .orderBy(asc(deliveries.id));
  const items = await itemsOf(db, rows.map((row) => row.order.id));

  const offers: CourierOffer[] = [];
  const active: CourierJob[] = [];
  for (const { delivery, order } of rows) {
    const common = {
      id: delivery.id,
      orderNumber: order.publicNumber,
      feeAmd: delivery.feeAmd,
      area: delivery.area,
      items: items.get(order.id) ?? [],
    };
    if (delivery.status === 'offered') {
      offers.push({ ...common, personal: delivery.onlyCourierId !== null, offeredAt: delivery.offeredAt.toISOString() });
    } else {
      active.push({
        ...common,
        status: delivery.status as 'accepted' | 'picked_up',
        address: order.deliveryAddress ?? '',
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        comment: order.comment,
        codeAttemptsLeft: Math.max(0, DELIVERY_CODE_ATTEMPTS - delivery.codeAttempts),
        acceptedAt: (delivery.acceptedAt ?? delivery.offeredAt).toISOString(),
        pickedUpAt: delivery.pickedUpAt?.toISOString() ?? null,
      });
    }
  }

  // The past keeps no address and no phone: a courier has no use for a buyer's details afterwards.
  const past = await db
    .select({ delivery: deliveries, publicNumber: orders.publicNumber })
    .from(deliveries)
    .innerJoin(orders, eq(orders.id, deliveries.orderId))
    .where(and(eq(deliveries.courierId, courier.id), eq(deliveries.status, 'delivered')))
    .orderBy(desc(deliveries.deliveredAt), desc(deliveries.id))
    .limit(HISTORY_SHOWN);

  const stats = (await courierStats(db, [courier.id])).get(courier.id) ?? NO_STATS;
  return {
    courier: { firstName: courier.firstName ?? '', lastName: courier.lastName ?? '', level: courier.level },
    pickupAddress: settings.pickupAddress,
    shopPhone: settings.phonePublic,
    offers,
    active,
    history: past.map(({ delivery, publicNumber }) => ({
      id: delivery.id,
      orderNumber: publicNumber,
      feeAmd: delivery.feeAmd,
      area: delivery.area,
      deliveredAt: (delivery.deliveredAt ?? delivery.offeredAt).toISOString(),
      feePaid: delivery.feePaidAt !== null,
    })),
    totals: { delivered: stats.deliveredCount, owedAmd: stats.owedAmd, paidAmd: stats.paidAmd },
  };
}

// ---------- Money and counters ----------

export interface CourierStats {
  deliveredCount: number;
  /** Fees of delivered orders the owner has not paid yet. */
  owedAmd: number;
  paidAmd: number;
  /** Orders he has taken and not finished. */
  activeCount: number;
}

export const NO_STATS: CourierStats = { deliveredCount: 0, owedAmd: 0, paidAmd: 0, activeCount: 0 };

/** Per courier; all of them when `ids` is left out. Couriers without deliveries are not in the map. */
export async function courierStats(db: Db | Tx, ids?: number[]): Promise<Map<number, CourierStats>> {
  const delivered = sql`${deliveries.status} = 'delivered'`;
  const rows = await db
    .select({
      courierId: deliveries.courierId,
      deliveredCount: sql<number>`count(*) FILTER (WHERE ${delivered})::int`,
      owedAmd: sql<number>`coalesce(sum(${deliveries.feeAmd}) FILTER (WHERE ${delivered} AND ${deliveries.feePaidAt} IS NULL), 0)::int`,
      paidAmd: sql<number>`coalesce(sum(${deliveries.feeAmd}) FILTER (WHERE ${delivered} AND ${deliveries.feePaidAt} IS NOT NULL), 0)::int`,
      activeCount: sql<number>`count(*) FILTER (WHERE ${deliveries.status} IN ('accepted', 'picked_up'))::int`,
    })
    .from(deliveries)
    .where(ids ? inArray(deliveries.courierId, ids) : sql`${deliveries.courierId} IS NOT NULL`)
    .groupBy(deliveries.courierId);
  return new Map(rows.map(({ courierId, ...stats }) => [courierId!, stats]));
}

/** The owner paid the courier everything he was owed. Answers how much that was. */
export async function markFeesPaid(db: Db, courierId: number): Promise<number> {
  const rows = await db
    .update(deliveries)
    .set({ feePaidAt: new Date() })
    .where(and(eq(deliveries.courierId, courierId), eq(deliveries.status, 'delivered'), isNull(deliveries.feePaidAt)))
    .returning({ feeAmd: deliveries.feeAmd });
  return rows.reduce((sum, row) => sum + row.feeAmd, 0);
}

export async function courierHasDeliveries(db: Db, courierId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: deliveries.id })
    .from(deliveries)
    .where(eq(deliveries.courierId, courierId))
    .limit(1);
  return Boolean(row);
}
