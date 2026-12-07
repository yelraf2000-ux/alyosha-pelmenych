import { plural } from '../lib/format';

export const ru = {
  brand: 'Алёша Пельменыч',
  loading: 'Загружаем…',
  loadError: 'Не получилось загрузить каталог. Обновите страницу.',
  close: 'Закрыть',

  /** The live counter at the top of every page: «🥟 12 480 пельменей продано · онлайн». */
  sold: {
    before: 'Уже продано',
    after: (n: number) => plural(n, ['пельмень', 'пельменя', 'пельменей']),
    done: 'продано',
    live: 'онлайн',
  },

  demo: {
    text: 'Демо-версия: фото, тексты и цены — примеры.',
    reset: 'Сбросить демо',
  },

  nav: {
    home: 'Главная',
    catalog: 'Каталог',
    about: 'О нас',
    delivery: 'Доставка и оплата',
    contacts: 'Контакты',
    cart: 'Корзина',
    main: 'Основное меню',
    breadcrumbs: 'Вы здесь',
  },

  home: {
    newTitle: 'Новинки',
    catalogTitle: 'Каталог',
    aboutTitle: 'О нас',
    aboutMore: 'Подробнее о нас',
    deliveryTitle: 'Доставка',
  },

  news: {
    title: 'Новости',
    hook: 'Новые вкусы, акции и важные объявления — узнавайте первыми',
    all: 'Все новости',
    readMore: 'Читать полностью',
    empty: 'Новостей пока нет.',
    loadError: 'Не получилось загрузить новости. Обновите страницу.',
    notFoundTitle: 'Новость не найдена',
    notFoundText: 'Возможно, её уже убрали.',
    video: 'Видео к новости',
  },

  catalog: {
    title: 'Каталог',
    filterLabel: 'Категория',
    all: 'Все',
    empty: 'В этой категории пока ничего нет.',
  },

  product: {
    addToCart: 'В корзину',
    added: 'Добавлено',
    awaiting: 'Ожидается поставка',
    isNew: 'Новинка',
    inStock: 'В наличии',
    left: (n: number) => `Осталось ${n} шт.`,
    inCart: (n: number) => `В корзине: ${n} шт.`,
    allInCart: 'Больше нет',
    qty: 'Количество',
    decrease: 'Меньше',
    increase: 'Больше',
    photoPlaceholder: 'PLACEHOLDER · фото',
    notFoundTitle: 'Такого товара нет',
    notFoundText: 'Возможно, он закончился или ссылка устарела.',
    toCatalog: 'В каталог',
    description: 'Описание',
    video: 'Видео',
    preorder: 'Предзаказать',
    preorderBadge: 'Под заказ',
    preorderNote: (note: string) => `Нет в наличии, можно заказать. ${note}.`,
    moreAsPreorder: 'больше — под заказ',
  },

  cart: {
    title: 'Корзина',
    emptyTitle: 'В корзине пока пусто',
    emptyText: 'Загляните в каталог — там много интересного.',
    removeItem: (name: string) => `Убрать «${name}» из корзины`,
    subtotal: 'Товары',
    delivery: 'Доставка',
    total: 'Итого',
    pickup: 'Самовывоз',
    courier: 'Курьер',
    free: 'Бесплатно',
    /** Where a courier fee would stand when the shop has no fixed one. */
    deliveryExtra: '+ доставка',
    deliveryExtraNote: 'Доставку до этой суммы вы оплачиваете курьеру отдельно',
    plusDelivery: (sum: string) => `${sum} + доставка`,
    freeFrom: (sum: string) => `Бесплатная доставка от ${sum}`,
    untilFree: (sum: string) => `До бесплатной доставки осталось ${sum}`,
    deliveryIsFree: 'Доставка бесплатная!',
    checkout: 'Оформить заказ',
    adjusted: 'На складе осталось меньше, чем было в корзине, — мы поправили количество.',
    maxReached: (n: number) => `Больше нет: в наличии ${n} шт.`,
    count: (n: number) => `${n} ${plural(n, ['товар', 'товара', 'товаров'])}`,
    sticky: 'Корзина',
    preorderLine: (n: number, note: string) => `Под заказ: ${n} шт. ${note}.`,
  },

  form: {
    name: 'Имя',
    phone: 'Телефон',
    phoneHint: 'Например: +374 91 123456',
    telegram: 'Telegram',
    comment: 'Комментарий',
    optional: 'необязательно',
    errors: {
      name: 'Напишите, как к вам обращаться',
      phone: 'Проверьте номер. Формат: +374 91 123456',
      telegram: 'Проверьте имя в Telegram, например @username',
      address: 'Укажите адрес доставки',
    },
  },

  checkout: {
    title: 'Оформление заказа',
    contactsTitle: 'Ваши контакты',
    methodTitle: 'Способ получения',
    pickup: 'Самовывоз',
    courier: 'Доставка курьером',
    pickupAddress: 'Адрес самовывоза',
    address: 'Адрес доставки',
    addressHint: 'Улица, дом, квартира, подъезд',
    addressSuggestHint: 'Начните писать улицу и дом и выберите адрес из списка. Квартиру и подъезд допишите после.',
    addressMap: 'Адрес доставки на карте',
    addressMapEmpty: 'Напишите адрес выше, и карта покажет его.',
    addressMapHint: 'Проверьте, что карта показывает ваш дом. Если нет, уточните улицу и номер дома.',
    courierFee: (sum: string) => `Доставка — ${sum}`,
    courierFree: 'Доставка бесплатно',
    courierExtra: 'Доставку оплачиваете курьеру отдельно',
    summaryTitle: 'Ваш заказ',
    submit: 'Отправить заказ',
    submitting: 'Отправляем…',
    noPayment: 'Оплата на сайте не нужна — мы свяжемся с вами и всё уточним.',
    fixErrors: 'Проверьте поля, отмеченные красным.',
    shortageTitle: 'Пока вы оформляли заказ, часть товаров раскупили',
    shortageLeft: (name: string, n: number) => `${name}: осталось только ${n} шт.`,
    shortageNone: (name: string) => `${name}: закончились`,
    shortageHint: 'Мы обновили корзину. Проверьте заказ и отправьте ещё раз.',
    failed: 'Не получилось отправить заказ. Попробуйте ещё раз.',
    rateLimited: 'Слишком много попыток. Попробуйте через несколько минут.',
    backToCart: 'Вернуться в корзину',
    hp: 'Не заполняйте это поле',
    promoLabel: 'Промокод',
    promoPlaceholder: 'Если есть',
    promoApply: 'Применить',
    promoChecking: 'Проверяем…',
    promoRemove: 'Убрать',
    promoApplied: (code: string) => `Промокод ${code} применён`,
    discount: 'Скидка по промокоду',
    promoProblems: {
      not_found: 'Такого промокода нет. Проверьте, как он написан.',
      expired: 'Срок действия этого промокода закончился.',
      used_up: 'Этот промокод уже израсходован.',
      not_applicable: 'Промокод не действует на товары в корзине.',
      invalid: 'Проверьте, как написан промокод.',
      rate_limited: 'Слишком много попыток. Попробуйте через несколько минут.',
      failed: 'Не получилось проверить промокод. Попробуйте ещё раз.',
    },
    preorderNote: (note: string) => `Часть заказа — под заказ. ${note}.`,
    promoStopped: 'Промокод перестал действовать, поэтому заказ не отправлен. Проверьте сумму и отправьте ещё раз.',
  },

  // The shop's Telegram bot (components/TelegramFollow.tsx).
  telegram: {
    follow: 'Получать уведомления в Telegram',
    followHint: 'Откроется наш бот: нажмите в нём «Запустить» (Start), и он будет сообщать, как продвигается заказ.',
  },

  // «Свой рецепт»: пельмени made to the buyer's own recipe (pages/CustomPage.tsx).
  custom: {
    title: 'Свой рецепт',
    lead: 'Соберите пельмени по своему вкусу — слепим их специально для вас.',
    bannerText: (min: string) =>
      `Выберите основу, добавки и специи, придумайте название — слепим пельмени только для вас. Заказ от ${min}, готовность 2–4 дня.`,
    bannerCta: 'Собрать рецепт',
    factMin: (min: string) => `Заказ — не меньше ${min}`,
    factReady: 'Будет готово через 2–4 дня',
    // TODO_CLIENT: there is no price list for custom пельмени yet; the owner names the price himself.
    factPrice: 'Цену назовём при подтверждении',
    stepBase: 'Выберите основу',
    stepModifiers: 'Добавьте начинку',
    stepSpices: 'Выберите специи',
    stepName: 'Назовите свой рецепт',
    nameLabel: 'Название',
    nameHint: 'Придумайте название своим пельменям — оно будет указано на упаковке.',
    weightTitle: 'Сколько слепить',
    weightHint: (min: string) => `Минимальный заказ — ${min}.`,
    summaryTitle: 'Ваш рецепт',
    summaryName: 'Название',
    summaryBase: 'Основа',
    summaryModifiers: 'Начинка',
    summarySpices: 'Специи',
    summaryWeight: 'Вес',
    none: '—',
    submit: 'Отправить рецепт',
    afterSubmit: 'Оплата на сайте не нужна. Мы свяжемся с вами, подтвердим заказ и назовём цену; готовность — 2–4 дня.',
    sentTitle: 'Рецепт принят!',
    sentText: 'Мы свяжемся с вами, чтобы подтвердить заказ и назвать цену. Пельмени будут готовы через 2–4 дня после подтверждения.',
    unavailable: 'Сейчас мы не принимаем заказы по своему рецепту. Загляните позже.',
    failed: 'Не получилось отправить рецепт. Попробуйте ещё раз.',
    errors: {
      base: 'Выберите основу',
      recipeName: 'Придумайте название',
    },
  },

  success: {
    title: 'Заказ принят!',
    text: 'Мы свяжемся с вами в ближайшее время.',
    toHome: 'На главную',
    toCatalog: 'В каталог',
    noOrder: 'Спасибо за заказ! Мы свяжемся с вами в ближайшее время.',
  },

  delivery: {
    pickupTitle: 'Самовывоз',
    courierTitle: 'Курьер',
    courierFreeFrom: (sum: string) => `Бесплатно при заказе от ${sum}.`,
    courierExtraBelow: 'До этой суммы доставка оплачивается отдельно.',
  },

  contacts: {
    phone: 'Телефон',
    telegram: 'Telegram',
    instagram: 'Instagram',
    tiktok: 'TikTok',
    menu: 'Контакты',
  },

  about: {
    photoAlt: 'Алексей с миской начинки для пельменей',
  },

  footer: {
    // Before the «Rafayel Digital» wordmark. In English it is «Website by», in Armenian «Կայքը ստեղծել է».
    madeBy: 'Сайт создан компанией',
  },

  notFound: {
    title: 'Страница не найдена',
    text: 'Такой страницы нет. Зато есть пельмени.',
  },
};
