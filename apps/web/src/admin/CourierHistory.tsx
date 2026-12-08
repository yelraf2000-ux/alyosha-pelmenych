import { COURIER_LEVEL_LABELS, COURIER_STATUS_LABELS, formatDistance, type CourierHistoryDelivery } from '@alyosha/shared';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { formatAmd, plural } from '../lib/format';
import { adminApi } from './api';
import { errorText, formatDateTime, LoadState, PageHead, useLoad } from './shared';

// One courier's record: every order he took and how it ended, and every time he was paid.

const ENDS: Record<CourierHistoryDelivery['status'], string> = {
  accepted: 'Едет за заказом',
  picked_up: 'В пути к покупателю',
  delivered: 'Доставлен',
  cancelled: 'Отменена магазином',
};

function money(one: CourierHistoryDelivery): string {
  if (one.status === 'cancelled') return 'не начислено';
  if (one.status !== 'delivered') return 'будет начислено';
  return one.feePaidAt ? 'выплачено' : 'к выплате';
}

export function CourierHistoryPage() {
  const id = Number(useParams().id);
  const { data, error, reload } = useLoad(() => adminApi.courierHistory(id), [id], { refreshOnFocus: true });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  if (!data) return <LoadState error={error} onRetry={reload} />;
  const { courier, deliveries, payouts } = data;
  const name = `${courier.firstName} ${courier.lastName}`;

  async function pay() {
    if (!window.confirm(`Отметить, что вы выплатили ${formatAmd(data!.owedAmd)} курьеру «${name}»? Бот сообщит ему сумму.`)) return;
    setBusy(true);
    setProblem(null);
    try {
      await adminApi.payCourier(courier.id);
      reload();
    } catch (reason) {
      setProblem(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHead title={name}>
        <Link to="/admin/couriers" className="btn">
          К курьерам
        </Link>
      </PageHead>
      <p className="adm-muted">
        {COURIER_STATUS_LABELS[courier.status]} · {COURIER_LEVEL_LABELS[courier.level]} · {courier.district} · {courier.phone}
      </p>

      <div className="adm-stats adm-stats--three">
        <div className={`adm-stat${data.owedAmd > 0 ? ' adm-stat--hot' : ''}`}>
          <span className="adm-stat__value adm-stat__value--money">{formatAmd(data.owedAmd)}</span>
          <span className="adm-stat__label">К выплате сейчас</span>
        </div>
        <div className="adm-stat">
          <span className="adm-stat__value adm-stat__value--money">{formatAmd(data.paidThisMonthAmd)}</span>
          <span className="adm-stat__label">Выплачено в этом месяце</span>
        </div>
        <div className="adm-stat">
          <span className="adm-stat__value adm-stat__value--money">{formatAmd(data.paidAmd)}</span>
          <span className="adm-stat__label">Выплачено всего</span>
        </div>
        <div className="adm-stat">
          <span className="adm-stat__value">{courier.deliveredCount}</span>
          <span className="adm-stat__label">
            {plural(courier.deliveredCount, ['Доставка', 'Доставки', 'Доставок'])}
            {courier.avgDeliveryMinutes !== null && ` · в среднем ${courier.avgDeliveryMinutes} мин от выдачи до двери`}
          </span>
        </div>
      </div>

      {data.owedAmd > 0 && (
        <div className="adm-actions">
          <button type="button" className="btn btn--primary" disabled={busy} onClick={pay}>
            Выплачено {formatAmd(data.owedAmd)}
          </button>
        </div>
      )}
      {problem && (
        <p className="alert alert--error" role="alert">
          {problem}
        </p>
      )}

      <section className="adm-card">
        <h2>Выплаты</h2>
        {payouts.length === 0 ? (
          <p className="adm-muted">Выплат пока не было.</p>
        ) : (
          <ul className="adm-history">
            {payouts.map((payout) => (
              <li key={payout.paidAt}>
                <div className="adm-history__head">
                  <strong>{formatAmd(payout.amountAmd)}</strong>
                  <span className="adm-muted">{formatDateTime(payout.paidAt)}</span>
                </div>
                <span className="adm-muted">
                  За {payout.deliveries.length} {plural(payout.deliveries.length, ['доставку', 'доставки', 'доставок'])}:{' '}
                  {payout.deliveries.map((one, index) => (
                    <span key={one.orderId}>
                      {index > 0 && ', '}
                      <Link to={`/admin/orders/${one.orderId}`}>{one.orderNumber}</Link> ({formatAmd(one.feeAmd)})
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="adm-card">
        <h2>Заказы</h2>
        {courier.releasedCount > 0 && (
          <p className="adm-muted">
            Ещё {courier.releasedCount} {plural(courier.releasedCount, ['заказ', 'заказа', 'заказов'])} он взял и вернул до выдачи: они ушли
            другим курьерам и в этот список не входят.
          </p>
        )}
        {deliveries.length === 0 ? (
          <p className="adm-muted">Он пока не взял ни одного заказа.</p>
        ) : (
          <ul className="adm-history">
            {deliveries.map((one) => (
              <li key={one.id}>
                <div className="adm-history__head">
                  <strong>
                    <Link to={`/admin/orders/${one.orderId}`}>{one.orderNumber}</Link> · {formatAmd(one.feeAmd)}
                  </strong>
                  <span className={one.status === 'delivered' && !one.feePaidAt ? 'adm-history__owed' : 'adm-muted'}>{money(one)}</span>
                </div>
                <span>
                  {ENDS[one.status]}
                  {one.minutes !== null && ` за ${one.minutes} мин`}
                  {one.area && ` · ${one.area}`}
                  {one.distanceM !== null && ` · ${formatDistance(one.distanceM)}`}
                </span>
                {one.address && <span className="adm-muted">{one.address}</span>}
                <span className="adm-muted">
                  Взял: {formatDateTime(one.acceptedAt)}
                  {one.deliveredAt && ` · доставил: ${formatDateTime(one.deliveredAt)}`}
                  {one.cancelledAt && ` · отменена: ${formatDateTime(one.cancelledAt)}`}
                  {one.feePaidAt && one.status === 'delivered' && ` · выплата: ${formatDateTime(one.feePaidAt)}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
