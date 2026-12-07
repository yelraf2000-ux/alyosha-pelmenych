import { useEffect, useId, useRef, useState } from 'react';

// The delivery address at checkout. With a Yandex Geosuggest key in the shop's settings the
// field offers addresses as the buyer types, the way Yandex Maps does, and the buyer picks one.
// Without a key, or when Yandex does not answer, it is a plain text field: suggestions are a
// help, never a condition for ordering.

/** Yerevan and its edges: suggestions from anywhere else are of no use to a courier here. */
const CITY_BOX = '44.36,40.06~44.65,40.26';
const ENDPOINT = 'https://suggest-maps.yandex.ru/v1/suggest';
const MIN_LENGTH = 3;
const PAUSE_MS = 350;
const SHOWN = 5;

interface Suggestion {
  /** The street and the house, as Yandex writes them. */
  title: string;
  /** What it is in: the district, the city. */
  subtitle: string;
}

interface Answer {
  results?: { title?: { text?: unknown }; subtitle?: { text?: unknown } }[];
}

async function fetchSuggestions(apiKey: string, text: string, signal: AbortSignal): Promise<Suggestion[]> {
  const query = new URLSearchParams({
    apikey: apiKey,
    text,
    lang: 'ru',
    results: String(SHOWN),
    bbox: CITY_BOX,
    strict_bounds: '1',
    types: 'street,house',
  });
  const response = await fetch(`${ENDPOINT}?${query}`, { signal, referrerPolicy: 'origin' });
  if (!response.ok) return [];
  const answer = (await response.json()) as Answer;
  return (answer.results ?? [])
    .map((item) => ({
      title: typeof item.title?.text === 'string' ? item.title.text : '',
      subtitle: typeof item.subtitle?.text === 'string' ? item.subtitle.text : '',
    }))
    .filter((item) => item.title);
}

interface Props {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** A suggestion was picked: the address is exact now, and the map may show it at once. */
  onPick?: (value: string) => void;
  /** An address that came from the map below: exact already, so nothing is suggested for it. */
  quiet?: string;
  /** The shop's Yandex Geosuggest key; empty: no suggestions. */
  apiKey: string;
  hint?: string;
  error?: string | null;
}

export function AddressField({ label, value, onChange, onPick, quiet, apiKey, hint, error }: Props) {
  const id = useId();
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  // What was last picked: typing it must not bring the list straight back.
  const picked = useRef('');

  useEffect(() => {
    const text = value.trim();
    if (!apiKey || text.length < MIN_LENGTH || text === picked.current || text === quiet) {
      setSuggestions([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetchSuggestions(apiKey, text, controller.signal)
        .then((found) => {
          setSuggestions(found);
          setActive(-1);
        })
        // No network, a wrong key, a spent daily limit: the field stays a plain one.
        .catch(() => setSuggestions([]));
    }, PAUSE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [apiKey, value, quiet]);

  function pick(suggestion: Suggestion) {
    picked.current = suggestion.title;
    onChange(suggestion.title);
    onPick?.(suggestion.title);
    setSuggestions([]);
    setOpen(false);
  }

  const shown = open && suggestions.length > 0;
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;

  return (
    <div className={`field${error ? ' field--error' : ''}`}>
      <label className="field__label" htmlFor={id}>
        {label}
        <span aria-hidden="true"> *</span>
      </label>
      <input
        id={id}
        className="field__input"
        value={value}
        required
        autoComplete={apiKey ? 'off' : 'street-address'}
        role="combobox"
        aria-expanded={shown}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={shown && active >= 0 ? `${id}-option-${active}` : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        // After the click on a suggestion, which would otherwise never land.
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        onKeyDown={(event) => {
          if (!shown) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            setActive((current) => (current + step + suggestions.length) % suggestions.length);
          } else if (event.key === 'Enter' && active >= 0) {
            // The list is open and one line is chosen: Enter takes it and does not send the order.
            event.preventDefault();
            pick(suggestions[active]!);
          } else if (event.key === 'Escape') {
            setOpen(false);
          }
        }}
      />
      {shown && (
        <ul className="suggest" id={`${id}-list`} role="listbox" aria-label={label}>
          {suggestions.map((suggestion, index) => (
            <li
              key={`${suggestion.title}|${suggestion.subtitle}`}
              id={`${id}-option-${index}`}
              role="option"
              aria-selected={index === active}
              className={`suggest__item${index === active ? ' suggest__item--active' : ''}`}
              // Before the field loses focus and the list closes.
              onMouseDown={(event) => {
                event.preventDefault();
                pick(suggestion);
              }}
            >
              <span className="suggest__title">{suggestion.title}</span>
              {suggestion.subtitle && <span className="suggest__sub">{suggestion.subtitle}</span>}
            </li>
          ))}
        </ul>
      )}
      {error ? (
        <p className="field__error" id={`${id}-error`}>
          {error}
        </p>
      ) : hint ? (
        <p className="field__hint" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}
