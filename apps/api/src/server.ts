import bcrypt from 'bcryptjs';
import { resolve } from 'node:path';
import { buildApp } from './app';
import { DEV_ADMIN_PASSWORD, type AdminAuth } from './auth';
import { createDb } from './db/client';
import { loadEnv } from './env';
import { consoleNotifier, telegramNotifier } from './notify';
import { applyStoredPassword } from './services/admin-password';
import { fillBotUsers } from './services/buyer-bot';
import { sweepDeliveries } from './services/delivery-flow';
import { findRoadsFile, loadRoads } from './services/roads';
import { adminChatIdsFromEnv, connectBot, connectCourierBot, connectWithRetry, devCourierBot, publicHttps, telegramApi } from './telegram';

const env = loadEnv();
const production = env.NODE_ENV === 'production';

const admin: AdminAuth | null =
  env.ADMIN_PASSWORD_HASH && env.SESSION_SECRET
    ? {
        passwordHash: env.ADMIN_PASSWORD_HASH,
        configuredHash: env.ADMIN_PASSWORD_HASH,
        sessionSecret: env.SESSION_SECRET,
        secureCookie: env.PUBLIC_BASE_URL.startsWith('https://'),
      }
    : null;

// A live shop must not run with the development login from .env.example.
if (production) {
  if (!admin) throw new Error('ADMIN_PASSWORD_HASH and SESSION_SECRET are required in production.');
  if (admin.sessionSecret.startsWith('dev-only')) {
    throw new Error('SESSION_SECRET is still the development value. Generate a new one.');
  }
  if (await bcrypt.compare(DEV_ADMIN_PASSWORD, admin.configuredHash)) {
    throw new Error('The admin password is still the development one. Run `npm run admin:password`.');
  }
}

const { db, pool } = createDb(env.DATABASE_URL);

// A password the owner set through the bot outlives restarts: it is kept in the database.
if (admin) await applyStoredPassword(db, admin);

// The notifier needs the app's logger, and the app needs the notifier: hand the app a thin proxy.
let notifier: ReturnType<typeof consoleNotifier>;

// The same goes for the bot that talks to buyers: it is connected before the app exists (the app
// needs the bot's username), so until then its few lines go to the console.
type BotLog = Parameters<typeof telegramApi>[1] extends () => infer L ? L : never;
let botLog: BotLog = {
  info: (msg) => console.log(msg),
  warn: (msg) => console.warn(msg),
  error: (obj, msg) => console.error(msg, obj),
};
// Every chat named in TELEGRAM_CHAT_ID (and in TELEGRAM_CHAT_ID2 and the like) is an admin chat.
const adminChatIds = adminChatIdsFromEnv();
const telegram = env.TELEGRAM_BOT_TOKEN ? telegramApi(env.TELEGRAM_BOT_TOKEN, () => botLog) : null;
// Telegram may not answer at the very start (the machine has just booted, the network is not up):
// a few tries first, and if a bot is still off, the watch at the end of this file brings it back.
const canRetry = publicHttps(env.PUBLIC_BASE_URL) !== null;
const BOT_RETRY = { attempts: canRetry ? 6 : 1, delayMs: 5_000 };
const connectBuyerBot =
  telegram && env.TELEGRAM_BOT_TOKEN
    ? () => connectBot(telegram, env.TELEGRAM_BOT_TOKEN!, env.PUBLIC_BASE_URL, adminChatIds, () => botLog)
    : null;
const buyerBot = connectBuyerBot ? await connectWithRetry(connectBuyerBot, BOT_RETRY) : null;

// The delivery bot is a bot of its own: with the shop's token it would take over the shop's webhook.
if (env.COURIER_BOT_TOKEN && env.COURIER_BOT_TOKEN === env.TELEGRAM_BOT_TOKEN) {
  throw new Error('COURIER_BOT_TOKEN must be a different bot from TELEGRAM_BOT_TOKEN. Create a second one in @BotFather.');
}
const connectDeliveryBot = env.COURIER_BOT_TOKEN
  ? () => connectCourierBot(telegramApi(env.COURIER_BOT_TOKEN!, () => botLog), env.COURIER_BOT_TOKEN!, env.PUBLIC_BASE_URL, () => botLog)
  : null;
const courierBot = connectDeliveryBot
  ? await connectWithRetry(connectDeliveryBot, BOT_RETRY)
  : production
    ? null
    : devCourierBot(env.PUBLIC_BASE_URL, () => botLog);

// The streets of the city, for pricing delivery by the road to the buyer.
const roadsFile = findRoadsFile();
const roads = roadsFile ? loadRoads(roadsFile) : null;

const app = await buildApp({
  db,
  admin,
  buyerBot,
  courierBot,
  roads,
  corsOrigin: env.PUBLIC_BASE_URL,
  uploadsDir: resolve(env.UPLOADS_DIR),
  webDir: env.WEB_DIST_DIR ? resolve(env.WEB_DIST_DIR) : undefined,
  trustProxy: env.TRUST_PROXY,
  notifier: {
    orderPlaced: (order) => notifier.orderPlaced(order),
    customOrderPlaced: (order) => notifier.customOrderPlaced(order),
  },
});

botLog = {
  info: (msg) => app.log.info(msg),
  warn: (msg) => app.log.warn(msg),
  error: (obj, msg) => app.log.error(obj, msg),
};

if (telegram && adminChatIds.length > 0) {
  // Buttons under the orders need the bot's webhook; without it the same messages come plain.
  notifier = telegramNotifier(telegram.send, adminChatIds, { buttons: buyerBot !== null, adminUrl: buyerBot?.adminUrl ?? null });
} else {
  notifier = consoleNotifier(app.log);
  app.log.warn('TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID are not set: notifications are only printed here.');
}
if (telegram && adminChatIds.length > 0) {
  app.log.info(`Telegram admin chats: ${adminChatIds.length}.`);
}
if (!roads) {
  app.log.warn('No road data (apps/api/data/yerevan-roads.bin): delivery cannot be priced by distance.');
}
if (!admin) {
  app.log.warn('ADMIN_PASSWORD_HASH / SESSION_SECRET are not set: the admin panel is switched off.');
}

// Buyers who followed an order's link before the bot kept a list of who pressed Start in it.
if (buyerBot) {
  fillBotUsers(db, buyerBot)
    .then((added) => added > 0 && app.log.info(`Bot users: ${added} added from past orders.`))
    .catch((error: unknown) => app.log.error(error, 'Filling the bot users failed'));
}

// What a delivery does by the clock: the favourites' head start running out, an order nobody
// takes, a courier late to the pickup, a live location gone quiet (services/delivery-flow.ts).
const SWEEP_EVERY_MS = 30_000;
const sweep = setInterval(() => {
  sweepDeliveries(db, { shop: buyerBot, courier: courierBot }).catch((error: unknown) => app.log.error(error, 'Delivery sweep failed'));
}, SWEEP_EVERY_MS);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    clearInterval(sweep);
    void app.close().then(() => pool.end());
  });
}

await app.listen({ port: env.PORT, host: '0.0.0.0' });

// A bot that has a token and still did not connect: Telegram was out of reach for longer than
// the tries at the start. The shop works without it meanwhile. Once Telegram answers, the
// server stops, and whatever keeps it running (Docker) starts it again, with its bots.
const missing = [buyerBot === null ? connectBuyerBot : null, courierBot === null ? connectDeliveryBot : null].filter((connect) => connect !== null);
if (canRetry && missing.length > 0) {
  const BOT_WATCH_MS = 30_000;
  const watch = setInterval(() => {
    void (async () => {
      for (const connect of missing) {
        if ((await connect().catch(() => null)) === null) continue;
        clearInterval(watch);
        clearInterval(sweep);
        app.log.warn('Telegram answers again: restarting to bring the bots back.');
        await app.close().catch(() => undefined);
        await pool.end().catch(() => undefined);
        process.exit(1);
      }
    })();
  }, BOT_WATCH_MS);
  watch.unref();
}
