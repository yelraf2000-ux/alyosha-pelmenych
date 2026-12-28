import { formatAmd, formatDistance, formatKg, ORDER_STATUSES, yandexRouteUrl, yandexRouteWidgetUrl, type AdminOrder, type AdminOrderSummary, type OrderStatus, type StockShortage } from '@alyosha/shared';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { YandexMap } from '../components/YandexMap';
import { adminApi, ApiError } from './api';
import { OrderDelivery } from './Delivery';
import { OrderEditor } from './OrderEditor';
import { ContactLinks, errorText, formatDateTime, LoadState, OwnerNote, PageHead, StatusBadge, useLoad } from './shared';

const FILTERS: { value: OrderStatus | ''; label: string }[] = [
  { value: '', label: 'Все' },
  { value: 'new', label: 'Новые' },
  { value: 'confirmed', label: 'Подтверждённые' },
  { value: 'packed', label: 'Собранные' },
  { value: 'done', label: 'Выполненные' },
  { value: 'cancelled', label: 'Отменённые' },
];

function readStatus(value: string | null): OrderStatus | undefined {
  return (ORDER_STATUSES as readonly string[]).includes(value ?? '') ? (value as OrderStatus) : undefined;
}

export function OrdersPage() {
  const [params, setParams] = useSearchParams();
  const status = readStatus(params.get('status'));

  const first = useLoad(() => adminApi.orders(status, 0), [status], { refreshOnFocus: true });
  // Pages after the first one, added by «Показать ещё».
  const [more, setMore] = useState<AdminOrderSummary[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);

  useEffect(() => {
    setMore([]);
    setMoreError(null);
    setHasMore(first.data?.hasMore ?? false);
  }, [first.data]);

  const orders = first.data ? [...first.data.orders, ...more] : null;

  async function loadMore() {
    if (!orders) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await adminApi.orders(status, orders.length);
      setMore((current) => [...current, ...page.orders]);
      setHasMore(page.hasMore);
    } catch (reason) {
      setMoreError(errorText(reason));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <>
      <PageHead title="Заказы">
        <Link to="stats" className="btn">
          Статистика
        </Link>
      </PageHead>

      <div className="chips" role="group" aria-label="Статус">
        {FILTERS.map((filter) => (
          <button
            key={filter.value}
            type="button"
            className={`chip${(status ?? '') === filter.value ? ' chip--active' : ''}`}
            aria-pressed={(status ?? '') === filter.value}
            onClick={() => setParams(filter.value ? { status: filter.value } : {})}
          >
            {filter.label}
          </button>
        ))}
      </div>

      {!orders ? (
        <LoadState error={first.error} onRetry={first.reload} />
      ) : orders.length === 0 ? (
        <p className="adm-muted">Здесь пока нет заказов.</p>
      ) : (
        <ul className="adm-list">
          {orders.map((order) => (
            <li key={order.id}>
              <Link to={String(order.id)} className="adm-row">
                <span className="adm-row__main">
                  <strong>{order.publicNumber}</strong>
                  <StatusBadge status={order.status} />
                  {order.isPreorder && <span className="adm-tag adm-tag--preorder">предзаказ</span>}
                  {order.recipeName && <span className="adm-tag adm-tag--preorder">свой рецепт</span>}
                </span>
                <span className="adm-row__sub">
                  {order.customerName} · {order.deliveryMethod === 'pickup' ? 'самовывоз' : 'курьер'} ·{' '}
                  {order.recipeName && order.itemsCount === 0 ? 'рецепт' : `${order.itemsCount} шт.${order.recipeName ? ' + рецепт' : ''}`}
                </span>
                {order.ownerNote && <span className="adm-row__note">Заметка: {order.ownerNote.split('\n')[0]}</span>}
                <span className="adm-row__side">
                  <strong>{formatAmd(order.totalAmd)}</strong>
                  <span className="adm-muted">{formatDateTime(order.createdAt)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {moreError && <p className="alert alert--error">{moreError}</p>}
      {orders && hasMore && (
        <button type="button" className="btn btn--block" onClick={loadMore} disabled={loadingMore}>
          {loadingMore ? 'Загружаем…' : 'Показать ещё'}
        </button>
      )}
    </>
  );
}

/** Whether the buyer hears about status changes from the shop's Telegram bot. */
const BOT_ON = 'Покупатель подключил бота: о смене статуса ему придёт сообщение в Telegram.';
const BOT_OFF = 'Бота покупатель не подключил: о заказе сообщите ему сами.';

const ACTIONS: { status: OrderStatus; label: string }[] = [
  { status: 'confirmed', label: 'Подтвердить' },
  { status: 'packed', label: 'Собран' },
  { status: 'done', label: 'Выполнен' },
  { status: 'new', label: 'Вернуть в новые' },
  { status: 'cancelled', label: 'Отменить заказ' },
];

export function OrderPage() {
  const id = Number(useParams().id);
  const { data: order, setData, error, reload } = useLoad(() => adminApi.order(id), [id]);
  // Where the route to the buyer starts. Without it the page simply has no route link.
  const { data: shop } = useLoad(() => adminApi.settings(), []);
  const pickupAddress = shop?.pickupAddress.trim() ?? '';
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [shortages, setShortages] = useState<StockShortage[]>([]);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const navigate = useNavigate();

  if (!order) {
    return (
      <>
        <Link to=".." relative="path" className="adm-back">
          ← Все заказы
        </Link>
        <LoadState error={error} onRetry={reload} />
      </>
    );
  }

  async function change(status: OrderStatus) {
    if (!order) return;
    if (status === 'cancelled' && !window.confirm('Отменить заказ? Товары из него вернутся на склад.')) return;
    if (order.status === 'cancelled' && !window.confirm('Вернуть заказ в работу? Товары снова спишутся со склада.')) {
      return;
    }
    setBusy(true);
    setActionError(null);
    setShortages([]);
    try {
      const result = await adminApi.setOrderStatus(order.id, status);
      setData(result.order);
    } catch (reason) {
      setActionError(errorText(reason));
      if (reason instanceof ApiError && reason.body?.shortages) setShortages(reason.body.shortages);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!order) return;
    // A new or confirmed order still has its goods set aside.
    const holdsGoods = order.status === 'new' || order.status === 'confirmed' || order.status === 'packed';
    const question =
      `Удалить заказ ${order.publicNumber} навсегда? Вернуть его будет нельзя.` +
      (holdsGoods ? ' Товары из него вернутся на склад.' : '');
    if (!window.confirm(question)) return;
    setBusy(true);
    setDeleteError(null);
    try {
      await adminApi.deleteOrder(order.id);
      navigate('..', { relative: 'path', replace: true });
    } catch (reason) {
      setDeleteError(errorText(reason));
      setBusy(false);
    }
  }

  return (
    <>
      <Link to=".." relative="path" className="adm-back">
        ← Все заказы
      </Link>
      <PageHead title={`Заказ ${order.publicNumber}`}>
        <StatusBadge status={order.status} />
        {order.isPreorder && <span className="adm-tag adm-tag--preorder">предзаказ</span>}
        {!editing && (
          <button type="button" className="btn" onClick={() => setEditing(true)}>
            Изменить заказ
          </button>
        )}
      </PageHead>
      <p className="adm-muted">Оформлен {formatDateTime(order.createdAt)}</p>

      <section className="adm-card">
        <h2>Статус</h2>
        <div className="adm-actions">
          {ACTIONS.filter((action) => action.status !== order.status).map((action) => (
            <button
              key={action.status}
              type="button"
              className={`btn${action.status === 'cancelled' ? ' adm-danger' : action.status === 'confirmed' && order.status === 'new' ? ' btn--primary' : ''}`}
              disabled={busy}
              onClick={() => change(action.status)}
            >
              {action.label}
            </button>
          ))}
        </div>
        {actionError && (
          <div className="alert alert--error" role="alert">
            <p>{actionError}</p>
            {shortages.length > 0 && (
              <ul>
                {shortages.map((shortage) => (
                  <li key={shortage.productId}>
                    {shortage.name}: на складе {shortage.available} шт.
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      <OwnerNote
        card
        note={order.ownerNote}
        onSave={async (text) => {
          const updated = await adminApi.setOrderNote(order.id, text);
          setData(updated);
          return updated.ownerNote;
        }}
      />

      {editing ? (
        <OrderEditor
          order={order}
          onCancel={() => setEditing(false)}
          onSaved={(saved) => {
            setData(saved);
            setEditing(false);
          }}
        />
      ) : (
      <>
      <section className="adm-card">
        <h2>Покупатель</h2>
        <p className="adm-big">{order.customerName}</p>
        <ContactLinks phone={order.customerPhone} telegram={order.customerTelegram} />
        <p className="adm-muted">{order.telegramLinked ? BOT_ON : BOT_OFF}</p>
        {order.comment && (
          <p className="adm-note">
            <span className="adm-muted">Комментарий:</span> {order.comment}
          </p>
        )}
      </section>

      <section className="adm-card">
        <h2>{order.deliveryMethod === 'pickup' ? 'Самовывоз' : 'Доставка курьером'}</h2>
        {order.deliveryAddress && <p className="adm-big">{order.deliveryAddress}</p>}
        {order.deliveryDetails && <p>{order.deliveryDetails}</p>}
        {order.deliveryDistanceM !== null && order.courierFeeAmd !== null && (
          <p>
            По дороге от магазина: <strong>{formatDistance(order.deliveryDistanceM)}</strong>. Доставка по тарифу:{' '}
            <strong>{formatAmd(order.courierFeeAmd)}</strong>
            {order.deliveryShopAmd ? `, из них магазину ${formatAmd(order.deliveryShopAmd)}` : ''}
            {order.deliveryFeeAmd === 0 && ' (для покупателя бесплатно, курьеру платит магазин)'}.
          </p>
        )}
        {/* Yandex Maps, in a new tab: the way from the shop to this address, with its kilometres. */}
        {order.deliveryAddress && order.deliveryMethod === 'courier' && pickupAddress && (
          <a className="btn" href={yandexRouteUrl(pickupAddress, order.deliveryAddress)} target="_blank" rel="noreferrer">
            Открыть маршрут в Яндекс Картах
          </a>
        )}
        {/* The same route right here: Yandex's own map in a frame, with its kilometres and minutes. */}
        {order.deliveryAddress && order.deliveryMethod === 'courier' && pickupAddress && (
          <YandexMap src={yandexRouteWidgetUrl(pickupAddress, order.deliveryAddress)} title="Маршрут от магазина до покупателя" />
        )}
      </section>

      {order.deliveryMethod === 'courier' && <OrderDelivery order={order} onChanged={setData} />}

      <section className="adm-card">
        <h2>Состав</h2>
        <table className="adm-table">
          <tbody>
            {order.items.map((item) => (
              <tr key={item.productId}>
                <td>
                  {item.name}
                  <span className="adm-muted">
                    {' '}
                    × {item.qty} по {formatAmd(item.priceAmd)}
                  </span>
                  {item.preorderQty > 0 && (
                    <span className="adm-tag adm-tag--preorder">
                      {item.preorderQty === item.qty ? 'под заказ' : `под заказ: ${item.preorderQty}`}
                    </span>
                  )}
                </td>
                <td className="adm-num">{formatAmd(item.priceAmd * item.qty)}</td>
              </tr>
            ))}
            {order.recipe && (
              <tr>
                <td>
                  Свой рецепт «{order.recipe.recipeName}»<span className="adm-muted"> · {formatKg(order.recipe.weightGrams)}</span>
                  <dl className="adm-recipe__parts">
                    <div>
                      <dt>Основа</dt>
                      <dd>{order.recipe.base}</dd>
                    </div>
                    <div>
                      <dt>Начинка</dt>
                      <dd>{order.recipe.modifiers.join(', ') || '—'}</dd>
                    </div>
                    <div>
                      <dt>Специи</dt>
                      <dd>{order.recipe.spices.join(', ') || '—'}</dd>
                    </div>
                  </dl>
                </td>
                <td className="adm-num">{order.recipe.priceAmd === null ? 'цена не названа' : formatAmd(order.recipe.priceAmd)}</td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr>
              <td>Товары</td>
              <td className="adm-num">
                {formatAmd(order.itemsTotalAmd)}
                {order.recipe && order.recipe.priceAmd === null && ' + рецепт'}
              </td>
            </tr>
            {order.discountAmd > 0 && (
              <tr className="adm-discount">
                <td>Промокод {order.promoCode}</td>
                <td className="adm-num">−{formatAmd(order.discountAmd)}</td>
              </tr>
            )}
            <tr>
              <td>Доставка</td>
              <td className="adm-num">
                {order.deliveryExtra
                  ? 'отдельно, курьеру'
                  : order.deliveryFeeAmd === 0
                    ? 'бесплатно'
                    : formatAmd(order.deliveryFeeAmd)}
              </td>
            </tr>
            <tr className="adm-total">
              <td>Итого</td>
              <td className="adm-num">
                {formatAmd(order.totalAmd)}
                {order.recipe && order.recipe.priceAmd === null && ' + рецепт'}
                {order.deliveryExtra && ' + доставка'}
              </td>
            </tr>
          </tfoot>
        </table>
        {order.recipe && <RecipePrice key={order.recipe.priceAmd ?? 'none'} order={order} onSaved={setData} />}
      </section>
      </>
      )}

      <section className="adm-card">
        <h2>Удаление</h2>
        <p className="adm-muted">
          Для пробных и ошибочных заказов. Заказ пропадёт из списка и из статистики, покупателю ничего не придёт. Если
          настоящий заказ сорвался, его лучше отменить: тогда он останется в истории.
        </p>
        <div className="adm-actions">
          <button type="button" className="btn adm-danger" disabled={busy} onClick={remove}>
            Удалить заказ
          </button>
        </div>
        {deleteError && (
          <p className="alert alert--error" role="alert">
            {deleteError}
          </p>
        )}
      </section>
    </>
  );
}

/** The owner names what the buyer's own recipe costs; the order's sums and the buyer's bot follow. */
function RecipePrice({ order, onSaved }: { order: AdminOrder; onSaved: (order: AdminOrder) => void }) {
  const saved = order.recipe?.priceAmd ?? null;
  const [price, setPrice] = useState(saved === null ? '' : String(saved));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next = price === '' ? null : Number(price);
  const changed = next !== saved;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      onSaved(await adminApi.setRecipePrice(order.id, next));
    } catch (reason) {
      setError(errorText(reason));
      setBusy(false);
    }
  }

  return (
    <form
      className="adm-recipe__price"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !busy) void save();
      }}
    >
      <label className="field__label" htmlFor="order-recipe-price">
        Цена рецепта, ֏
      </label>
      <input
        id="order-recipe-price"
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
