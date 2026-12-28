import type { CourierLocation, OrderStatus } from '@alyosha/shared';
import { useCallback, useEffect, useRef, useState, type DependencyList, type FormEvent, type ReactNode } from 'react';
import { telHref } from '../lib/format';
import { ApiError } from './api';

// The admin is used by one Russian-speaking owner, so its texts are written in place
// rather than going through the storefront's translation dictionary.

export const STATUS_LABELS: Record<OrderStatus, string> = {
  new: 'Новый',
  confirmed: 'Подтверждён',
  packed: 'Собран',
  done: 'Выполнен',
  cancelled: 'Отменён',
};

const ERROR_TEXTS: Record<string, string> = {
  wrong_password: 'Неверный пароль.',
  bad_link: 'Ссылка устарела или уже использована. Отправьте боту /password ещё раз: он пришлёт новую.',
  rate_limited: 'Слишком много попыток. Подождите 15 минут и попробуйте снова.',
  invalid: 'Проверьте заполненные поля.',
  not_found: 'Не найдено. Возможно, это уже удалили.',
  slug_taken: 'Такой адрес страницы уже занят другим товаром.',
  code_taken: 'Такой промокод уже есть. Придумайте другой.',
  has_orders: 'Этот товар есть в заказах, удалить его нельзя. Снимите галочку «На сайте», чтобы скрыть его.',
  bad_image: 'Это не похоже на фото. Подойдут JPG, PNG или WebP.',
  too_large: 'Файл слишком большой. Фото — до 12 МБ, видео — до 100 МБ.',
  bad_video: 'Не получилось прочитать это видео. Подойдёт обычный ролик с телефона (MP4 или MOV).',
  video_busy: 'Сейчас обрабатывается другое видео. Подождите минуту и попробуйте ещё раз.',
  insufficient_stock: 'Не хватает товара на складе.',
  has_products: 'В этой категории есть товары. Сначала перенесите их в другую.',
  has_deliveries: 'Этот курьер возил заказы, удалить его нельзя: это история магазина. Его можно заблокировать.',
  not_courier: 'Этот заказ покупатель забирает сам.',
  order_closed: 'Заказ уже выполнен или отменён.',
  delivery_exists: 'Этот заказ уже отправлен курьерам. Обновите страницу.',
  delivery_gone: 'Эту доставку уже закрыли или отменили. Обновите страницу.',
  no_courier: 'Этот курьер больше не работает. Выберите другого.',
  taken: 'Этот заказ уже взяли.',
  forbidden_origin: 'Запрос отклонён. Откройте админку по адресу сайта и попробуйте снова.',
};

export function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    return ERROR_TEXTS[error.code] ?? 'Что-то пошло не так. Попробуйте ещё раз.';
  }
  return 'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.';
}

const dateTime = new Intl.DateTimeFormat('ru', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

export function formatDateTime(iso: string): string {
  return dateTime.format(new Date(iso));
}

/**
 * Loads data for a page. With `refreshOnFocus` the data is loaded again whenever the owner
 * comes back to the tab — lists should be fresh; forms being edited must not be.
 */
export function useLoad<T>(load: () => Promise<T>, deps: DependencyList, options: { refreshOnFocus?: boolean } = {}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const latest = useRef(0);

  const reload = useCallback(() => {
    const call = ++latest.current;
    setLoading(true);
    load()
      .then((result) => {
        if (latest.current !== call) return;
        setData(result);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (latest.current === call) setError(errorText(reason));
      })
      .finally(() => {
        if (latest.current === call) setLoading(false);
      });
    // `load` is recreated on every render; the caller lists what it depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    reload();
    return () => {
      latest.current += 1;
    };
  }, [reload]);

  const refreshOnFocus = options.refreshOnFocus ?? false;
  useEffect(() => {
    if (!refreshOnFocus) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refreshOnFocus, reload]);

  return { data, setData, error, loading, reload };
}

/** Shown in place of a page while its data is loading or failed to load. */
export function LoadState({ error, onRetry }: { error: string | null; onRetry: () => void }) {
  if (!error) return <p className="adm-muted">Загружаем…</p>;
  return (
    <div className="alert alert--error" role="alert">
      <p>{error}</p>
      <button type="button" className="link-btn" onClick={onRetry}>
        Повторить
      </button>
    </div>
  );
}

export function PageHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="adm-head">
      <h1>{title}</h1>
      {children && <div className="adm-head__actions">{children}</div>}
    </div>
  );
}

export function StatusBadge({ status }: { status: OrderStatus }) {
  return <span className={`adm-status adm-status--${status}`}>{STATUS_LABELS[status]}</span>;
}

/** Where a courier is, as a link to the map, with how fresh the point is. */
export function WhereOnMap({ location }: { location: CourierLocation }) {
  return (
    <>
      <a href={`https://yandex.com/maps/?pt=${location.lng},${location.lat}&z=16&l=map`} target="_blank" rel="noreferrer">
        на карте
      </a>{' '}
      <span className="adm-muted">
        {location.live ? 'транслирует, точка от' : 'трансляция выключена, последняя точка от'} {formatDateTime(location.at)}
      </span>
    </>
  );
}

/** One-tap ways to reach a buyer (SPEC §7). */
export function ContactLinks({ phone, telegram }: { phone: string; telegram: string | null }) {
  return (
    <div className="adm-contacts">
      <a className="btn" href={telHref(phone)}>
        Позвонить {phone}
      </a>
      {telegram && (
        <a className="btn" href={`https://t.me/${telegram}`} target="_blank" rel="noreferrer">
          Telegram @{telegram}
        </a>
      )}
    </div>
  );
}

/**
 * «Заметка для себя»: the owner's own note on an order, a «Свой рецепт» request or a courier, kept for him
 * alone. `onSave` stores the text and answers the note as saved. `card`: a card of its own.
 */
export function OwnerNote({
  note,
  onSave,
  card = false,
  placeholder = 'Например: позвонить после 18:00, оплата наличными',
  hint = 'Видна только вам, в админке. Покупатель её не видит, и в Telegram она ему не приходит.',
}: {
  note: string | null;
  onSave: (text: string) => Promise<string | null>;
  card?: boolean;
  placeholder?: string;
  /** Who does not see the note: a buyer by default. */
  hint?: string;
}) {
  const saved = note ?? '';
  const [text, setText] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const changed = text.trim() !== saved;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!changed || busy) return;
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      setText((await onSave(text)) ?? '');
      setDone(true);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={card ? 'adm-card adm-owner-note' : 'adm-owner-note'} onSubmit={save}>
      {card ? <h2>Заметка для себя</h2> : <span className="field__label">Заметка для себя</span>}
      <textarea
        className="field__input"
        rows={3}
        maxLength={2000}
        value={text}
        aria-label="Заметка для себя"
        placeholder={placeholder}
        onChange={(event) => {
          setText(event.target.value);
          setDone(false);
        }}
      />
      <p className="adm-muted">{hint}</p>
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      {(changed || done) && (
        <div className="adm-actions">
          {changed ? (
            <button type="submit" className="btn btn--primary" disabled={busy}>
              {busy ? 'Сохраняем…' : 'Сохранить заметку'}
            </button>
          ) : (
            <span className="adm-muted" role="status">
              Сохранено.
            </span>
          )}
        </div>
      )}
    </form>
  );
}
