import {
  courierPay,
  DELIVERY_CODE_ATTEMPTS,
  DELIVERY_NOTES_MAX,
  NOVICE_MAX_ORDER_AMD,
  TRUSTED_AFTER_DELIVERIES,
  type AdminDelivery,
  type CourierHome,
  type CourierJob,
  type CourierLocation,
  type CourierOffer,
  type DeliveryOfferInput,
  type Settings,
  recipeLabel,
} from '@alyosha/shared';
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { couriers, deliveries, deliveryPoints, orderItems, orderRecipes, orders, deliveryNotes } from '../db/schema';
import { newDeliveryCode } from './delivery-code';
import { getSettings } from './settings';

// Deliveries: an order handed to a courier. This file is the rules and the database; who is told
// what, and in which bot, is in delivery-flow.ts.
//
// The owner offers an order (to every approved courier, or to one), the first courier to accept
// has it, he marks it picked up, and at the door the buyer tells him a four-digit code: only the
// right code lets him mark it delivered. Until the pickup he may give the order back; the owner
// may cancel or close a delivery at any point.
//
// An offer to everyone goes to the owner's favourites first; the rest are told a few minutes
// later (`widenedAt`). A novice takes one order at a time and no large ones, unless the owner
// offers him an order by name.

export type DeliveryRow = typeof deliveries.$inferSelect;
type CourierRow = typeof couriers.$inferSelect;

/** How many finished deliveries the courier's cabinet lists. */
const HISTORY_SHOWN = 30;
/** A trail gets a new point no more often than this. */
const POINT_EVERY_MS = 10_000;

const LIVE = ['offered', 'accepted', 'picked_up'] as const;
const isLive = inArray(deliveries.status, [...LIVE]);
const inHand = inArray(deliveries.status, ['accepted', 'picked_up']);

const fullName = (courier: Pick<CourierRow, 'firstName' | 'lastName'>) => `${courier.firstName ?? ''} ${courier.lastName ?? ''}`.trim();

/** Whether the courier is sharing his live location right now. */
export function isSharingLocation(courier: Pick<CourierRow, 'locationLiveUntil'>, now = new Date()): boolean {
  return courier.locationLiveUntil !== null && courier.locationLiveUntil > now;
}

export function locationOf(courier: CourierRow, now = new Date()): CourierLocation | null {
  if (courier.lastLat === null || courier.lastLng === null || courier.lastLocationAt === null) return null;
  return { lat: courier.lastLat, lng: courier.lastLng, at: courier.lastLocationAt.toISOString(), live: isSharingLocation(courier, now) };
}

async function toAdminDelivery(db: Db | Tx, row: DeliveryRow): Promise<AdminDelivery> {
  const [order] = await db
    .select({ publicNumber: orders.publicNumber, distanceM: orders.deliveryDistanceM })
    .from(orders)
    .where(eq(orders.id, row.orderId));
  const ids = [row.courierId, row.onlyCourierId].filter((id): id is number => id !== null);
  const people = ids.length > 0 ? await db.select().from(couriers).where(inArray(couriers.id, ids)) : [];
  const courier = people.find((person) => person.id === row.courierId);
  const only = people.find((person) => person.id === row.onlyCourierId);
  const { deliveryCodeRequired } = await getSettings(db);
  return {
    id: row.id,
    orderId: row.orderId,
    orderNumber: order?.publicNumber ?? '',
    status: row.status,
    feeAmd: row.feeAmd,
    area: row.area,
    distanceM: order?.distanceM ?? null,
    notes: (await notesOf(db, row.id)).map((note) => ({ id: note.id, text: note.text, createdAt: note.createdAt.toISOString() })),
    code: deliveryCodeRequired ? row.code : null,
    codeLocked: deliveryCodeRequired && row.status === 'picked_up' && row.codeAttempts >= DELIVERY_CODE_ATTEMPTS,
    courier: courier ? { id: courier.id, name: fullName(courier), phone: courier.phone ?? '' } : null,
    onlyCourier: only ? { id: only.id, name: fullName(only) } : null,
    feePaid: row.feePaidAt !== null,
    favouritesOnly: row.status === 'offered' && row.onlyCourierId === null && row.widenedAt === null,
    late: row.lateAlertAt !== null,
    trackingLost: row.trackingLostAt !== null,
    courierLocation: courier && (row.status === 'accepted' || row.status === 'picked_up') ? locationOf(courier) : null,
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
    if (order.status !== 'new' && order.status !== 'confirmed' && order.status !== 'packed') return { ok: false, error: 'order_closed' };
    if (await getOrderDelivery(tx, orderId)) return { ok: false, error: 'already' };

    if (input.courierId !== null) {
      const [courier] = await tx.select({ status: couriers.status }).from(couriers).where(eq(couriers.id, input.courierId));
      if (courier?.status !== 'approved') return { ok: false, error: 'no_courier' };
    }

    // With no favourites to go first, the offer is everyone's from the start.
    const [favourite] = await tx
      .select({ id: couriers.id })
      .from(couriers)
      .where(and(eq(couriers.status, 'approved'), eq(couriers.isFavourite, true)))
      .limit(1);

    // Priced by distance: the band's price, whatever was typed. Otherwise what the owner named.
    const priceAmd = order.courierFeeAmd ?? input.feeAmd;
    // The shop's share: as the owner wrote it now, else the band's. Never more than the price.
    const shopAmd = Math.min(input.shopAmd ?? order.deliveryShopAmd ?? 0, priceAmd);
    if (shopAmd !== (order.deliveryShopAmd ?? 0)) await tx.update(orders).set({ deliveryShopAmd: shopAmd }).where(eq(orders.id, orderId));

    const [row] = await tx
      .insert(deliveries)
      .values({
        orderId,
        // What the courier is offered and paid: the price less the shop's share.
        feeAmd: courierPay(priceAmd, shopAmd),
        area: input.area || null,
        onlyCourierId: input.courierId,
        widenedAt: input.courierId === null && favourite ? null : new Date(),
        // The code the buyer saw on the thank-you page; an order from before that has none yet.
        code: order.deliveryCode ?? newDeliveryCode(),
      })
      .returning();
    const note = input.note?.trim();
    if (note) await tx.insert(deliveryNotes).values({ deliveryId: row!.id, text: note });
    return { ok: true, delivery: await toAdminDelivery(tx, row!), row: row! };
  });
}

export type NoteRow = typeof deliveryNotes.$inferSelect;

/** The shop's notes on a delivery, oldest first. */
export async function notesOf(db: Db | Tx, deliveryId: number): Promise<NoteRow[]> {
  return db.select().from(deliveryNotes).where(eq(deliveryNotes.deliveryId, deliveryId)).orderBy(asc(deliveryNotes.id));
}

/** One more note on a delivery still under way. Null: it is over, or it has all the notes it can carry. */
export async function addDeliveryNote(db: Db, id: number, text: string): Promise<{ note: NoteRow; row: DeliveryRow } | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(deliveries).where(and(eq(deliveries.id, id), isLive)).for('update');
    if (!row || (await notesOf(tx, id)).length >= DELIVERY_NOTES_MAX) return null;
    const [note] = await tx.insert(deliveryNotes).values({ deliveryId: id, text: text.trim() }).returning();
    return { note: note!, row };
  });
}

/** Takes a note away, while the delivery is under way. Null: there was no such note to take. */
export async function removeDeliveryNote(db: Db, id: number, noteId: number): Promise<{ note: NoteRow; row: DeliveryRow } | null> {
  const [row] = await db.select().from(deliveries).where(and(eq(deliveries.id, id), isLive));
  if (!row) return null;
  const [note] = await db
    .delete(deliveryNotes)
    .where(and(eq(deliveryNotes.id, noteId), eq(deliveryNotes.deliveryId, id)))
    .returning();
  return note ? { note, row } : null;
}

/** Which message in the courier's chat carries the note; null: none any more. */
export async function setNoteMessage(db: Db, noteId: number, messageId: number | null): Promise<void> {
  await db.update(deliveryNotes).set({ messageId }).where(eq(deliveryNotes.id, noteId));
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
    .where(and(eq(deliveries.id, id), inHand))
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

/** Whether an offer is this courier's to see and take: his by name, everyone's, or still the favourites' and he is one. */
function mayTake(row: Pick<DeliveryRow, 'onlyCourierId' | 'widenedAt'>, courier: Pick<CourierRow, 'id' | 'isFavourite'>): boolean {
  if (row.onlyCourierId !== null) return row.onlyCourierId === courier.id;
  return row.widenedAt !== null || courier.isFavourite;
}

/**
 * What stops a novice from taking an order: one in hand already, or goods worth more than a
 * novice carries. An order the owner offers him by name is the owner's own decision and passes.
 */
function noviceLimit(courier: CourierRow, personal: boolean, goodsAmd: number, busy: boolean): 'busy' | 'too_big' | null {
  if (courier.level !== 'novice' || personal) return null;
  if (goodsAmd > NOVICE_MAX_ORDER_AMD) return 'too_big';
  return busy ? 'busy' : null;
}

export type AcceptResult = { ok: true; row: DeliveryRow } | { ok: false; error: 'taken' | 'busy' | 'too_big' };

/** The first courier whose request gets here has the order; for everyone after him it is `taken`. */
export async function acceptDelivery(db: Db, courierId: number, id: number): Promise<AcceptResult> {
  return db.transaction(async (tx) => {
    // Locked, so that a novice pressing two offers at once still ends up with one order.
    const [courier] = await tx.select().from(couriers).where(eq(couriers.id, courierId)).for('update');
    const [target] = await tx
      .select({ delivery: deliveries, goodsAmd: orders.itemsTotalAmd })
      .from(deliveries)
      .innerJoin(orders, eq(orders.id, deliveries.orderId))
      .where(eq(deliveries.id, id));
    if (!courier || !target || target.delivery.status !== 'offered' || !mayTake(target.delivery, courier)) return { ok: false, error: 'taken' };

    const [mine] = await tx
      .select({ id: deliveries.id })
      .from(deliveries)
      .where(and(eq(deliveries.courierId, courierId), inHand))
      .limit(1);
    const limit = noviceLimit(courier, target.delivery.onlyCourierId === courierId, target.goodsAmd, Boolean(mine));
    if (limit) return { ok: false, error: limit };

    const [row] = await tx
      .update(deliveries)
      .set({ status: 'accepted', courierId, acceptedAt: new Date(), codeAttempts: 0 })
      .where(and(eq(deliveries.id, id), eq(deliveries.status, 'offered')))
      .returning();
    return row ? { ok: true, row } : { ok: false, error: 'taken' };
  });
}

/** The courier gives an order back before he has picked it up: it is on offer again, to everyone, and counted against him. */
export async function releaseDelivery(db: Db, courierId: number, id: number): Promise<DeliveryRow | null> {
  return db.transaction(async (tx) => {
    const now = new Date();
    const [row] = await tx
      .update(deliveries)
      .set({ status: 'offered', courierId: null, onlyCourierId: null, acceptedAt: null, offeredAt: now, widenedAt: now, unclaimedAlertAt: null, lateAlertAt: null })
      .where(and(eq(deliveries.id, id), eq(deliveries.courierId, courierId), eq(deliveries.status, 'accepted')))
      .returning();
    if (!row) return null;
    await tx
      .update(couriers)
      .set({ releasedCount: sql`${couriers.releasedCount} + 1` })
      .where(eq(couriers.id, courierId));
    return row;
  });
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

/**
 * At the door: the buyer's code closes the delivery. A wrong one is counted.
 * `code` null: the shop has switched the code off, and the courier's word is enough.
 */
export async function deliverWithCode(db: Db, courierId: number, id: number, code: string | null): Promise<DeliverResult> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(deliveries)
      .where(and(eq(deliveries.id, id), eq(deliveries.courierId, courierId), eq(deliveries.status, 'picked_up')))
      .for('update');
    if (!row) return { ok: false, error: 'not_found' };
    if (code !== null && row.codeAttempts >= DELIVERY_CODE_ATTEMPTS) return { ok: false, error: 'locked', justLocked: false, row };

    if (code !== null && code !== row.code) {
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

/**
 * A novice whose delivered orders have just reached TRUSTED_AFTER_DELIVERIES becomes trusted.
 * Only at that very count: if the owner makes him a novice again later, he stays one.
 */
export async function promoteIfEarned(db: Db, courierId: number): Promise<boolean> {
  const [count] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(deliveries)
    .where(and(eq(deliveries.courierId, courierId), eq(deliveries.status, 'delivered')));
  if (count?.n !== TRUSTED_AFTER_DELIVERIES) return false;
  const promoted = await db
    .update(couriers)
    .set({ level: 'trusted' })
    .where(and(eq(couriers.id, courierId), eq(couriers.level, 'novice')))
    .returning({ id: couriers.id });
  return promoted.length > 0;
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
  // The buyer's own recipe is one more thing to carry.
  const recipes = await db.select().from(orderRecipes).where(inArray(orderRecipes.orderId, orderIds));
  for (const recipe of recipes) {
    const list = map.get(recipe.orderId) ?? [];
    list.push({ name: recipeLabel(recipe), qty: 1 });
    map.set(recipe.orderId, list);
  }
  return map;
}

/** What an offer says before anyone took it: no address and nothing about the buyer. */
export async function describeOffer(db: Db, row: DeliveryRow): Promise<CourierOffer & { goodsAmd: number; freeForBuyer: boolean }> {
  const [order] = await db
    .select({ publicNumber: orders.publicNumber, goodsAmd: orders.itemsTotalAmd, distanceM: orders.deliveryDistanceM, buyerPaysAmd: orders.deliveryFeeAmd })
    .from(orders)
    .where(eq(orders.id, row.orderId));
  return {
    id: row.id,
    orderNumber: order?.publicNumber ?? '',
    feeAmd: row.feeAmd,
    area: row.area,
    distanceM: order?.distanceM ?? null,
    items: (await itemsOf(db, [row.orderId])).get(row.orderId) ?? [],
    personal: row.onlyCourierId !== null,
    blocked: null,
    offeredAt: row.offeredAt.toISOString(),
    goodsAmd: order?.goodsAmd ?? 0,
    // Free delivery for the buyer: the courier's fee is the shop's to pay.
    freeForBuyer: (order?.buyerPaysAmd ?? 0) === 0 && row.feeAmd > 0,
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
        // On offer to him by name, or to everyone (to the favourites first).
        and(
          eq(deliveries.status, 'offered'),
          or(
            eq(deliveries.onlyCourierId, courier.id),
            and(isNull(deliveries.onlyCourierId), courier.isFavourite ? undefined : isNotNull(deliveries.widenedAt)),
          ),
        ),
        // His own.
        and(eq(deliveries.courierId, courier.id), inHand),
      ),
    )
    .orderBy(asc(deliveries.id));
  const items = await itemsOf(db, rows.map((row) => row.order.id));
  const busy = rows.some((row) => row.delivery.status !== 'offered');

  const offers: CourierOffer[] = [];
  const active: CourierJob[] = [];
  for (const { delivery, order } of rows) {
    const common = {
      id: delivery.id,
      orderNumber: order.publicNumber,
      feeAmd: delivery.feeAmd,
      area: delivery.area,
      distanceM: order.deliveryDistanceM,
      items: items.get(order.id) ?? [],
    };
    if (delivery.status === 'offered') {
      const personal = delivery.onlyCourierId !== null;
      offers.push({ ...common, personal, blocked: noviceLimit(courier, personal, order.itemsTotalAmd, busy), offeredAt: delivery.offeredAt.toISOString() });
    } else {
      active.push({
        ...common,
        status: delivery.status as 'accepted' | 'picked_up',
        address: order.deliveryAddress ?? '',
        addressDetails: order.deliveryDetails,
        orderPacked: order.status === 'packed',
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        comment: order.comment,
        shopNotes: (await notesOf(db, delivery.id)).map((note) => ({ id: note.id, text: note.text })),
        codeAttemptsLeft: Math.max(0, DELIVERY_CODE_ATTEMPTS - delivery.codeAttempts),
        codeRequired: settings.deliveryCodeRequired,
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
    tracking: { required: settings.courierTrackingRequired, live: isSharingLocation(courier) },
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

// ---------- Live location ----------

/**
 * A point of the live location a courier shares in the delivery bot. `liveUntil`: until when
 * Telegram keeps the sharing on; in the past, or null, when he has just stopped it.
 */
export async function saveCourierLocation(
  db: Db,
  courierId: number,
  point: { lat: number; lng: number; liveUntil: Date | null },
  now = new Date(),
): Promise<CourierRow | null> {
  const [row] = await db
    .update(couriers)
    .set({ lastLat: point.lat, lastLng: point.lng, lastLocationAt: now, locationLiveUntil: point.liveUntil ?? now, lastSeenAt: now })
    .where(eq(couriers.id, courierId))
    .returning();
  return row ?? null;
}

/** The orders a courier is carrying right now: the ones whose buyers watch him on the map. */
export async function carriedBy(db: Db, courierId: number): Promise<DeliveryRow[]> {
  return db
    .select()
    .from(deliveries)
    .where(and(eq(deliveries.courierId, courierId), eq(deliveries.status, 'picked_up')))
    .orderBy(asc(deliveries.id));
}

/** Adds a point to a delivery's trail, unless the last one is only seconds old. */
export async function addTrailPoint(db: Db, deliveryId: number, lat: number, lng: number, now = new Date()): Promise<void> {
  const [last] = await db
    .select({ at: deliveryPoints.at })
    .from(deliveryPoints)
    .where(eq(deliveryPoints.deliveryId, deliveryId))
    .orderBy(desc(deliveryPoints.id))
    .limit(1);
  if (last && now.getTime() - last.at.getTime() < POINT_EVERY_MS) return;
  await db.insert(deliveryPoints).values({ deliveryId, lat, lng, at: now });
}

export interface MapPin {
  chatId: number;
  messageId: number;
}

export function pinsOf(row: Pick<DeliveryRow, 'locationMessages'>): MapPin[] {
  try {
    const pins = JSON.parse(row.locationMessages ?? '[]') as unknown;
    return Array.isArray(pins) ? (pins as MapPin[]).filter((pin) => typeof pin?.chatId === 'number' && typeof pin?.messageId === 'number') : [];
  } catch {
    return [];
  }
}

export async function savePins(db: Db, deliveryId: number, pins: MapPin[]): Promise<void> {
  await db
    .update(deliveries)
    .set({ locationMessages: pins.length > 0 ? JSON.stringify(pins) : null })
    .where(eq(deliveries.id, deliveryId));
}

// ---------- Money and counters ----------

export interface CourierStats {
  deliveredCount: number;
  /** Fees of delivered orders the owner has not paid yet. */
  owedAmd: number;
  paidAmd: number;
  /** Orders he has taken and not finished. */
  activeCount: number;
  /** Orders he was late to pick up. */
  lateCount: number;
  /** Deliveries during which his live location went off while it was required. */
  trackingLostCount: number;
  /** From the pickup to the door, on average; null before his first delivery. */
  avgDeliveryMinutes: number | null;
}

export const NO_STATS: CourierStats = {
  deliveredCount: 0,
  owedAmd: 0,
  paidAmd: 0,
  activeCount: 0,
  lateCount: 0,
  trackingLostCount: 0,
  avgDeliveryMinutes: null,
};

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
      lateCount: sql<number>`count(*) FILTER (WHERE ${deliveries.lateAlertAt} IS NOT NULL AND ${deliveries.status} <> 'cancelled')::int`,
      trackingLostCount: sql<number>`count(*) FILTER (WHERE ${deliveries.trackingLostAt} IS NOT NULL)::int`,
      avgDeliveryMinutes: sql<number | null>`round(avg(extract(epoch FROM ${deliveries.deliveredAt} - ${deliveries.pickedUpAt}) / 60) FILTER (WHERE ${delivered} AND ${deliveries.pickedUpAt} IS NOT NULL))::int`,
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
