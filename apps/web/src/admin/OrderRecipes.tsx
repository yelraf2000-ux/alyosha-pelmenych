import {
  CUSTOM_MAX_GRAMS,
  CUSTOM_MIN_GRAMS,
  CUSTOM_NAME_MAX,
  CUSTOM_STEP_GRAMS,
  formatAmd,
  formatKg,
  MAX_RECIPES_PER_ORDER,
  optionLines,
  type AdminOrder,
  type OrderRecipe,
  type RecipeInput,
  type Settings,
} from '@alyosha/shared';
import { useState, type FormEvent } from 'react';
import { adminApi } from './api';
import { errorText, useLoad } from './shared';

const WEIGHTS = Array.from({ length: (CUSTOM_MAX_GRAMS - CUSTOM_MIN_GRAMS) / CUSTOM_STEP_GRAMS + 1 }, (_, i) => CUSTOM_MIN_GRAMS + i * CUSTOM_STEP_GRAMS);

/** What the shop offers, with whatever this recipe already has that it no longer does. */
function withOwn(offered: string[], own: string[]): string[] {
  return [...offered, ...own.filter((option) => !offered.includes(option))];
}

/**
 * The owner writes a recipe himself: a new one, or over what the buyer sent. He picks from the
 * shop's lists, but a recipe keeps anything it already had.
 */
function RecipeForm({
  initial,
  settings,
  onSave,
  onCancel,
}: {
  initial: RecipeInput | null;
  settings: Settings;
  onSave: (recipe: RecipeInput) => Promise<void>;
  onCancel: () => void;
}) {
  const [recipeName, setRecipeName] = useState(initial?.recipeName ?? '');
  const [base, setBase] = useState(initial?.base ?? '');
  const [modifiers, setModifiers] = useState<string[]>(initial?.modifiers ?? []);
  const [spices, setSpices] = useState<string[]>(initial?.spices ?? []);
  const [grams, setGrams] = useState(initial?.weightGrams ?? CUSTOM_MIN_GRAMS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bases = withOwn(optionLines(settings.customBases), initial ? [initial.base] : []);
  const modifierOptions = withOwn(optionLines(settings.customModifiers), initial?.modifiers ?? []);
  const spiceOptions = withOwn(optionLines(settings.customSpices), initial?.spices ?? []);
  const toggle = (list: string[], option: string) => (list.includes(option) ? list.filter((item) => item !== option) : [...list, option]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!recipeName.trim()) return setError('Напишите название рецепта.');
    if (!base) return setError('Выберите основу.');
    setBusy(true);
    setError(null);
    try {
      await onSave({ recipeName: recipeName.trim(), base, modifiers, spices, weightGrams: grams });
    } catch (reason) {
      setError(errorText(reason));
      setBusy(false);
    }
  }

  return (
    <form className="adm-recipe-form" onSubmit={submit}>
      <label className="field">
        <span className="field__label">Название</span>
        <input className="field__input" value={recipeName} maxLength={CUSTOM_NAME_MAX} onChange={(event) => setRecipeName(event.target.value)} />
      </label>
      <label className="field">
        <span className="field__label">Основа</span>
        <select className="field__input" value={base} onChange={(event) => setBase(event.target.value)}>
          <option value="">Выберите…</option>
          {bases.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="adm-recipe-form__group">
        <legend className="field__label">Начинка</legend>
        {modifierOptions.map((option) => (
          <label key={option} className="adm-check">
            <input type="checkbox" checked={modifiers.includes(option)} onChange={() => setModifiers(toggle(modifiers, option))} />
            {option}
          </label>
        ))}
      </fieldset>
      <fieldset className="adm-recipe-form__group">
        <legend className="field__label">Специи</legend>
        {spiceOptions.map((option) => (
          <label key={option} className="adm-check">
            <input type="checkbox" checked={spices.includes(option)} onChange={() => setSpices(toggle(spices, option))} />
            {option}
          </label>
        ))}
      </fieldset>
      <label className="field">
        <span className="field__label">Вес</span>
        <select className="field__input" value={grams} onChange={(event) => setGrams(Number(event.target.value))}>
          {WEIGHTS.map((weight) => (
            <option key={weight} value={weight}>
              {formatKg(weight)}
            </option>
          ))}
        </select>
      </label>
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      <div className="adm-actions">
        <button type="submit" className="btn btn--primary" disabled={busy}>
          Сохранить рецепт
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onCancel}>
          Отмена
        </button>
      </div>
    </form>
  );
}

/** The owner names what one recipe costs; the order's sums and the buyer's bot follow. */
function RecipePrice({ order, recipe, onSaved }: { order: AdminOrder; recipe: OrderRecipe; onSaved: (order: AdminOrder) => void }) {
  const saved = recipe.priceAmd;
  const [price, setPrice] = useState(saved === null ? '' : String(saved));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next = price === '' ? null : Number(price);
  const changed = next !== saved;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      onSaved(await adminApi.setRecipePrice(order.id, recipe.id, next));
    } catch (reason) {
      setError(errorText(reason));
    }
    setBusy(false);
  }

  return (
    <form
      className="adm-recipe__price"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !busy) void save();
      }}
    >
      <label className="field__label" htmlFor={`order-recipe-price-${recipe.id}`}>
        Цена рецепта, ֏
      </label>
      <input
        id={`order-recipe-price-${recipe.id}`}
        className="field__input"
        inputMode="numeric"
        value={price}
        placeholder="Не названа"
        onChange={(event) => setPrice(event.target.value.replace(/[^\d]/g, '').slice(0, 8))}
      />
      {changed && (
        <button type="submit" className="btn btn--primary" disabled={busy}>
          Сохранить
        </button>
      )}
      <span className="adm-muted">
        {saved === null
          ? 'Пока цены нет, рецепт не входит в сумму заказа. После сохранения итог пересчитается'
          : 'Входит в сумму заказа'}
        {order.telegramLinked ? ', а покупателю придёт сообщение в боте.' : '. Бота покупатель не подключил: цену сообщите ему сами.'}
      </span>
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** «Свои рецепты» on an order's page: each with its price, and the owner can change, remove or add one. */
export function OrderRecipes({ order, onSaved }: { order: AdminOrder; onSaved: (order: AdminOrder) => void }) {
  const { data: settings } = useLoad(() => adminApi.settings(), []);
  // Which form is open: a recipe's id, 'new', or none.
  const [open, setOpen] = useState<number | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove(recipe: OrderRecipe) {
    if (!window.confirm(`Убрать рецепт «${recipe.recipeName}» из заказа ${order.publicNumber}?`)) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await adminApi.removeOrderRecipe(order.id, recipe.id));
    } catch (reason) {
      setError(errorText(reason));
    }
    setBusy(false);
  }

  const onlyThing = order.recipes.length === 1 && order.items.length === 0;

  return (
    <section className="adm-card adm-order-recipes">
      <h2>Свои рецепты</h2>
      {order.recipes.length === 0 && <p className="adm-muted">В заказе нет своих рецептов.</p>}
      {order.recipes.map((recipe) => (
        <div key={recipe.id} className="adm-order-recipes__item">
          <p className="adm-recipe__name">
            «{recipe.recipeName}» · {formatKg(recipe.weightGrams)} · {recipe.priceAmd === null ? 'цена не названа' : formatAmd(recipe.priceAmd)}
          </p>
          {open === recipe.id && settings ? (
            <RecipeForm
              initial={recipe}
              settings={settings}
              onCancel={() => setOpen(null)}
              onSave={async (input) => {
                onSaved(await adminApi.saveOrderRecipe(order.id, recipe.id, input));
                setOpen(null);
              }}
            />
          ) : (
            <>
              <dl className="adm-recipe__parts">
                <div>
                  <dt>Основа</dt>
                  <dd>{recipe.base}</dd>
                </div>
                <div>
                  <dt>Начинка</dt>
                  <dd>{recipe.modifiers.join(', ') || '—'}</dd>
                </div>
                <div>
                  <dt>Специи</dt>
                  <dd>{recipe.spices.join(', ') || '—'}</dd>
                </div>
              </dl>
              <RecipePrice key={recipe.priceAmd ?? 'none'} order={order} recipe={recipe} onSaved={onSaved} />
              <div className="adm-actions">
                <button type="button" className="btn" disabled={busy || !settings} onClick={() => setOpen(recipe.id)}>
                  Изменить рецепт
                </button>
                {/* The last thing in an order cannot go: such an order is deleted instead. */}
                {!onlyThing && (
                  <button type="button" className="btn adm-danger" disabled={busy} onClick={() => void remove(recipe)}>
                    Убрать
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      ))}
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      {open === 'new' && settings ? (
        <div className="adm-order-recipes__item">
          <p className="adm-recipe__name">Новый рецепт</p>
          <RecipeForm
            initial={null}
            settings={settings}
            onCancel={() => setOpen(null)}
            onSave={async (input) => {
              onSaved(await adminApi.saveOrderRecipe(order.id, null, input));
              setOpen(null);
            }}
          />
        </div>
      ) : (
        order.recipes.length < MAX_RECIPES_PER_ORDER && (
          <button type="button" className="btn" disabled={busy || !settings} onClick={() => setOpen('new')}>
            + Добавить рецепт
          </button>
        )
      )}
    </section>
  );
}
