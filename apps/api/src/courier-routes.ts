import { deliveryCodeSchema, type CourierAccessError } from '@alyosha/shared';
import type { FastifyContextConfig, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from './db/client';
import type { couriers } from './db/schema';
import { courierByTelegram, touchCourierSeen } from './services/couriers';
import { courierHome } from './services/deliveries';
import { acceptAndTell, deliverAndTell, pickUpAndTell, releaseAndTell, type Bots } from './services/delivery-flow';
import { getSettings } from './services/settings';

// The courier's cabinet (/courier on the site, opened inside Telegram from the delivery bot).
// There is no password and no cookie: Telegram signs who opened the page, the page sends that
// string with every request, and the server checks it every time. A courier who is blocked is
// out at his next request.

declare module 'fastify' {
  interface FastifyRequest {
    /** The approved courier behind the request; set for every /api/courier route. */
    courier: typeof couriers.$inferSelect;
  }
}

export interface CourierRoutesOptions {
  db: Db;
  bots: Bots;
  /** The limit on requests from one address. */
  limit: FastifyContextConfig;
}

function fail(reply: FastifyReply, code: number, error: string, extra: Record<string, unknown> = {}) {
  return reply.code(code).send({ ok: false, error, ...extra });
}

function idParam(request: FastifyRequest): number | null {
  const id = Number((request.params as { id?: string }).id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function registerCourierRoutes(app: FastifyInstance, options: CourierRoutesOptions): Promise<void> {
  const { db, bots } = options;

  await app.register(
    async (courier) => {
      courier.decorateRequest('courier', null as never);

      courier.addHook('onRequest', async (request, reply) => {
        if (!bots.courier) return fail(reply, 503, 'courier_bot_off');
        const initData = request.headers['x-telegram-init-data'];
        const userId = typeof initData === 'string' ? bots.courier.verifyInitData(initData) : null;
        if (userId === null) return fail(reply, 401, 'unauthorized');
        const found = await courierByTelegram(db, userId);
        if (typeof found === 'string') return fail(reply, 403, found satisfies CourierAccessError);
        request.courier = found;
        // «Last active» on the owner's page; written at most once in a few minutes.
        void touchCourierSeen(db, found);
      });

      courier.all('/*', (_request, reply) => fail(reply, 404, 'not_found'));

      const home = async (request: FastifyRequest) => courierHome(db, request.courier, await getSettings(db));

      courier.get('/home', { config: options.limit }, home);

      // The first courier to get here has the order.
      courier.post('/deliveries/:id/accept', { config: options.limit }, async (request, reply) => {
        const id = idParam(request);
        if (!id) return fail(reply, 409, 'taken');
        // taken: somebody was first; busy, too_big: what a novice may not do (services/deliveries.ts).
        const result = await acceptAndTell(db, bots, request.courier, id);
        if (!result.ok) return fail(reply, 409, result.error);
        return home(request);
      });

      // Before the pickup only: after it the food is in his hands.
      courier.post('/deliveries/:id/release', { config: options.limit }, async (request, reply) => {
        const id = idParam(request);
        if (!id || !(await releaseAndTell(db, bots, request.courier, id))) return fail(reply, 409, 'gone');
        return home(request);
      });

      courier.post('/deliveries/:id/picked-up', { config: options.limit }, async (request, reply) => {
        const id = idParam(request);
        const result = id ? await pickUpAndTell(db, bots, request.courier, id) : 'gone';
        // need_location: the owner requires a live location, and he is not sharing one.
        if (result !== true) return fail(reply, 409, result);
        return home(request);
      });

      // At the door: the buyer's four digits, unless the shop has switched the code off.
      courier.post('/deliveries/:id/delivered', { config: options.limit }, async (request, reply) => {
        const id = idParam(request);
        if (!id) return fail(reply, 409, 'gone');
        let code: string | null = null;
        if ((await getSettings(db)).deliveryCodeRequired) {
          const parsed = deliveryCodeSchema.safeParse(request.body);
          if (!parsed.success) return fail(reply, 400, 'invalid');
          code = parsed.data.code;
        }
        const result = await deliverAndTell(db, bots, request.courier, id, code);
        if (result.ok) return home(request);
        if (result.error === 'wrong_code') return fail(reply, 400, 'wrong_code', { attemptsLeft: result.attemptsLeft });
        if (result.error === 'locked') return fail(reply, 409, 'locked');
        return fail(reply, 409, 'gone');
      });
    },
    { prefix: '/api/courier' },
  );
}
