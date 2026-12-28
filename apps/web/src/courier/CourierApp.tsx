import {
  COURIER_LEVEL_LABELS,
  NOVICE_MAX_ORDER_AMD,
  TRUSTED_AFTER_DELIVERIES,
  type CourierAccessError,
  type CourierHome,
  type CourierJob,
  type CourierOffer,
} from '@alyosha/shared';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Logo } from '../components/Logo';
import { formatAmd, formatDistance, plural, telHref } from '../lib/format';
import { telegramInitData, telegramReady } from '../lib/telegram';
import '../styles/admin.css';
import '../styles/courier.css';

// The courier's cabinet: the page the delivery bot opens inside Telegram. Free orders to take,
// the orders he has taken (pick up, then the buyer's code at the door), what he has earned and
// what he has delivered. Nothing here works outside Telegram: the page has no login of its own.

const BASE = (import.meta.env.VITE_API_URL ?? '') + '/api/courier';
/** How often the page asks for news while it is on screen. */
const REFRESH_MS = 15_000;

class CourierApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly attemptsLeft: number | null,
  ) {
    super(code);
  }
}

async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<CourierHome> {
  const response = await fetch(BASE + path, {
    method,
    headers: { 'x-telegram-init-data': telegramInitData ?? '', ...(body !== undefined && { 'content-type': 'application/json' }) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await response.json().catch(() => null)) as (CourierHome & { error?: string; attemptsLeft?: number }) | null;
  if (!response.ok || !data) throw new CourierApiError(response.status, data?.error ?? 'error', data?.attemptsLeft ?? null);
  return data;
}

const ACCESS_TEXTS: Record<CourierAccessError | 'unauthorized' | 'courier_bot_off', { title: string; text: string }> = {
  not_registered: { title: 'Сначала анкета', text: 'Вернитесь в чат с ботом доставки и отправьте /start: он задаст несколько вопросов.' },
  pending: { title: 'Анкета на проверке', text: 'Владелец магазина ещё не подтвердил вашу анкету. Бот напишет, как только это случится.' },
  blocked: { title: 'Доступ закрыт', text: 'Если это ошибка, свяжитесь с магазином.' },
  unauthorized: { title: 'Откройте кабинет заново', text: 'Закройте это окно и нажмите «Кабинет» в чате с ботом доставки ещё раз.' },
  courier_bot_off: { title: 'Доставка сейчас выключена', text: 'Попробуйте позже.' },
};

function actionText(error: unknown): string {
  if (!(error instanceof CourierApiError)) return 'Нет связи. Проверьте интернет и попробуйте ещё раз.';
  if (error.code === 'taken') return 'Этот заказ уже взял другой курьер.';
  if (error.code === 'busy') return 'Сначала довезите заказ, который уже взяли: новичок берёт по одному.';
  if (error.code === 'too_big') return 'Этот заказ для проверенных курьеров: он дороже, чем возит новичок.';
  if (error.code === 'need_location') return 'Сначала включите трансляцию геопозиции в чате с ботом: как — написано выше.';
  if (error.code === 'gone') return 'Этого заказа у вас больше нет: возможно, магазин его отменил.';
  if (error.code === 'locked') return 'Слишком много неверных кодов. Позвоните в магазин: доставку закроют там.';
  if (error.code === 'wrong_code') {
    const left = error.attemptsLeft ?? 0;
    return `Код не подошёл. ${plural(left, ['Осталась', 'Осталось', 'Осталось'])} ${left} ${plural(left, ['попытка', 'попытки', 'попыток'])}.`;
  }
  if (error.code === 'invalid') return 'Код — это четыре цифры.';
  return 'Что-то пошло не так. Попробуйте ещё раз.';
}

const mapHref = (address: string) => `https://yandex.com/maps/?text=${encodeURIComponent(address)}`;

const day = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function Items({ items }: { items: { name: string; qty: number }[] }) {
  return (
    <ul className="crr-items">
      {items.map((item, index) => (
        <li key={index}>
          {item.name} × {item.qty}
        </li>
      ))}
    </ul>
  );
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="adm adm--center crr">
      <div className="adm-login panel">
        <Logo className="adm-login__logo" />
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}

type Act = (work: () => Promise<CourierHome>) => Promise<boolean>;

function OfferCard({ offer, pickupAddress, busy, act }: { offer: CourierOffer; pickupAddress: string; busy: boolean; act: Act }) {
  return (
    <li className="adm-card crr-card">
      <div className="crr-card__head">
        <strong>{offer.orderNumber}</strong>
        <span className="crr-fee">{formatAmd(offer.feeAmd)}</span>
      </div>
      <p className="adm-big">
        {offer.area ?? 'Район уточняется'}
        {offer.distanceM !== null && ` · ${formatDistance(offer.distanceM)} от магазина`}
      </p>
      {pickupAddress && (
        <p className="crr-pickup">
          <span className="adm-muted">Забрать:</span>{' '}
          <a href={mapHref(pickupAddress)} target="_blank" rel="noreferrer">
            {pickupAddress}
          </a>
        </p>
      )}
      {offer.personal && <p className="crr-flag">Магазин предлагает этот заказ именно вам</p>}
      <Items items={offer.items} />
      {offer.blocked && (
        <p className="adm-muted">
          {offer.blocked === 'busy'
            ? 'Сначала довезите заказ, который уже взяли: новичок берёт по одному.'
            : `Этот заказ дороже ${formatAmd(NOVICE_MAX_ORDER_AMD)}: такие берут проверенные курьеры.`}
        </p>
      )}
      <button
        type="button"
        className="btn btn--primary btn--block btn--lg"
        disabled={busy || offer.blocked !== null}
        onClick={() => act(() => call('POST', `/deliveries/${offer.id}/accept`))}
      >
        Взять заказ
      </button>
    </li>
  );
}

function JobCard({ job, home, busy, act }: { job: CourierJob; home: CourierHome; busy: boolean; act: Act }) {
  const [code, setCode] = useState('');
  const [sure, setSure] = useState(false);
  const [sureDone, setSureDone] = useState(false);
  const locked = job.codeRequired && job.codeAttemptsLeft === 0;
  // The shop requires a live location, and he is not sharing one: no pickup until he does.
  const needLocation = home.tracking.required && !home.tracking.live;

  async function deliver(event: FormEvent) {
    event.preventDefault();
    if (code.length !== 4 || busy) return;
    if (!(await act(() => call('POST', `/deliveries/${job.id}/delivered`, { code })))) setCode('');
  }

  return (
    <li className="adm-card crr-card">
      <div className="crr-card__head">
        <strong>{job.orderNumber}</strong>
        <span className="crr-fee">{formatAmd(job.feeAmd)}</span>
      </div>

      <ol className="crr-route">
        <li className={job.status === 'accepted' ? 'crr-route__now' : 'crr-route__done'}>
          <span className="adm-muted">Забрать</span>
          <a href={mapHref(home.pickupAddress)} target="_blank" rel="noreferrer">
            {home.pickupAddress}
          </a>
        </li>
        <li className={job.status === 'picked_up' ? 'crr-route__now' : undefined}>
          <span className="adm-muted">Доставить</span>
          <a href={mapHref(job.address)} target="_blank" rel="noreferrer">
            {job.address}
          </a>
          {job.addressDetails && <span>{job.addressDetails}</span>}
        </li>
      </ol>
      {job.status === 'accepted' && job.orderPacked && <p className="crr-paid">📦 Заказ собран: его можно забирать.</p>}

      <p>
        <strong>{job.customerName}</strong>
      </p>
      <a className="btn btn--block" href={telHref(job.customerPhone)}>
        Позвонить покупателю {job.customerPhone}
      </a>
      {job.comment && (
        <p className="crr-comment">
          <span className="adm-muted">Покупатель:</span> «{job.comment}»
        </p>
      )}
      {job.shopNotes.length > 0 && (
        <div className="crr-shop-note">
          <strong>От магазина:</strong>
          {job.shopNotes.length === 1 ? (
            ` ${job.shopNotes[0]!.text}`
          ) : (
            <ul>
              {job.shopNotes.map((note) => (
                <li key={note.id}>{note.text}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      <Items items={job.items} />
      <p className="crr-paid">Заказ оплачен: денег с покупателя не берите.</p>

      {job.status === 'accepted' ? (
        <>
          <button
            type="button"
            className="btn btn--primary btn--block btn--lg"
            disabled={busy || needLocation}
            onClick={() => act(() => call('POST', `/deliveries/${job.id}/picked-up`))}
          >
            Забрал заказ
          </button>
          {needLocation && <p className="adm-muted">Кнопка заработает, когда вы включите трансляцию геопозиции (см. вверху страницы).</p>}
          {/* Two taps instead of a system dialog, which Telegram's window does not always show. */}
          <button
            type="button"
            className="btn btn--block adm-danger"
            disabled={busy}
            onClick={() => (sure ? act(() => call('POST', `/deliveries/${job.id}/release`)) : setSure(true))}
            onBlur={() => setSure(false)}
          >
            {sure ? 'Точно отказаться? Нажмите ещё раз' : 'Отказаться от заказа'}
          </button>
        </>
      ) : locked ? (
        <div className="alert alert--error" role="alert">
          <p>Слишком много неверных кодов. Позвоните в магазин: доставку закроют там.</p>
          {home.shopPhone && (
            <a className="btn btn--block" href={telHref(home.shopPhone)}>
              Позвонить в магазин
            </a>
          )}
        </div>
      ) : !job.codeRequired ? (
        // The shop has switched the code off: two presses, so a slip of the thumb closes nothing.
        <button
          type="button"
          className="btn btn--primary btn--block btn--lg"
          disabled={busy}
          onClick={() => {
            if (!sureDone) return setSureDone(true);
            setSureDone(false);
            void act(() => call('POST', `/deliveries/${job.id}/delivered`, {}));
          }}
          onBlur={() => setSureDone(false)}
        >
          {sureDone ? 'Заказ у покупателя? Нажмите ещё раз' : 'Доставил'}
        </button>
      ) : (
        <form className="crr-code" onSubmit={deliver}>
          <label className="field__label" htmlFor={`code-${job.id}`}>
            Код от покупателя
          </label>
          <input
            id={`code-${job.id}`}
            className="field__input crr-code__input"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="0000"
            maxLength={4}
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/[^\d]/g, '').slice(0, 4))}
          />
          <p className="adm-muted">Покупатель называет четыре цифры, когда получает заказ. Без кода доставку не закрыть.</p>
          <button type="submit" className="btn btn--primary btn--block btn--lg" disabled={busy || code.length !== 4}>
            Доставил
          </button>
        </form>
      )}
    </li>
  );
}

export default function CourierApp() {
  const [home, setHome] = useState<CourierHome | null>(null);
  const [access, setAccess] = useState<keyof typeof ACCESS_TEXTS | 'offline' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An answer to a button must not be overwritten by an older background refresh.
  const latest = useRef(0);

  const refresh = useCallback(() => {
    const turn = ++latest.current;
    call('GET', '/home')
      .then((data) => {
        if (latest.current !== turn) return;
        setHome(data);
        setAccess(null);
      })
      .catch((reason: unknown) => {
        if (latest.current !== turn) return;
        if (reason instanceof CourierApiError && reason.code in ACCESS_TEXTS) setAccess(reason.code as keyof typeof ACCESS_TEXTS);
        // A lost connection must not blank a page that is already showing an order.
        else setAccess((current) => current ?? 'offline');
      });
  }, []);

  useEffect(() => {
    document.title = 'Кабинет курьера — Алёша Пельменыч';
    const robots = document.createElement('meta');
    robots.name = 'robots';
    robots.content = 'noindex, nofollow';
    document.head.append(robots);
    telegramReady();
    return () => robots.remove();
  }, []);

  useEffect(() => {
    if (!telegramInitData) return;
    refresh();
    const timer = window.setInterval(() => document.visibilityState === 'visible' && refresh(), REFRESH_MS);
    const onVisible = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  const act: Act = async (work) => {
    const turn = ++latest.current;
    setBusy(true);
    setError(null);
    try {
      const data = await work();
      if (latest.current === turn) setHome(data);
      return true;
    } catch (reason) {
      setError(actionText(reason));
      // Whatever went wrong, the lists may have changed: somebody else took the order, the shop cancelled it.
      refresh();
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!telegramInitData) {
    return (
      <Notice title="Кабинет курьера">
        <p>Кабинет открывается только из Telegram: в чате с ботом доставки нажмите «Кабинет».</p>
      </Notice>
    );
  }
  if (access && access !== 'offline') {
    return (
      <Notice title={ACCESS_TEXTS[access].title}>
        <p>{ACCESS_TEXTS[access].text}</p>
      </Notice>
    );
  }
  if (!home) {
    return (
      <Notice title="Кабинет курьера">
        <p className="adm-muted">{access === 'offline' ? 'Нет связи. Проверьте интернет.' : 'Загружаем…'}</p>
        {access === 'offline' && (
          <button type="button" className="btn" onClick={refresh}>
            Повторить
          </button>
        )}
      </Notice>
    );
  }

  return (
    <div className="adm crr">
      <header className="adm-bar">
        <span className="adm-bar__brand">
          <Logo className="adm-bar__logo" />
          <span>
            {home.courier.firstName} · {COURIER_LEVEL_LABELS[home.courier.level]}
          </span>
        </span>
      </header>

      <main className="adm-main">
        {error && (
          <p className="alert alert--error crr-error" role="alert">
            {error}
          </p>
        )}

        {home.tracking.live ? (
          <p className="crr-tracking crr-tracking--on">📍 Геопозиция транслируется: покупатель видит вас на карте.</p>
        ) : (
          (home.tracking.required || home.active.length > 0) && (
            <div className="crr-tracking">
              <strong>{home.tracking.required ? 'Включите трансляцию геопозиции' : 'Покажите покупателю, где вы'}</strong>
              <p>
                В чате с ботом доставки нажмите 📎 → «Геопозиция» → «Транслировать геопозицию» и выберите срок не меньше часа.
                {home.tracking.required ? ' Без этого заказ нельзя отметить как забранный.' : ' Это по желанию.'}
              </p>
            </div>
          )
        )}

        {home.active.length > 0 && (
          <section>
            <h2 className="crr-title">Мои заказы</h2>
            <ul className="adm-list">
              {home.active.map((job) => (
                <JobCard key={job.id} job={job} home={home} busy={busy} act={act} />
              ))}
            </ul>
          </section>
        )}

        <section>
          <h2 className="crr-title">Свободные заказы</h2>
          {home.offers.length === 0 ? (
            <p className="adm-muted">Сейчас свободных заказов нет. Когда появится новый, бот напишет вам в чат.</p>
          ) : (
            <ul className="adm-list">
              {home.offers.map((offer) => (
                <OfferCard key={offer.id} offer={offer} pickupAddress={home.pickupAddress} busy={busy} act={act} />
              ))}
            </ul>
          )}
        </section>

        {home.courier.level === 'novice' && (
          <p className="adm-muted">
            Вы новичок: один заказ за раз и заказы до {formatAmd(NOVICE_MAX_ORDER_AMD)}. После {TRUSTED_AFTER_DELIVERIES} доставок
            ограничения снимаются.
          </p>
        )}

        <section>
          <h2 className="crr-title">Заработок</h2>
          <div className="adm-stats adm-stats--three">
            <div className="adm-stat">
              <span className="adm-stat__value">{home.totals.delivered}</span>
              <span className="adm-stat__label">{plural(home.totals.delivered, ['Доставка', 'Доставки', 'Доставок'])}</span>
            </div>
            <div className={`adm-stat${home.totals.owedAmd > 0 ? ' adm-stat--hot' : ''}`}>
              <span className="adm-stat__value adm-stat__value--money">{formatAmd(home.totals.owedAmd)}</span>
              <span className="adm-stat__label">К выплате</span>
            </div>
            <div className="adm-stat">
              <span className="adm-stat__value adm-stat__value--money">{formatAmd(home.totals.paidAmd)}</span>
              <span className="adm-stat__label">Уже выплачено</span>
            </div>
          </div>
        </section>

        {home.history.length > 0 && (
          <section>
            <h2 className="crr-title">История</h2>
            <ul className="adm-card crr-history">
              {home.history.map((job) => (
                <li key={job.id}>
                  <span>
                    <strong>{job.orderNumber}</strong>
                    {job.area && ` · ${job.area}`}
                    <span className="adm-muted"> {day.format(new Date(job.deliveredAt))}</span>
                  </span>
                  <span className="adm-num">
                    {formatAmd(job.feeAmd)}
                    <span className="adm-muted"> {job.feePaid ? 'выплачено' : 'к выплате'}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    </div>
  );
}
