import { DELIVERY_BANDS_MAX, formatDistance, type DeliveryPricing, type GeoPoint } from '@alyosha/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AddressMap } from '../components/AddressMap';
import { YANDEX_GEOCODER_KEY, YANDEX_MAPS_KEY } from '../config';
import { formatAmd } from '../lib/format';
import { adminApi } from './api';
import { errorText, LoadState, PageHead, useLoad } from './shared';

// What delivery costs by distance: the shop's point on the map and the owner's bands, «до 3 км —
// 800 ֏, до 6 км — 1 200 ֏». The last band is as far as the shop delivers.

interface Row {
  uptoKm: string;
  priceAmd: string;
}

const MAP_TEXTS = {
  hint: 'Нажмите на карту или передвиньте метку туда, откуда курьеры забирают заказы.',
  locate: 'Я сейчас в магазине',
  locating: 'Ищем вас…',
  locateDenied: 'Браузер не разрешил узнать местоположение. Поставьте метку на карте.',
  locateFailed: 'Не получилось определить местоположение. Поставьте метку на карте.',
  nothingHere: 'Метка поставлена.',
};

/** «3,5» or «3.5» → 3.5; anything else → NaN. */
function km(text: string): number {
  return text.trim() === '' ? NaN : Number(text.replace(',', '.'));
}

function problemIn(rows: Row[]): string | null {
  let before = 0;
  for (const row of rows) {
    const upto = km(row.uptoKm);
    if (!Number.isFinite(upto) || upto <= 0 || upto > 100) return 'В каждой строке укажите расстояние в километрах, например 3 или 4,5.';
    if (upto <= before) return 'Каждая следующая строка должна быть дальше предыдущей.';
    if (row.priceAmd === '') return 'В каждой строке укажите цену доставки. Бесплатно: 0.';
    before = upto;
  }
  return null;
}

export function DeliveryPricesPage() {
  const { data, error, reload } = useLoad(() => Promise.all([adminApi.deliveryPricing(), adminApi.settings()]), []);
  const [point, setPoint] = useState<GeoPoint | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  function show(pricing: DeliveryPricing) {
    setPoint(pricing.pickupPoint);
    setRows(pricing.bands.map((band) => ({ uptoKm: String(band.uptoKm).replace('.', ','), priceAmd: String(band.priceAmd) })));
  }
  useEffect(() => {
    if (data) show(data[0]);
  }, [data]);

  if (!data) return <LoadState error={error} onRetry={reload} />;
  const [stored, settings] = data;

  function change(index: number, patch: Partial<Row>) {
    setSaved(false);
    setRows((list) => list.map((row, at) => (at === index ? { ...row, ...patch } : row)));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const wrong = problemIn(rows) ?? (rows.length > 0 && !point ? 'Поставьте на карте метку магазина: от неё считается расстояние.' : null);
    setProblem(wrong);
    if (wrong || busy) return;
    setBusy(true);
    try {
      show(await adminApi.saveDeliveryPricing({ pickupPoint: point, bands: rows.map((row) => ({ uptoKm: km(row.uptoKm), priceAmd: Number(row.priceAmd) })) }));
      setSaved(true);
    } catch (reason) {
      setProblem(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  const last = rows.length > 0 ? km(rows[rows.length - 1]!.uptoKm) : NaN;

  return (
    <>
      <PageHead title="Цены доставки">
        <Link to="/admin/couriers" className="btn">
          К курьерам
        </Link>
      </PageHead>
      <p className="adm-muted">
        Цена доставки по расстоянию от магазина до покупателя по дороге. Покупатель ставит метку на карте и сразу видит цену; курьер
        получает эту же сумму целиком. При заказе от {formatAmd(settings.freeDeliveryFromAmd)} доставка для покупателя бесплатная, и
        курьеру платит магазин. Пока тарифов нет, доставка считается по-старому.
      </p>

      {!stored.roadsReady && (
        <p className="alert alert--error" role="alert">
          На сервере нет карты дорог, поэтому расстояние пока не считается и тарифы не действуют.
        </p>
      )}

      <form onSubmit={save}>
        <section className="adm-card">
          <h2>Откуда везём</h2>
          <p className="adm-muted">Адрес самовывоза: {settings.pickupAddress || 'не указан'}. Проверьте, что метка стоит на магазине.</p>
          {YANDEX_MAPS_KEY && YANDEX_GEOCODER_KEY ? (
            <AddressMap
              apiKey={YANDEX_MAPS_KEY}
              geocoderKey={YANDEX_GEOCODER_KEY}
              // No point yet: the map looks the shop's address up by itself.
              address={stored.pickupPoint ? '' : settings.pickupAddress}
              start={stored.pickupPoint}
              onPick={() => undefined}
              onPoint={(next) => {
                setPoint(next);
                setSaved(false);
              }}
              texts={MAP_TEXTS}
              fallback={<p className="alert alert--error">Карта не загрузилась. Обновите страницу.</p>}
            />
          ) : (
            <p className="alert alert--error">Карта не настроена.</p>
          )}
          <p className="adm-muted">{point ? 'Метка стоит.' : 'Метки пока нет.'}</p>
        </section>

        <section className="adm-card">
          <h2>Тарифы</h2>
          {rows.length === 0 && <p className="adm-muted">Тарифов пока нет. Добавьте первый: например, до 3 км за 800 ֏.</p>}
          <ul className="adm-bands">
            {rows.map((row, index) => (
              <li key={index}>
                <label>
                  <span className="field__label">До, км</span>
                  <input
                    className="field__input"
                    inputMode="decimal"
                    value={row.uptoKm}
                    placeholder="3"
                    onChange={(event) => change(index, { uptoKm: event.target.value.replace(/[^\d.,]/g, '').slice(0, 5) })}
                  />
                </label>
                <label>
                  <span className="field__label">Цена, ֏</span>
                  <input
                    className="field__input"
                    inputMode="numeric"
                    value={row.priceAmd}
                    placeholder="800"
                    onChange={(event) => change(index, { priceAmd: event.target.value.replace(/[^\d]/g, '').slice(0, 6) })}
                  />
                </label>
                <button
                  type="button"
                  className="btn adm-danger"
                  onClick={() => {
                    setSaved(false);
                    setRows((list) => list.filter((_, at) => at !== index));
                  }}
                >
                  Убрать
                </button>
              </li>
            ))}
          </ul>
          {rows.length < DELIVERY_BANDS_MAX && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setSaved(false);
                setRows((list) => [...list, { uptoKm: '', priceAmd: '' }]);
              }}
            >
              Добавить тариф
            </button>
          )}
          {Number.isFinite(last) && (
            <p className="adm-muted">Дальше {formatDistance(last * 1000)} магазин не доставляет: такой заказ можно оформить только самовывозом.</p>
          )}
          <p className="adm-muted">
            Расстояние по дорогам: данные{' '}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
              © OpenStreetMap
            </a>
            . Оно может на несколько процентов отличаться от Яндекс Карт.
          </p>
        </section>

        {problem && (
          <p className="alert alert--error" role="alert">
            {problem}
          </p>
        )}
        {saved && (
          <p className="alert" role="status">
            Сохранено.
          </p>
        )}
        <div className="adm-actions">
          <button type="submit" className="btn btn--primary" disabled={busy}>
            {busy ? 'Сохраняем…' : 'Сохранить'}
          </button>
        </div>
      </form>
    </>
  );
}
