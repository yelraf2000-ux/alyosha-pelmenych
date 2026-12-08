import {
  DELIVERY_STATUS_LABELS,
  FAVOURITES_HEAD_START_MINUTES,
  PICKUP_LATE_MINUTES,
  YEREVAN_DISTRICTS,
  type AdminCourier,
  type AdminOrder,
} from '@alyosha/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { formatAmd, formatDistance, telHref } from '../lib/format';
import { adminApi } from './api';
import { errorText, formatDateTime, WhereOnMap } from './shared';

/**
 * An order's delivery by a courier, on the order's page: send it out (to every approved courier
 * or to one), watch where it stands, call it off, or close it without the buyer's code.
 */
export function OrderDelivery({ order, onChanged }: { order: AdminOrder; onChanged: (order: AdminOrder) => void }) {
  const delivery = order.delivery;
  const open = order.status === 'new' || order.status === 'confirmed';
  const [couriers, setCouriers] = useState<AdminCourier[] | null>(null);
  const [fee, setFee] = useState('');
  const [area, setArea] = useState('');
  const [courierId, setCourierId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Priced by distance: the fee is the band's, and nobody types it.
  const bandFee = order.courierFeeAmd;

  const offering = !delivery && open;
  useEffect(() => {
    if (!offering) return;
    let stale = false;
    adminApi
      .couriers()
      .then((list) => !stale && setCouriers(list.filter((courier) => courier.status === 'approved')))
      .catch(() => !stale && setCouriers([]));
    return () => {
      stale = true;
    };
  }, [offering]);

  async function run(work: () => Promise<AdminOrder>) {
    setBusy(true);
    setError(null);
    try {
      onChanged(await work());
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  function offer(event: FormEvent) {
    event.preventDefault();
    if (busy || (bandFee === null && fee === '')) return;
    void run(() =>
      adminApi.offerDelivery(order.id, { feeAmd: bandFee ?? Number(fee), area: area.trim(), courierId: courierId ? Number(courierId) : null }),
    );
  }

  if (!delivery && !open) return null;

  return (
    <section className="adm-card adm-delivery">
      <h2>Курьер</h2>

      {!delivery ? (
        couriers && couriers.length === 0 ? (
          <p className="adm-muted">
            Подтверждённых курьеров пока нет. Когда они появятся в разделе «Курьеры», заказ можно будет отправить им отсюда.
          </p>
        ) : (
          <form className="adm-delivery__form" onSubmit={offer}>
            {bandFee !== null ? (
              <p className="adm-delivery__band">
                <span className="field__label">Вознаграждение курьеру</span>
                <strong className="adm-big">{formatAmd(bandFee)}</strong>
                <span className="adm-muted">
                  {order.deliveryDistanceM !== null && `${formatDistance(order.deliveryDistanceM)} по дороге от магазина. `}
                  Цена по вашим тарифам доставки.{' '}
                  {order.deliveryFeeAmd === 0 ? 'Для покупателя доставка бесплатная: курьеру платит магазин.' : 'Покупатель оплачивает её вместе с заказом.'}
                </span>
              </p>
            ) : (
              <label>
                <span className="field__label">Вознаграждение курьеру, ֏</span>
                <input
                  className="field__input"
                  inputMode="numeric"
                  required
                  value={fee}
                  placeholder="Например: 1000"
                  onChange={(event) => setFee(event.target.value.replace(/[^\d]/g, '').slice(0, 7))}
                />
              </label>
            )}
            <label>
              <span className="field__label">Куда, примерно</span>
              <input
                className="field__input"
                list="delivery-areas"
                maxLength={60}
                value={area}
                placeholder="Район: его курьеры видят до того, как возьмут заказ"
                onChange={(event) => setArea(event.target.value)}
              />
              <datalist id="delivery-areas">
                {YEREVAN_DISTRICTS.map((district) => (
                  <option key={district} value={district} />
                ))}
              </datalist>
            </label>
            <label>
              <span className="field__label">Кому</span>
              <select className="field__input" value={courierId} onChange={(event) => setCourierId(event.target.value)}>
                <option value="">Всем курьерам: возьмёт первый</option>
                {(couriers ?? []).map((courier) => (
                  <option key={courier.id} value={courier.id}>
                    Только {courier.firstName} {courier.lastName}
                  </option>
                ))}
              </select>
            </label>
            <p className="adm-muted">
              Отправляйте заказ, когда он оплачен: курьер денег с покупателя не берёт. Точный адрес и телефон покупателя курьер
              увидит только после того, как возьмёт заказ.
            </p>
            <div className="adm-actions">
              <button type="submit" className="btn btn--primary" disabled={busy || (bandFee === null && fee === '')}>
                {busy ? 'Отправляем…' : 'Отправить курьерам'}
              </button>
            </div>
          </form>
        )
      ) : (
        <>
          <p className="adm-big">{DELIVERY_STATUS_LABELS[delivery.status]}</p>
          <dl className="adm-delivery__facts">
            <div>
              <dt>Курьер</dt>
              <dd>
                {delivery.courier ? (
                  <>
                    {delivery.courier.name}, <a href={telHref(delivery.courier.phone)}>{delivery.courier.phone}</a>
                  </>
                ) : delivery.onlyCourier ? (
                  `предложен только: ${delivery.onlyCourier.name}`
                ) : delivery.favouritesOnly ? (
                  `предложен избранным; через ${FAVOURITES_HEAD_START_MINUTES} мин увидят все`
                ) : (
                  'предложен всем, пока никто не взял'
                )}
              </dd>
            </div>
            <div>
              <dt>Вознаграждение</dt>
              <dd>
                {formatAmd(delivery.feeAmd)}
                {delivery.status === 'delivered' && (delivery.feePaid ? ' · выплачено' : ' · ещё не выплачено')}
              </dd>
            </div>
            {delivery.courierLocation && (
              <div>
                <dt>Где курьер</dt>
                <dd>
                  <WhereOnMap location={delivery.courierLocation} />
                </dd>
              </div>
            )}
            {delivery.area && (
              <div>
                <dt>Куда</dt>
                <dd>{delivery.area}</dd>
              </div>
            )}
            <div>
              <dt>Отправлен</dt>
              <dd>{formatDateTime(delivery.offeredAt)}</dd>
            </div>
            {delivery.pickedUpAt && (
              <div>
                <dt>Забран</dt>
                <dd>{formatDateTime(delivery.pickedUpAt)}</dd>
              </div>
            )}
            {delivery.deliveredAt && (
              <div>
                <dt>Доставлен</dt>
                <dd>{formatDateTime(delivery.deliveredAt)}</dd>
              </div>
            )}
          </dl>

          {delivery.status !== 'delivered' && (
            <p className="adm-delivery__code">
              Код покупателя: <strong>{delivery.code}</strong>
              <span className="adm-muted">
                Покупатель называет его курьеру при получении.{' '}
                {order.telegramLinked
                  ? 'Бот пришлёт код покупателю, когда курьер заберёт заказ.'
                  : 'Покупатель бота не подключил: сообщите ему код сами.'}
              </span>
            </p>
          )}

          {delivery.late && delivery.status === 'accepted' && (
            <p className="alert alert--error" role="alert">
              Курьер взял заказ больше {PICKUP_LATE_MINUTES} минут назад и до сих пор не забрал. Позвоните ему или отмените доставку и
              отправьте заказ заново.
            </p>
          )}
          {delivery.trackingLost && delivery.status === 'picked_up' && !delivery.courierLocation?.live && (
            <p className="alert alert--error" role="alert">
              У курьера выключилась геопозиция в пути. Бот попросил его включить её снова.
            </p>
          )}

          {delivery.codeLocked && (
            <p className="alert alert--error" role="alert">
              Курьер несколько раз ввёл неверный код. Свяжитесь с ним и, если заказ у покупателя, закройте доставку сами.
            </p>
          )}

          {delivery.status !== 'delivered' && (
            <div className="adm-actions">
              {delivery.courier && (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm('Закрыть доставку без кода покупателя? Заказ станет «Выполнен», курьеру начислится вознаграждение.')) {
                      void run(() => adminApi.completeDelivery(order.id));
                    }
                  }}
                >
                  Закрыть без кода
                </button>
              )}
              <button
                type="button"
                className="btn adm-danger"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(delivery.courier ? 'Отменить доставку? Курьеру придёт сообщение, что везти заказ не нужно.' : 'Снять заказ с доставки?')) {
                    void run(() => adminApi.cancelDelivery(order.id));
                  }
                }}
              >
                Отменить доставку
              </button>
            </div>
          )}
        </>
      )}

      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
