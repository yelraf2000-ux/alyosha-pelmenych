import type { CourierHistory, CourierHistoryDelivery, CourierPayout } from '@alyosha/shared';
import { and, desc, eq, ne } from 'drizzle-orm';
import type { Db } from '../db/client';
import { deliveries, orders } from '../db/schema';
import { listCouriers } from './couriers';

// One courier's record for the owner: every order he took, and every time he was paid.
//
// A payout is not a row of its own. «Выплачено» stamps every delivery it covers with one and the
// same moment (`markFeesPaid`), so the deliveries that share a `feePaidAt` are one payout: the
// history goes back to the first payout ever made, with nothing new to store.

/** As far back as the page goes; a courier with more deliveries than this is a long way off. */
const HISTORY_LIMIT = 1000;

/** The shop's clock: Yerevan is UTC+4 all year. */
const SHOP_OFFSET_MS = 4 * 60 * 60 * 1000;
const monthOf = (at: Date) => new Date(at.getTime() + SHOP_OFFSET_MS).toISOString().slice(0, 7);

export async function getCourierHistory(db: Db, courierId: number, now = new Date()): Promise<CourierHistory | null> {
  const courier = (await listCouriers(db)).find((one) => one.id === courierId);
  if (!courier) return null;

  // An order he took and gave back leaves no row behind: it went on to someone else, and only
  // the count on his card remembers it.
  const rows = await db
    .select({ delivery: deliveries, order: orders })
    .from(deliveries)
    .innerJoin(orders, eq(orders.id, deliveries.orderId))
    .where(and(eq(deliveries.courierId, courierId), ne(deliveries.status, 'offered')))
    .orderBy(desc(deliveries.id))
    .limit(HISTORY_LIMIT);

  const list: CourierHistoryDelivery[] = rows.map(({ delivery, order }) => {
    const from = delivery.acceptedAt ?? delivery.offeredAt;
    return {
      id: delivery.id,
      orderId: order.id,
      orderNumber: order.publicNumber,
      status: delivery.status as CourierHistoryDelivery['status'],
      feeAmd: delivery.feeAmd,
      area: delivery.area,
      address: order.deliveryAddress,
      distanceM: order.deliveryDistanceM,
      acceptedAt: from.toISOString(),
      deliveredAt: delivery.deliveredAt?.toISOString() ?? null,
      cancelledAt: delivery.cancelledAt?.toISOString() ?? null,
      feePaidAt: delivery.feePaidAt?.toISOString() ?? null,
      minutes: delivery.deliveredAt ? Math.max(0, Math.round((delivery.deliveredAt.getTime() - from.getTime()) / 60_000)) : null,
    };
  });

  const payouts = new Map<string, CourierPayout>();
  for (const one of list) {
    if (one.status !== 'delivered' || !one.feePaidAt) continue;
    const payout = payouts.get(one.feePaidAt) ?? { paidAt: one.feePaidAt, amountAmd: 0, deliveries: [] };
    payout.amountAmd += one.feeAmd;
    payout.deliveries.push({ orderId: one.orderId, orderNumber: one.orderNumber, feeAmd: one.feeAmd });
    payouts.set(one.feePaidAt, payout);
  }
  const paid = [...payouts.values()].sort((a, b) => b.paidAt.localeCompare(a.paidAt));

  return {
    courier,
    deliveries: list,
    payouts: paid,
    owedAmd: courier.owedAmd,
    paidAmd: paid.reduce((sum, payout) => sum + payout.amountAmd, 0),
    paidThisMonthAmd: paid.filter((payout) => monthOf(new Date(payout.paidAt)) === monthOf(now)).reduce((sum, payout) => sum + payout.amountAmd, 0),
  };
}
