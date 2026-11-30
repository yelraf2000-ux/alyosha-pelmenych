// A page of the site opened inside Telegram, as a mini app.
//
// Telegram tells the page who opened it in the part of the address after «#»
// (#tgWebAppData=…&tgWebAppVersion=…): a string of fields signed with the bot's token, which the
// server checks. Reading it from the address needs no script from telegram.org, so the site's
// «own scripts only» policy stays as it is.

const KEY = 'tg-init-data';

function read(): string | null {
  const fromHash = new URLSearchParams(window.location.hash.slice(1)).get('tgWebAppData');
  if (fromHash) {
    // The «#» part is gone after the first move inside the page; a reload must still know.
    try {
      window.sessionStorage.setItem(KEY, fromHash);
    } catch {
      // Private mode: the page works until it is reloaded.
    }
    return fromHash;
  }
  // Development only: /courier?dev=<telegram id> stands in for Telegram (see devCourierBot on the server).
  if (import.meta.env.DEV) {
    const dev = new URLSearchParams(window.location.search).get('dev');
    if (dev && /^\d+$/.test(dev)) return `dev:${dev}`;
  }
  try {
    return window.sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** What Telegram said about who opened the page; null when the page is open in an ordinary browser. */
export const telegramInitData: string | null = read();

type Bridge = {
  TelegramWebviewProxy?: { postEvent: (type: string, data: string) => void };
  external?: { notify?: (message: string) => void };
};

/** Sends Telegram one of its mini app events; does nothing outside Telegram. */
function postEvent(type: string, data: Record<string, unknown> = {}): void {
  const bridge = window as unknown as Bridge;
  try {
    if (bridge.TelegramWebviewProxy) bridge.TelegramWebviewProxy.postEvent(type, JSON.stringify(data));
    else if (typeof bridge.external?.notify === 'function') bridge.external.notify(JSON.stringify({ eventType: type, eventData: data }));
    else if (window.parent !== window) window.parent.postMessage(JSON.stringify({ eventType: type, eventData: data }), 'https://web.telegram.org');
  } catch {
    // Not in Telegram after all.
  }
}

/** The page is drawn: Telegram may take its loading screen away and give the page the whole height. */
export function telegramReady(): void {
  if (!telegramInitData || telegramInitData.startsWith('dev:')) return;
  postEvent('web_app_ready');
  postEvent('web_app_expand');
}
