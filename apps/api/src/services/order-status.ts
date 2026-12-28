import type { AdminCustomOrder, ChangeOrderStatusResult, OrderStatus } from '@alyosha/shared';
import type { Db } from '../db/client';
import { changeOrderStatus, getOrder } from './admin-orders';
import {
  contactButton,
  customOrderChatId,
  customStatusText,
  orderChatId,
  orderStatusText,
  type BuyerBot,
} from './buyer-bot';
import { getCustomOrder, setCustomOrderStatus } from './custom-orders';
import { cancelDeliveryOfOrder, closeDeliveryOfOrder } from './deliveries';
import { tellCancelled, tellClosedByOwner, tellPacked, type Bots } from './delivery-flow';
import { getSettings } from './settings';

// Changing a status is done from two places, the admin panel and the buttons in the owner's
// Telegram chat. Both go through here, so the buyer who connected the bot is told either way.

/**
 * Changes an order's status (stock follows, see `changeOrderStatus`) and tells the buyer if it
 * really changed. A delivery follows its order: cancelling the order calls the courier off, and
 * marking it done closes a delivery a courier has taken.
 */
export async function changeOrderStatusAndTell(db: Db, bots: Bots, id: number, next: OrderStatus): Promise<ChangeOrderStatusResult> {
  const bot = bots.shop;
  const before = await getOrder(db, id);
  const result = await changeOrderStatus(db, id, next);
  if (bot && result.ok && before && before.status !== result.order.status) {
    const chatId = await orderChatId(db, id);
    if (chatId !== null) {
      const settings = await getSettings(db);
      void bot.send(chatId, orderStatusText(result.order, settings), contactButton(settings));
    }
  }
  if (result.ok && result.order.status === 'cancelled') {
    const row = await cancelDeliveryOfOrder(db, id);
    if (row) await tellCancelled(db, bots, row);
  } else if (result.ok && result.order.status === 'done') {
    const closed = await closeDeliveryOfOrder(db, id);
    if (closed?.delivered) await tellClosedByOwner(db, bots, closed.row);
  } else if (result.ok && result.order.status === 'packed' && before?.status !== 'packed') {
    await tellPacked(db, bots, id);
  }
  return result;
}

/** The same for a «Свой рецепт» request; null when there is no such request. */
export async function changeCustomStatusAndTell(
  db: Db,
  bot: BuyerBot | null,
  id: number,
  next: OrderStatus,
): Promise<AdminCustomOrder | null> {
  const before = bot ? await getCustomOrder(db, id) : null;
  const order = await setCustomOrderStatus(db, id, next);
  if (bot && order && before && before.status !== order.status) {
    const chatId = await customOrderChatId(db, id);
    if (chatId !== null) {
      const settings = await getSettings(db);
      void bot.send(chatId, customStatusText(order, settings), contactButton(settings));
    }
  }
  return order;
}
