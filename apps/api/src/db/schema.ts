import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  pgEnum,
  pgSequence,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// Data model from SPEC §5. Money is whole AMD, stored as integers.

export const deliveryMethod = pgEnum('delivery_method', ['pickup', 'courier']);
export const orderStatus = pgEnum('order_status', ['new', 'confirmed', 'packed', 'done', 'cancelled']);
export const promoKind = pgEnum('promo_kind', ['percent', 'amount']);
/** What an expense is counted in: kilograms, grams, litres, millilitres or pieces. */
export const expenseUnit = pgEnum('expense_unit', ['kg', 'g', 'l', 'ml', 'pcs']);
export const courierStatus = pgEnum('courier_status', ['registering', 'pending', 'approved', 'blocked']);
export const courierLevel = pgEnum('courier_level', ['novice', 'trusted']);
export const courierTransport = pgEnum('courier_transport', ['foot', 'bicycle', 'scooter', 'motorcycle', 'car']);

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

/** Feeds the human-friendly order number: A-0001, A-0002, … */
export const orderNumberSeq = pgSequence('order_number_seq', { startWith: 1, increment: 1 });
export const customOrderNumberSeq = pgSequence('custom_order_number_seq', { startWith: 1, increment: 1 });

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
};

/**
 * How the shop's Telegram bot reaches the buyer of an order (services/buyer-bot.ts).
 * `notifyToken` is the secret in the link on the thank-you page; `telegramChatId` is filled in
 * when the buyer follows it and presses Start. Orders placed before the bot existed have neither.
 */
const buyerChat = (table: string) => ({
  // Named after its table: the two unique constraints must not share a name.
  notifyToken: text('notify_token').unique(`${table}_notify_token_unique`),
  telegramChatId: bigint('telegram_chat_id', { mode: 'number' }),
});

/** The groups of the catalog. The owner adds them in the admin; products refer to `slug`. */
export const categories = pgTable('categories', {
  slug: text('slug').primaryKey(),
  name: text('name').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const products = pgTable(
  'products',
  {
    id: serial('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    category: text('category')
      .notNull()
      .references(() => categories.slug, { onUpdate: 'cascade' }),
    priceAmd: integer('price_amd').notNull(),
    weightLabel: text('weight_label').notNull().default(''),
    /** How many pieces one pack holds (15 пельменей in 500 g). For the owner only: the site never shows it. */
    piecesPerPack: integer('pieces_per_pack'),
    /** Its sales (packs × `piecesPerPack`) add to «Продано пельменей» at the top of the site. */
    countInSold: boolean('count_in_sold').notNull().default(false),
    stockQty: integer('stock_qty').notNull().default(0),
    isNew: boolean('is_new').notNull().default(false),
    /** The owner's own labels («Бест-селлер»…), shown on the product next to «Новинка». */
    badges: text('badges').array().notNull().default(sql`'{}'::text[]`),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    imagePath: text('image_path'),
    videoPath: text('video_path'),
    ...timestamps,
  },
  (t) => [
    // The database itself refuses to oversell, whatever the application code does.
    check('products_stock_qty_non_negative', sql`${t.stockQty} >= 0`),
    check('products_price_amd_non_negative', sql`${t.priceAmd} >= 0`),
    check('products_pieces_per_pack_positive', sql`${t.piecesPerPack} IS NULL OR ${t.piecesPerPack} > 0`),
  ],
);

export const orders = pgTable(
  'orders',
  {
    id: serial('id').primaryKey(),
    publicNumber: text('public_number')
      .notNull()
      .unique()
      .default(sql`'A-' || lpad(nextval('order_number_seq')::text, 4, '0')`),
    customerName: text('customer_name').notNull(),
    customerPhone: text('customer_phone').notNull(),
    customerTelegram: text('customer_telegram'),
    comment: text('comment'),
    /** The owner's own note on the order. Only the admin shows it: the buyer never sees it. */
    ownerNote: text('owner_note'),
    deliveryMethod: deliveryMethod('delivery_method').notNull(),
    deliveryAddress: text('delivery_address'),
    /** Entrance, floor, flat, intercom, as one line. */
    deliveryDetails: text('delivery_details'),
    itemsTotalAmd: integer('items_total_amd').notNull(),
    deliveryFeeAmd: integer('delivery_fee_amd').notNull(),
    /** True when the courier is paid separately, on top of `totalAmd` (no fixed fee in the settings). */
    deliveryExtra: boolean('delivery_extra').notNull().default(false),
    totalAmd: integer('total_amd').notNull(),
    /**
     * The promo code, if any: the link to it for counting its uses, and its text and the discount
     * as they were, which stay when the code itself is deleted.
     */
    promoCodeId: integer('promo_code_id').references(() => promoCodes.id, { onDelete: 'set null' }),
    promoCode: text('promo_code'),
    discountAmd: integer('discount_amd').notNull().default(0),
    /**
     * Four digits the buyer tells the courier at the door, made with the order and shown on its
     * thank-you page; the order's delivery uses the same ones. null for pickup, and for orders
     * placed before the code moved here (their delivery makes its own).
     */
    deliveryCode: text('delivery_code'),
    /**
     * Delivery priced by distance (services/delivery-pricing.ts): where the buyer put the pin, how
     * far that is from the shop by road, and the price of the band it fell in (`courierFeeAmd`).
     * All null for pickup and for an order priced the old way.
     *
     * `deliveryShopAmd`: how much of the delivery's price the shop keeps, from the band or as the
     * owner wrote it when sending the order out; the courier is paid the price less this.
     */
    deliveryLat: doublePrecision('delivery_lat'),
    deliveryLng: doublePrecision('delivery_lng'),
    deliveryDistanceM: integer('delivery_distance_m'),
    courierFeeAmd: integer('courier_fee_amd'),
    deliveryShopAmd: integer('delivery_shop_amd'),
    /** Some of it is made to order: see `order_items.preorder_qty`. */
    isPreorder: boolean('is_preorder').notNull().default(false),
    status: orderStatus('status').notNull().default('new'),
    ...buyerChat('orders'),
    ...timestamps,
  },
  (t) => [
    check('orders_courier_has_address', sql`${t.deliveryMethod} <> 'courier' OR ${t.deliveryAddress} IS NOT NULL`),
    check('orders_discount_non_negative', sql`${t.discountAmd} >= 0`),
    index('orders_status_created_idx').on(t.status, t.createdAt),
    index('orders_promo_code_idx').on(t.promoCodeId),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: serial('id').primaryKey(),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    productId: integer('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    // Name and price are copied at order time, so later edits don't rewrite history.
    productNameSnapshot: text('product_name_snapshot').notNull(),
    priceAmdSnapshot: integer('price_amd_snapshot').notNull(),
    qty: integer('qty').notNull(),
    /**
     * How many of `qty` were not in stock when the order took them: they are made to order, and
     * only `qty − preorder_qty` came out of the stock (and goes back into it on cancelling).
     */
    preorderQty: integer('preorder_qty').notNull().default(0),
  },
  (t) => [
    check('order_items_qty_positive', sql`${t.qty} > 0`),
    check('order_items_preorder_within_qty', sql`${t.preorderQty} >= 0 AND ${t.preorderQty} <= ${t.qty}`),
    index('order_items_order_idx').on(t.orderId),
  ],
);

/** Key/value site settings, edited in the admin (Phase 2). Keys are listed in services/settings.ts. */
export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

/**
 * «Свой рецепт»: пельмени made to a buyer's own recipe. A request rather than an order: there is
 * no price and no stock behind it, the owner calls back to agree both. The chosen options are
 * stored as the buyer read them, so later edits of the lists in the settings do not rewrite them.
 */
/**
 * «Свой рецепт» inside an order: пельмени to the buyer's own recipe, ordered through the cart with
 * an address and delivery like any goods. An order may carry several. It has no price when the order
 * comes in; once the owner names one it is part of the order's `itemsTotalAmd`.
 */
export const orderRecipes = pgTable(
  'order_recipes',
  {
    id: serial('id').primaryKey(),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    recipeName: text('recipe_name').notNull(),
    base: text('base').notNull(),
    modifiers: text('modifiers').array().notNull(),
    spices: text('spices').array().notNull(),
    weightGrams: integer('weight_grams').notNull(),
    priceAmd: integer('price_amd'),
  },
  (t) => [check('order_recipes_price_non_negative', sql`${t.priceAmd} IS NULL OR ${t.priceAmd} >= 0`), index('order_recipes_order_idx').on(t.orderId)],
);

export const customOrders = pgTable(
  'custom_orders',
  {
    id: serial('id').primaryKey(),
    publicNumber: text('public_number')
      .notNull()
      .unique()
      .default(sql`'R-' || lpad(nextval('custom_order_number_seq')::text, 4, '0')`),
    recipeName: text('recipe_name').notNull(),
    base: text('base').notNull(),
    modifiers: text('modifiers').array().notNull(),
    spices: text('spices').array().notNull(),
    weightGrams: integer('weight_grams').notNull(),
    customerName: text('customer_name').notNull(),
    customerPhone: text('customer_phone').notNull(),
    customerTelegram: text('customer_telegram'),
    comment: text('comment'),
    /** The price the owner named, once he has; it counts in the statistics. */
    priceAmd: integer('price_amd'),
    /** The owner's own note on the request. Only the admin shows it: the buyer never sees it. */
    ownerNote: text('owner_note'),
    status: orderStatus('status').notNull().default('new'),
    ...buyerChat('custom_orders'),
    ...timestamps,
  },
  (t) => [
    index('custom_orders_status_created_idx').on(t.status, t.createdAt),
    check('custom_orders_price_non_negative', sql`${t.priceAmd} IS NULL OR ${t.priceAmd} >= 0`),
  ],
);

/**
 * The admin password when the owner has set it through the bot, and the link that lets him
 * (services/admin-password.ts). One row at most. Nothing here can be turned back into a password
 * or into a working link: both are stored as hashes.
 */
export const adminPassword = pgTable(
  'admin_password',
  {
    id: integer('id').primaryKey().default(1),
    passwordHash: text('password_hash'),
    /** Which ADMIN_PASSWORD_HASH this password was set under; it is void under any other. */
    configuredFingerprint: text('configured_fingerprint'),
    resetTokenHash: text('reset_token_hash'),
    resetExpiresAt: timestamp('reset_expires_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('admin_password_single_row', sql`${t.id} = 1`)],
);

/**
 * The owner's promo codes (services/promo-codes.ts). `code` is kept in upper case, so a buyer may
 * type it either way. How often a code was used is counted from the orders, never stored.
 */
export const promoCodes = pgTable(
  'promo_codes',
  {
    id: serial('id').primaryKey(),
    code: text('code').notNull().unique(),
    kind: promoKind('kind').notNull(),
    /** Percent (1–100) or whole AMD, by `kind`. */
    value: integer('value').notNull(),
    /** What it works on; both empty: every product. */
    categories: text('categories').array().notNull().default(sql`'{}'::text[]`),
    productIds: integer('product_ids').array().notNull().default(sql`'{}'::integer[]`),
    maxUses: integer('max_uses'),
    /** The last day it works, in the shop's time zone. */
    validUntil: date('valid_until'),
    isActive: boolean('is_active').notNull().default(true),
    ...timestamps,
  },
  (t) => [
    check('promo_codes_value_positive', sql`${t.value} > 0`),
    check('promo_codes_percent_at_most_100', sql`${t.kind} <> 'percent' OR ${t.value} <= 100`),
    check('promo_codes_max_uses_positive', sql`${t.maxUses} IS NULL OR ${t.maxUses} > 0`),
  ],
);

/** «Новости»: the owner's posts, newest first by `published_on`. */
export const newsPosts = pgTable(
  'news_posts',
  {
    id: serial('id').primaryKey(),
    title: text('title').notNull(),
    text: text('text').notNull().default(''),
    imagePath: text('image_path'),
    videoPath: text('video_path'),
    publishedOn: date('published_on').notNull().default(sql`CURRENT_DATE`),
    isPublished: boolean('is_published').notNull().default(true),
    ...timestamps,
  },
  (t) => [index('news_posts_published_idx').on(t.publishedOn, t.id)],
);

/**
 * «Склад»: what the owner spent money on — 10 kg of beef for 10 000 ֏, a box of bags. Taken away
 * from the revenue in the order statistics, by the day it was spent on.
 */
export const expenses = pgTable(
  'expenses',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    qty: doublePrecision('qty').notNull(),
    unit: expenseUnit('unit').notNull(),
    /** What was paid for all of `qty`. */
    amountAmd: integer('amount_amd').notNull(),
    spentOn: date('spent_on').notNull().default(sql`CURRENT_DATE`),
    ...timestamps,
  },
  (t) => [
    check('expenses_qty_positive', sql`${t.qty} > 0`),
    check('expenses_amount_non_negative', sql`${t.amountAmd} >= 0`),
    index('expenses_spent_on_idx').on(t.spentOn, t.id),
  ],
);

/**
 * Couriers (services/couriers.ts). Anyone may write to the delivery bot; it asks for a name, a
 * district, the transport, a selfie and the account's own phone number, and the owner then approves or refuses.
 * The fields are empty until the bot has been given them: the first empty one is its next question.
 */
export const couriers = pgTable(
  'couriers',
  {
    id: serial('id').primaryKey(),
    /** The Telegram account, which is also its private chat with the bot. It never changes. */
    telegramUserId: bigint('telegram_user_id', { mode: 'number' }).notNull().unique(),
    telegramUsername: text('telegram_username'),
    firstName: text('first_name'),
    lastName: text('last_name'),
    district: text('district'),
    transport: courierTransport('transport'),
    /** From Telegram's «share contact» button: the account's own number, not a typed one. */
    phone: text('phone'),
    status: courierStatus('status').notNull().default('registering'),
    level: courierLevel('level').notNull().default('novice'),
    isFavourite: boolean('is_favourite').notNull().default(false),
    idSeen: boolean('id_seen').notNull().default(false),
    /** The owner's own note. The courier never sees it. */
    ownerNote: text('owner_note'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    /** Orders he took and gave back before the pickup. */
    releasedCount: integer('released_count').notNull().default(0),
    /** When he last opened the cabinet or wrote to the bot. */
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    /**
     * The live location he shares in the delivery bot: the last point, when it came, and until
     * when Telegram keeps the sharing on (in the past: it has stopped).
     */
    lastLat: doublePrecision('last_lat'),
    lastLng: doublePrecision('last_lng'),
    lastLocationAt: timestamp('last_location_at', { withTimezone: true }),
    locationLiveUntil: timestamp('location_live_until', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index('couriers_status_idx').on(t.status, t.id)],
);

/**
 * A courier's selfie, kept in the database and not in the uploads folder: that folder is served
 * to anyone who knows a file's name, and this picture is for the owner alone. In a table of its
 * own, so that listing couriers does not drag the pictures along.
 */
export const courierSelfies = pgTable('courier_selfies', {
  courierId: integer('courier_id')
    .primaryKey()
    .references(() => couriers.id, { onDelete: 'cascade' }),
  /** WebP, at most 640 px on the long side. */
  image: bytea('image').notNull(),
});

export const deliveryStatus = pgEnum('delivery_status', ['offered', 'accepted', 'picked_up', 'delivered', 'cancelled']);

/**
 * An order on its way to the buyer with one of the couriers (services/deliveries.ts). The owner
 * offers it, to everyone approved or to one courier; the first to accept has it. An order has at
 * most one delivery that is not cancelled; a cancelled one stays as history and a new one may follow.
 */
export const deliveries = pgTable(
  'deliveries',
  {
    id: serial('id').primaryKey(),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    /** Who took it; null while it is on offer. A courier with deliveries cannot be deleted. */
    courierId: integer('courier_id').references(() => couriers.id, { onDelete: 'restrict' }),
    /** Offered to this courier alone; null: to everyone approved. */
    onlyCourierId: integer('only_courier_id').references(() => couriers.id, { onDelete: 'set null' }),
    status: deliveryStatus('status').notNull().default('offered'),
    /** What the owner pays the courier. */
    feeAmd: integer('fee_amd').notNull(),
    /** Where to, roughly: all a courier sees before he takes the order. */
    area: text('area'),
    /** Four digits the buyer tells the courier at the door. */
    code: text('code').notNull(),
    codeAttempts: integer('code_attempts').notNull().default(0),
    offeredAt: timestamp('offered_at', { withTimezone: true }).notNull().defaultNow(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    pickedUpAt: timestamp('picked_up_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    /** When the owner paid the courier his fee. */
    feePaidAt: timestamp('fee_paid_at', { withTimezone: true }),
    /**
     * When the offer went to every courier. Null: only the owner's favourites have been told,
     * and only they may take it (FAVOURITES_HEAD_START_MINUTES).
     */
    widenedAt: timestamp('widened_at', { withTimezone: true }),
    /** When the owner was told that nobody takes it. Once per offer. */
    unclaimedAlertAt: timestamp('unclaimed_alert_at', { withTimezone: true }),
    /** When the owner was told the courier is late to pick it up. */
    lateAlertAt: timestamp('late_alert_at', { withTimezone: true }),
    /** When the owner was told the courier's live location went off on the way. */
    trackingLostAt: timestamp('tracking_lost_at', { withTimezone: true }),
    /**
     * The moving map pins the shop's bot sent for this delivery, to the buyer and to the admin
     * chats: JSON, [{ chatId, messageId }]. They are moved as the courier moves and stopped at the end.
     */
    locationMessages: text('location_messages'),
  },
  (t) => [
    check('deliveries_fee_non_negative', sql`${t.feeAmd} >= 0`),
    uniqueIndex('deliveries_one_live_per_order').on(t.orderId).where(sql`${t.status} <> 'cancelled'`),
    index('deliveries_courier_idx').on(t.courierId, t.status),
    index('deliveries_status_idx').on(t.status, t.id),
  ],
);

/**
 * What the shop wrote to the courier about one delivery. In the delivery bot each note is a
 * message of its own, so that removing the note here can remove the message there:
 * `messageId` is that message in the chat of the courier who has the order, null while nobody
 * has it (or the bot could not send).
 */
export const deliveryNotes = pgTable(
  'delivery_notes',
  {
    id: serial('id').primaryKey(),
    deliveryId: integer('delivery_id')
      .notNull()
      .references(() => deliveries.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    messageId: integer('message_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('delivery_notes_delivery_idx').on(t.deliveryId, t.id)],
);

/**
 * Where a courier was while he carried an order: the trail the owner has if something goes
 * wrong. One point per update of his live location, no more often than every few seconds.
 */
export const deliveryPoints = pgTable(
  'delivery_points',
  {
    id: serial('id').primaryKey(),
    deliveryId: integer('delivery_id')
      .notNull()
      .references(() => deliveries.id, { onDelete: 'cascade' }),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('delivery_points_delivery_idx').on(t.deliveryId, t.id)],
);

/**
 * Who has pressed Start in the shop's bot, by @username (services/buyer-bot.ts). The bot may write
 * to these chats, so an order placed with one of these usernames is linked to its chat at once,
 * without the link on the thank-you page. Telegram names a person by a number; the username is
 * what he had the last time he wrote to the bot, kept in lower case.
 */
export const botUsers = pgTable(
  'bot_users',
  {
    chatId: bigint('chat_id', { mode: 'number' }).primaryKey(),
    username: text('username').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('bot_users_username_unique').on(t.username)],
);
