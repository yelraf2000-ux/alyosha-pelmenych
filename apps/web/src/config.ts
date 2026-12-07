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

/**
 * Yandex's interactive map at checkout (JavaScript API v3) and its Geocoder, which names the
 * address under a clicked point. Public keys like the one above, from the same cabinet; the
 * JavaScript API key works only once it is restricted to this site's addresses there. With
 * either one empty, checkout shows the plain embeddable map, which only displays.
 */
export const YANDEX_MAPS_KEY = 'fa0e3a1a-5b8b-4bfd-8dd8-4bb3d1e4390d';
export const YANDEX_GEOCODER_KEY = '2896e536-0f80-4f02-98bd-fcb3e21b6553';
