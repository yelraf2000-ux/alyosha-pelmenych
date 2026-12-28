import type { Settings } from '@alyosha/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { Field } from '../components/Field';
import { adminApi, ApiError } from './api';
import { errorText, LoadState, PageHead, useLoad } from './shared';

type FormState = Record<keyof Settings, string>;

interface FieldSpec {
  key: keyof Settings;
  label: string;
  hint?: string;
  multiline?: boolean;
  numeric?: boolean;
  /** A yes/no setting, shown as a tick box. */
  checkbox?: boolean;
}

// Every key from SPEC §5 `Setting`, grouped the way the owner thinks about them.
const BOT_NOTE =
  'Бот пишет это покупателю, который подключил уведомления. Если в тексте несколько строк, первая будет жирной. ' +
  '{номер} заменится номером заказа, {рецепт} — названием рецепта. Очистите поле, чтобы вернуть стандартный текст.';

const GROUPS: { title: string; note?: string; fields: FieldSpec[] }[] = [
  {
    title: 'Главная страница',
    fields: [
      { key: 'heroTitle', label: 'Заголовок' },
      { key: 'heroSubtitle', label: 'Подзаголовок (можно оставить пустым)' },
    ],
  },
  {
    title: 'Доставка',
    fields: [
      {
        key: 'pickupAddress',
        label: 'Адрес самовывоза',
        hint: 'Отсюда же курьеры забирают заказы. Если адрес меняется, меняйте его в «Курьеры» → «Цены доставки»: там вместе с ним переставляется метка на карте, от которой считается расстояние.',
      },
      {
        key: 'courierFeeAmd',
        label: 'Стоимость доставки курьером, ֏',
        numeric: true,
        hint: '0 — цена не фиксирована: сайт пишет «+ доставка», покупатель платит курьеру отдельно.',
      },
      {
        key: 'freeDeliveryFromAmd',
        label: 'Бесплатная доставка от, ֏',
        numeric: true,
        hint: 'Если сумма товаров не меньше этой, доставка бесплатная. 0 — доставка всегда бесплатная.',
      },
      { key: 'deliveryNote', label: 'Примечание о доставке', hint: 'Например: «Заказы после 15:00 — на следующий день».' },
    ],
  },
  {
    title: 'Предзаказ',
    fields: [
      {
        key: 'preorderEnabled',
        label: 'Можно заказать товар, которого нет в наличии',
        checkbox: true,
        hint: 'Что есть на складе, спишется со склада, остальное будет «под заказ». Выключено — закончившийся товар заказать нельзя.',
      },
      {
        key: 'preorderNote',
        label: 'Срок предзаказа',
        hint: 'Так покупатель видит его на сайте и в сообщениях. Например: «Будет готово через 2–3 дня».',
      },
    ],
  },
  {
    title: 'Курьеры',
    fields: [
      {
        key: 'courierTrackingRequired',
        label: 'Требовать геопозицию при доставке',
        checkbox: true,
        hint: 'Включено — курьер не сможет нажать «Забрал заказ», пока не включит трансляцию геопозиции в боте доставки, а если выключит её в пути, вам придёт сообщение. Выключено — геопозиция по желанию курьера. Покупатель и вы видите курьера на карте в Telegram в обоих случаях, если он её транслирует.',
      },
      {
        key: 'deliveryCodeRequired',
        label: 'Код при вручении заказа',
        checkbox: true,
        hint: 'Включено — покупатель получает четыре цифры и называет их курьеру, без них курьер не закроет доставку. Выключено — кода нет: покупателю его не показывают, курьер закрывает доставку кнопкой «Доставил». Действует сразу, в том числе для заказов, которые уже в пути. Без кода подтверждением вручения остаётся только слово курьера.',
      },
    ],
  },
  {
    title: 'Тексты страниц',
    fields: [
      { key: 'aboutText', label: 'О нас', multiline: true, hint: 'Пустая строка начинает новый абзац. Первый абзац показывается на главной.' },
      { key: 'deliveryText', label: 'Доставка и оплата', multiline: true, hint: 'Показывается на главной, под блоком о доставке.' },
      { key: 'contactsText', label: 'Контакты', multiline: true, hint: 'Первый абзац показывается вверху каждой страницы, жирной строкой.' },
    ],
  },
  {
    title: 'Свой рецепт',
    fields: [
      {
        key: 'customBases',
        label: 'Основы',
        multiline: true,
        hint: 'По одной в строке. Покупатель выбирает одну. Пустой список выключает страницу «Свой рецепт».',
      },
      { key: 'customModifiers', label: 'Начинка и добавки', multiline: true, hint: 'По одной в строке. Можно выбрать несколько.' },
      { key: 'customSpices', label: 'Специи', multiline: true, hint: 'По одной в строке. Можно выбрать несколько.' },
    ],
  },
  {
    title: 'Контакты на сайте',
    fields: [
      { key: 'phonePublic', label: 'Телефон' },
      { key: 'telegramPublic', label: 'Telegram', hint: 'Имя пользователя или канала, например @apelmenych. Пусто — ссылки не будет.' },
      {
        key: 'telegramContact',
        label: 'Ваш личный Telegram',
        hint: 'Куда ведёт кнопка «Написать Алёше» в сообщениях бота покупателю. Пусто — кнопка ведёт на адрес из поля выше.',
      },
      { key: 'instagramUrl', label: 'Instagram', hint: 'Ссылка целиком, начиная с https://. Пусто — ссылки не будет.' },
      { key: 'tiktokUrl', label: 'TikTok', hint: 'Ссылка целиком, начиная с https://. Пусто — ссылки не будет.' },
    ],
  },
  {
    title: 'Сообщения бота покупателям',
    note: BOT_NOTE,
    fields: [
      { key: 'botOrderReceived', label: 'Заказ получен', multiline: true, hint: 'Идёт после состава заказа, когда покупатель подключил бота.' },
      {
        key: 'botOrderConfirmed',
        label: 'Заказ подтверждён',
        multiline: true,
        hint: 'Пока текст стандартный, для самовывоза бот пишет «…когда вы его заберёте».',
      },
      {
        key: 'botOrderPacked',
        label: 'Заказ собран',
        multiline: true,
        hint: 'Уходит, когда вы ставите заказу статус «Собран». Пока текст стандартный, для самовывоза бот пишет «Его можно забирать».',
      },
      { key: 'botOrderDone', label: 'Заказ выполнен', multiline: true },
      { key: 'botOrderCancelled', label: 'Заказ отменён', multiline: true },
      { key: 'botRecipeReceived', label: 'Рецепт получен', multiline: true },
      {
        key: 'botRecipeConfirmed',
        label: 'Рецепт подтверждён',
        multiline: true,
        hint: 'Если вы указали цену рецепта, бот добавит строку «Цена: …».',
      },
      { key: 'botRecipeDone', label: 'Рецепт готов', multiline: true },
      { key: 'botRecipeCancelled', label: 'Рецепт отменён', multiline: true },
    ],
  },
];

const ALL_FIELDS = GROUPS.flatMap((group) => group.fields);

function toForm(settings: Settings): FormState {
  return Object.fromEntries(ALL_FIELDS.map((field) => [field.key, String(settings[field.key])])) as FormState;
}

export function SettingsPage() {
  const loaded = useLoad(() => adminApi.settings(), []);
  const [form, setForm] = useState<FormState | null>(null);
  const [badFields, setBadFields] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (loaded.data && !form) setForm(toForm(loaded.data));
  }, [loaded.data, form]);

  if (!form) {
    return (
      <>
        <PageHead title="Настройки" />
        <LoadState error={loaded.error} onRetry={loaded.reload} />
      </>
    );
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!form || busy) return;

    const notNumbers = ALL_FIELDS.filter((field) => field.numeric && !/^\d+$/.test(form[field.key].trim())).map(
      (field) => field.key as string,
    );
    setBadFields(notNumbers);
    setSaved(false);
    if (notNumbers.length > 0) return setError('В полях с суммами должны быть целые числа.');

    const values = Object.fromEntries(
      ALL_FIELDS.map((field) => [
        field.key,
        field.checkbox ? form[field.key] === 'true' : field.numeric ? Number(form[field.key]) : form[field.key],
      ]),
    ) as unknown as Settings;

    setBusy(true);
    setError(null);
    try {
      setForm(toForm(await adminApi.saveSettings(values)));
      setSaved(true);
    } catch (reason) {
      setError(errorText(reason));
      if (reason instanceof ApiError && reason.body?.fields) setBadFields(reason.body.fields);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHead title="Настройки" />
      <form className="adm-form" onSubmit={submit} noValidate>
        {GROUPS.map((group) => (
          <section key={group.title} className="adm-card">
            <h2>{group.title}</h2>
            {group.note && <p className="adm-muted">{group.note}</p>}
            {group.fields.map((field) =>
              field.checkbox ? (
                <div key={field.key} className="field">
                  <label className="adm-check">
                    <input
                      type="checkbox"
                      checked={form[field.key] === 'true'}
                      onChange={(event) => {
                        setSaved(false);
                        setForm({ ...form, [field.key]: String(event.target.checked) });
                      }}
                    />
                    {field.label}
                  </label>
                  {field.hint && <p className="field__hint">{field.hint}</p>}
                </div>
              ) : (
              <Field
                key={field.key}
                label={field.label}
                value={form[field.key]}
                onChange={(value) => {
                  setSaved(false);
                  setForm({ ...form, [field.key]: value });
                }}
                multiline={field.multiline}
                inputMode={field.numeric ? 'numeric' : undefined}
                hint={field.hint}
                error={badFields.includes(field.key) ? 'Проверьте это поле' : null}
              />
              ),
            )}
          </section>
        ))}

        {error && (
          <p className="alert alert--error" role="alert">
            {error}
          </p>
        )}
        {saved && (
          <p className="alert" role="status">
            Сохранено. На сайте уже новые данные.
          </p>
        )}
        <div className="adm-form__submit">
          <button type="submit" className="btn btn--primary btn--lg" disabled={busy}>
            {busy ? 'Сохраняем…' : 'Сохранить'}
          </button>
        </div>
      </form>
    </>
  );
}
