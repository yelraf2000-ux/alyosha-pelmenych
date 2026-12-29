// Client for the admin API (/api/admin/*). The session lives in an httpOnly cookie,
// so there is no token to keep here: the browser sends the cookie by itself.

import type {
  CourierHistory,
  AdminDeliveryPricing,
  AdminDeliveryPricingInput,
  AdminCategory,
  AdminCourier,
  AdminDelivery,
  DeliveryOfferInput,
  CourierPatch,
  AdminNewsPost,
  AdminCustomOrder,
  AdminRecipeOrder,
  RecipeInput,
  AdminOrder,
  AdminOrderSummary,
  AdminProduct,
  Expense,
  ExpenseInput,
  AdminPromoCode,
  NewsPostInput,
  OrderStats,
  OrderStatus,
  PromoCodeInput,
  SaveProductResult,
  Settings,
  StockShortage,
  TodayView,
} from '@alyosha/shared';

const BASE = (import.meta.env.VITE_API_URL ?? '') + '/api/admin';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly body: { fields?: string[]; shortages?: StockShortage[] } | null,
  ) {
    super(code);
  }
}

let onUnauthorized: (() => void) | null = null;

/** Called when any request finds the session gone (expired, or the password was changed). */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const isForm = body instanceof FormData;
  const response = await fetch(BASE + path, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined && !isForm ? { 'content-type': 'application/json' } : undefined,
    body: isForm ? body : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && path !== '/login') onUnauthorized?.();
    const code = (data as { error?: string } | null)?.error ?? 'error';
    throw new ApiError(response.status, code, data as ApiError['body']);
  }
  return data as T;
}

export type { NewsPostInput };

export type OrderEditInput = {
  customerName: string;
  customerPhone: string;
  customerTelegram: string | null;
  comment: string | null;
  deliveryMethod: 'pickup' | 'courier';
  deliveryAddress: string | null;
  deliveryDetails: string | null;
  items: { productId: number; qty: number }[];
};

export type ProductInput = {
  name: string;
  slug?: string;
  description: string;
  /** A category's slug. */
  category: string;
  priceAmd: number;
  weightLabel: string;
  /** Pieces in one pack; null when not filled in. Only the admin shows it. */
  piecesPerPack: number | null;
  /** Count its sales in «Продано пельменей» at the top of the site. */
  countInSold: boolean;
  stockQty: number;
  isNew: boolean;
  badges: string[];
  isActive: boolean;
};

export const adminApi = {
  me: () => request<{ ok: true }>('GET', '/me'),
  login: (password: string) => request<{ ok: true }>('POST', '/login', { password }),
  logout: () => request<{ ok: true }>('POST', '/logout'),
  /** The admin opened inside Telegram from the owner's own chat: Telegram's word for who opened it is the login. */
  telegramLogin: (initData: string) => request<{ ok: true }>('POST', '/telegram-login', { initData }),
  /** `token`: the secret from the link the bot sent for /password. */
  resetPassword: (token: string, password: string) => request<{ ok: true }>('POST', '/password-reset', { token, password }),

  today: () => request<TodayView>('GET', '/today'),

  products: () => request<AdminProduct[]>('GET', '/products'),
  product: (id: number) => request<AdminProduct>('GET', `/products/${id}`),
  createProduct: (input: ProductInput) => request<SaveProductResult>('POST', '/products', input),
  updateProduct: (id: number, patch: Partial<ProductInput>) =>
    request<SaveProductResult>('PATCH', `/products/${id}`, patch),
  deleteProduct: (id: number) => request<{ ok: true }>('DELETE', `/products/${id}`),
  reorderProducts: (ids: number[]) => request<AdminProduct[]>('POST', '/products/reorder', { ids }),
  uploadImage: (id: number, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<SaveProductResult>('POST', `/products/${id}/image`, form);
  },
  deleteImage: (id: number) => request<SaveProductResult>('DELETE', `/products/${id}/image`),
  /** The server converts the clip before it answers, so this can take a minute or two. */
  uploadVideo: (id: number, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<SaveProductResult>('POST', `/products/${id}/video`, form);
  },
  deleteVideo: (id: number) => request<SaveProductResult>('DELETE', `/products/${id}/video`),

  news: () => request<AdminNewsPost[]>('GET', '/news'),
  newsPost: (id: number) => request<AdminNewsPost>('GET', `/news/${id}`),
  createNewsPost: (input: NewsPostInput) => request<AdminNewsPost>('POST', '/news', input),
  updateNewsPost: (id: number, input: NewsPostInput) => request<AdminNewsPost>('PUT', `/news/${id}`, input),
  deleteNewsPost: (id: number) => request<{ ok: true }>('DELETE', `/news/${id}`),
  uploadNewsImage: (id: number, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<AdminNewsPost>('POST', `/news/${id}/image`, form);
  },
  deleteNewsImage: (id: number) => request<AdminNewsPost>('DELETE', `/news/${id}/image`),
  /** Converted before the server answers, like a product's video. */
  uploadNewsVideo: (id: number, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<AdminNewsPost>('POST', `/news/${id}/video`, form);
  },
  deleteNewsVideo: (id: number) => request<AdminNewsPost>('DELETE', `/news/${id}/video`),

  categories: () => request<AdminCategory[]>('GET', '/categories'),
  createCategory: (name: string) => request<AdminCategory>('POST', '/categories', { name }),
  renameCategory: (slug: string, name: string) =>
    request<AdminCategory>('PATCH', `/categories/${encodeURIComponent(slug)}`, { name }),
  deleteCategory: (slug: string) => request<{ ok: true }>('DELETE', `/categories/${encodeURIComponent(slug)}`),

  orders: (status: OrderStatus | undefined, offset: number) =>
    request<{ orders: AdminOrderSummary[]; hasMore: boolean }>(
      'GET',
      `/orders?offset=${offset}${status ? `&status=${status}` : ''}`,
    ),
  order: (id: number) => request<AdminOrder>('GET', `/orders/${id}`),
  /** Both dates as YYYY-MM-DD in the shop's time zone, both days included. */
  orderStats: (from: string, to: string) => request<OrderStats>('GET', `/orders/stats?from=${from}&to=${to}`),
  setOrderStatus: (id: number, status: OrderStatus) =>
    request<{ ok: true; order: AdminOrder }>('PATCH', `/orders/${id}`, { status }),
  editOrder: (id: number, input: OrderEditInput) => request<{ ok: true; order: AdminOrder }>('PUT', `/orders/${id}`, input),
  /** The price of one recipe in an order; null takes it away. The order's sums follow. */
  setRecipePrice: (id: number, recipeId: number, priceAmd: number | null) =>
    request<AdminOrder>('PUT', `/orders/${id}/recipes/${recipeId}/price`, { priceAmd }),
  /** Writes a recipe in an order: over the one named, or as one more (`recipeId` null). */
  saveOrderRecipe: (id: number, recipeId: number | null, recipe: RecipeInput) =>
    recipeId === null
      ? request<AdminOrder>('POST', `/orders/${id}/recipes`, recipe)
      : request<AdminOrder>('PUT', `/orders/${id}/recipes/${recipeId}`, recipe),
  removeOrderRecipe: (id: number, recipeId: number) => request<AdminOrder>('DELETE', `/orders/${id}/recipes/${recipeId}`),
  /** The owner's own note; empty takes it away. The buyer never sees it. */
  setOrderNote: (id: number, note: string) => request<AdminOrder>('PUT', `/orders/${id}/note`, { note }),
  /** For good: the order leaves the list and the statistics, and the buyer is told nothing. */
  deleteOrder: (id: number) => request<{ ok: true }>('DELETE', `/orders/${id}`),

  /** Sends the order out to couriers: to all of them, or to one. */
  offerDelivery: (id: number, input: DeliveryOfferInput) => request<AdminOrder>('POST', `/orders/${id}/delivery`, input),
  /** One more note from the shop; the courier who has the order gets it in the bot at once. */
  addDeliveryNote: (id: number, note: string) => request<AdminOrder>('POST', `/orders/${id}/delivery/notes`, { note }),
  /** Takes a note back, out of the courier's chat with the bot as well. */
  removeDeliveryNote: (id: number, noteId: number) => request<AdminOrder>('DELETE', `/orders/${id}/delivery/notes/${noteId}`),
  cancelDelivery: (id: number) => request<AdminOrder>('DELETE', `/orders/${id}/delivery`),
  /** Without the buyer's code; the order becomes «Выполнен». */
  completeDelivery: (id: number) => request<AdminOrder>('POST', `/orders/${id}/delivery/complete`),
  /** Everything on offer or on its way. */
  liveDeliveries: () => request<AdminDelivery[]>('GET', '/deliveries'),

  customOrders: () => request<AdminCustomOrder[]>('GET', '/custom-orders'),
  /** Orders that carry «Свой рецепт». */
  recipeOrders: () => request<AdminRecipeOrder[]>('GET', '/recipe-orders'),
  setCustomOrderStatus: (id: number, status: OrderStatus) =>
    request<AdminCustomOrder>('PATCH', `/custom-orders/${id}`, { status }),
  deleteCustomOrder: (id: number) => request<{ ok: true }>('DELETE', `/custom-orders/${id}`),
  /** The owner's own note; empty takes it away. The buyer never sees it. */
  setCustomOrderNote: (id: number, note: string) => request<AdminCustomOrder>('PUT', `/custom-orders/${id}/note`, { note }),
  /** null takes the price away again. */
  setCustomOrderPrice: (id: number, priceAmd: number | null) =>
    request<AdminCustomOrder>('PUT', `/custom-orders/${id}/price`, { priceAmd }),

  /** The delivery bands and the shop's point. `roadsReady`: the server can measure a road. */
  deliveryPricing: () => request<AdminDeliveryPricing>('GET', '/delivery-pricing'),
  saveDeliveryPricing: (pricing: AdminDeliveryPricingInput) => request<AdminDeliveryPricing>('PUT', '/delivery-pricing', pricing),

  couriers: () => request<AdminCourier[]>('GET', '/couriers'),
  /** The orders one courier took and the payouts he got. */
  courierHistory: (id: number) => request<CourierHistory>('GET', `/couriers/${id}/history`),
  /** A change of status is told to the courier by the delivery bot; nothing else is. */
  updateCourier: (id: number, patch: CourierPatch) => request<AdminCourier>('PATCH', `/couriers/${id}`, patch),
  /** For good, the selfie with it. */
  deleteCourier: (id: number) => request<{ ok: true }>('DELETE', `/couriers/${id}`),
  /** He was paid everything he was owed; the delivery bot tells him the sum. */
  payCourier: (id: number) => request<{ ok: true; paidAmd: number }>('POST', `/couriers/${id}/pay`),
  /** Served only to the signed-in owner. */
  courierSelfieUrl: (id: number) => `${BASE}/couriers/${id}/selfie`,

  expenses: () => request<Expense[]>('GET', '/expenses'),
  createExpense: (input: ExpenseInput) => request<Expense>('POST', '/expenses', input),
  updateExpense: (id: number, input: ExpenseInput) => request<Expense>('PUT', `/expenses/${id}`, input),
  deleteExpense: (id: number) => request<{ ok: true }>('DELETE', `/expenses/${id}`),

  promoCodes: () => request<AdminPromoCode[]>('GET', '/promo-codes'),
  createPromoCode: (input: PromoCodeInput) => request<AdminPromoCode>('POST', '/promo-codes', input),
  updatePromoCode: (id: number, input: PromoCodeInput) => request<AdminPromoCode>('PUT', `/promo-codes/${id}`, input),
  deletePromoCode: (id: number) => request<{ ok: true }>('DELETE', `/promo-codes/${id}`),

  settings: () => request<Settings>('GET', '/settings'),
  saveSettings: (settings: Settings) => request<Settings>('PUT', '/settings', settings),
};
