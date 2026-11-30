import type { AdminCourier } from '@alyosha/shared';
import type { InjectOptions } from 'fastify';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { COURIER_TEXTS } from '../src/services/couriers';
import { adminCookie, createTestContext, TEST_ADMIN_CHAT, TEST_COURIER_WEBHOOK_SECRET, type TestContext } from './helpers';

let ctx: TestContext;
let photo: Buffer;

beforeAll(async () => {
  ctx = await createTestContext();
  // A phone-sized picture, larger than what the shop keeps.
  photo = await sharp({ create: { width: 1280, height: 960, channels: 3, background: '#c96' } })
    .jpeg()
    .toBuffer();
});
beforeEach(async () => {
  await ctx.reset();
});
afterAll(async () => {
  await ctx.close();
});

const COURIER = 501;

function asAdmin(options: InjectOptions) {
  return ctx.app.inject({ ...options, headers: { ...options.headers, cookie: adminCookie() } });
}

/** What Telegram sends the delivery bot's webhook. */
function webhook(payload: Record<string, unknown>, secret = TEST_COURIER_WEBHOOK_SECRET) {
  return ctx.app.inject({
    method: 'POST',
    url: '/api/telegram/courier-webhook',
    headers: { 'x-telegram-bot-api-secret-token': secret },
    payload,
  });
}

/** A message from `chatId`'s own account in its private chat with the bot. */
function says(chatId: number, message: Record<string, unknown>, username: string | null = 'vazgen') {
  return webhook({ message: { message_id: 1, chat: { id: chatId, type: 'private' }, from: { id: chatId, ...(username && { username }) }, ...message } });
}

/** A button under one of the bot's messages. */
function presses(chatId: number, data: string) {
  return webhook({ callback_query: { id: `cb-${data}`, data, from: { id: chatId } } });
}

const lastText = () => ctx.sent.courier.at(-1)?.text;

/** Answers every question of the application; the courier then waits for the owner. */
async function apply(chatId = COURIER, name = 'Вазген') {
  ctx.courierFiles.set('selfie-file', photo);
  await says(chatId, { text: '/start' });
  await says(chatId, { text: name });
  await says(chatId, { text: 'Петросян' });
  await says(chatId, { text: 'Арабкир' });
  await presses(chatId, 't:bicycle');
  await says(chatId, { photo: [{ file_id: 'small' }, { file_id: 'selfie-file' }] });
  await says(chatId, { contact: { phone_number: '37491123456', user_id: chatId } });
}

const couriers = async () => (await asAdmin({ url: '/api/admin/couriers' })).json() as AdminCourier[];

describe('the delivery bot: applying', () => {
  it('asks six things one after another and hands the application to the owner', async () => {
    ctx.courierFiles.set('selfie-file', photo);

    await says(COURIER, { text: '/start' });
    expect(ctx.sent.courier.map((m) => m.text)).toEqual([COURIER_TEXTS.welcome, COURIER_TEXTS.askFirstName]);
    // Nobody is shown to the owner before the application is complete.
    expect(await couriers()).toEqual([]);

    await says(COURIER, { text: '  Вазген ' });
    expect(lastText()).toBe(COURIER_TEXTS.askLastName);
    await says(COURIER, { text: 'Петросян' });
    expect(lastText()).toBe(COURIER_TEXTS.askDistrict);
    expect(ctx.sent.courier.at(-1)?.keyboard?.flat()).toHaveLength(12);

    await says(COURIER, { text: 'Арабкир' });
    expect(lastText()).toBe(COURIER_TEXTS.askTransport);
    expect(ctx.sent.courier.at(-1)?.keyboard?.flat().map((button) => button.text)).toEqual([
      'Пешком',
      'Велосипед',
      'Самокат',
      'Мотоцикл или скутер',
      'Автомобиль',
    ]);
    await presses(COURIER, 't:bicycle');
    expect(ctx.sent.courierAnswers.at(-1)).toBe('Велосипед');
    expect(lastText()).toBe(COURIER_TEXTS.askSelfie);
    await says(COURIER, { photo: [{ file_id: 'small' }, { file_id: 'selfie-file' }] });
    expect(ctx.sent.courier.at(-1)).toMatchObject({ text: COURIER_TEXTS.askPhone, contactButton: COURIER_TEXTS.phoneButton });

    await says(COURIER, { contact: { phone_number: '37491123456', user_id: COURIER } });
    // The «share my number» button is taken away with the last message.
    expect(ctx.sent.courier.at(-1)).toMatchObject({ text: COURIER_TEXTS.applied, contactButton: null });

    expect(await couriers()).toMatchObject([
      {
        firstName: 'Вазген',
        lastName: 'Петросян',
        district: 'Арабкир',
        transport: 'bicycle',
        phone: '+37491123456',
        telegramUsername: 'vazgen',
        status: 'pending',
        level: 'novice',
        isFavourite: false,
        idSeen: false,
        hasSelfie: true,
        approvedAt: null,
      },
    ]);

    // The owner hears about it in the shop's own bot, with a way into the admin.
    expect(ctx.sent.buyer).toHaveLength(1);
    expect(ctx.sent.buyer[0]).toMatchObject({ chatId: TEST_ADMIN_CHAT, button: { url: 'https://shop.test/admin/couriers' } });
    expect(ctx.sent.buyer[0]!.text).toContain('Вазген Петросян, Арабкир\nВелосипед');

    // Anything written afterwards changes nothing.
    await says(COURIER, { text: 'Ну что там?' });
    expect(lastText()).toBe(COURIER_TEXTS.pending);
    expect(ctx.sent.buyer).toHaveLength(1);
  });

  it('takes the district from a button too', async () => {
    await says(COURIER, { text: '/start' });
    await says(COURIER, { text: 'Анна' });
    await says(COURIER, { text: 'Саркисян' });
    await webhook({ callback_query: { id: 'cb', data: 'd:0', from: { id: COURIER } } });
    expect(ctx.sent.courierAnswers).toEqual(['Кентрон']);
    expect(lastText()).toBe(COURIER_TEXTS.askTransport);

    // The same button pressed again is no longer a question the bot is asking.
    await webhook({ callback_query: { id: 'cb2', data: 'd:1', from: { id: COURIER } } });
    expect(ctx.sent.courierAnswers.at(-1)).toBe(COURIER_TEXTS.staleButton);
  });

  it('asks again for what it cannot use', async () => {
    await says(COURIER, { text: '/start' });
    await says(COURIER, { text: '12345' });
    expect(lastText()).toBe(COURIER_TEXTS.badName);
    await says(COURIER, { text: 'x'.repeat(41) });
    expect(lastText()).toBe(COURIER_TEXTS.badName);
    // A command repeats the question.
    await says(COURIER, { text: '/start' });
    expect(lastText()).toBe(COURIER_TEXTS.askFirstName);

    await says(COURIER, { text: 'Жан-Поль' });
    await says(COURIER, { text: "О'Нил" });
    await says(COURIER, { text: 'Х' });
    expect(lastText()).toBe(COURIER_TEXTS.badDistrict);
    await says(COURIER, { text: 'Абовян' });

    // The transport is one of the buttons: typed words and made-up buttons are not an answer.
    await says(COURIER, { text: 'на машине' });
    expect(ctx.sent.courier.at(-1)).toMatchObject({ text: COURIER_TEXTS.badTransport });
    expect(ctx.sent.courier.at(-1)?.keyboard).toHaveLength(5);
    await presses(COURIER, 't:helicopter');
    expect(ctx.sent.courierAnswers.at(-1)).toBe(COURIER_TEXTS.staleButton);
    // A district button is not an answer to it either.
    await presses(COURIER, 'd:0');
    expect(ctx.sent.courierAnswers.at(-1)).toBe(COURIER_TEXTS.staleButton);
    await presses(COURIER, 't:car');
    expect(lastText()).toBe(COURIER_TEXTS.askSelfie);

    // Words where a photo is wanted, then a "photo" that is not a picture.
    await says(COURIER, { text: 'вот фото' });
    expect(lastText()).toBe(COURIER_TEXTS.badSelfie);
    ctx.courierFiles.set('broken', Buffer.from('not an image'));
    await says(COURIER, { photo: [{ file_id: 'broken' }] });
    expect(lastText()).toBe(COURIER_TEXTS.selfieFailed);
    await says(COURIER, { photo: [{ file_id: 'never-arrived' }] });
    expect(lastText()).toBe(COURIER_TEXTS.selfieFailed);
  });

  it("refuses a phone number that is not the account's own", async () => {
    ctx.courierFiles.set('selfie-file', photo);
    await says(COURIER, { text: '/start' });
    await says(COURIER, { text: 'Вазген' });
    await says(COURIER, { text: 'Петросян' });
    await says(COURIER, { text: 'Арабкир' });
    await presses(COURIER, 't:foot');
    await says(COURIER, { photo: [{ file_id: 'selfie-file' }] });

    // Somebody else's contact from the address book, a typed number, a contact without an account.
    await says(COURIER, { contact: { phone_number: '37499000000', user_id: 777 } });
    expect(lastText()).toBe(COURIER_TEXTS.badPhone);
    await says(COURIER, { text: '+374 91 123456' });
    expect(lastText()).toBe(COURIER_TEXTS.badPhone);
    await says(COURIER, { contact: { phone_number: '37499000000' } });
    expect(lastText()).toBe(COURIER_TEXTS.badPhone);
    expect(await couriers()).toEqual([]);
  });

  it('starts over with /restart, before and after applying', async () => {
    await apply();
    expect(await couriers()).toHaveLength(1);

    await says(COURIER, { text: '/restart' });
    expect(ctx.sent.courier.at(-1)).toMatchObject({ text: COURIER_TEXTS.askFirstName, contactButton: null });
    expect(await couriers()).toEqual([]);

    await apply(COURIER, 'Ваган');
    expect(await couriers()).toMatchObject([{ firstName: 'Ваган', status: 'pending', hasSelfie: true }]);
  });

  it('listens only to the account itself, in its private chat', async () => {
    await webhook({ message: { text: '/start', chat: { id: -100, type: 'group' }, from: { id: COURIER } } });
    await webhook({ message: { text: '/start', chat: { id: COURIER, type: 'private' }, from: { id: 999 } } });
    await webhook({ message: { text: '/start', chat: { id: COURIER, type: 'private' } } });
    await webhook({});
    expect(ctx.sent.courier).toEqual([]);
  });

  it('accepts updates only with the secret Telegram was given', async () => {
    expect((await says(COURIER, { text: '/start' })).statusCode).toBe(200);
    const wrong = await webhook({ message: { text: '/start', chat: { id: 1, type: 'private' }, from: { id: 1 } } }, 'guess');
    expect(wrong.statusCode).toBe(403);
    expect(ctx.sent.courier.every((m) => m.chatId === COURIER)).toBe(true);
  });

  it('has no webhook while the delivery bot is not connected', async () => {
    const app = await ctx.buildApp({ courierBot: null });
    const response = await app.inject({
      method: 'POST',
      url: '/api/telegram/courier-webhook',
      headers: { 'x-telegram-bot-api-secret-token': TEST_COURIER_WEBHOOK_SECRET },
      payload: {},
    });
    expect(response.statusCode).toBe(404);
  });
});

describe('«Курьеры» in the admin', () => {
  const patch = (id: number, payload: Record<string, unknown>) => asAdmin({ method: 'PATCH', url: `/api/admin/couriers/${id}`, payload });

  it('approves a courier and tells him, once', async () => {
    await apply();
    const [courier] = await couriers();
    ctx.sent.courier.length = 0;

    const approved = await patch(courier!.id, { status: 'approved' });
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({ status: 'approved' });
    expect(approved.json().approvedAt).not.toBeNull();
    expect(ctx.sent.courier).toEqual([{ chatId: COURIER, text: COURIER_TEXTS.nowApproved, keyboard: undefined }]);

    // Approving again is not news.
    await patch(courier!.id, { status: 'approved' });
    expect(ctx.sent.courier).toHaveLength(1);

    await says(COURIER, { text: 'привет' });
    expect(lastText()).toBe(COURIER_TEXTS.approved);
  });

  it('blocks and unblocks; a blocked courier cannot start over', async () => {
    await apply();
    const [courier] = await couriers();
    await patch(courier!.id, { status: 'approved' });
    const firstApproval = (await couriers())[0]!.approvedAt;
    ctx.sent.courier.length = 0;

    expect((await patch(courier!.id, { status: 'blocked' })).json()).toMatchObject({ status: 'blocked' });
    expect(lastText()).toBe(COURIER_TEXTS.blocked);

    await says(COURIER, { text: '/restart' });
    expect(lastText()).toBe(COURIER_TEXTS.blocked);
    expect(await couriers()).toMatchObject([{ status: 'blocked', firstName: 'Вазген' }]);

    expect((await patch(courier!.id, { status: 'approved' })).json()).toMatchObject({ status: 'approved', approvedAt: firstApproval });
    expect(lastText()).toBe(COURIER_TEXTS.nowApproved);
  });

  it("keeps the owner's note, level, transport, favourite and «документ видел» without a word to the courier", async () => {
    await apply();
    const [courier] = await couriers();
    ctx.sent.courier.length = 0;

    const saved = await patch(courier!.id, { note: '  Вежливый, на велосипеде ', level: 'trusted', transport: 'car', isFavourite: true, idSeen: true });
    expect(saved.json()).toMatchObject({ ownerNote: 'Вежливый, на велосипеде', level: 'trusted', transport: 'car', isFavourite: true, idSeen: true, status: 'pending' });
    expect((await patch(courier!.id, { note: '' })).json()).toMatchObject({ ownerNote: null, level: 'trusted' });
    expect(ctx.sent.courier).toEqual([]);
  });

  it.each([
    ['nothing', {}],
    ['an unknown status', { status: 'registering' }],
    ['an unknown level', { level: 'boss' }],
    ['an unknown transport', { transport: 'helicopter' }],
    ['a note that is too long', { note: 'x'.repeat(2001) }],
  ])('refuses %s', async (_name, payload) => {
    await apply();
    const [courier] = await couriers();
    expect((await patch(courier!.id, payload)).statusCode).toBe(400);
  });

  it('shows the selfie to the owner only, made small', async () => {
    await apply();
    const [courier] = await couriers();
    const url = `/api/admin/couriers/${courier!.id}/selfie`;

    expect((await ctx.app.inject({ url })).statusCode).toBe(401);

    const response = await asAdmin({ url });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/webp');
    expect(response.headers['cache-control']).toBe('private, no-store');
    const meta = await sharp(response.rawPayload).metadata();
    expect(meta).toMatchObject({ format: 'webp', width: 640, height: 480 });

    expect((await asAdmin({ url: '/api/admin/couriers/999/selfie' })).statusCode).toBe(404);
  });

  it('deletes a courier with his selfie; the account may apply again', async () => {
    await apply();
    const [courier] = await couriers();

    expect((await asAdmin({ method: 'DELETE', url: `/api/admin/couriers/${courier!.id}` })).statusCode).toBe(200);
    expect((await asAdmin({ method: 'DELETE', url: `/api/admin/couriers/${courier!.id}` })).statusCode).toBe(404);
    expect(await couriers()).toEqual([]);
    expect((await asAdmin({ url: `/api/admin/couriers/${courier!.id}/selfie` })).statusCode).toBe(404);

    ctx.sent.courier.length = 0;
    await says(COURIER, { text: '/start' });
    expect(ctx.sent.courier.map((m) => m.text)).toEqual([COURIER_TEXTS.welcome, COURIER_TEXTS.askFirstName]);
  });

  it('cannot change someone who is still filling in the application', async () => {
    await says(COURIER, { text: '/start' });
    expect((await patch(1, { status: 'approved' })).statusCode).toBe(404);
  });

  it('needs the admin session', async () => {
    await apply();
    expect((await ctx.app.inject({ url: '/api/admin/couriers' })).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: 'PATCH', url: '/api/admin/couriers/1', payload: { status: 'approved' } })).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: 'DELETE', url: '/api/admin/couriers/1' })).statusCode).toBe(401);
  });

  it('works without the delivery bot: the change is saved, nobody is written to', async () => {
    await apply();
    const app = await ctx.buildApp({ courierBot: null });
    const response = await app.inject({ method: 'PATCH', url: '/api/admin/couriers/1', payload: { status: 'approved' }, headers: { cookie: adminCookie() } });
    expect(response.json()).toMatchObject({ status: 'approved' });
  });
});
