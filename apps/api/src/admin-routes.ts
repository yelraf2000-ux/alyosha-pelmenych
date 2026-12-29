import {
  categoryNameSchema,
  courierPatchSchema,
  adminDeliveryPricingSchema,
  deliveryOfferSchema,
  deliveryNoteSchema,
  customPriceSchema,
  recipeSchema,
  daysInRange,
  expenseSchema,
  isIsoDate,
  loginSchema,
  telegramLoginSchema,
  newsPostSchema,
  orderEditSchema,
  orderNoteSchema,
  ORDER_STATUSES,
  orderStatusSchema,
  passwordResetSchema,
  productCreateSchema,
  productPatchSchema,
  promoCodeSchema,
  reorderSchema,
  settingsSchema,
  STATS_MAX_DAYS,
  type OrderStatus,
} from '@alyosha/shared';
import multipart from '@fastify/multipart';
import type { FastifyContextConfig, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  checkPassword,
  createSessionToken,
  isValidSessionToken,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  type AdminAuth,
} from './auth';
import type { Db } from './db/client';
import { PASSWORD_CHANGED_TEXT } from './services/admin-bot';
import { deleteOrder, editOrder, getOrder, getOrderStats, getToday, listOrders, listRecipeOrders, removeOrderRecipe, saveOrderRecipe, setOrderNote, setRecipePrice } from './services/admin-orders';
import { finishPasswordReset } from './services/admin-password';
import { categoryExists, createCategory, deleteCategory, listAdminCategories, renameCategory } from './services/categories';
import { contactButton, orderChatId, recipePricedText, type BuyerBot } from './services/buyer-bot';
import { getDeliveryPricing, saveDeliveryPricing } from './services/delivery-pricing';
import type { RoadDistance } from './services/roads';
import { getCourierHistory } from './services/courier-history';
import { COURIER_TEXTS, countPendingCouriers, deleteCourier, getCourierSelfie, listCouriers, patchCourier, type CourierBot } from './services/couriers';
import {
  countNewCustomOrders,
  deleteCustomOrder,
  listCustomOrders,
  setCustomOrderNote,
  setCustomOrderPrice,
} from './services/custom-orders';
import { deleteProductImage, InvalidImageError, MAX_UPLOAD_BYTES, saveProductImage, type ImageFolder } from './services/images';
import {
  createNewsPost,
  deleteNewsPost,
  getAdminNewsPost,
  listAdminNews,
  setNewsImage,
  setNewsVideo,
  updateNewsPost,
} from './services/news';
import {
  createProduct,
  deleteProduct,
  getAdminProduct,
  listAdminProducts,
  reorderProducts,
  setProductImage,
  setProductVideo,
  updateProduct,
} from './services/products';
import { changeCustomStatusAndTell, changeOrderStatusAndTell } from './services/order-status';
import { getOrderDelivery, listLiveDeliveries } from './services/deliveries';
import { addNoteAndTell, cancelAndTell, completeByOwnerAndTell, offerAndTell, payAndTell, removeNoteAndTell, type Bots } from './services/delivery-flow';
import { deletePromoCode, listPromoCodes, savePromoCode } from './services/promo-codes';
import { getSettings, saveSettings } from './services/settings';
import { deleteProductVideo, InvalidVideoError, MAX_VIDEO_BYTES, saveProductVideo, VideoBusyError } from './services/videos';
import { createExpense, deleteExpense, listExpenses, updateExpense } from './services/expenses';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Admin route that does not need a session: the login itself and setting a new password. */
    public?: boolean;
  }
}

export interface AdminRoutesOptions {
  db: Db;
  /** null while ADMIN_PASSWORD_HASH / SESSION_SECRET are not set: the panel is switched off. */
  auth: AdminAuth | null;
  /** The storefront origin; state-changing admin requests from any other origin are refused. */
  origin: string;
  uploadsDir: string;
  /** The Telegram bot that tells buyers about their orders; null when it is not connected. */
  buyerBot: BuyerBot | null;
  /** The delivery bot; null when it is not connected. A courier is then told nothing. */
  courierBot: CourierBot | null;
  /** Metres by road between two points; null: the server has no road data. */
  roads: RoadDistance | null;
  loginLimit: FastifyContextConfig;
}

const PAGE_SIZE = 50;

function idParam(request: FastifyRequest): number | null {
  const id = Number((request.params as { id?: string }).id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function recipeIdParam(request: FastifyRequest): number | null {
  const id = Number((request.params as { recipeId?: string }).recipeId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** An uploaded file, saved; or why it was refused. */
type Received = { ok: true; path: string } | { ok: false; status: number; error: string };

function fail(reply: FastifyReply, code: number, error: string) {
  return reply.code(code).send({ ok: false, error });
}

export async function registerAdminRoutes(app: FastifyInstance, options: AdminRoutesOptions): Promise<void> {
  const { db, auth, uploadsDir, buyerBot, courierBot } = options;
  const bots: Bots = { shop: buyerBot, courier: courierBot };

  await app.register(
    async (admin) => {
      await admin.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 0 } });

      // Every admin route passes through here; nothing below is reachable without a session.
      admin.addHook('onRequest', async (request, reply) => {
        if (!auth) return fail(reply, 503, 'admin_not_configured');

        // The cookie is SameSite=Strict already; this also refuses cross-site form posts outright.
        const origin = request.headers.origin;
        if (request.method !== 'GET' && origin && origin !== options.origin) {
          return fail(reply, 403, 'forbidden_origin');
        }

        if (request.routeOptions.config.public) return;
        if (!isValidSessionToken(auth, request.cookies[SESSION_COOKIE])) {
          return fail(reply, 401, 'unauthorized');
        }
      });

      // Unknown admin paths go through the same hook, so they also answer 401 without a session.
      // A real catch-all route, not a not-found handler: when the API also serves the storefront,
      // its `/*` file route would otherwise claim these paths first.
      admin.all('/*', (_request, reply) => fail(reply, 404, 'not_found'));

      const cookieOptions = {
        path: '/api/admin',
        httpOnly: true,
        sameSite: 'strict' as const,
        secure: auth?.secureCookie ?? true,
      };

      // ---------- Session ----------

      admin.post('/login', { config: { public: true, ...options.loginLimit } }, async (request, reply) => {
        const parsed = loginSchema.safeParse(request.body);
        if (!parsed.success || !(await checkPassword(auth!, parsed.data.password))) {
          return fail(reply, 401, 'wrong_password');
        }
        reply.setCookie(SESSION_COOKIE, createSessionToken(auth!), { ...cookieOptions, maxAge: SESSION_TTL_SECONDS });
        return { ok: true };
      });

      // The admin opened inside Telegram, from the shop's bot in one of the owner's own chats:
      // Telegram signs who opened it, and an account that is an admin chat needs no password.
      // The same trust the order buttons and /password already rest on.
      admin.post('/telegram-login', { config: { public: true, ...options.loginLimit } }, async (request, reply) => {
        const parsed = telegramLoginSchema.safeParse(request.body);
        const userId = parsed.success ? (buyerBot?.verifyInitData(parsed.data.initData) ?? null) : null;
        if (userId === null || !buyerBot?.adminChatIds.includes(userId)) return fail(reply, 401, 'unauthorized');
        reply.setCookie(SESSION_COOKIE, createSessionToken(auth!), { ...cookieOptions, maxAge: SESSION_TTL_SECONDS });
        return { ok: true };
      });

      // The page behind the link the bot sends for /password. The secret from that link is the
      // only way in, so the route has the login's own limit on attempts.
      admin.post('/password-reset', { config: { public: true, ...options.loginLimit } }, async (request, reply) => {
        const parsed = passwordResetSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        if (!(await finishPasswordReset(db, auth!, parsed.data.token, parsed.data.password))) {
          return fail(reply, 400, 'bad_link');
        }
        // Every admin chat hears about it: a change the owner did not make must not pass quietly.
        for (const chatId of buyerBot?.adminChatIds ?? []) void buyerBot?.send(chatId, PASSWORD_CHANGED_TEXT);
        return { ok: true };
      });

      admin.post('/logout', async (_request, reply) => {
        reply.clearCookie(SESSION_COOKIE, cookieOptions);
        return { ok: true };
      });

      admin.get('/me', async () => ({ ok: true }));

      // ---------- Today ----------

      admin.get('/today', async () => ({
        ...(await getToday(db)),
        newCustomOrders: await countNewCustomOrders(db),
        pendingCouriers: await countPendingCouriers(db),
      }));

      // ---------- Products ----------

      admin.get('/products', async () => listAdminProducts(db));

      admin.get('/products/:id', async (request, reply) => {
        const id = idParam(request);
        const product = id ? await getAdminProduct(db, id) : null;
        return product ?? fail(reply, 404, 'not_found');
      });

      admin.post('/products', async (request, reply) => {
        const parsed = productCreateSchema.safeParse(request.body);
        if (!parsed.success || !(await categoryExists(db, parsed.data.category))) return fail(reply, 400, 'invalid');
        reply.code(201);
        return { product: await createProduct(db, parsed.data) };
      });

      admin.patch('/products/:id', async (request, reply) => {
        const id = idParam(request);
        const parsed = productPatchSchema.safeParse(request.body);
        if (!id) return fail(reply, 404, 'not_found');
        if (!parsed.success) return fail(reply, 400, 'invalid');
        if (parsed.data.category && !(await categoryExists(db, parsed.data.category))) return fail(reply, 400, 'invalid');

        const result = await updateProduct(db, id, parsed.data);
        if (!result.ok) return fail(reply, result.error === 'not_found' ? 404 : 409, result.error);
        return { product: result.product };
      });

      admin.delete('/products/:id', async (request, reply) => {
        const id = idParam(request);
        if (!id) return fail(reply, 404, 'not_found');
        const result = await deleteProduct(db, id);
        if (!result.ok) return fail(reply, result.error === 'not_found' ? 404 : 409, result.error);
        await deleteProductImage(uploadsDir, result.imagePath);
        await deleteProductVideo(uploadsDir, result.videoPath);
        return { ok: true };
      });

      admin.post('/products/reorder', async (request, reply) => {
        const parsed = reorderSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        await reorderProducts(db, parsed.data.ids);
        return listAdminProducts(db);
      });

      /**
       * Takes the photo from the request and saves it in both sizes. Answers the public path, or
       * what to tell the admin when the file will not do.
       */
      async function receivePhoto(request: FastifyRequest, folder: ImageFolder): Promise<Received> {
        const file = await request.file();
        if (!file) return { ok: false, status: 400, error: 'invalid' };
        try {
          // toBuffer() throws once the file passes MAX_UPLOAD_BYTES.
          return { ok: true, path: await saveProductImage(uploadsDir, await file.toBuffer(), folder) };
        } catch (error) {
          if (error instanceof InvalidImageError) return { ok: false, status: 400, error: 'bad_image' };
          if ((error as { statusCode?: number }).statusCode === 413) return { ok: false, status: 413, error: 'too_large' };
          throw error;
        }
      }

      /**
       * A clip from the owner's phone. It is converted before this answers, which can take a minute
       * or two; if the phone drops the connection meanwhile, the video is saved all the same.
       */
      async function receiveVideo(request: FastifyRequest, sound: boolean): Promise<Received> {
        // Videos are far larger than photos, so this raises the upload limit for itself.
        const file = await request.file({ limits: { fileSize: MAX_VIDEO_BYTES } });
        if (!file) return { ok: false, status: 400, error: 'invalid' };

        // Written to disk, not held in memory: 100 MB in RAM is too much for a small server.
        const input = join(tmpdir(), `alyosha-video-${randomBytes(8).toString('hex')}`);
        try {
          await pipeline(file.file, createWriteStream(input));
          if (file.file.truncated) return { ok: false, status: 413, error: 'too_large' };
          return { ok: true, path: await saveProductVideo(uploadsDir, input, { sound }) };
        } catch (error) {
          if (error instanceof InvalidVideoError) return { ok: false, status: 400, error: 'bad_video' };
          if (error instanceof VideoBusyError) return { ok: false, status: 409, error: 'video_busy' };
          if ((error as { statusCode?: number }).statusCode === 413) return { ok: false, status: 413, error: 'too_large' };
          throw error;
        } finally {
          await unlink(input).catch(() => undefined);
        }
      }

      admin.post('/products/:id/image', async (request, reply) => {
        const id = idParam(request);
        if (!id || !(await getAdminProduct(db, id))) return fail(reply, 404, 'not_found');

        const received = await receivePhoto(request, 'products');
        if (!received.ok) return fail(reply, received.status, received.error);

        const saved = await setProductImage(db, id, received.path);
        if (!saved) {
          await deleteProductImage(uploadsDir, received.path);
          return fail(reply, 404, 'not_found');
        }
        await deleteProductImage(uploadsDir, saved.previous);
        return { product: await getAdminProduct(db, id) };
      });

      admin.delete('/products/:id/image', async (request, reply) => {
        const id = idParam(request);
        const saved = id ? await setProductImage(db, id, null) : null;
        if (!id || !saved) return fail(reply, 404, 'not_found');
        await deleteProductImage(uploadsDir, saved.previous);
        return { product: await getAdminProduct(db, id) };
      });

      admin.post('/products/:id/video', async (request, reply) => {
        const id = idParam(request);
        if (!id || !(await getAdminProduct(db, id))) return fail(reply, 404, 'not_found');

        const received = await receiveVideo(request, false);
        if (!received.ok) return fail(reply, received.status, received.error);

        const saved = await setProductVideo(db, id, received.path);
        if (!saved) {
          await deleteProductVideo(uploadsDir, received.path);
          return fail(reply, 404, 'not_found');
        }
        await deleteProductVideo(uploadsDir, saved.previous);
        return { product: await getAdminProduct(db, id) };
      });

      admin.delete('/products/:id/video', async (request, reply) => {
        const id = idParam(request);
        const saved = id ? await setProductVideo(db, id, null) : null;
        if (!id || !saved) return fail(reply, 404, 'not_found');
        await deleteProductVideo(uploadsDir, saved.previous);
        return { product: await getAdminProduct(db, id) };
      });

      // ----- «Новости» -----

      admin.get('/news', async () => listAdminNews(db));

      admin.get('/news/:id', async (request, reply) => {
        const id = idParam(request);
        const post = id ? await getAdminNewsPost(db, id) : null;
        return post ?? fail(reply, 404, 'not_found');
      });

      admin.post('/news', async (request, reply) => {
        const parsed = newsPostSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        reply.code(201);
        return createNewsPost(db, parsed.data);
      });

      admin.put('/news/:id', async (request, reply) => {
        const id = idParam(request);
        const parsed = newsPostSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        const post = id ? await updateNewsPost(db, id, parsed.data) : null;
        return post ?? fail(reply, 404, 'not_found');
      });

      admin.delete('/news/:id', async (request, reply) => {
        const id = idParam(request);
        const removed = id ? await deleteNewsPost(db, id) : null;
        if (!removed) return fail(reply, 404, 'not_found');
        await deleteProductImage(uploadsDir, removed.imagePath);
        await deleteProductVideo(uploadsDir, removed.videoPath);
        return { ok: true };
      });

      admin.post('/news/:id/image', async (request, reply) => {
        const id = idParam(request);
        if (!id || !(await getAdminNewsPost(db, id))) return fail(reply, 404, 'not_found');

        const received = await receivePhoto(request, 'news');
        if (!received.ok) return fail(reply, received.status, received.error);

        const saved = await setNewsImage(db, id, received.path);
        if (!saved) {
          await deleteProductImage(uploadsDir, received.path);
          return fail(reply, 404, 'not_found');
        }
        await deleteProductImage(uploadsDir, saved.previous);
        return getAdminNewsPost(db, id);
      });

      admin.delete('/news/:id/image', async (request, reply) => {
        const id = idParam(request);
        const saved = id ? await setNewsImage(db, id, null) : null;
        if (!id || !saved) return fail(reply, 404, 'not_found');
        await deleteProductImage(uploadsDir, saved.previous);
        return getAdminNewsPost(db, id);
      });

      admin.post('/news/:id/video', async (request, reply) => {
        const id = idParam(request);
        if (!id || !(await getAdminNewsPost(db, id))) return fail(reply, 404, 'not_found');

        const received = await receiveVideo(request, true);
        if (!received.ok) return fail(reply, received.status, received.error);

        const saved = await setNewsVideo(db, id, received.path);
        if (!saved) {
          await deleteProductVideo(uploadsDir, received.path);
          return fail(reply, 404, 'not_found');
        }
        await deleteProductVideo(uploadsDir, saved.previous);
        return getAdminNewsPost(db, id);
      });

      admin.delete('/news/:id/video', async (request, reply) => {
        const id = idParam(request);
        const saved = id ? await setNewsVideo(db, id, null) : null;
        if (!id || !saved) return fail(reply, 404, 'not_found');
        await deleteProductVideo(uploadsDir, saved.previous);
        return getAdminNewsPost(db, id);
      });

      // ----- Categories: the owner's own groups of the catalog -----

      admin.get('/categories', async () => listAdminCategories(db));

      admin.post('/categories', async (request, reply) => {
        const parsed = categoryNameSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        reply.code(201);
        return createCategory(db, parsed.data.name);
      });

      admin.patch('/categories/:slug', async (request, reply) => {
        const parsed = categoryNameSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        const { slug } = request.params as { slug: string };
        return (await renameCategory(db, slug, parsed.data.name)) ?? fail(reply, 404, 'not_found');
      });

      admin.delete('/categories/:slug', async (request, reply) => {
        const { slug } = request.params as { slug: string };
        const result = await deleteCategory(db, slug);
        if (!result.ok) return fail(reply, result.error === 'not_found' ? 404 : 409, result.error);
        return { ok: true };
      });

      // ---------- Orders ----------

      admin.get('/orders', async (request) => {
        const query = request.query as { status?: string; offset?: string };
        const status = ORDER_STATUSES.includes(query.status as OrderStatus) ? (query.status as OrderStatus) : undefined;
        const offset = Math.max(0, Number.parseInt(query.offset ?? '0', 10) || 0);
        // One extra row tells the client whether there is another page.
        const rows = await listOrders(db, { status, offset, limit: PAGE_SIZE + 1 });
        return { orders: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE };
      });

      // Statistics for one day or a run of days: ?from=YYYY-MM-DD&to=YYYY-MM-DD (both included).
      admin.get('/orders/stats', async (request, reply) => {
        const { from, to } = request.query as { from?: string; to?: string };
        if (!isIsoDate(from) || !isIsoDate(to) || from > to || daysInRange(from, to) > STATS_MAX_DAYS) {
          return fail(reply, 400, 'invalid');
        }
        return getOrderStats(db, from, to);
      });

      admin.get('/orders/:id', async (request, reply) => {
        const id = idParam(request);
        const order = id ? await getOrder(db, id) : null;
        return order ?? fail(reply, 404, 'not_found');
      });

      admin.patch('/orders/:id', async (request, reply) => {
        const id = idParam(request);
        const parsed = orderStatusSchema.safeParse(request.body);
        if (!id) return fail(reply, 404, 'not_found');
        if (!parsed.success) return fail(reply, 400, 'invalid');

        // The buyer who connected the bot hears about every real change of status.
        const result = await changeOrderStatusAndTell(db, bots, id, parsed.data.status);
        if (!result.ok) reply.code(result.error === 'not_found' ? 404 : 409);
        return result;
      });

      // The owner rewrites an order: the buyer's details, the delivery, the goods. Stock follows.
      admin.put('/orders/:id', async (request, reply) => {
        const id = idParam(request);
        if (!id) return fail(reply, 404, 'not_found');
        const parsed = orderEditSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        const result = await editOrder(db, id, parsed.data);
        if (!result.ok) {
          reply.code(result.error === 'not_found' ? 404 : 409);
          return result;
        }
        return result;
      });

      // The price of one recipe in an order: the sums follow, and the buyer who connected the bot is told.
      admin.put('/orders/:id/recipes/:recipeId/price', async (request, reply) => {
        const id = idParam(request);
        const recipeId = recipeIdParam(request);
        if (!id || !recipeId) return fail(reply, 404, 'not_found');
        const parsed = customPriceSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        const order = await setRecipePrice(db, id, recipeId, parsed.data.priceAmd);
        if (!order) return fail(reply, 404, 'not_found');
        if (bots.shop && parsed.data.priceAmd !== null) {
          const chatId = await orderChatId(db, id);
          if (chatId !== null) {
            const settings = await getSettings(db);
            void bots.shop.send(chatId, recipePricedText(order, settings), contactButton(settings));
          }
        }
        return order;
      });

      // ----- An order's delivery by a courier -----

      // Sends the order out: to every approved courier, or to the one chosen.
      admin.post('/orders/:id/delivery', async (request, reply) => {
        const id = idParam(request);
        if (!id) return fail(reply, 404, 'not_found');
        const parsed = deliveryOfferSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        const result = await offerAndTell(db, bots, id, parsed.data);
        if (!result.ok) return fail(reply, result.error === 'not_found' ? 404 : 409, result.error === 'already' ? 'delivery_exists' : result.error);
        return getOrder(db, id);
      });

      // One more note from the owner for the courier, while the delivery is under way.
      admin.post('/orders/:id/delivery/notes', async (request, reply) => {
        const id = idParam(request);
        const parsed = deliveryNoteSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        const delivery = id ? await getOrderDelivery(db, id) : null;
        if (!id || !delivery || !(await addNoteAndTell(db, bots, delivery.id, parsed.data.note))) return fail(reply, 409, 'delivery_gone');
        return getOrder(db, id);
      });

      // Takes a note back: out of the order, and out of the courier's chat with the bot.
      admin.delete('/orders/:id/delivery/notes/:noteId', async (request, reply) => {
        const id = idParam(request);
        const noteId = Number((request.params as { noteId?: string }).noteId);
        const delivery = id ? await getOrderDelivery(db, id) : null;
        if (!id || !delivery || !Number.isInteger(noteId) || !(await removeNoteAndTell(db, bots, delivery.id, noteId))) return fail(reply, 409, 'delivery_gone');
        return getOrder(db, id);
      });

      // Calls it off; the courier who had it is told. The order itself stays as it is.
      admin.delete('/orders/:id/delivery', async (request, reply) => {
        const id = idParam(request);
        const delivery = id ? await getOrderDelivery(db, id) : null;
        if (!id || !delivery || !(await cancelAndTell(db, bots, delivery.id))) return fail(reply, 409, 'delivery_gone');
        return getOrder(db, id);
      });

      // Closes it without the buyer's code; the order becomes «Выполнен».
      admin.post('/orders/:id/delivery/complete', async (request, reply) => {
        const id = idParam(request);
        const delivery = id ? await getOrderDelivery(db, id) : null;
        if (!id || !delivery || !(await completeByOwnerAndTell(db, bots, delivery.id))) return fail(reply, 409, 'delivery_gone');
        return getOrder(db, id);
      });

      // The owner's delivery bands and the shop's point on the map. `roadsReady`: whether this
      // server can measure a road at all; without that the bands price nothing.
      const pricingView = async () => ({
        ...(await getDeliveryPricing(db)),
        pickupAddress: (await getSettings(db)).pickupAddress,
        roadsReady: options.roads !== null,
      });
      admin.get('/delivery-pricing', pricingView);

      admin.put('/delivery-pricing', async (request, reply) => {
        const parsed = adminDeliveryPricingSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        await saveDeliveryPricing(db, parsed.data);
        return pricingView();
      });

      // Everything on offer or on its way.
      admin.get('/deliveries', async () => listLiveDeliveries(db));

      // The owner's own note; the buyer is told nothing and never sees it.
      admin.put('/orders/:id/note', async (request, reply) => {
        const id = idParam(request);
        if (!id) return fail(reply, 404, 'not_found');
        const parsed = orderNoteSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        return (await setOrderNote(db, id, parsed.data.note)) ?? fail(reply, 404, 'not_found');
      });

      // For good, and without a word to the buyer: for test orders and mistakes.
      admin.delete('/orders/:id', async (request, reply) => {
        const id = idParam(request);
        if (!id || !(await deleteOrder(db, id))) return fail(reply, 404, 'not_found');
        return { ok: true };
      });

      // ---------- Settings ----------

      // ----- «Свой рецепт» requests -----

      admin.get('/custom-orders', async () => listCustomOrders(db));

      // The owner writes a recipe in an order himself: one more, or over one the buyer sent.
      admin.post('/orders/:id/recipes', async (request, reply) => {
        const id = idParam(request);
        if (!id) return fail(reply, 404, 'not_found');
        const parsed = recipeSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        const result = await saveOrderRecipe(db, id, null, parsed.data);
        if (!result.ok) return fail(reply, result.error === 'not_found' ? 404 : 409, result.error);
        return result.order;
      });

      admin.put('/orders/:id/recipes/:recipeId', async (request, reply) => {
        const id = idParam(request);
        const recipeId = recipeIdParam(request);
        if (!id || !recipeId) return fail(reply, 404, 'not_found');
        const parsed = recipeSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        const result = await saveOrderRecipe(db, id, recipeId, parsed.data);
        if (!result.ok) return fail(reply, result.error === 'not_found' ? 404 : 409, result.error);
        return result.order;
      });

      admin.delete('/orders/:id/recipes/:recipeId', async (request, reply) => {
        const id = idParam(request);
        const recipeId = recipeIdParam(request);
        if (!id || !recipeId) return fail(reply, 404, 'not_found');
        const result = await removeOrderRecipe(db, id, recipeId);
        if (!result.ok) return fail(reply, result.error === 'not_found' ? 404 : 409, result.error);
        return result.order;
      });

      // Recipes ordered through the cart live in orders; this is the same page's list of them.
      admin.get('/recipe-orders', async () => listRecipeOrders(db));

      admin.patch('/custom-orders/:id', async (request, reply) => {
        const id = idParam(request);
        const parsed = orderStatusSchema.safeParse(request.body);
        if (!id) return fail(reply, 404, 'not_found');
        if (!parsed.success) return fail(reply, 400, 'invalid');

        return (await changeCustomStatusAndTell(db, buyerBot, id, parsed.data.status)) ?? fail(reply, 404, 'not_found');
      });

      admin.put('/custom-orders/:id/price', async (request, reply) => {
        const id = idParam(request);
        if (!id) return fail(reply, 404, 'not_found');
        const parsed = customPriceSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        return (await setCustomOrderPrice(db, id, parsed.data.priceAmd)) ?? fail(reply, 404, 'not_found');
      });

      // The owner's own note; the buyer is told nothing and never sees it.
      admin.put('/custom-orders/:id/note', async (request, reply) => {
        const id = idParam(request);
        if (!id) return fail(reply, 404, 'not_found');
        const parsed = orderNoteSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        return (await setCustomOrderNote(db, id, parsed.data.note)) ?? fail(reply, 404, 'not_found');
      });

      admin.delete('/custom-orders/:id', async (request, reply) => {
        const id = idParam(request);
        if (!id || !(await deleteCustomOrder(db, id))) return fail(reply, 404, 'not_found');
        return { ok: true };
      });

      // ----- «Курьеры»: who applied in the delivery bot, and who may take orders -----

      admin.get('/couriers', async () => listCouriers(db));

      // The selfie is for the owner alone: it is served only here, behind the session.
      admin.get('/couriers/:id/selfie', async (request, reply) => {
        const id = idParam(request);
        const image = id ? await getCourierSelfie(db, id) : null;
        if (!image) return fail(reply, 404, 'not_found');
        return reply.header('content-type', 'image/webp').header('cache-control', 'private, no-store').send(image);
      });

      admin.patch('/couriers/:id', async (request, reply) => {
        const id = idParam(request);
        if (!id) return fail(reply, 404, 'not_found');
        const parsed = courierPatchSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        const result = await patchCourier(db, id, parsed.data);
        if (!result) return fail(reply, 404, 'not_found');
        if (result.statusChanged) {
          const text = result.courier.status === 'approved' ? COURIER_TEXTS.nowApproved : COURIER_TEXTS.blocked;
          void courierBot?.send(result.telegramUserId, text);
        }
        return result.courier;
      });

      // For good, the selfie with it: what the owner promised a courier who leaves.
      admin.delete('/couriers/:id', async (request, reply) => {
        const id = idParam(request);
        const removed = id ? await deleteCourier(db, id) : false;
        if (removed === 'has_deliveries') return fail(reply, 409, 'has_deliveries');
        if (!removed) return fail(reply, 404, 'not_found');
        return { ok: true };
      });

      // One courier's record: the orders he took and the payouts he got.
      admin.get('/couriers/:id/history', async (request, reply) => {
        const id = idParam(request);
        const history = id ? await getCourierHistory(db, id) : null;
        return history ?? fail(reply, 404, 'not_found');
      });

      // The owner paid the courier everything he owed him; the courier is told the sum.
      admin.post('/couriers/:id/pay', async (request, reply) => {
        const id = idParam(request);
        if (!id) return fail(reply, 404, 'not_found');
        return { ok: true, paidAmd: await payAndTell(db, bots, id) };
      });

      // ----- «Склад»: the owner's expenses -----

      admin.get('/expenses', async () => listExpenses(db));

      admin.post('/expenses', async (request, reply) => {
        const parsed = expenseSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        reply.code(201);
        return createExpense(db, parsed.data);
      });

      admin.put('/expenses/:id', async (request, reply) => {
        const id = idParam(request);
        if (!id) return fail(reply, 404, 'not_found');
        const parsed = expenseSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        return (await updateExpense(db, id, parsed.data)) ?? fail(reply, 404, 'not_found');
      });

      admin.delete('/expenses/:id', async (request, reply) => {
        const id = idParam(request);
        if (!id || !(await deleteExpense(db, id))) return fail(reply, 404, 'not_found');
        return { ok: true };
      });

      // ----- Promo codes -----

      admin.get('/promo-codes', async () => listPromoCodes(db));

      admin.post('/promo-codes', async (request, reply) => {
        const parsed = promoCodeSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        const result = await savePromoCode(db, null, parsed.data);
        if (!result.ok) return fail(reply, 409, result.error);
        reply.code(201);
        return result.promo;
      });

      admin.put('/promo-codes/:id', async (request, reply) => {
        const id = idParam(request);
        if (!id) return fail(reply, 404, 'not_found');
        const parsed = promoCodeSchema.safeParse(request.body);
        if (!parsed.success) return fail(reply, 400, 'invalid');
        const result = await savePromoCode(db, id, parsed.data);
        if (!result.ok) return fail(reply, result.error === 'not_found' ? 404 : 409, result.error);
        return result.promo;
      });

      admin.delete('/promo-codes/:id', async (request, reply) => {
        const id = idParam(request);
        if (!id || !(await deletePromoCode(db, id))) return fail(reply, 404, 'not_found');
        return { ok: true };
      });

      admin.get('/settings', async () => getSettings(db));

      admin.put('/settings', async (request, reply) => {
        const parsed = settingsSchema.safeParse(request.body);
        if (!parsed.success) {
          return reply.code(400).send({
            ok: false,
            error: 'invalid',
            // Which fields to mark in the form.
            fields: [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))],
          });
        }
        return saveSettings(db, parsed.data);
      });
    },
    { prefix: '/api/admin' },
  );
}
