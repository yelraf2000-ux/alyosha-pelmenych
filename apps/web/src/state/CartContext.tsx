import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { MAX_RECIPES_PER_ORDER, orderableQty } from '@alyosha/shared';
import { t } from '../i18n';
import type { Product, RecipeInput } from '../types';
import { useShop } from './ShopContext';

const CART_KEY = 'ap_cart_v1';
/** One recipe, as the cart kept it before it could hold several. Read once, then left behind. */
const OLD_RECIPE_KEY = 'ap_cart_recipe_v1';
const RECIPES_KEY = 'ap_cart_recipes_v2';

interface StoredLine {
  productId: number;
  qty: number;
}

export interface CartLine {
  product: Product;
  qty: number;
  lineTotal: number;
}

interface CartState {
  lines: CartLine[];
  count: number;
  subtotal: number;
  /** «Свой рецепт» waiting to be ordered, with the goods or alone: a few at most. None has a price yet. */
  recipes: RecipeInput[];
  /** No room for one more recipe in this order. */
  recipesFull: boolean;
  /** Puts a recipe in the cart: over the one at `index`, or as one more. */
  saveRecipe: (recipe: RecipeInput, index?: number | null) => void;
  removeRecipe: (index: number) => void;
  /** Nothing to order: no goods and no recipe. */
  isEmpty: boolean;
  notice: string | null;
  qtyOf: (productId: number) => number;
  /** Adds up to `qty`, never more than is in stock. */
  add: (productId: number, qty: number) => void;
  setQty: (productId: number, qty: number) => void;
  remove: (productId: number) => void;
  clear: () => void;
  dismissNotice: () => void;
}

const CartContext = createContext<CartState | null>(null);

function loadCart(): StoredLine[] {
  try {
    const raw = localStorage.getItem(CART_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (line): line is StoredLine =>
        typeof line === 'object' &&
        line !== null &&
        Number.isInteger((line as StoredLine).productId) &&
        Number.isInteger((line as StoredLine).qty) &&
        (line as StoredLine).qty > 0,
    );
  } catch {
    return [];
  }
}

function isRecipe(value: unknown): value is RecipeInput {
  const recipe = value as RecipeInput | null;
  return (
    typeof recipe === 'object' &&
    recipe !== null &&
    typeof recipe.recipeName === 'string' &&
    typeof recipe.base === 'string' &&
    Array.isArray(recipe.modifiers) &&
    Array.isArray(recipe.spices) &&
    Number.isInteger(recipe.weightGrams)
  );
}

function loadRecipes(): RecipeInput[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(RECIPES_KEY) ?? 'null');
    if (Array.isArray(stored)) return stored.filter(isRecipe).slice(0, MAX_RECIPES_PER_ORDER);
    const old: unknown = JSON.parse(localStorage.getItem(OLD_RECIPE_KEY) ?? 'null');
    return isRecipe(old) ? [old] : [];
  } catch {
    return [];
  }
}

function saveCart(items: StoredLine[]): void {
  try {
    localStorage.setItem(CART_KEY, JSON.stringify(items));
  } catch {
    // storage unavailable: the cart lives until the tab is closed
  }
}

export function CartProvider({ children }: { children: ReactNode }) {
  const { products, loading, settings } = useShop();
  const [items, setItems] = useState<StoredLine[]>(loadCart);
  const [recipes, setRecipes] = useState<RecipeInput[]>(loadRecipes);
  const [notice, setNotice] = useState<string | null>(null);

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  useEffect(() => {
    saveCart(items);
  }, [items]);

  useEffect(() => {
    try {
      localStorage.setItem(RECIPES_KEY, JSON.stringify(recipes));
      localStorage.removeItem(OLD_RECIPE_KEY);
    } catch {
      // storage unavailable: the recipes live until the tab is closed
    }
  }, [recipes]);

  const saveRecipe = useCallback((recipe: RecipeInput, index?: number | null) => {
    setRecipes((prev) => {
      if (index !== null && index !== undefined && index >= 0 && index < prev.length) return prev.map((item, i) => (i === index ? recipe : item));
      return prev.length >= MAX_RECIPES_PER_ORDER ? prev : [...prev, recipe];
    });
  }, []);

  const removeRecipe = useCallback((index: number) => {
    setRecipes((prev) => prev.filter((_, i) => i !== index));
  }, []);

  // Stock may have dropped since the cart was filled (another buyer, another tab).
  useEffect(() => {
    if (loading) return;
    let changed = false;
    const next = items.flatMap((line) => {
      const product = byId.get(line.productId);
      const max = product ? orderableQty(product, settings) : 0;
      if (line.qty <= max) return [line];
      changed = true;
      return max > 0 ? [{ ...line, qty: max }] : [];
    });
    if (changed) {
      setItems(next);
      setNotice(t.cart.adjusted);
    }
  }, [items, byId, loading, settings]);

  const add = useCallback(
    (productId: number, qty: number) => {
      const product = byId.get(productId);
      const max = product ? orderableQty(product, settings) : 0;
      setItems((prev) => {
        const current = prev.find((line) => line.productId === productId)?.qty ?? 0;
        const nextQty = Math.min(max, current + qty);
        if (nextQty <= 0 || nextQty === current) return prev;
        return current === 0
          ? [...prev, { productId, qty: nextQty }]
          : prev.map((line) => (line.productId === productId ? { ...line, qty: nextQty } : line));
      });
    },
    [byId, settings],
  );

  const setQty = useCallback(
    (productId: number, qty: number) => {
      const product = byId.get(productId);
      const max = product ? orderableQty(product, settings) : 0;
      const nextQty = Math.max(1, Math.min(max, qty));
      setItems((prev) => prev.map((line) => (line.productId === productId ? { ...line, qty: nextQty } : line)));
    },
    [byId, settings],
  );

  const remove = useCallback((productId: number) => {
    setItems((prev) => prev.filter((line) => line.productId !== productId));
  }, []);

  const clear = useCallback(() => {
    setItems([]);
    setRecipes([]);
    setNotice(null);
  }, []);

  const dismissNotice = useCallback(() => setNotice(null), []);

  const value = useMemo<CartState>(() => {
    const lines: CartLine[] = items.flatMap((line) => {
      const product = byId.get(line.productId);
      return product ? [{ product, qty: line.qty, lineTotal: product.priceAmd * line.qty }] : [];
    });
    return {
      lines,
      count: lines.reduce((sum, line) => sum + line.qty, 0) + recipes.length,
      subtotal: lines.reduce((sum, line) => sum + line.lineTotal, 0),
      recipes,
      recipesFull: recipes.length >= MAX_RECIPES_PER_ORDER,
      saveRecipe,
      removeRecipe,
      isEmpty: lines.length === 0 && recipes.length === 0,
      notice,
      qtyOf: (productId) => items.find((line) => line.productId === productId)?.qty ?? 0,
      add,
      setQty,
      remove,
      clear,
      dismissNotice,
    };
  }, [items, byId, recipes, saveRecipe, removeRecipe, notice, add, setQty, remove, clear, dismissNotice]);

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartState {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used inside CartProvider');
  return ctx;
}
