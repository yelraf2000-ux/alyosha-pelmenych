import {
  COURIER_LEVEL_LABELS,
  COURIER_LEVELS,
  COURIER_STATUS_LABELS,
  COURIER_TRANSPORT_LABELS,
  COURIER_TRANSPORTS,
  type AdminCourier,
  type CourierPatch,
  type CourierTransport,
} from '@alyosha/shared';
import { DELIVERY_STATUS_LABELS } from '@alyosha/shared';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { formatAmd, plural } from '../lib/format';
import { adminApi } from './api';
import { ContactLinks, errorText, formatDateTime, LoadState, OwnerNote, PageHead, useLoad, WhereOnMap } from './shared';

const GROUPS: { status: AdminCourier['status']; title: string; empty: string | null }[] = [
  { status: 'pending', title: 'Ждут подтверждения', empty: null },
  { status: 'approved', title: 'Работают', empty: 'Подтверждённых курьеров пока нет.' },
  { status: 'blocked', title: 'Заблокированы', empty: null },
];

function CourierCard({
  courier,
  onChanged,
  onDeleted,
  onError,
  onPaid,
}: {
  courier: AdminCourier;
  onChanged: (courier: AdminCourier) => void;
  onDeleted: () => void;
  onError: (message: string | null) => void;
  onPaid: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const name = `${courier.firstName} ${courier.lastName}`;

  async function change(patch: CourierPatch) {
    setBusy(true);
    onError(null);
    try {
      onChanged(await adminApi.updateCourier(courier.id, patch));
    } catch (reason) {
      onError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm(`Удалить курьера «${name}» навсегда? Анкета и фото будут стёрты. Ему ничего не придёт.`)) return;
    setBusy(true);
    onError(null);
    try {
      await adminApi.deleteCourier(courier.id);
      onDeleted();
    } catch (reason) {
      onError(errorText(reason));
      setBusy(false);
    }
  }

  const slips = [
    courier.releasedCount > 0 && `отказался от взятых: ${courier.releasedCount}`,
    courier.lateCount > 0 && `опоздал к выдаче: ${courier.lateCount}`,
    courier.trackingLostCount > 0 && `выключал геопозицию в пути: ${courier.trackingLostCount}`,
  ].filter((slip): slip is string => Boolean(slip));

  async function pay() {
    if (!window.confirm(`Отметить, что вы выплатили ${formatAmd(courier.owedAmd)} курьеру «${name}»? Бот сообщит ему сумму.`)) return;
    setBusy(true);
    onError(null);
    try {
      await adminApi.payCourier(courier.id);
      onPaid();
    } catch (reason) {
      onError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="adm-card adm-courier">
      <div className="adm-courier__top">
        {courier.hasSelfie ? (
          <a href={adminApi.courierSelfieUrl(courier.id)} target="_blank" rel="noreferrer" className="adm-courier__photo">
            <img src={adminApi.courierSelfieUrl(courier.id)} alt={`Фото: ${name}`} loading="lazy" />
          </a>
        ) : (
          <span className="adm-courier__photo adm-courier__photo--none">Нет фото</span>
        )}
        <div className="adm-courier__who">
          <strong className="adm-courier__name">
            {courier.isFavourite && <span title="Избранный">★ </span>}
            {name}
          </strong>
          <span>
            {courier.district} · {courier.transport ? COURIER_TRANSPORT_LABELS[courier.transport] : 'транспорт не указан'}
          </span>
          <span className="adm-muted">
            {COURIER_STATUS_LABELS[courier.status]} · {COURIER_LEVEL_LABELS[courier.level]}
          </span>
          <span className="adm-muted">Анкета от {formatDateTime(courier.createdAt)}</span>
        </div>
      </div>

      <ContactLinks phone={courier.phone} telegram={courier.telegramUsername} />

      {(courier.deliveredCount > 0 || courier.activeCount > 0) && (
        <p className="adm-courier__work">
          {courier.deliveredCount} {plural(courier.deliveredCount, ['доставка', 'доставки', 'доставок'])}
          {courier.avgDeliveryMinutes !== null && ` · в среднем ${courier.avgDeliveryMinutes} мин от выдачи до двери`}
          {courier.activeCount > 0 && ` · сейчас везёт: ${courier.activeCount}`}
        </p>
      )}
      {/* What went wrong with him, counted by the shop itself; nothing here while there is nothing. */}
      {slips.length > 0 && <p className="adm-courier__slips">{slips.join(' · ')}</p>}
      {(courier.lastSeenAt || courier.location) && (
        <p className="adm-courier__work">
          {courier.lastSeenAt && `Был в кабинете: ${formatDateTime(courier.lastSeenAt)}`}
          {courier.lastSeenAt && courier.location && ' · '}
          {courier.location && <WhereOnMap location={courier.location} />}
        </p>
      )}
      {courier.owedAmd > 0 && (
        <div className="adm-courier__owed">
          <span>
            К выплате: <strong>{formatAmd(courier.owedAmd)}</strong>
          </span>
          <button type="button" className="btn btn--primary" disabled={busy} onClick={pay}>
            Выплачено
          </button>
        </div>
      )}

      {courier.status !== 'pending' && (
        <Link to={`/admin/couriers/${courier.id}`} className="more-link">
          История заказов и выплат
        </Link>
      )}

      {courier.status === 'pending' ? (
        <p className="adm-muted">
          Сверьте фото с человеком при первой встрече. После подтверждения бот напишет ему, что он может брать заказы.
        </p>
      ) : (
        <div className="adm-courier__flags">
          <label className="adm-check">
            <input type="checkbox" checked={courier.idSeen} disabled={busy} onChange={(event) => change({ idSeen: event.target.checked })} />
            Документ видел
          </label>
          <label className="adm-check">
            <input
              type="checkbox"
              checked={courier.isFavourite}
              disabled={busy}
              onChange={(event) => change({ isFavourite: event.target.checked })}
            />
            Избранный: видит новые заказы первым
          </label>
          <label className="adm-courier__level">
            <span className="field__label">Транспорт</span>
            <select
              className="field__input"
              value={courier.transport ?? ''}
              disabled={busy}
              onChange={(event) => event.target.value && change({ transport: event.target.value as CourierTransport })}
            >
              {!courier.transport && <option value="">Не указан</option>}
              {COURIER_TRANSPORTS.map((transport) => (
                <option key={transport} value={transport}>
                  {COURIER_TRANSPORT_LABELS[transport]}
                </option>
              ))}
            </select>
          </label>
          <label className="adm-courier__level">
            <span className="field__label">Уровень</span>
            <select
              className="field__input"
              value={courier.level}
              disabled={busy}
              onChange={(event) => change({ level: event.target.value as AdminCourier['level'] })}
            >
              {COURIER_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {COURIER_LEVEL_LABELS[level]}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      <OwnerNote
        note={courier.ownerNote}
        placeholder="Например: на велосипеде, свободен по вечерам"
        hint="Видна только вам, в админке. Курьер её не видит."
        onSave={async (text) => {
          const updated = await adminApi.updateCourier(courier.id, { note: text });
          onChanged(updated);
          return updated.ownerNote;
        }}
      />

      <div className="adm-actions">
        {courier.status !== 'approved' && (
          <button type="button" className="btn btn--primary" disabled={busy} onClick={() => change({ status: 'approved' })}>
            {courier.status === 'blocked' ? 'Разблокировать' : 'Подтвердить'}
          </button>
        )}
        {courier.status !== 'blocked' && (
          <button type="button" className="btn adm-danger" disabled={busy} onClick={() => change({ status: 'blocked' })}>
            {courier.status === 'pending' ? 'Отклонить' : 'Заблокировать'}
          </button>
        )}
        <button type="button" className="btn adm-danger adm-actions__last" disabled={busy} onClick={remove}>
          Удалить
        </button>
      </div>
    </li>
  );
}

/** Who applied in the delivery bot, who may take orders, and who may not. */
export function CouriersPage() {
  const { data: couriers, setData, error, reload } = useLoad(() => adminApi.couriers(), [], { refreshOnFocus: true });
  const { data: live } = useLoad(() => adminApi.liveDeliveries(), [], { refreshOnFocus: true });
  const [actionError, setActionError] = useState<string | null>(null);

  return (
    <>
      <PageHead title="Курьеры">
        <Link to="/admin/couriers/prices" className="btn">
          Цены доставки
        </Link>
      </PageHead>
      <p className="adm-muted">
        Курьеры сами заполняют анкету в боте доставки: имя, район, транспорт, фото и номер телефона. Здесь вы решаете, кому давать заказы.
      </p>

      {actionError && (
        <p className="alert alert--error" role="alert">
          {actionError}
        </p>
      )}

      {live && live.length > 0 && (
        <section className="adm-card">
          <h2>Доставки сейчас</h2>
          <ul className="adm-courier-live">
            {live.map((delivery) => (
              <li key={delivery.id}>
                <Link to={`/admin/orders/${delivery.orderId}`}>{delivery.orderNumber}</Link>
                <span>
                  {DELIVERY_STATUS_LABELS[delivery.status]}
                  {delivery.courier && ` · ${delivery.courier.name}`}
                </span>
                <span className="adm-num">{formatAmd(delivery.feeAmd)}</span>
              </li>
            ))}
          </ul>
          <p className="adm-muted">Отправить заказ курьерам можно на странице заказа, в блоке «Курьер».</p>
        </section>
      )}

      {!couriers ? (
        <LoadState error={error} onRetry={reload} />
      ) : couriers.length === 0 ? (
        <p className="adm-muted">Анкет пока нет. Дайте будущим курьерам ссылку на бота доставки.</p>
      ) : (
        GROUPS.map((group) => {
          const members = couriers.filter((courier) => courier.status === group.status);
          if (members.length === 0 && !group.empty) return null;
          return (
            <section key={group.status} className="adm-courier-group">
              <h2>
                {group.title}
                {members.length > 0 && <span className="adm-muted"> · {members.length}</span>}
              </h2>
              {members.length === 0 ? (
                <p className="adm-muted">{group.empty}</p>
              ) : (
                <ul className="adm-list">
                  {members.map((courier) => (
                    <CourierCard
                      key={courier.id}
                      courier={courier}
                      onError={setActionError}
                      onChanged={(changed) => setData(couriers.map((item) => (item.id === changed.id ? changed : item)))}
                      onDeleted={() => setData(couriers.filter((item) => item.id !== courier.id))}
                      onPaid={reload}
                    />
                  ))}
                </ul>
              )}
            </section>
          );
        })
      )}
    </>
  );
}
