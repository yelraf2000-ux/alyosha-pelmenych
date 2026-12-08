import {
  customOrderSchema,
  geoPointSchema,
  publicBands,
  orderInputSchema,
  promoCheckSchema,
  type Product,
  type SoldCount,
  type PromoCheckResult,
  type SubmitCustomOrderResult,
  type SubmitOrderResult,
} from '@alyosha/shared';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { asc, eq } from 'drizzle-orm';
import Fastify, { type FastifyContextConfig, type FastifyInstance } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { registerAdminRoutes } from './admin-routes';
import type { AdminAuth } from './auth';
import type { Db } from './db/client';
import { products } from './db/schema';
import type { Notifier } from './notify';
import { ADMIN_HELP_TEXT, handleAdminCallback, isAdminChat, sendOpenOrders, sendPasswordReset } from './services/admin-bot';
import { getOrder } from './services/admin-orders';
import { placeOrder } from './services/orders';
import { soldPieces, toProduct } from './services/products';
import { listCategories } from './services/categories';
import { getNewsPost, listNews } from './services/news';
import {
  chatIdText,
  contactButton,
  customLinkedText,
  linkByUsername,
  linkChat,
  rememberBotUser,
  orderBotLink,
  orderLinkedText,
  UNKNOWN_ORDER_TEXT,
  WELCOME_TEXT,
  type BuyerBot,
} from './services/buyer-bot';
import { registerCourierRoutes } from './courier-routes';
import { courierAppliedText, handleCourierUpdate, type CourierBot } from './services/couriers';
import { handleCourierLocation, handleTakeButton, type Bots } from './services/delivery-flow';
import { getDeliveryPricing, quoteDelivery } from './services/delivery-pricing';
import type { RoadDistance } from './services/roads';
import { placeCustomOrder } from './services/custom-orders';
import { evaluatePromo, promoLinesFor } from './services/promo-codes';
import { getSettings } from './services/settings';

export interface AppOptions {
  db: Db;
  notifier: Notifier;
  /** Origin of the storefront; the only origin allowed by CORS. */
  corsOrigin: string;
  /** Admin login. Without it the admin API answers 503. */
  admin?: AdminAuth | null;
  /** The Telegram bot that tells buyers about their orders. Without it they get no link to it. */
  buyerBot?: BuyerBot | null;
  /** The delivery bot, where couriers apply. Without it there is no way to become one. */
  courierBot?: CourierBot | null;
  /**
   * Metres by road between two points (services/roads.ts). Without it delivery cannot be priced
   * by distance, and is priced the old way.
   */
  roads?: RoadDistance | null;
  /** Folder for uploaded product photos, served at /uploads. */
  uploadsDir: string;
  /**
   * Folder with the built storefront. When set, the API serves the site as well, for hosts that
   * run a single container (Render). With Docker Compose this is unset and Caddy serves the site.
   */
  webDir?: string;
  /** Off in tests, which fire many requests from one address on purpose. */
  rateLimit?: boolean;
  trustProxy?: boolean;
  logger?: boolean;
}

/**
 * What Yandex's map at checkout loads, and from where; the same list is in deploy/Caddyfile.
 * The map also asks for `eval` and for a worker from a `data:` address. Neither is allowed: it
 * then draws itself the plainer way, and works.
 */
const YANDEX_MAP = {
  script: ['https://api-maps.yandex.ru', 'https://yastatic.net'],
  style: ['https://yastatic.net'],
  tiles: ['https://core-renderer-tiles.maps.yandex.net', 'https://yastatic.net'],
  connect: [
    'https://suggest-maps.yandex.ru',
    'https://geocode-maps.yandex.ru',
    'https://api-maps.yandex.ru',
    'https://core-renderer-tiles.maps.yandex.net',
    // The map's own usage and error reports to Yandex.
    'https://log.api-maps.yandex.ru',
  ],
};

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { db, notifier } = options;
  const buyerBot = options.buyerBot ?? null;
  const courierBot = options.courierBot ?? null;
  const bots: Bots = { shop: buyerBot, courier: courierBot };
  const roads = options.roads ?? null;
  const limits = options.rateLimit ?? true;

  const app = Fastify({
    logger: options.logger ?? true,
    trustProxy: options.trustProxy ?? false,
    bodyLimit: 64 * 1024,
  });

  await app.register(helmet, {
    // Other sites are told which site a request comes from, and nothing of the page's address:
    // the same as deploy/Caddyfile. Yandex's map key is restricted to this site by exactly that.
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    // The same policy as deploy/Caddyfile. It matters when the API also serves the storefront;
    // for JSON answers it changes nothing.
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        // Yandex's interactive map at checkout (JavaScript API v3): its script and the parts
        // that script loads, its map tiles, and the Geocoder and suggestions it asks.
        scriptSrc: ["'self'", ...YANDEX_MAP.script],
        imgSrc: ["'self'", 'data:', 'blob:', ...YANDEX_MAP.tiles],
        styleSrc: ["'self'", ...YANDEX_MAP.style],
        fontSrc: ["'self'"],
        mediaSrc: ["'self'"],
        connectSrc: ["'self'", ...YANDEX_MAP.connect],
        workerSrc: ["'self'", 'blob:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        // Yandex's embeddable map, in a frame: the address at checkout, the route on an order.
        frameSrc: ['https://yandex.com'],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
  });
  await app.register(cors, { origin: options.corsOrigin, methods: ['GET', 'POST'] });
  await app.register(rateLimit, { global: false });
  await app.register(cookie);

  // Uploaded photos have random, never-reused names, so browsers may keep them for a year.
  mkdirSync(options.uploadsDir, { recursive: true });
  await app.register(fastifyStatic, {
    root: options.uploadsDir,
    prefix: '/uploads/',
    index: false,
    maxAge: '365d',
    immutable: true,
  });

  const limit = (max: number, timeWindow = '10 minutes'): FastifyContextConfig => ({
    rateLimit: limits ? { max, timeWindow } : false,
  });

  // Set before any routes are registered: plugins registered later copy the handler that exists
  // at that moment. The storefront shows «Слишком много попыток» for 429.
  app.setErrorHandler((error: { statusCode?: number }, request, reply) => {
    if (error.statusCode === 429) {
      return reply.code(429).send({ ok: false, error: 'rate_limited' });
    }
    if (error.statusCode && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ ok: false, error: 'invalid' });
    }
    request.log.error(error);
    return reply.code(500).send({ ok: false, error: 'server_error' });
  });

  await registerAdminRoutes(app, {
    db,
    auth: options.admin ?? null,
    origin: options.corsOrigin,
    uploadsDir: options.uploadsDir,
    buyerBot,
    courierBot,
    roads,
    // SPEC §7: login rate limit.
    loginLimit: limit(5, '15 minutes'),
  });

  // The courier's cabinet, opened inside Telegram from the delivery bot.
  await registerCourierRoutes(app, { db, bots, limit: limit(240, '1 minute') });

  app.get('/api/health', async () => ({ ok: true }));

  app.get('/api/products', async (): Promise<Product[]> => {
    const rows = await db
      .select()
      .from(products)
      .where(eq(products.isActive, true))
      .orderBy(asc(products.sortOrder), asc(products.id));
    return rows.map(toProduct);
  });

  app.get('/api/categories', async () => listCategories(db));

  // «Продано пельменей» at the top of the site.
  app.get('/api/sold', async (): Promise<SoldCount> => ({ pieces: await soldPieces(db) }));

  // «Новости»: `?limit=3` for the home page's block.
  app.get('/api/news', async (request) => {
    const limit = Number((request.query as { limit?: string }).limit);
    return listNews(db, Number.isInteger(limit) && limit > 0 && limit <= 100 ? limit : undefined);
  });

  app.get('/api/news/:id', async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const post = Number.isInteger(id) && id > 0 ? await getNewsPost(db, id) : null;
    if (!post) {
      reply.code(404);
      return { ok: false, error: 'not_found' };
    }
    return post;
  });

  app.get('/api/settings', async () => getSettings(db));

  app.post('/api/orders', { config: limit(10) }, async (request, reply): Promise<SubmitOrderResult> => {
    const parsed = orderInputSchema.safeParse(request.body);
    if (!parsed.success) {
      // Includes a filled honeypot field.
      reply.code(400);
      return { ok: false, error: 'invalid' };
    }

    const result = await placeOrder(db, parsed.data, roads);
    if (!result.ok) {
      reply.code(409);
      return result;
    }

    // A buyer whose @username has pressed Start in the bot before needs no link: the order is his chat's at once.
    const chatId = buyerBot ? await linkByUsername(db, 'order', result.id, result.customer.telegram).catch(() => null) : null;

    // After commit, and not awaited: a slow or failing Telegram must not delay or fail the order.
    void getOrder(db, result.id).then(async (placed) => {
      if (!placed) return;
      void notifier.orderPlaced(placed);
      if (buyerBot && chatId !== null) {
        const settings = await getSettings(db);
        void buyerBot.send(chatId, orderLinkedText(placed, settings), contactButton(settings));
      }
    });

    reply.code(201);
    return {
      ok: true,
      order: { ...result.order, telegramLink: orderBotLink(buyerBot, result.notifyToken, 'order'), telegramLinked: chatId !== null },
    };
  });

  // The bands and the shop's point: the checkout shows what delivery costs before the order is sent.
  app.get('/api/delivery-pricing', async () => {
    const pricing = await getDeliveryPricing(db);
    // The shop's share of each band is the shop's own business.
    return { ...pricing, bands: roads ? publicBands(pricing.bands) : [] };
  });

  // How far a point on the map is from the shop by road, and what delivery there costs. The
  // order measures the road again by itself: this answer is only ever shown.
  app.post('/api/delivery-quote', { config: limit(120) }, async (request, reply) => {
    const parsed = geoPointSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return { ok: false, error: 'invalid' };
    }
    return quoteDelivery(await getDeliveryPricing(db), roads, parsed.data);
  });

  // The checkout asks what a promo code is worth for the cart before the order is sent. The order
  // itself checks the code again, so this answer is only ever shown, never trusted. Limited, so
  // that codes cannot be guessed by trying them one after another.
  app.post('/api/promo-codes/check', { config: limit(30) }, async (request, reply): Promise<PromoCheckResult> => {
    const parsed = promoCheckSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return { ok: false, error: 'invalid' };
    }
    const outcome = await evaluatePromo(db, parsed.data.code, await promoLinesFor(db, parsed.data.items));
    if (!outcome.ok) return { ok: false, error: outcome.problem };
    return { ok: true, code: outcome.promo.code, discountAmd: outcome.discountAmd };
  });

  // «Свой рецепт»: a request for пельмени to the buyer's own recipe. No price, no stock: the owner calls back.
  app.post('/api/custom-orders', { config: limit(10) }, async (request, reply): Promise<SubmitCustomOrderResult> => {
    const parsed = customOrderSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return { ok: false, error: 'invalid' };
    }
    const result = await placeCustomOrder(db, parsed.data);
    if (!result.ok) {
      reply.code(result.error === 'unavailable' ? 409 : 400);
      return result;
    }
    void notifier.customOrderPlaced(result.order);
    const chatId = buyerBot ? await linkByUsername(db, 'custom', result.order.id, result.order.customerTelegram).catch(() => null) : null;
    if (buyerBot && chatId !== null) {
      void getSettings(db).then((settings) => buyerBot.send(chatId, customLinkedText(result.order, settings), contactButton(settings)));
    }
    reply.code(201);
    return { ok: true, telegramLink: orderBotLink(buyerBot, result.notifyToken, 'custom'), telegramLinked: chatId !== null };
  });

  // Telegram calls this for every message sent to the bot and every button pressed in it.
  // A buyer who followed the link from the thank-you page arrives as «/start <token>»: from then on
  // the bot may write to them about that order. The admin chats run the shop from here.
  app.post('/api/telegram/webhook', { config: limit(600, '1 minute') }, async (request, reply) => {
    if (!buyerBot) {
      reply.code(404);
      return { ok: false, error: 'not_found' };
    }
    const given = Buffer.from(String(request.headers['x-telegram-bot-api-secret-token'] ?? ''));
    const expected = Buffer.from(buyerBot.webhookSecret);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      reply.code(403);
      return { ok: false, error: 'forbidden' };
    }

    const update = request.body as {
      message?: { text?: unknown; chat?: { id?: unknown; type?: unknown; username?: unknown } };
      callback_query?: Parameters<typeof handleAdminCallback>[2];
    } | null;

    // A button under an order in an admin chat.
    if (update?.callback_query) {
      await handleAdminCallback(db, buyerBot, update.callback_query, courierBot);
      return { ok: true };
    }

    const message = update?.message;
    const chatId = message?.chat?.id;
    const text = message?.text;
    if (typeof chatId !== 'number' || typeof text !== 'string') return { ok: true };
    // Whoever writes to the bot in private can be written to: remembered by @username, so that an
    // order placed with it later is linked without the link.
    if (message?.chat?.type === 'private') {
      const username = typeof message.chat.username === 'string' ? message.chat.username : null;
      await rememberBotUser(db, chatId, username).catch(() => undefined);
    }
    // «/orders», or «/orders@our_bot» as Telegram writes it in a group.
    const command = (name: string) => new RegExp(`^/${name}(?:@[A-Za-z0-9_]+)?[ ]*$`).test(text);

    // The one thing the bot answers anywhere, a group included: the number of the chat. The owner
    // needs it once for TELEGRAM_CHAT_ID, and a group is where two people can both see the orders.
    if (command('chatid')) {
      void buyerBot.send(chatId, chatIdText(chatId));
      return { ok: true };
    }

    // The admin chats (a group too) run the shop from here.
    if (isAdminChat(buyerBot, chatId)) {
      if (command('orders')) {
        await sendOpenOrders(db, buyerBot, chatId);
        return { ok: true };
      }
      if (command('password')) {
        await sendPasswordReset(db, buyerBot, options.admin ?? null, chatId);
        return { ok: true };
      }
      if (command('start') || command('help')) {
        void buyerBot.send(chatId, ADMIN_HELP_TEXT);
        return { ok: true };
      }
    }

    // Everything else is for buyers, and only in a private chat.
    if (message?.chat?.type !== 'private') return { ok: true };

    const settings = await getSettings(db);
    const button = contactButton(settings);
    const start = /^[/]start(?:@[A-Za-z0-9_]+)?(?:[ ]+([^ ]+))?[ ]*$/.exec(text);
    if (start?.[1]) {
      const linked = await linkChat(db, start[1], chatId);
      if (!linked) void buyerBot.send(chatId, UNKNOWN_ORDER_TEXT, button);
      else if (linked.kind === 'order') void buyerBot.send(chatId, orderLinkedText(linked.order, settings), button);
      else void buyerBot.send(chatId, customLinkedText(linked.order, settings), button);
    } else {
      void buyerBot.send(chatId, WELCOME_TEXT, button);
    }
    // Always 200: anything else makes Telegram send the same update again and again.
    return { ok: true };
  });

  // The delivery bot's own webhook: a courier's answers to the application, one message at a time.
  app.post('/api/telegram/courier-webhook', { config: limit(600, '1 minute') }, async (request, reply) => {
    if (!courierBot) {
      reply.code(404);
      return { ok: false, error: 'not_found' };
    }
    const given = Buffer.from(String(request.headers['x-telegram-bot-api-secret-token'] ?? ''));
    const expected = Buffer.from(courierBot.webhookSecret);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      reply.code(403);
      return { ok: false, error: 'forbidden' };
    }
    try {
      // «Взять заказ» under an offer; every other button belongs to the application.
      const pressed = (request.body as { callback_query?: { data?: unknown } } | null)?.callback_query;
      if (pressed && /^a:\d+$/.test(String(pressed.data))) {
        await handleTakeButton(db, bots, pressed);
        return { ok: true };
      }
      // A live location, and its every move after that (Telegram sends those as edits).
      const update = request.body as { message?: { location?: unknown }; edited_message?: { location?: unknown } } | null;
      const located = update?.message?.location ? update.message : update?.edited_message?.location ? update.edited_message : null;
      if (located) {
        await handleCourierLocation(db, bots, located as Parameters<typeof handleCourierLocation>[2]);
        return { ok: true };
      }
      // Any other edited message is not for the bot.
      if (update?.edited_message) return { ok: true };
      await handleCourierUpdate(db, courierBot, request.body, (courier) => {
        // The owner hears about it in the shop's own bot, where his orders already come.
        const keyboard = buyerBot?.adminUrl ? [[{ text: 'Открыть в админке', url: `${buyerBot.adminUrl}/couriers` }]] : undefined;
        for (const chatId of buyerBot?.adminChatIds ?? []) void buyerBot?.send(chatId, courierAppliedText(courier), keyboard);
      });
    } catch (error) {
      request.log.error(error);
    }
    // Always 200: anything else makes Telegram send the same update again and again.
    return { ok: true };
  });

  if (options.webDir) {
    const webDir = options.webDir;

    await app.register(fastifyStatic, {
      root: webDir,
      prefix: '/',
      // reply.sendFile() already exists from the uploads registration above.
      decorateReply: false,
      setHeaders(reply, filePath) {
        const path = filePath.replaceAll('\\', '/');
        // Vite puts a content hash into every file name under /assets, so those never change.
        if (path.includes('/assets/')) reply.header('cache-control', 'public, max-age=31536000, immutable');
        else reply.header('cache-control', 'no-cache');
      },
    });

    // Client-side routes (/catalog, /admin/orders, …) have no file: they all get index.html.
    app.setNotFoundHandler((request, reply) => {
      const isPage =
        (request.method === 'GET' || request.method === 'HEAD') &&
        !request.url.startsWith('/api/') &&
        !request.url.startsWith('/uploads/');
      if (!isPage) return reply.code(404).send({ ok: false, error: 'not_found' });
      return reply.header('cache-control', 'no-cache').sendFile('index.html', webDir, { cacheControl: false });
    });
  }

  return app;
}
