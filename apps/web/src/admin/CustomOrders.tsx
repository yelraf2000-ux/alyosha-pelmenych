import { formatAmd, formatKg, type AdminCustomOrder, type AdminRecipeOrder, type OrderStatus } from '@alyosha/shared';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { adminApi } from './api';
import { ContactLinks, errorText, formatDateTime, LoadState, OwnerNote, PageHead, StatusBadge, useLoad } from './shared';

const ACTIONS: { status: OrderStatus; label: string }[] = [
  { status: 'confirmed', label: 'Подтвердить' },
  { status: 'done', label: 'Выполнен' },
  { status: 'new', label: 'Вернуть в новые' },
  { status: 'cancelled', label: 'Отменить' },
];

function RecipeCard({
  order,
  onChanged,
  onDeleted,
  onError,
}: {
  order: AdminCustomOrder;
  onChanged: (order: AdminCustomOrder) => void;
  onDeleted: () => void;
  onError: (message: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [price, setPrice] = useState(order.priceAmd === null ? '' : String(order.priceAmd));
  const priceChanged = price !== (order.priceAmd === null ? '' : String(order.priceAmd));

  async function savePrice() {
    setBusy(true);
    onError(null);
    try {
      onChanged(await adminApi.setCustomOrderPrice(order.id, price.trim() ? Number(price) : null));
    } catch (reason) {
      onError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(status: OrderStatus) {
    setBusy(true);
    onError(null);
    try {
      onChanged(await adminApi.setCustomOrderStatus(order.id, status));
    } catch (reason) {
      onError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm(`Удалить заявку ${order.publicNumber} навсегда? Вернуть её будет нельзя, покупателю ничего не придёт.`)) {
      return;
    }
    setBusy(true);
    onError(null);
    try {
      await adminApi.deleteCustomOrder(order.id);
      onDeleted();
    } catch (reason) {
      onError(errorText(reason));
      setBusy(false);
    }
  }

  const list = (options: string[]) => (options.length > 0 ? options.join(', ') : '—');

  return (
    <li className="adm-card adm-recipe">
      <div className="adm-recipe__head">
        <span className="adm-row__main">
          <strong>{order.publicNumber}</strong>
          <StatusBadge status={order.status} />
        </span>
        <span className="adm-muted">{formatDateTime(order.createdAt)}</span>
      </div>
      <p className="adm-recipe__name">
        «{order.recipeName}» · {formatKg(order.weightGrams)}
        {order.priceAmd !== null && ` · ${formatAmd(order.priceAmd)}`}
      </p>
      <dl className="adm-recipe__parts">
        <div>
          <dt>Основа</dt>
          <dd>{order.base}</dd>
        </div>
        <div>
          <dt>Начинка</dt>
          <dd>{list(order.modifiers)}</dd>
        </div>
        <div>
          <dt>Специи</dt>
          <dd>{list(order.spices)}</dd>
        </div>
      </dl>
      <p>
        <strong>{order.customerName}</strong>
      </p>
      <ContactLinks phone={order.customerPhone} telegram={order.customerTelegram} />
      <p className="adm-muted">
        {order.telegramLinked
          ? 'Покупатель подключил бота: о смене статуса ему придёт сообщение в Telegram.'
          : 'Бота покупатель не подключил: о заказе сообщите ему сами.'}
      </p>
      {order.comment && <p className="adm-recipe__comment">«{order.comment}»</p>}
      <form
        className="adm-recipe__price"
        onSubmit={(event) => {
          event.preventDefault();
          if (priceChanged && !busy) void savePrice();
        }}
      >
        <label className="field__label" htmlFor={`recipe-price-${order.id}`}>
          Цена, ֏
        </label>
        <input
          id={`recipe-price-${order.id}`}
          className="field__input"
          inputMode="numeric"
          value={price}
          placeholder="Не указана"
          onChange={(event) => setPrice(event.target.value.replace(/[^\d]/g, ''))}
        />
        {priceChanged && (
          <button type="submit" className="btn btn--primary" disabled={busy}>
            Сохранить
          </button>
        )}
        {!priceChanged && order.priceAmd !== null && (
          <span className="adm-muted">Входит в статистику. Покупатель увидит её при подтверждении.</span>
        )}
      </form>
      <OwnerNote
        note={order.ownerNote}
        onSave={async (text) => {
          const updated = await adminApi.setCustomOrderNote(order.id, text);
          onChanged(updated);
          return updated.ownerNote;
        }}
      />
      <div className="adm-actions">
        {ACTIONS.filter((action) => action.status !== order.status).map((action) => (
          <button
            key={action.status}
            type="button"
            className={action.status === 'cancelled' ? 'btn adm-danger' : action.status === 'confirmed' || action.status === 'done' ? 'btn btn--primary' : 'btn'}
            disabled={busy}
            onClick={() => setStatus(action.status)}
          >
            {action.label}
          </button>
        ))}
        {/* Apart from the status buttons, at the far end of the row. */}
        <button type="button" className="btn adm-danger adm-actions__last" disabled={busy} onClick={remove}>
          Удалить
        </button>
      </div>
    </li>
  );
}

/** «Свой рецепт» requests: what the buyer put together and how to reach them. There is no price here. */
/** A recipe that came through the cart: shown here, handled in its order. */
function RecipeOrderCard({ item }: { item: AdminRecipeOrder }) {
  const { recipe } = item;
  return (
    <li className="adm-card adm-recipe">
      <div className="adm-recipe__head">
        <span className="adm-row__main">
          <strong>{item.publicNumber}</strong>
          <StatusBadge status={item.status} />
        </span>
        <span className="adm-muted">{formatDateTime(item.createdAt)}</span>
      </div>
      <p className="adm-recipe__name">
        «{recipe.recipeName}» · {formatKg(recipe.weightGrams)} · {recipe.priceAmd === null ? 'цена не названа' : formatAmd(recipe.priceAmd)}
      </p>
      <dl className="adm-recipe__parts">
        <div>
          <dt>Основа</dt>
          <dd>{recipe.base}</dd>
        </div>
        <div>
          <dt>Начинка</dt>
          <dd>{recipe.modifiers.length ? recipe.modifiers.join(', ') : '—'}</dd>
        </div>
        <div>
          <dt>Специи</dt>
          <dd>{recipe.spices.length ? recipe.spices.join(', ') : '—'}</dd>
        </div>
      </dl>
      <p>
        <strong>{item.customerName}</strong>
      </p>
      {/* The order's own note: written here or on the order's page, it is the same one. */}
      <OwnerNote
        note={item.ownerNote}
        onSave={async (text) => (await adminApi.setOrderNote(item.orderId, text)).ownerNote}
      />
      <div className="adm-actions">
        <Link to={`/admin/orders/${item.orderId}`} className="btn btn--primary">
          Открыть заказ
        </Link>
      </div>
    </li>
  );
}

export function CustomOrdersPage() {
  const recipeOrders = useLoad(() => adminApi.recipeOrders(), [], { refreshOnFocus: true });
  const { data: orders, setData, error, reload } = useLoad(() => adminApi.customOrders(), [], { refreshOnFocus: true });
  const [actionError, setActionError] = useState<string | null>(null);

  return (
    <>
      <PageHead title="Свои рецепты" />
      <p className="adm-muted">
        Рецепты из заказов: цена, адрес и курьер — в самом заказе. Ниже остались заявки, оставленные раньше. Что можно
        выбрать, настраивается в «Настройках».
      </p>

      <h2>В заказах</h2>
      {!recipeOrders.data ? (
        <LoadState error={recipeOrders.error} onRetry={recipeOrders.reload} />
      ) : recipeOrders.data.length === 0 ? (
        <p className="adm-muted">Заказов с рецептом пока нет.</p>
      ) : (
        <ul className="adm-list">
          {recipeOrders.data.map((item) => (
            <RecipeOrderCard key={item.recipe.id} item={item} />
          ))}
        </ul>
      )}

      <h2 className="adm-subhead">Заявки, оставленные раньше</h2>

      {actionError && (
        <p className="alert alert--error" role="alert">
          {actionError}
        </p>
      )}

      {!orders ? (
        <LoadState error={error} onRetry={reload} />
      ) : orders.length === 0 ? (
        <p className="adm-muted">Заявок пока нет.</p>
      ) : (
        <ul className="adm-list">
          {orders.map((order) => (
            <RecipeCard
              key={order.id}
              order={order}
              onError={setActionError}
              onChanged={(changed) => setData(orders.map((item) => (item.id === changed.id ? changed : item)))}
              onDeleted={() => setData(orders.filter((item) => item.id !== order.id))}
            />
          ))}
        </ul>
      )}
    </>
  );
}
