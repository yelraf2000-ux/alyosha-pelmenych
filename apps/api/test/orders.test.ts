import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { formatOrderMessage } from '../src/notify';
import { editOrder, getOrder, getToday, listRecipeOrders, removeOrderRecipe, saveOrderRecipe, setOrderNote, setRecipePrice } from '../src/services/admin-orders';
import { addProduct, countRows, createTestContext, orderBody, postOrder, stockOf, type TestContext } from './helpers';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});
beforeEach(async () => {
  await ctx.reset();
});
afterAll(async () => {
  await ctx.close();
});

describe('stock is never oversold (SPEC §12)', () => {
  it('lets only one of two simultaneous orders for the last item succeed', async () => {
    const id = await addProduct(ctx.db, { stockQty: 1 });

    const responses = await Promise.all([
      postOrder(ctx.app, orderBody([{ productId: id, qty: 1 }])),
      postOrder(ctx.app, orderBody([{ productId: id, qty: 1 }])),
    ]);

    expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 409]);

    const rejected = responses.find((r) => r.statusCode === 409)!.json();
    expect(rejected).toMatchObject({
      ok: false,
      error: 'insufficient_stock',
      shortages: [{ productId: id, available: 0 }],
    });

    expect(await stockOf(ctx.db, id)).toBe(0);
    expect(await countRows(ctx.db, 'orders')).toBe(1);
    expect(await countRows(ctx.db, 'order_items')).toBe(1);
  });

  it('sells exactly the stock when many buyers order at once', async () => {
    const id = await addProduct(ctx.db, { stockQty: 5 });

    const responses = await Promise.all(
      Array.from({ length: 25 }, () => postOrder(ctx.app, orderBody([{ productId: id, qty: 1 }]))),
    );

    expect(responses.filter((r) => r.statusCode === 201)).toHaveLength(5);
    expect(responses.filter((r) => r.statusCode === 409)).toHaveLength(20);
    expect(await stockOf(ctx.db, id)).toBe(0);
    expect(await countRows(ctx.db, 'orders')).toBe(5);
  });

  it('does not deadlock when orders list the same products in opposite order', async () => {
    const a = await addProduct(ctx.db, { stockQty: 100 });
    const b = await addProduct(ctx.db, { stockQty: 100 });

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        postOrder(
          ctx.app,
          orderBody(
            i % 2 === 0
              ? [
                  { productId: a, qty: 1 },
                  { productId: b, qty: 2 },
                ]
              : [
                  { productId: b, qty: 2 },
                  { productId: a, qty: 1 },
                ],
          ),
        ),
      ),
    );

    expect(responses.every((r) => r.statusCode === 201)).toBe(true);
    expect(await stockOf(ctx.db, a)).toBe(80);
    expect(await stockOf(ctx.db, b)).toBe(60);
  });

  it('changes nothing when any one item is short', async () => {
    const plenty = await addProduct(ctx.db, { stockQty: 10 });
    const scarce = await addProduct(ctx.db, { stockQty: 2, name: 'Манты' });

    const response = await postOrder(
      ctx.app,
      orderBody([
        { productId: plenty, qty: 3 },
        { productId: scarce, qty: 5 },
      ]),
    );

    expect(response.statusCode).toBe(409);
    expect(response.json().shortages).toEqual([{ productId: scarce, name: 'Манты', available: 2 }]);
    expect(await stockOf(ctx.db, plenty)).toBe(10);
    expect(await stockOf(ctx.db, scarce)).toBe(2);
    expect(await countRows(ctx.db, 'orders')).toBe(0);
  });

  it('counts the same product listed twice as one line', async () => {
    const id = await addProduct(ctx.db, { stockQty: 3 });

    const response = await postOrder(
      ctx.app,
      orderBody([
        { productId: id, qty: 2 },
        { productId: id, qty: 2 },
      ]),
    );

    expect(response.statusCode).toBe(409);
    expect(await stockOf(ctx.db, id)).toBe(3);
  });

  it('refuses inactive and unknown products', async () => {
    const hidden = await addProduct(ctx.db, { stockQty: 10, isActive: false });

    expect((await postOrder(ctx.app, orderBody([{ productId: hidden, qty: 1 }]))).statusCode).toBe(409);
    expect((await postOrder(ctx.app, orderBody([{ productId: 99999, qty: 1 }]))).statusCode).toBe(409);
    expect(await stockOf(ctx.db, hidden)).toBe(10);
    expect(await countRows(ctx.db, 'orders')).toBe(0);
  });

  it('is also guarded by the database itself', async () => {
    const id = await addProduct(ctx.db, { stockQty: 1 });
    await expect(ctx.db.execute(sql`UPDATE products SET stock_qty = stock_qty - 2 WHERE id = ${id}`)).rejects.toThrow();
    expect(await stockOf(ctx.db, id)).toBe(1);
  });
});

describe('order contents', () => {
  it('decrements stock, snapshots name and price, and numbers the order', async () => {
    const id = await addProduct(ctx.db, { stockQty: 10, priceAmd: 2400, name: 'Пельмени домашние' });

    const response = await postOrder(ctx.app, orderBody([{ productId: id, qty: 3 }]));
    expect(response.statusCode).toBe(201);
    expect(response.json().order).toEqual({
      publicNumber: 'A-0001',
      items: [{ productId: id, name: 'Пельмени домашние', priceAmd: 2400, qty: 3, preorderQty: 0 }],
      recipes: [],
      itemsTotalAmd: 7200,
      discountAmd: 0,
      promoCode: null,
      deliveryFeeAmd: 0,
      deliveryExtra: false,
      totalAmd: 7200,
      deliveryMethod: 'pickup',
      isPreorder: false,
      deliveryAddress: null,
      deliveryDetails: null,
      telegramLink: expect.stringMatching(/^https:\/\/t\.me\/test_shop_bot\?start=o[\w-]{22}$/),
      telegramLinked: false,
      // A pickup order: nobody to tell a code to.
      deliveryCode: null,
    });
    expect(await stockOf(ctx.db, id)).toBe(7);

    // A later price or name change must not rewrite the order.
    await ctx.db.execute(sql`UPDATE products SET price_amd = 9999, name = 'Другое' WHERE id = ${id}`);
    const stored = await ctx.db.execute(sql`SELECT product_name_snapshot, price_amd_snapshot, qty FROM order_items`);
    expect(stored.rows).toEqual([{ product_name_snapshot: 'Пельмени домашние', price_amd_snapshot: 2400, qty: 3 }]);

    const second = await postOrder(ctx.app, orderBody([{ productId: id, qty: 1 }]));
    expect(second.json().order.publicNumber).toBe('A-0002');
  });

  it('charges the courier fee below the free-delivery threshold and nothing above it', async () => {
    const id = await addProduct(ctx.db, { stockQty: 50, priceAmd: 2000 });
    const courier = { deliveryMethod: 'courier' as const, deliveryAddress: 'ул. Тестовая, 1' };

    const small = await postOrder(ctx.app, orderBody([{ productId: id, qty: 4 }], courier));
    expect(small.json().order).toMatchObject({ itemsTotalAmd: 8000, deliveryFeeAmd: 1000, totalAmd: 9000 });

    const large = await postOrder(ctx.app, orderBody([{ productId: id, qty: 5 }], courier));
    expect(large.json().order).toMatchObject({ itemsTotalAmd: 10000, deliveryFeeAmd: 0, totalAmd: 10000 });
  });

  it('leaves delivery out of the total, marked as paid separately, when the shop has no fixed courier fee', async () => {
    await ctx.db.execute(sql`UPDATE settings SET value = '0' WHERE key = 'courier_fee_amd'`);
    const id = await addProduct(ctx.db, { stockQty: 50, priceAmd: 2000 });
    const courier = { deliveryMethod: 'courier' as const, deliveryAddress: 'ул. Тестовая, 1' };

    const small = await postOrder(ctx.app, orderBody([{ productId: id, qty: 4 }], courier));
    expect(small.json().order).toMatchObject({ deliveryFeeAmd: 0, deliveryExtra: true, totalAmd: 8000 });
    // The owner's message says so too, so he does not read the total as the whole sum.
    const newest = await ctx.db.execute<{ id: number }>(sql`SELECT max(id)::int AS id FROM orders`);
    const message = formatOrderMessage((await getOrder(ctx.db, newest.rows[0]!.id))!);
    expect(message).toContain('Курьер: доставка оплачивается отдельно');
    expect(message).toMatch(/Итого: 8.000.֏ [+] доставка/);

    // Above the threshold delivery is simply free, and so is pickup at any sum.
    const large = await postOrder(ctx.app, orderBody([{ productId: id, qty: 5 }], courier));
    expect(large.json().order).toMatchObject({ deliveryFeeAmd: 0, deliveryExtra: false, totalAmd: 10000 });
    const pickup = await postOrder(ctx.app, orderBody([{ productId: id, qty: 1 }]));
    expect(pickup.json().order).toMatchObject({ deliveryFeeAmd: 0, deliveryExtra: false, totalAmd: 2000 });

    const stored = await ctx.db.execute(sql`SELECT delivery_extra FROM orders ORDER BY id`);
    expect(stored.rows.map((row) => row.delivery_extra)).toEqual([true, false, false]);
  });

  it('stores the customer with a normalised phone and Telegram name', async () => {
    const id = await addProduct(ctx.db);

    await postOrder(
      ctx.app,
      orderBody([{ productId: id, qty: 1 }], {
        customerName: '  Анна ',
        customerPhone: '091 12-34-56',
        customerTelegram: '@anna_test',
        comment: ' позвоните вечером ',
      }),
    );

    const stored = await ctx.db.execute(
      sql`SELECT customer_name, customer_phone, customer_telegram, comment, status FROM orders`,
    );
    expect(stored.rows).toEqual([
      {
        customer_name: 'Анна',
        customer_phone: '+37491123456',
        customer_telegram: 'anna_test',
        comment: 'позвоните вечером',
        status: 'new',
      },
    ]);
  });

  it('tells the owner about every accepted order and only those', async () => {
    const id = await addProduct(ctx.db, { stockQty: 1 });

    await postOrder(ctx.app, orderBody([{ productId: id, qty: 1 }]));
    await postOrder(ctx.app, orderBody([{ productId: id, qty: 1 }]));

    expect(ctx.sent.orders).toEqual(['A-0001']);
  });
});

describe('validation', () => {
  it.each([
    ['a bad phone', { customerPhone: '12345' }],
    ['a missing name', { customerName: ' ' }],
    ['courier without an address', { deliveryMethod: 'courier' as const, deliveryAddress: ' ' }],
    ['a bad Telegram name', { customerTelegram: 'a b' }],
    ['a filled honeypot', { website: 'http://spam.example' }],
  ])('rejects %s', async (_label, overrides) => {
    const id = await addProduct(ctx.db);

    const response = await postOrder(ctx.app, orderBody([{ productId: id, qty: 1 }], overrides));

    expect(response.statusCode).toBe(400);
    expect(await stockOf(ctx.db, id)).toBe(10);
    expect(await countRows(ctx.db, 'orders')).toBe(0);
  });

  it.each([
    ['an empty cart', []],
    ['a zero quantity', [{ productId: 1, qty: 0 }]],
    ['a fractional quantity', [{ productId: 1, qty: 1.5 }]],
    ['a negative quantity', [{ productId: 1, qty: -3 }]],
  ])('rejects %s', async (_label, items) => {
    expect((await postOrder(ctx.app, orderBody(items))).statusCode).toBe(400);
  });

  it('rejects a body that is not an order', async () => {
    expect((await postOrder(ctx.app, { hello: 'world' })).statusCode).toBe(400);
  });
});

describe('catalog', () => {
  it('lists active products in sort order and the settings', async () => {
    await addProduct(ctx.db, { name: 'Вторые', sortOrder: 20 });
    await addProduct(ctx.db, { name: 'Скрытые', sortOrder: 5, isActive: false });
    await addProduct(ctx.db, { name: 'Первые', sortOrder: 10 });

    const list = (await ctx.app.inject({ url: '/api/products' })).json();
    expect(list.map((p: { name: string }) => p.name)).toEqual(['Первые', 'Вторые']);

    const settings = (await ctx.app.inject({ url: '/api/settings' })).json();
    expect(settings).toMatchObject({ courierFeeAmd: 1000, freeDeliveryFromAmd: 10000, aboutText: '' });
  });
});

describe('«Свой рецепт» as an order', () => {
  const recipe = { recipeName: 'Пельмени Рафа', base: 'Куриное бедро', modifiers: [], spices: [], weightGrams: 2500 };
  const courier = { deliveryMethod: 'courier', deliveryAddress: 'ул. Абовяна, 1' } as const;

  it('takes a recipe alone with an address and delivery, like any order', async () => {
    const response = await postOrder(ctx.app, orderBody([], { ...courier, recipe }));
    expect(response.statusCode).toBe(201);
    const { order } = response.json();
    expect(order).toMatchObject({
      items: [],
      recipes: [{ ...recipe, priceAmd: null }],
      itemsTotalAmd: 0,
      deliveryFeeAmd: 1000,
      totalAmd: 1000,
      deliveryMethod: 'courier',
      deliveryAddress: 'ул. Абовяна, 1',
    });
    expect(order.deliveryCode).toMatch(/^\d{4}$/);
    expect(await countRows(ctx.db, 'order_recipes')).toBe(1);
    expect(await countRows(ctx.db, 'order_items')).toBe(0);

    const [{ id }] = (await ctx.db.execute(sql`select id from orders`)).rows as { id: number }[];
    const placed = (await getOrder(ctx.db, id!))!;
    expect(placed).toMatchObject({ recipeName: 'Пельмени Рафа', itemsCount: 0, recipes: [{ base: 'Куриное бедро', priceAmd: null }] });
    const message = formatOrderMessage(placed);
    expect(message).toContain('Свой рецепт «Пельмени Рафа», 2,5 кг — цена не названа');
    expect(message).toMatch(/Итого: 1\s000\s֏ \+ рецепт/);
  });

  it('takes a recipe together with goods; the goods take stock as usual', async () => {
    const id = await addProduct(ctx.db, { stockQty: 5, priceAmd: 2000 });
    const response = await postOrder(ctx.app, orderBody([{ productId: id, qty: 2 }], { recipe }));
    expect(response.statusCode).toBe(201);
    expect(response.json().order).toMatchObject({ itemsTotalAmd: 4000, totalAmd: 4000, recipes: [{ recipeName: 'Пельмени Рафа' }] });
    expect(await stockOf(ctx.db, id)).toBe(3);
    // The owner's «Сколько нужно отдать» lists the recipe next to the goods.
    expect(await getToday(ctx.db)).toMatchObject({ totals: [{ qty: 2 }], recipes: [{ recipeName: 'Пельмени Рафа', weightGrams: 2500 }] });
    // …and the «Рецепты» page lists the order.
    expect(await listRecipeOrders(ctx.db)).toMatchObject([{ publicNumber: 'A-0001', status: 'new', ownerNote: null, recipe: { recipeName: 'Пельмени Рафа', base: 'Куриное бедро', priceAmd: null } }]);
    // The owner's note on the order shows on that card too.
    const [{ id: orderId }] = (await ctx.db.execute(sql`select id from orders`)).rows as { id: number }[];
    await setOrderNote(ctx.db, orderId!, 'позвонить после 18:00');
    expect(await listRecipeOrders(ctx.db)).toMatchObject([{ ownerNote: 'позвонить после 18:00' }]);
  });

  it('refuses a recipe with something the shop does not offer, and an order with nothing in it', async () => {
    const gone = await postOrder(ctx.app, orderBody([], { recipe: { ...recipe, base: 'Оленина' } }));
    expect(gone.statusCode).toBe(409);
    expect(gone.json()).toEqual({ ok: false, error: 'recipe_unavailable' });
    expect((await postOrder(ctx.app, orderBody([]))).statusCode).toBe(400);
    expect(await countRows(ctx.db, 'orders')).toBe(0);
  });

  it('adds the price the owner names to the sums, and delivery becomes free past the threshold', async () => {
    const product = await addProduct(ctx.db, { stockQty: 5, priceAmd: 2000 });
    await postOrder(ctx.app, orderBody([{ productId: product, qty: 1 }], { ...courier, recipe }));
    const [{ id }] = (await ctx.db.execute(sql`select id from orders`)).rows as { id: number }[];

    const recipeId = (await getOrder(ctx.db, id!))!.recipes[0]!.id;
    const priced = (await setRecipePrice(ctx.db, id!, recipeId, 5000))!;
    expect(priced).toMatchObject({ itemsTotalAmd: 7000, deliveryFeeAmd: 1000, totalAmd: 8000, recipes: [{ priceAmd: 5000 }] });

    const large = (await setRecipePrice(ctx.db, id!, recipeId, 9000))!;
    expect(large).toMatchObject({ itemsTotalAmd: 11000, deliveryFeeAmd: 0, totalAmd: 11000 });

    // The goods may all go: the recipe stays an order by itself, and its price stays in the sums.
    const edited = await editOrder(ctx.db, id!, {
      customerName: 'Тест',
      customerPhone: '+37491123456',
      customerTelegram: null,
      comment: null,
      deliveryMethod: 'pickup',
      deliveryAddress: null,
      deliveryDetails: null,
      items: [],
    });
    expect(edited).toMatchObject({ ok: true, order: { items: [], itemsTotalAmd: 9000, totalAmd: 9000 } });
    expect(await stockOf(ctx.db, product)).toBe(5);

    const cleared = (await setRecipePrice(ctx.db, id!, recipeId, null))!;
    expect(cleared).toMatchObject({ itemsTotalAmd: 0, totalAmd: 0, recipes: [{ priceAmd: null }] });
  });

  it('keeps an order without a recipe from losing all its goods, and has no price to set on it', async () => {
    const product = await addProduct(ctx.db, { stockQty: 5 });
    await postOrder(ctx.app, orderBody([{ productId: product, qty: 1 }]));
    const [{ id }] = (await ctx.db.execute(sql`select id from orders`)).rows as { id: number }[];
    const edited = await editOrder(ctx.db, id!, {
      customerName: 'Тест',
      customerPhone: '+37491123456',
      customerTelegram: null,
      comment: null,
      deliveryMethod: 'pickup',
      deliveryAddress: null,
      deliveryDetails: null,
      items: [],
    });
    expect(edited).toEqual({ ok: false, error: 'empty' });
    expect(await setRecipePrice(ctx.db, id!, 1, 1000)).toBeNull();
  });

  it('takes several recipes in one order; each has its own price, and the owner can change, add and remove them', async () => {
    const second = { recipeName: 'Детские', base: 'Говядина', modifiers: [], spices: [], weightGrams: 2000 };
    const response = await postOrder(ctx.app, orderBody([], { recipes: [recipe, second] }));
    expect(response.statusCode).toBe(201);
    expect(response.json().order.recipes).toMatchObject([{ recipeName: 'Пельмени Рафа' }, { recipeName: 'Детские' }]);
    const [{ id }] = (await ctx.db.execute(sql`select id from orders`)).rows as { id: number }[];
    const placed = (await getOrder(ctx.db, id!))!;
    expect(placed.recipeName).toBe('Пельмени Рафа, Детские');
    const [first, other] = placed.recipes;
    const message = formatOrderMessage(placed);
    expect(message).toContain('Свой рецепт «Пельмени Рафа», 2,5 кг — цена не названа');
    expect(message).toContain('Свой рецепт «Детские», 2 кг — цена не названа');
    expect(await getToday(ctx.db)).toMatchObject({ recipes: [{ recipeName: 'Пельмени Рафа' }, { recipeName: 'Детские' }] });

    // One priced, one not: the sum has the first, and the total still says a recipe is to come.
    const priced = (await setRecipePrice(ctx.db, id!, first!.id, 5000))!;
    expect(priced).toMatchObject({ itemsTotalAmd: 5000, totalAmd: 5000, recipes: [{ priceAmd: 5000 }, { priceAmd: null }] });
    expect(formatOrderMessage(priced)).toMatch(/Итого: 5\s000\s֏ \+ рецепт/);
    const both = (await setRecipePrice(ctx.db, id!, other!.id, 3000))!;
    expect(both).toMatchObject({ itemsTotalAmd: 8000, totalAmd: 8000 });
    expect(formatOrderMessage(both)).not.toContain('+ рецепт');

    // The owner rewrites one: it keeps its price. What the site offers does not bind him.
    const changed = await saveOrderRecipe(ctx.db, id!, other!.id, { ...second, recipeName: 'Детские без соли', base: 'Индейка', weightGrams: 3000 });
    expect(changed).toMatchObject({ ok: true, order: { itemsTotalAmd: 8000, recipes: [{}, { recipeName: 'Детские без соли', base: 'Индейка', weightGrams: 3000, priceAmd: 3000 }] } });

    // One more, without a price yet.
    const added = await saveOrderRecipe(ctx.db, id!, null, { ...second, recipeName: 'Третий' });
    expect(added).toMatchObject({ ok: true, order: { recipes: [{}, {}, { recipeName: 'Третий', priceAmd: null }] } });
    expect(await saveOrderRecipe(ctx.db, id!, 999999, second)).toEqual({ ok: false, error: 'not_found' });

    // Removing takes its price out of the sums; the last thing in an order cannot go.
    const third = (added as { ok: true; order: { recipes: { id: number }[] } }).order.recipes[2]!.id;
    await removeOrderRecipe(ctx.db, id!, third);
    const fewer = await removeOrderRecipe(ctx.db, id!, first!.id);
    expect(fewer).toMatchObject({ ok: true, order: { itemsTotalAmd: 3000, totalAmd: 3000, recipes: [{ recipeName: 'Детские без соли' }] } });
    expect(await removeOrderRecipe(ctx.db, id!, other!.id)).toEqual({ ok: false, error: 'empty' });
    expect(await countRows(ctx.db, 'order_recipes')).toBe(1);
  });

  it('refuses more recipes than an order may carry', async () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ ...recipe, recipeName: `Рецепт ${i + 1}` }));
    expect((await postOrder(ctx.app, orderBody([], { recipes: many }))).statusCode).toBe(400);
    expect(await countRows(ctx.db, 'orders')).toBe(0);
  });
});
