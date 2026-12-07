import { useEffect, useState } from 'react';

/**
 * Yandex's own embeddable map, in a frame: the page Yandex gives out under «Поделиться →
 * Встроить карту». It needs no key and no script of Yandex's in the site: the frame is Yandex's
 * page, and nothing it shows comes back to the shop.
 */
export function YandexMap({ src, title, still = false }: { src: string; title: string; still?: boolean }) {
  return (
    <iframe
      // `still`: a picture to look at. Clicks pass through it, so nothing in it leads the buyer
      // away to Yandex Maps in the middle of an order; the keyboard does not land in it either.
      className={still ? 'map-frame map-frame--still' : 'map-frame'}
      tabIndex={still ? -1 : undefined}
      src={src}
      title={title}
      // The frame may ask for the visitor's place («where am I» on the map); nothing else.
      allow="geolocation"
      referrerPolicy="no-referrer"
    />
  );
}

/**
 * What somebody is typing, once they have paused: a map that reloads at every letter would
 * flicker and ask Yandex for a dozen half-words. Empty while the text is too short to be an address.
 */
export function useSettledText(text: string, minLength = 6, pauseMs = 900): string {
  const [settled, setSettled] = useState('');
  useEffect(() => {
    const value = text.trim();
    const timer = window.setTimeout(() => setSettled(value.length >= minLength ? value : ''), pauseMs);
    return () => window.clearTimeout(timer);
  }, [text, minLength, pauseMs]);
  return settled;
}
