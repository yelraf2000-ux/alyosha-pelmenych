import { DELIVERY_BANDS_MAX, formatDistance, type AdminDeliveryPricing, type GeoPoint } from '@alyosha/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AddressMap } from '../components/AddressMap';
import { useSettledText } from '../components/YandexMap';
import { YANDEX_GEOCODER_KEY, YANDEX_MAPS_KEY } from '../config';
import { formatAmd } from '../lib/format';
import { adminApi } from './api';
import { errorText, LoadState, PageHead, useLoad } from './shared';

// What delivery costs by distance: the shop's point on the map and the owner's bands, «до 3 км —
// 800 ֏, до 6 км — 1 200 ֏». The last band is as far as the shop delivers.

interface Row {
  uptoKm: string;
  priceAmd: string;
  /** The shop's share of the price; empty: none. */
  shopAmd: string;
}

const MAP_TEXTS = {
  hint: 'Напишите адрес выше, нажмите на карту или передвиньте метку туда, откуда курьеры забирают заказы.',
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
    if (Number(row.shopAmd) > Number(row.priceAmd)) return 'Доля магазина не может быть больше цены доставки.';
    before = upto;
  }
  return null;
}

export function DeliveryPricesPage() {
  const { data, error, reload } = useLoad(() => Promise.all([adminApi.deliveryPricing(), adminApi.settings()]), []);
  const [point, setPoint] = useState<GeoPoint | null>(null);
  // The address and the pin are one thing said twice. Typing the address moves the pin; moving
  // the pin offers the address it now stands on.
  const [address, setAddress] = useState('');
  const [typed, setTyped] = useState('');
  const typedAddress = useSettledText(typed);
  const [underPin, setUnderPin] = useState<string | null>(null);
  const [moved, setMoved] = useState<'address' | 'pin' | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  function show(pricing: AdminDeliveryPricing) {
    setPoint(pricing.pickupPoint);
    setAddress(pricing.pickupAddress);
    setTyped('');
    setUnderPin(null);
    setMoved(null);
    setRows(pricing.bands.map((band) => ({ uptoKm: String(band.uptoKm).replace('.', ','), priceAmd: String(band.priceAmd), shopAmd: band.shopAmd ? String(band.shopAmd) : '' })));
  }
  useEffect(() => {
    if (data) show(data[0]);
  }, [data]);

  if (!data) return <LoadState error={error} onRetry={reload} />;
  const [stored, settings] = data;
  const addressChanged = address.trim() !== stored.pickupAddress;

  function change(index: number, patch: Partial<Row>) {
    setSaved(false);
    setRows((list) => list.map((row, at) => (at === index ? { ...row, ...patch } : row)));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const wrong =
      problemIn(rows) ??
      (!address.trim() ? 'Напишите адрес, откуда курьеры забирают заказы.' : null) ??
      (rows.length > 0 && !point ? 'Поставьте на карте метку магазина: от неё считается расстояние.' : null);
    setProblem(wrong);
    if (wrong || busy) return;
    setBusy(true);
    try {
      show(await adminApi.saveDeliveryPricing({ pickupAddress: address.trim(), pickupPoint: point, bands: rows.map((row) => ({ uptoKm: km(row.uptoKm), priceAmd: Number(row.priceAmd), shopAmd: Number(row.shopAmd) || 0 })) }));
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
        получает эту сумму за вычетом вашей доли, если вы её указали. При заказе от {formatAmd(settings.freeDeliveryFromAmd)} доставка для покупателя бесплатная, и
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
          <label>
            <span className="field__label">Адрес, откуда курьеры забирают заказы</span>
            <input
              className="field__input"
              maxLength={200}
              value={address}
              placeholder="Ереван, улица, дом"
              onChange={(event) => {
                setAddress(event.target.value);
                setTyped(event.target.value);
                setMoved('address');
                setSaved(false);
              }}
            />
          </label>
          <p className="adm-muted">
            Это же адрес самовывоза на сайте. Курьер видит его в предложении заказа, а от метки на карте считается расстояние до
            покупателя.
          </p>
          {YANDEX_MAPS_KEY && YANDEX_GEOCODER_KEY ? (
            <AddressMap
              apiKey={YANDEX_MAPS_KEY}
              geocoderKey={YANDEX_GEOCODER_KEY}
              // No point yet: the map looks the shop's address up by itself.
              address={typedAddress || (stored.pickupPoint ? '' : stored.pickupAddress)}
              start={stored.pickupPoint}
              onPick={(found) => {
                // A click or a drag: the pin was moved by hand, and this is the address under it.
                setUnderPin(found);
                setMoved('pin');
              }}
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
          {moved === 'pin' && underPin && !address.includes(underPin) ? (
            <p className="alert" role="status">
              Метка теперь стоит на адресе «{underPin}», а в поле выше написан другой.{' '}
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setAddress(`Ереван, ${underPin}`);
                  setMoved(null);
                  setSaved(false);
                }}
              >
                Подставить этот адрес
              </button>
            </p>
          ) : moved === 'address' && addressChanged ? (
            <p className="alert" role="status">
              Адрес изменён: проверьте, что метка на карте переехала на новое место. Если нет, поставьте её сами.
            </p>
          ) : (
            <p className="adm-muted">{point ? 'Метка стоит.' : 'Метки пока нет.'}</p>
          )}
        </section>

        <section className="adm-card">
          <h2>Тарифы</h2>
          {rows.length === 0 && <p className="adm-muted">Тарифов пока нет. Добавьте первый: например, до 3 км за 800 ֏.</p>}
          <p className="adm-muted">
            «Цена» — сколько платит покупатель. «Из них магазину» — ваша доля: курьер видит и получает цену за вычетом этой суммы. Покупатель долю
            не видит. Пусто — вся цена идёт курьеру.
          </p>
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
                <label>
                  <span className="field__label">Из них магазину, ֏</span>
                  <input
                    className="field__input"
                    inputMode="numeric"
                    value={row.shopAmd}
                    placeholder="0"
                    onChange={(event) => change(index, { shopAmd: event.target.value.replace(/[^\d]/g, '').slice(0, 6) })}
                  />
                </label>
                {row.priceAmd !== '' && Number(row.shopAmd) > 0 && Number(row.shopAmd) <= Number(row.priceAmd) && (
                  <span className="adm-muted adm-bands__pay">Курьеру: {formatAmd(Number(row.priceAmd) - Number(row.shopAmd))}</span>
                )}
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
                setRows((list) => [...list, { uptoKm: '', priceAmd: '', shopAmd: '' }]);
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
