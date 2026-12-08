import type { GeoPoint } from '@alyosha/shared';
import { useEffect, useRef, useState, type ReactNode } from 'react';

// The delivery address on a map the buyer can work with: Yandex's JavaScript API (v3) inside the
// shop's own page. A click on the map or a drag of the pin names the address under it; «Моё
// местоположение» puts the pin where the buyer is; an address typed or picked above moves the
// pin to it. Turning a point into an address and back is Yandex's Geocoder.
//
// Both need keys from Yandex's developer cabinet (config.ts). Without them, or when Yandex's
// script does not load, `fallback` is shown instead: the plain embeddable map that only displays.

const SCRIPT = 'https://api-maps.yandex.ru/v3/';
const GEOCODER = 'https://geocode-maps.yandex.ru/v1/';
/** [longitude, latitude], the order Yandex uses. */
type Point = [number, number];
const YEREVAN: Point = [44.5136, 40.1811];
const CITY_BOX = '44.36,40.06~44.65,40.26';
const LOAD_TIMEOUT_MS = 12_000;
const LOCATE_TIMEOUT_MS = 12_000;

// The part of Yandex's `ymaps3` object used here; the API ships no types to a plain <script>.
interface MapEntity {
  update(props: Record<string, unknown>): void;
}
interface YMapInstance {
  addChild(child: unknown): void;
  setLocation(location: { center: Point; zoom: number; duration?: number }): void;
  destroy(): void;
}
interface Ymaps3 {
  ready: Promise<void>;
  YMap: new (element: HTMLElement, props: { location: { center: Point; zoom: number } }) => YMapInstance;
  YMapDefaultSchemeLayer: new () => unknown;
  YMapDefaultFeaturesLayer: new () => unknown;
  YMapListener: new (props: { layer: string; onClick: (object: unknown, event: { coordinates: Point }) => void }) => unknown;
  YMapMarker: new (
    props: { coordinates: Point; draggable: boolean; onDragEnd: (coordinates: Point) => void },
    element: HTMLElement,
  ) => MapEntity;
}

let loading: Promise<Ymaps3> | null = null;

/** Loads Yandex's script once for the whole page; fails when it does not arrive in time. */
function loadYmaps(apiKey: string): Promise<Ymaps3> {
  loading ??= new Promise<Ymaps3>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `${SCRIPT}?apikey=${encodeURIComponent(apiKey)}&lang=ru_RU`;
    script.async = true;
    // The key is restricted to this site: Yandex must be told which site is asking.
    script.referrerPolicy = 'origin';
    const timer = window.setTimeout(() => reject(new Error('timeout')), LOAD_TIMEOUT_MS);
    script.onerror = () => reject(new Error('blocked'));
    script.onload = () => {
      const api = (window as unknown as { ymaps3?: Ymaps3 }).ymaps3;
      if (!api) return reject(new Error('no api'));
      api.ready.then(() => {
        window.clearTimeout(timer);
        resolve(api);
      }, reject);
    };
    document.head.append(script);
  });
  return loading;
}

interface GeoObject {
  name?: unknown;
  Point?: { pos?: unknown };
}

async function geocode(geocoderKey: string, query: Record<string, string>): Promise<GeoObject | null> {
  const params = new URLSearchParams({ apikey: geocoderKey, format: 'json', lang: 'ru_RU', results: '1', ...query });
  const response = await fetch(`${GEOCODER}?${params}`, { referrerPolicy: 'origin' });
  if (!response.ok) return null;
  const answer = (await response.json()) as { response?: { GeoObjectCollection?: { featureMember?: { GeoObject?: GeoObject }[] } } };
  return answer.response?.GeoObjectCollection?.featureMember?.[0]?.GeoObject ?? null;
}

/** «улица Абовяна, 1» for a point; the street alone where there is no house; null where there is neither. */
async function addressAt(geocoderKey: string, [lng, lat]: Point): Promise<string | null> {
  const at = `${lng},${lat}`;
  const found = (await geocode(geocoderKey, { geocode: at, kind: 'house' })) ?? (await geocode(geocoderKey, { geocode: at, kind: 'street' }));
  return typeof found?.name === 'string' && found.name ? found.name : null;
}

/** Where a typed address is, looked for inside the city only. */
async function pointOf(geocoderKey: string, address: string): Promise<Point | null> {
  const found = await geocode(geocoderKey, { geocode: `Ереван, ${address}`, bbox: CITY_BOX, rspn: '1' });
  const [lng, lat] = typeof found?.Point?.pos === 'string' ? found.Point.pos.split(' ').map(Number) : [];
  return Number.isFinite(lng) && Number.isFinite(lat) ? [lng!, lat!] : null;
}

interface Texts {
  /** Under the map while everything is fine. */
  hint: string;
  locate: string;
  locating: string;
  /** The buyer refused, or the browser has no way to know. */
  locateDenied: string;
  locateFailed: string;
  /** A click where Yandex knows no street. */
  nothingHere: string;
}

interface Props {
  apiKey: string;
  geocoderKey: string;
  /** The address in the field above, once the buyer has paused typing or picked a suggestion. */
  address: string;
  /** The buyer pointed at a place: this is its address. */
  onPick: (address: string) => void;
  /** Where the pin now stands, however it got there: a click, a drag, the buyer's location, a typed address. */
  onPoint?: (point: GeoPoint) => void;
  /** Where the pin stands when the map opens. */
  start?: GeoPoint | null;
  /** Yandex's map could not be loaded, and `fallback` is shown: there will be no pin. */
  onFailed?: () => void;
  texts: Texts;
  /** Shown instead when Yandex's map cannot be loaded. */
  fallback: ReactNode;
}

export function AddressMap({ apiKey, geocoderKey, address, onPick, onPoint, start, onFailed, texts, fallback }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<YMapInstance | null>(null);
  const marker = useRef<MapEntity | null>(null);
  const api = useRef<Ymaps3 | null>(null);
  // The address the map itself has just named: it must not send the pin looking for itself.
  const named = useRef('');
  const pick = useRef(onPick);
  pick.current = onPick;
  const tellPoint = useRef(onPoint);
  tellPoint.current = onPoint;
  const tellFailed = useRef(onFailed);
  tellFailed.current = onFailed;
  const startAt = useRef(start);

  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [locating, setLocating] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  /** Puts the pin at a point, creating it the first time. */
  function showPin(point: Point, zoom?: number) {
    if (!api.current || !map.current) return;
    if (marker.current) {
      marker.current.update({ coordinates: point });
    } else {
      const element = document.createElement('div');
      element.className = 'map-pin';
      marker.current = new api.current.YMapMarker({ coordinates: point, draggable: true, onDragEnd: (to) => void pointAt(to) }, element);
      map.current.addChild(marker.current);
    }
    if (zoom) map.current.setLocation({ center: point, zoom, duration: 400 });
    tellPoint.current?.({ lat: point[1], lng: point[0] });
  }

  /** The buyer pointed at a place, by a click, a drag or his own location: name it. */
  async function pointAt(point: Point, zoom?: number) {
    showPin(point, zoom);
    setNote(null);
    try {
      const found = await addressAt(geocoderKey, point);
      if (!found) return setNote(texts.nothingHere);
      named.current = found;
      pick.current(found);
    } catch {
      // No answer from Yandex: the pin stays, the buyer types the address himself.
    }
  }
  const pointAtRef = useRef(pointAt);
  pointAtRef.current = pointAt;

  useEffect(() => {
    let cancelled = false;
    loadYmaps(apiKey)
      .then((ymaps) => {
        if (cancelled || !container.current) return;
        api.current = ymaps;
        const created = new ymaps.YMap(container.current, { location: { center: YEREVAN, zoom: 12 } });
        created.addChild(new ymaps.YMapDefaultSchemeLayer());
        created.addChild(new ymaps.YMapDefaultFeaturesLayer());
        created.addChild(new ymaps.YMapListener({ layer: 'any', onClick: (_object, event) => void pointAtRef.current(event.coordinates) }));
        map.current = created;
        if (startAt.current) showPin([startAt.current.lng, startAt.current.lat], 15);
        setReady(true);
      })
      .catch(() => {
        // A wrong or unripe key, a blocked script, no network: the plain map instead.
        loading = null;
        if (cancelled) return;
        setFailed(true);
        tellFailed.current?.();
      });
    return () => {
      cancelled = true;
      map.current?.destroy();
      map.current = null;
      marker.current = null;
    };
  }, [apiKey]);

  // An address typed or picked above: the pin goes to it.
  useEffect(() => {
    const text = address.trim();
    if (!ready || !text || text === named.current) return;
    let stale = false;
    pointOf(geocoderKey, text)
      .then((point) => {
        if (!stale && point) showPin(point, 16);
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
    // `showPin` reads refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, ready, geocoderKey]);

  function locate() {
    if (!('geolocation' in navigator)) return setNote(texts.locateFailed);
    setLocating(true);
    setNote(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocating(false);
        void pointAt([position.coords.longitude, position.coords.latitude], 17);
      },
      (error) => {
        setLocating(false);
        setNote(error.code === error.PERMISSION_DENIED ? texts.locateDenied : texts.locateFailed);
      },
      // An answer or a refusal within seconds, never an endless wait.
      { enableHighAccuracy: true, timeout: LOCATE_TIMEOUT_MS, maximumAge: 60_000 },
    );
  }

  if (failed) return <>{fallback}</>;

  return (
    <div className="address-map">
      <div className="map-frame address-map__canvas" ref={container} />
      <div className="address-map__bar">
        <button type="button" className="btn" onClick={locate} disabled={!ready || locating}>
          {locating ? texts.locating : texts.locate}
        </button>
        <p className={`field__hint${note ? ' address-map__note' : ''}`} role={note ? 'status' : undefined}>
          {note ?? texts.hint}
        </p>
      </div>
    </div>
  );
}
