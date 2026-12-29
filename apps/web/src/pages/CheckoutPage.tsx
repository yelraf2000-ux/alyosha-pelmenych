import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { checkPromoCode, getDeliveryPricing, IS_DEMO, quoteDelivery, submitOrder } from '../api';
import { formatAddressDetails, formatKg, pricesByDistance, yandexPlaceWidgetUrl, type AddressDetails, type DeliveryPricing, type DeliveryQuote, type GeoPoint } from '@alyosha/shared';
import { AddressField } from '../components/AddressField';
import { AddressMap } from '../components/AddressMap';
import { Field } from '../components/Field';
import { useSettledText, YandexMap } from '../components/YandexMap';
import { YANDEX_GEOCODER_KEY, YANDEX_MAPS_KEY, YANDEX_SUGGEST_KEY } from '../config';
import { t } from '../i18n';
import { calcDeliveryFee, isDeliveryExtra } from '../lib/delivery';
import { formatAmd, formatDistance } from '../lib/format';
import { useTitle } from '../lib/useTitle';
import { normalizePhone, normalizeTelegram, validateName, validatePhone, validateTelegram } from '../lib/validation';
import { useCart } from '../state/CartContext';
import { useShop } from '../state/ShopContext';
import type { DeliveryMethod, StockShortage } from '../types';
import { saveLastOrder } from './OrderSuccessPage';

export default function CheckoutPage() {
  useTitle(t.checkout.title);
  const { settings, refresh } = useShop();
  const cart = useCart();
  const hasRecipe = cart.recipes.length > 0;
  const navigate = useNavigate();

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [telegram, setTelegram] = useState('');
  const [comment, setComment] = useState('');
  const [method, setMethod] = useState<DeliveryMethod>('pickup');
  const [address, setAddress] = useState('');
  // The rest of the address: none of it is required, and the map does not need it.
  const [details, setDetails] = useState<AddressDetails>({ entrance: '', floor: '', flat: '', intercom: '' });
  const setDetail = (key: keyof AddressDetails) => (value: string) => setDetails((current) => ({ ...current, [key]: value }));
  // Found on the map once the buyer stops typing; until then the map shows the city. An address
  // picked from the suggestions is exact already and goes to the map without the wait.
  const [pickedAddress, setPickedAddress] = useState('');
  const settledAddress = useSettledText(address);
  const mapAddress = pickedAddress && pickedAddress === address.trim() ? pickedAddress : settledAddress;
  const [website, setWebsite] = useState(''); // honeypot

  // Delivery by distance: the shop's bands, where the buyer's pin stands, and what the shop says
  // delivery there costs. The order measures the road again; this is what the buyer sees meanwhile.
  const [pricing, setPricing] = useState<DeliveryPricing | null>(null);
  const [point, setPoint] = useState<GeoPoint | null>(null);
  const [quote, setQuote] = useState<DeliveryQuote | 'failed' | null>(null);
  const [mapFailed, setMapFailed] = useState(false);
  useEffect(() => {
    getDeliveryPricing()
      .then(setPricing)
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!point) return;
    let stale = false;
    setQuote(null);
    quoteDelivery(point)
      .then((answer) => !stale && setQuote(answer))
      .catch(() => !stale && setQuote('failed'));
    return () => {
      stale = true;
    };
  }, [point?.lat, point?.lng]);

  const [showErrors, setShowErrors] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [shortages, setShortages] = useState<StockShortage[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  // Promo code: what the buyer typed, and what the shop said it is worth for this cart. The order
  // checks the code again when it is placed; this is only what the buyer is shown meanwhile.
  const [promoInput, setPromoInput] = useState('');
  const [promo, setPromo] = useState<{ code: string; discountAmd: number } | null>(null);
  const [promoError, setPromoError] = useState<string | null>(null);
  const [checkingPromo, setCheckingPromo] = useState(false);

  const cartItems = () => cart.lines.map((line) => ({ productId: line.product.id, qty: line.qty }));

  // The cart can still change on this page (goods that ran out meanwhile), and the discount with it.
  const cartKey = cart.lines.map((line) => `${line.product.id}:${line.qty}`).join(',');
  useEffect(() => {
    if (!promo || cart.lines.length === 0) return;
    let stale = false;
    checkPromoCode(promo.code, cartItems())
      .then((result) => {
        if (stale) return;
        if (result.ok) {
          setPromo({ code: result.code, discountAmd: result.discountAmd });
        } else {
          setPromo(null);
          setPromoError(t.checkout.promoProblems[result.error]);
        }
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
    // Only a change of the cart asks again; applying the code has just asked.
  }, [cartKey]);

  if (!settings) return null;

  // Yandex's embeddable map, which only shows the address: what the buyer gets when the
  // interactive one cannot be loaded.
  const plainMap = (
    <>
      <YandexMap src={yandexPlaceWidgetUrl(mapAddress)} title={t.checkout.addressMap} still />
      <p className="field__hint">{mapAddress ? t.checkout.addressMapHint : t.checkout.addressMapEmpty}</p>
    </>
  );

  if (cart.isEmpty) {
    return (
      <div className="section container narrow state">
        <h1>{t.cart.emptyTitle}</h1>
        {shortages.length > 0 && <ShortageAlert shortages={shortages} />}
        <p>{t.cart.emptyText}</p>
        <Link to="/catalog" className="btn btn--primary">
          {t.product.toCatalog}
        </Link>
      </div>
    );
  }

  // Priced by distance when the shop has bands and there is a map to put the pin on. A quote
  // that says `off` (the server has no roads) falls back to the plain price as well.
  const hasMap = !IS_DEMO && Boolean(YANDEX_MAPS_KEY && YANDEX_GEOCODER_KEY) && !mapFailed;
  const byDistance = hasMap && pricing !== null && pricesByDistance(pricing) && !(quote && quote !== 'failed' && !quote.ok && quote.error === 'off');
  const priced = byDistance && method === 'courier';
  const distance = priced && point && quote && quote !== 'failed' && quote.ok ? quote : null;
  const tooFar = priced && point !== null && quote !== null && quote !== 'failed' && !quote.ok && quote.error === 'too_far';
  const freeDelivery = cart.subtotal >= settings.freeDeliveryFromAmd;

  const errors = {
    name: validateName(name),
    phone: validatePhone(phone),
    telegram: validateTelegram(telegram),
    address: method === 'courier' && !address.trim() ? t.form.errors.address : null,
    point: priced && !point ? t.checkout.distancePinNeeded : tooFar ? t.checkout.distanceTooFar : null,
  };
  const hasErrors = Object.values(errors).some(Boolean);

  const deliveryFee = priced ? (distance && !freeDelivery ? distance.priceAmd : 0) : calcDeliveryFee(method, cart.subtotal, settings);
  // No fixed courier price: delivery is paid separately and is not part of the total.
  const deliveryExtra = priced ? false : isDeliveryExtra(method, cart.subtotal, settings);
  const courierExtra = byDistance ? false : isDeliveryExtra('courier', cart.subtotal, settings);
  // By distance, the price is not known until the pin stands and the shop has answered.
  const feePending = priced && !distance && !freeDelivery;
  // Free delivery goes by the goods before the discount, as on the server.
  const discount = promo?.discountAmd ?? 0;
  const total = cart.subtotal - discount + deliveryFee;

  async function applyPromo() {
    const code = promoInput.trim();
    if (!code || checkingPromo) return;
    setCheckingPromo(true);
    setPromoError(null);
    try {
      const result = await checkPromoCode(code, cartItems());
      if (result.ok) {
        setPromo({ code: result.code, discountAmd: result.discountAmd });
        setPromoInput('');
      } else {
        setPromoError(t.checkout.promoProblems[result.error]);
      }
    } catch {
      setPromoError(t.checkout.promoProblems.failed);
    } finally {
      setCheckingPromo(false);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setShowErrors(true);
    setFailure(null);
    if (hasErrors) {
      // On a phone the submit button is far below the fields: bring the first problem into view.
      requestAnimationFrame(() => {
        formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      });
      return;
    }
    if (submitting) return;

    setSubmitting(true);
    setShortages([]);
    try {
      const result = await submitOrder({
        customerName: name.trim(),
        customerPhone: normalizePhone(phone) ?? phone,
        customerTelegram: telegram.trim() ? normalizeTelegram(telegram) : null,
        comment: comment.trim() || null,
        deliveryMethod: method,
        deliveryAddress: method === 'courier' ? address.trim() : null,
        deliveryDetails: method === 'courier' ? formatAddressDetails(details) || null : null,
        deliveryPoint: priced ? point : null,
        website,
        items: cartItems(),
        recipes: cart.recipes,
        promoCode: cart.lines.length > 0 ? (promo?.code ?? null) : null,
      });

      if (result.ok) {
        saveLastOrder(result.order);
        cart.clear();
        void refresh();
        navigate('/order/thanks', { replace: true, state: { order: result.order } });
        return;
      }

      if (result.error === 'insufficient_stock') {
        setShortages(result.shortages);
        // Fresh stock makes the cart correct itself; the box above the form explains what changed.
        await refresh();
        cart.dismissNotice();
        window.scrollTo({ top: 0 });
      } else if (result.error === 'promo') {
        // The code ran out or expired after it was applied: the buyer sees the full sum before sending again.
        setPromo(null);
        setPromoError(t.checkout.promoProblems[result.problem]);
        setFailure(t.checkout.promoStopped);
      } else if (result.error === 'too_far') {
        setFailure(t.checkout.distanceTooFar);
      } else if (result.error === 'recipe_unavailable') {
        setFailure(t.custom.optionGone);
      } else {
        setFailure(result.error === 'rate_limited' ? t.checkout.rateLimited : t.checkout.failed);
      }
    } catch {
      setFailure(t.checkout.failed);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="section container">
      <h1>{t.checkout.title}</h1>

      {shortages.length > 0 && <ShortageAlert shortages={shortages} />}

      <form className="split" ref={formRef} onSubmit={handleSubmit} noValidate>
        <div className="checkout">
          <fieldset className="panel">
            <legend>{t.checkout.methodTitle}</legend>
            <div className="options">
              <label className={`option${method === 'pickup' ? ' option--active' : ''}`}>
                <input
                  type="radio"
                  name="delivery"
                  checked={method === 'pickup'}
                  onChange={() => setMethod('pickup')}
                />
                <span className="option__title">{t.checkout.pickup}</span>
                <span className="option__note">{t.cart.free}</span>
              </label>
              <label className={`option${method === 'courier' ? ' option--active' : ''}`}>
                <input
                  type="radio"
                  name="delivery"
                  checked={method === 'courier'}
                  onChange={() => setMethod('courier')}
                />
                <span className="option__title">{t.checkout.courier}</span>
                <span className="option__note">
                  {byDistance
                    ? freeDelivery
                      ? t.cart.free
                      : t.checkout.byDistanceFrom(formatAmd(Math.min(...pricing!.bands.map((band) => band.priceAmd))))
                    : courierExtra
                      ? t.cart.deliveryExtra
                      : calcDeliveryFee('courier', cart.subtotal, settings) === 0
                        ? t.cart.free
                        : formatAmd(settings.courierFeeAmd)}
                </span>
              </label>
            </div>

            {method === 'pickup' ? (
              <p className="method-note">
                <strong>{t.checkout.pickupAddress}:</strong> {settings.pickupAddress}
              </p>
            ) : (
              <>
                <AddressField
                  label={t.checkout.address}
                  value={address}
                  onChange={setAddress}
                  onPick={setPickedAddress}
                  quiet={pickedAddress}
                  apiKey={IS_DEMO ? '' : YANDEX_SUGGEST_KEY}
                  hint={YANDEX_SUGGEST_KEY && !IS_DEMO ? t.checkout.addressSuggestHint : t.checkout.addressHint}
                  error={showErrors ? errors.address : null}
                />
                <div className="address-extra">
                  <Field label={t.checkout.entrance} value={details.entrance} onChange={setDetail('entrance')} maxLength={10} inputMode="numeric" />
                  <Field label={t.checkout.floor} value={details.floor} onChange={setDetail('floor')} maxLength={10} inputMode="numeric" />
                  <Field label={t.checkout.flat} value={details.flat} onChange={setDetail('flat')} maxLength={10} />
                  <Field label={t.checkout.intercom} value={details.intercom} onChange={setDetail('intercom')} maxLength={20} />
                </div>
                {/* The address as Yandex finds it, so the buyer sees a slip before the courier does. */}
                {!IS_DEMO &&
                  (YANDEX_MAPS_KEY && YANDEX_GEOCODER_KEY ? (
                    <AddressMap
                      apiKey={YANDEX_MAPS_KEY}
                      geocoderKey={YANDEX_GEOCODER_KEY}
                      address={mapAddress}
                      onPick={(found) => {
                        setAddress(found);
                        setPickedAddress(found);
                      }}
                      onPoint={setPoint}
                      start={point}
                      onFailed={() => setMapFailed(true)}
                      texts={t.checkout.map}
                      fallback={plainMap}
                    />
                  ) : (
                    plainMap
                  ))}
                {priced ? (
                  <>
                    {tooFar || quote === 'failed' || (showErrors && errors.point) ? (
                      <p className="alert alert--error" role="alert">
                        {tooFar ? t.checkout.distanceTooFar : quote === 'failed' && point ? t.checkout.distanceFailed : t.checkout.distancePinNeeded}
                      </p>
                    ) : (
                      <p className="method-note" role="status">
                        {!point
                          ? t.checkout.distanceAsk
                          : !distance
                            ? t.checkout.distanceCounting
                            : freeDelivery
                              ? t.checkout.distanceFree(formatDistance(distance.distanceM))
                              : `${t.checkout.distanceFee(formatDistance(distance.distanceM), formatAmd(distance.priceAmd))}. ${t.cart.freeFrom(formatAmd(settings.freeDeliveryFromAmd))}`}
                        .
                      </p>
                    )}
                    <p className="muted small">
                      {t.checkout.distancePinHint} {t.checkout.roadsCredit}
                      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
                        © OpenStreetMap
                      </a>
                    </p>
                  </>
                ) : (
                  <p className="method-note">
                    {deliveryExtra
                      ? `${t.checkout.courierExtra}. ${t.cart.freeFrom(formatAmd(settings.freeDeliveryFromAmd))}`
                      : deliveryFee === 0
                        ? t.checkout.courierFree
                        : `${t.checkout.courierFee(formatAmd(deliveryFee))}. ${t.cart.freeFrom(formatAmd(settings.freeDeliveryFromAmd))}`}
                    .
                  </p>
                )}
              </>
            )}
            {settings.deliveryNote && <p className="muted small">{settings.deliveryNote}</p>}
          </fieldset>

          <fieldset className="panel">
            <legend>{t.checkout.contactsTitle}</legend>
            <Field
              label={t.form.name}
              value={name}
              onChange={setName}
              required
              autoComplete="name"
              error={showErrors ? errors.name : null}
            />
            <Field
              label={t.form.phone}
              value={phone}
              onChange={setPhone}
              required
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="+374"
              hint={t.form.phoneHint}
              error={showErrors ? errors.phone : null}
            />
            <Field
              label={t.form.telegram}
              value={telegram}
              onChange={setTelegram}
              autoCapitalize="none"
              autoCorrect="off"
              placeholder="@username"
              error={showErrors ? errors.telegram : null}
            />
            <Field label={t.form.comment} value={comment} onChange={setComment} multiline />

            {/* Honeypot: hidden from people, tempting for bots. */}
            <div className="hp" aria-hidden="true">
              <label>
                {t.checkout.hp}
                <input
                  type="text"
                  name="website"
                  tabIndex={-1}
                  autoComplete="off"
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                />
              </label>
            </div>
          </fieldset>
        </div>

        <aside className="summary">
          <h2>{t.checkout.summaryTitle}</h2>
          <ul className="summary__items">
            {cart.lines.map(({ product, qty, lineTotal }) => (
              <li key={product.id}>
                <span>
                  {product.name} × {qty}
                </span>
                <span>{formatAmd(lineTotal)}</span>
              </li>
            ))}
            {cart.recipes.map((recipe, index) => (
              <li key={`recipe-${index}`}>
                <span>{t.custom.cartLine(recipe.recipeName, formatKg(recipe.weightGrams))}</span>
                <span>{t.custom.priceLater}</span>
              </li>
            ))}
          </ul>
          {hasRecipe && <p className="muted small">{t.custom.priceLaterNote}</p>}
          {settings.preorderEnabled && cart.lines.some((line) => line.qty > line.product.stockQty) && (
            <p className="buy__preorder">{t.checkout.preorderNote(settings.preorderNote)}</p>
          )}

          {/* A recipe alone has no sum a code could take a discount from. */}
          <div className="promo" style={cart.lines.length === 0 ? { display: 'none' } : undefined}>
            {promo ? (
              <p className="promo__applied">
                <span>{t.checkout.promoApplied(promo.code)}</span>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    setPromo(null);
                    setPromoError(null);
                  }}
                >
                  {t.checkout.promoRemove}
                </button>
              </p>
            ) : (
              <>
                <label className="field__label" htmlFor="promo-code">
                  {t.checkout.promoLabel}
                </label>
                <div className="promo__row">
                  <input
                    id="promo-code"
                    className="field__input"
                    value={promoInput}
                    placeholder={t.checkout.promoPlaceholder}
                    maxLength={40}
                    autoCapitalize="characters"
                    autoCorrect="off"
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={promoError ? true : undefined}
                    aria-describedby={promoError ? 'promo-error' : undefined}
                    onChange={(event) => {
                      setPromoInput(event.target.value);
                      setPromoError(null);
                    }}
                    // Enter here applies the code; it must not send the whole order.
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        void applyPromo();
                      }
                    }}
                  />
                  <button type="button" className="btn" disabled={!promoInput.trim() || checkingPromo} onClick={() => void applyPromo()}>
                    {checkingPromo ? t.checkout.promoChecking : t.checkout.promoApply}
                  </button>
                </div>
              </>
            )}
            {promoError && (
              <p className="field__error" id="promo-error" role="alert">
                {promoError}
              </p>
            )}
          </div>

          <dl className="totals">
            {/* A recipe alone has no goods to sum up; its own line above already says the price comes later. */}
            {!(hasRecipe && cart.subtotal === 0) && (
              <div>
                <dt>{t.cart.subtotal}</dt>
                <dd>{formatAmd(cart.subtotal)}</dd>
              </div>
            )}
            {promo && discount > 0 && (
              <div className="totals__discount">
                <dt>
                  {t.checkout.discount} {promo.code}
                </dt>
                <dd>−{formatAmd(discount)}</dd>
              </div>
            )}
            <div>
              <dt>{method === 'pickup' ? t.cart.pickup : t.cart.delivery}</dt>
              <dd>{feePending ? t.checkout.byDistance : deliveryExtra ? t.cart.deliveryExtra : deliveryFee === 0 ? t.cart.free : formatAmd(deliveryFee)}</dd>
            </div>
            <div className="totals__total">
              <dt>{t.cart.total}</dt>
              <dd>
                {deliveryExtra || feePending
                  ? hasRecipe
                    ? t.custom.plusRecipeAndDelivery(total, formatAmd(total))
                    : t.cart.plusDelivery(formatAmd(total))
                  : hasRecipe
                    ? t.custom.plusRecipe(total, formatAmd(total))
                    : formatAmd(total)}
              </dd>
            </div>
          </dl>

          {showErrors && hasErrors && (
            <p className="alert alert--error" role="alert">
              {t.checkout.fixErrors}
            </p>
          )}
          {failure && (
            <p className="alert alert--error" role="alert">
              {failure}
            </p>
          )}

          <button type="submit" className="btn btn--primary btn--block btn--lg" disabled={submitting}>
            {submitting ? t.checkout.submitting : t.checkout.submit}
          </button>
          <p className="muted small">{t.checkout.noPayment}</p>
          <Link to="/cart" className="more-link summary__back">
            {t.checkout.backToCart}
          </Link>
        </aside>
      </form>
    </div>
  );
}

function ShortageAlert({ shortages }: { shortages: StockShortage[] }) {
  return (
    <div className="alert alert--error" role="alert">
      <strong>{t.checkout.shortageTitle}</strong>
      <ul>
        {shortages.map((s) => (
          <li key={s.productId}>
            {s.available > 0 ? t.checkout.shortageLeft(s.name, s.available) : t.checkout.shortageNone(s.name)}
          </li>
        ))}
      </ul>
      <p>{t.checkout.shortageHint}</p>
    </div>
  );
}
