// The real API (apps/api). In development Vite proxies /api to it; in production nginx does.

import type { DeliveryPricing, DeliveryQuote, GeoPoint } from '@alyosha/shared';
import type {
  Category,
  CustomOrderInput,
  NewsPost,
  OrderInput,
  Product,
  PromoCheckResult,
  Settings,
  SoldCount,
  SubmitCustomOrderResult,
  SubmitOrderResult,
} from '../types';

const BASE = import.meta.env.VITE_API_URL ?? '';

async function get<T>(path: string): Promise<T> {
  // A plain GET, so it can reuse the answer index.html already asked the browser to preload.
  const response = await fetch(BASE + path);
  if (!response.ok) throw new Error(`GET ${path} failed: ${response.status}`);
  return (await response.json()) as T;
}

function post(path: string, body: unknown): Promise<Response> {
  return fetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
}

export function getProducts(): Promise<Product[]> {
  return get<Product[]>('/api/products');
}

export function getCategories(): Promise<Category[]> {
  return get<Category[]>('/api/categories');
}

/** «Продано пельменей» at the top of the site. */
export function getSoldCount(): Promise<SoldCount> {
  return get<SoldCount>('/api/sold');
}

export function getSettings(): Promise<Settings> {
  return get<Settings>('/api/settings');
}

/** Published news, newest first; `limit` for the home page's block. */
export function getNews(limit?: number): Promise<NewsPost[]> {
  return get<NewsPost[]>(limit ? `/api/news?limit=${limit}` : '/api/news');
}

/** One post, or null when there is no such post (or it was hidden). */
export async function getNewsPost(id: number): Promise<NewsPost | null> {
  const response = await fetch(`${BASE}/api/news/${id}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GET /api/news/${id} failed: ${response.status}`);
  return (await response.json()) as NewsPost;
}

/** What a promo code takes off these goods. The order checks the code again when it is placed. */
export async function checkPromoCode(code: string, items: { productId: number; qty: number }[]): Promise<PromoCheckResult> {
  const response = await post('/api/promo-codes/check', { code, items });
  if (response.status === 429) return { ok: false, error: 'rate_limited' };
  if (response.status === 400) return { ok: false, error: 'invalid' };
  if (!response.ok) throw new Error(`POST /api/promo-codes/check failed: ${response.status}`);
  return (await response.json()) as PromoCheckResult;
}

/** The shop's delivery bands; none when delivery is not priced by distance. */
export function getDeliveryPricing(): Promise<DeliveryPricing> {
  return get<DeliveryPricing>('/api/delivery-pricing');
}

/** How far a point is from the shop by road and what delivery there costs. The order measures again. */
export async function quoteDelivery(point: GeoPoint): Promise<DeliveryQuote> {
  const response = await post('/api/delivery-quote', point);
  if (!response.ok) throw new Error(`POST /api/delivery-quote failed: ${response.status}`);
  return (await response.json()) as DeliveryQuote;
}

export async function submitOrder(input: OrderInput): Promise<SubmitOrderResult> {
  const response = await post('/api/orders', input);
  // 201 accepted, 409 not enough stock or a promo code that stopped working: both carry a SubmitOrderResult body.
  if (response.status === 201 || response.status === 409) {
    return (await response.json()) as SubmitOrderResult;
  }
  if (response.status === 429) return { ok: false, error: 'rate_limited' };
  if (response.status === 400) return { ok: false, error: 'invalid' };
  throw new Error(`POST /api/orders failed: ${response.status}`);
}

export async function submitCustomOrder(input: CustomOrderInput): Promise<SubmitCustomOrderResult> {
  const response = await post('/api/custom-orders', input);
  if (response.status === 201) return (await response.json()) as SubmitCustomOrderResult;
  if (response.status === 429) return { ok: false, error: 'rate_limited' };
  if (response.status === 409) return { ok: false, error: 'unavailable' };
  if (response.status === 400) return { ok: false, error: 'invalid' };
  throw new Error(`POST /api/custom-orders failed: ${response.status}`);
}
