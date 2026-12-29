import {
  CUSTOM_EXCLUSIVE_GROUPS,
  CUSTOM_MAX_GRAMS,
  CUSTOM_MIN_GRAMS,
  CUSTOM_NAME_MAX,
  CUSTOM_STEP_GRAMS,
  formatKg,
  optionLines,
} from '@alyosha/shared';
import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Field } from '../components/Field';
import { t } from '../i18n';
import { useTitle } from '../lib/useTitle';
import { useCart } from '../state/CartContext';
import { useShop } from '../state/ShopContext';

function Step({ number, title, error, children }: { number: number; title: string; error?: string | null; children: ReactNode }) {
  return (
    <fieldset className={`panel custom__step${error ? ' custom__step--error' : ''}`}>
      <legend>
        <span className="custom__num" aria-hidden="true">
          {number}
        </span>
        {title}
      </legend>
      {children}
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/** Adds or removes `option`; adding one of an exclusive pair («Меньше соли» / «Без соли») drops the other. */
function toggle(chosen: string[], option: string): string[] {
  if (chosen.includes(option)) return chosen.filter((item) => item !== option);
  const rivals = CUSTOM_EXCLUSIVE_GROUPS.find((group) => group.includes(option)) ?? [];
  return [...chosen.filter((item) => !rivals.includes(item)), option];
}

/**
 * «Свой рецепт»: the buyer puts together пельмени of their own (base, additions, spices, a name)
 * and says how much. The recipe then goes to the cart and through the same checkout as any goods:
 * delivery or pickup, the address, the contacts. There is no price on the site: the owner names
 * one when he confirms. What can be chosen comes from the shop's settings.
 */
export default function CustomPage() {
  useTitle(t.custom.title);
  const { settings } = useShop();
  const cart = useCart();
  const navigate = useNavigate();
  const formRef = useRef<HTMLFormElement>(null);

  // «Изменить» in the cart opens one of its recipes (?edit=<its place>); without it the page starts a new one.
  const [params] = useSearchParams();
  const editParam = params.get('edit');
  const editIndex = editParam !== null && /^\d+$/.test(editParam) && Number(editParam) < cart.recipes.length ? Number(editParam) : null;
  const editing = editIndex === null ? null : cart.recipes[editIndex]!;
  const [base, setBase] = useState(editing?.base ?? '');
  const [modifiers, setModifiers] = useState<string[]>(editing?.modifiers ?? []);
  const [spices, setSpices] = useState<string[]>(editing?.spices ?? []);
  const [recipeName, setRecipeName] = useState(editing?.recipeName ?? '');
  const [grams, setGrams] = useState<number>(editing?.weightGrams ?? CUSTOM_MIN_GRAMS);
  const [showErrors, setShowErrors] = useState(false);

  const bases = useMemo(() => optionLines(settings?.customBases ?? ''), [settings]);
  const offeredModifiers = useMemo(() => optionLines(settings?.customModifiers ?? ''), [settings]);
  const offeredSpices = useMemo(() => optionLines(settings?.customSpices ?? ''), [settings]);

  if (!settings) return null;

  // No bases in the settings is the owner's way of switching the page off.
  if (bases.length === 0) {
    return (
      <div className="section container narrow state">
        <h1>{t.custom.title}</h1>
        <p>{t.custom.unavailable}</p>
        <Link to="/" className="btn btn--primary">
          {t.success.toHome}
        </Link>
      </div>
    );
  }

  // The cart is full of recipes already: one of them can be changed, but not one more added.
  if (editIndex === null && cart.recipesFull) {
    return (
      <div className="section container narrow state">
        <h1>{t.custom.title}</h1>
        <p>{t.custom.tooMany(cart.recipes.length)}</p>
        <Link to="/cart" className="btn btn--primary">
          {t.checkout.backToCart}
        </Link>
      </div>
    );
  }

  // What the shop stopped offering since the recipe was put together is quietly left out.
  const errors = {
    base: bases.includes(base) ? null : t.custom.errors.base,
    recipeName: recipeName.trim() ? null : t.custom.errors.recipeName,
  };
  const hasErrors = Object.values(errors).some(Boolean);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setShowErrors(true);
    if (hasErrors) {
      // Bring the first problem into view: the button is far below the first steps.
      requestAnimationFrame(() => {
        const first = formRef.current?.querySelector<HTMLElement>('.custom__step--error, [aria-invalid="true"]');
        first?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        if (first?.matches('[aria-invalid="true"]')) first.focus({ preventScroll: true });
      });
      return;
    }
    cart.saveRecipe(
      {
        recipeName: recipeName.trim(),
        base,
        modifiers: modifiers.filter((option) => offeredModifiers.includes(option)),
        spices: spices.filter((option) => offeredSpices.includes(option)),
        weightGrams: grams,
      },
      editIndex,
    );
    // Into the cart like any goods: the buyer may want more from the catalog before checking out.
    navigate('/cart');
  }

  const list = (options: string[]) => (options.length > 0 ? options.join(', ') : t.custom.none);

  return (
    <div className="section container custom">
      <header className="custom__head">
        <h1>{t.custom.title}</h1>
        <p className="lead custom__lead">{t.custom.lead}</p>
        <ul className="custom__facts">
          <li>{t.custom.factMin(formatKg(CUSTOM_MIN_GRAMS))}</li>
          <li>{t.custom.factReady}</li>
          <li>{t.custom.factPrice}</li>
        </ul>
      </header>

      <form className="split" ref={formRef} onSubmit={handleSubmit} noValidate>
        <div className="checkout">
          <Step number={1} title={t.custom.stepBase} error={showErrors ? errors.base : null}>
            <div className="chips" role="radiogroup" aria-label={t.custom.stepBase}>
              {bases.map((option) => (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={base === option}
                  className={`chip${base === option ? ' chip--active' : ''}`}
                  onClick={() => setBase(option)}
                >
                  {option}
                </button>
              ))}
            </div>
          </Step>

          {offeredModifiers.length > 0 && (
            <Step number={2} title={t.custom.stepModifiers}>
              <div className="chips" role="group" aria-label={t.custom.stepModifiers}>
                {offeredModifiers.map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={modifiers.includes(option)}
                    className={`chip${modifiers.includes(option) ? ' chip--active' : ''}`}
                    onClick={() => setModifiers((chosen) => toggle(chosen, option))}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </Step>
          )}

          {offeredSpices.length > 0 && (
            <Step number={3} title={t.custom.stepSpices}>
              <div className="chips" role="group" aria-label={t.custom.stepSpices}>
                {offeredSpices.map((option) => (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={spices.includes(option)}
                    className={`chip${spices.includes(option) ? ' chip--active' : ''}`}
                    onClick={() => setSpices((chosen) => toggle(chosen, option))}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </Step>
          )}

          <Step number={4} title={t.custom.stepName}>
            <Field
              label={t.custom.nameLabel}
              value={recipeName}
              onChange={setRecipeName}
              required
              maxLength={CUSTOM_NAME_MAX}
              hint={t.custom.nameHint}
              error={showErrors ? errors.recipeName : null}
            />
          </Step>

          <fieldset className="panel">
            <legend>{t.custom.weightTitle}</legend>
            <div className="custom__weight">
              <div className="stepper" role="group" aria-label={t.custom.weightTitle}>
                <button
                  type="button"
                  className="stepper__btn"
                  aria-label={t.product.decrease}
                  disabled={grams <= CUSTOM_MIN_GRAMS}
                  onClick={() => setGrams((value) => Math.max(CUSTOM_MIN_GRAMS, value - CUSTOM_STEP_GRAMS))}
                >
                  −
                </button>
                <output className="stepper__value custom__kg" aria-live="polite">
                  {formatKg(grams)}
                </output>
                <button
                  type="button"
                  className="stepper__btn"
                  aria-label={t.product.increase}
                  disabled={grams >= CUSTOM_MAX_GRAMS}
                  onClick={() => setGrams((value) => Math.min(CUSTOM_MAX_GRAMS, value + CUSTOM_STEP_GRAMS))}
                >
                  +
                </button>
              </div>
              <p className="muted small">{t.custom.weightHint(formatKg(CUSTOM_MIN_GRAMS))}</p>
            </div>
          </fieldset>
        </div>

        <aside className="summary">
          <h2>{t.custom.summaryTitle}</h2>
          <dl className="custom__recipe">
            <div>
              <dt>{t.custom.summaryName}</dt>
              <dd>{recipeName.trim() ? `«${recipeName.trim()}»` : t.custom.none}</dd>
            </div>
            <div>
              <dt>{t.custom.summaryBase}</dt>
              <dd>{base || t.custom.none}</dd>
            </div>
            {offeredModifiers.length > 0 && (
              <div>
                <dt>{t.custom.summaryModifiers}</dt>
                <dd>{list(modifiers)}</dd>
              </div>
            )}
            {offeredSpices.length > 0 && (
              <div>
                <dt>{t.custom.summarySpices}</dt>
                <dd>{list(spices)}</dd>
              </div>
            )}
            <div>
              <dt>{t.custom.summaryWeight}</dt>
              <dd>{formatKg(grams)}</dd>
            </div>
          </dl>

          {showErrors && hasErrors && (
            <p className="alert alert--error" role="alert">
              {t.checkout.fixErrors}
            </p>
          )}
          <button type="submit" className="btn btn--primary btn--block btn--lg">
            {editIndex === null ? t.custom.toCart : t.custom.saveInCart}
          </button>
          <p className="muted small">{t.custom.beforeCheckout}</p>
        </aside>
      </form>
    </div>
  );
}
