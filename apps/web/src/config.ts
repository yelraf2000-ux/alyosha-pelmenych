// The developer's credit (SPEC §9), the last line of the footer: «Сайт создан компанией
// Rafayel Digital.» The label is `t.footer.madeBy`.
export const SITE_CREDIT = {
  url: 'https://rafayel.pro/',
};

/**
 * The key for Yandex's address suggestions (Geosuggest) at checkout; empty switches them off and
 * the address is typed by hand. It is not a secret: the buyer's browser asks Yandex with it, so
 * every visitor can read it. What protects it is the restriction to this site's addresses, set
 * where the key was made (developer.tech.yandex.ru). Free plan: 1 000 requests a day.
 */
export const YANDEX_SUGGEST_KEY = '1e55893c-5e14-41ab-a1fc-88a4b07e7312';
