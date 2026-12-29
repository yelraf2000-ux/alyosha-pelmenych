// Server-side validation of what the storefront sends (SPEC §6).

import { z } from 'zod';
import { geoPointSchema } from './delivery-pricing';
import {
  CUSTOM_MAX_GRAMS,
  CUSTOM_MIN_GRAMS,
  CUSTOM_NAME_MAX,
  CUSTOM_STEP_GRAMS,
  DELIVERY_METHODS,
  MAX_RECIPES_PER_ORDER,
  normalizePhone,
  normalizeTelegram,
} from './shop';

export const phoneSchema = z
  .string()
  .max(40)
  .transform((value, ctx) => {
    const phone = normalizePhone(value);
    if (!phone) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'invalid phone' });
      return z.NEVER;
    }
    return phone;
  });

export const telegramSchema = z
  .string()
  .max(40)
  .nullish()
  .transform((value, ctx) => {
    if (!value || !value.trim()) return null;
    const username = normalizeTelegram(value);
    if (!username) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'invalid telegram username' });
      return z.NEVER;
    }
    return username;
  });

export const optionalText = (max: number) =>
  z
    .string()
    .max(max)
    .nullish()
    .transform((value) => value?.trim() || null);

export const nameSchema = z.string().trim().min(2).max(80);

export const orderInputSchema = z
  .object({
    customerName: nameSchema,
    customerPhone: phoneSchema,
    customerTelegram: telegramSchema,
    comment: optionalText(500),
    deliveryMethod: z.enum(DELIVERY_METHODS),
    deliveryAddress: optionalText(200),
    deliveryDetails: optionalText(120),
    /** Where on the map the buyer put the pin; the shop measures the road to it itself. */
    deliveryPoint: geoPointSchema.nullish(),
    website: z.string().max(0).optional(),
    items: z
      .array(
        z.object({
          productId: z.number().int().positive(),
          qty: z.number().int().min(1).max(999),
        }),
      )
      .max(50),
    /** «Свой рецепт» ordered with the goods, or alone. */
    recipes: z.array(z.lazy(() => recipeSchema)).max(MAX_RECIPES_PER_ORDER).nullish(),
    /** One recipe, from a page loaded before several were allowed. */
    recipe: z.lazy(() => recipeSchema).nullish(),
    promoCode: z.string().trim().max(40).nullish(),
  })
  .superRefine((order, ctx) => {
    if (order.items.length === 0 && !order.recipe && !order.recipes?.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['items'], message: 'nothing ordered' });
    }
    if (order.deliveryMethod === 'courier' && !order.deliveryAddress) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['deliveryAddress'], message: 'address required for courier' });
    }
  });

export type ValidOrder = z.output<typeof orderInputSchema>;

const optionSchema = z.string().trim().min(1).max(80);

/**
 * A «Свой рецепт» request. Whether the chosen options are ones the shop offers is checked by the
 * API against its settings; here only the shape and the weight.
 */
const recipeShape = {
  recipeName: z.string().trim().min(1).max(CUSTOM_NAME_MAX),
  base: optionSchema,
  modifiers: z.array(optionSchema).max(40),
  spices: z.array(optionSchema).max(40),
  weightGrams: z
    .number()
    .int()
    .min(CUSTOM_MIN_GRAMS)
    .max(CUSTOM_MAX_GRAMS)
    .refine((grams) => grams % CUSTOM_STEP_GRAMS === 0, 'weight must be a whole number of steps'),
};

/** The recipe inside an order (see `orderInputSchema`). */
export const recipeSchema = z.object(recipeShape);

export const customOrderSchema = z.object({
  ...recipeShape,
  customerName: nameSchema,
  customerPhone: phoneSchema,
  customerTelegram: telegramSchema,
  comment: optionalText(500),
  website: z.string().max(0).optional(),
});

export type ValidCustomOrder = z.output<typeof customOrderSchema>;
