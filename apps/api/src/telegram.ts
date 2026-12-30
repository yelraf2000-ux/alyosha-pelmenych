import { createHmac, timingSafeEqual } from 'node:crypto';
import type { BuyerBot, Keyboard } from './services/buyer-bot';
import type { CourierBot } from './services/couriers';

type Log = { info: (msg: string) => void; warn: (msg: string) => void; error: (obj: unknown, msg: string) => void };

/** Telegram's own shape of a keyboard: our `data` is its `callback_data`. */
function replyMarkup(keyboard: Keyboard | undefined) {
  if (!keyboard || keyboard.length === 0) return {};
  return {
    reply_markup: {
      inline_keyboard: keyboard.map((row) =>
        row.map((button) =>
          'url' in button
            ? { text: button.text, url: button.url }
            : 'webApp' in button
              ? { text: button.text, web_app: { url: button.webApp } }
              : { text: button.text, callback_data: button.data },
        ),
      ),
    },
  };
}

/** A photo from a phone, as Telegram resends it, is well under this. */
const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;

/** The few calls of the Telegram Bot API the shop needs. Nothing here ever throws: a failure is logged. */
export function telegramApi(token: string, log: () => Log) {
  async function call<T>(method: string, body: unknown): Promise<T | null> {
    try {
      const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      const answer = (await response.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string } | null;
      if (!response.ok || !answer?.ok) {
        log().error({ status: response.status, description: answer?.description }, `Telegram refused ${method}`);
        return null;
      }
      return answer.result ?? null;
    } catch (error) {
      log().error(error, `Telegram ${method} failed`);
      return null;
    }
  }

  return {
    /** A message, with buttons under it if a keyboard is given. */
    async send(chatId: number, text: string, keyboard?: Keyboard): Promise<void> {
      await call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...replyMarkup(keyboard) });
    },
    /** A plain message; the id Telegram gave it, for taking it back later, or null when it did not go. */
    async sendNote(chatId: number, text: string): Promise<number | null> {
      const message = await call<{ message_id?: number }>('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true });
      return message?.message_id ?? null;
    },
    /** Takes one of the bot's own messages out of a chat. Telegram allows it for two days. */
    async remove(chatId: number, messageId: number): Promise<void> {
      await call('deleteMessage', { chat_id: chatId, message_id: messageId });
    },
    /** Rewrites a message the bot sent earlier: its text and its buttons. */
    async edit(chatId: number, messageId: number, text: string, keyboard?: Keyboard): Promise<void> {
      await call('editMessageText', {
        chat_id: chatId,
        message_id: messageId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        // An empty keyboard takes the old buttons away.
        reply_markup: { inline_keyboard: [] },
        ...replyMarkup(keyboard),
      });
    },
    /** The short notice Telegram shows to whoever pressed a button; `alert` makes it a pop-up. */
    async answer(callbackId: string, text: string, alert = false): Promise<void> {
      await call('answerCallbackQuery', { callback_query_id: callbackId, text, show_alert: alert });
    },
    /**
     * A message with Telegram's own keyboard under the input field: one button that shares the
     * account's phone number. `button: null` takes that keyboard away.
     */
    async sendContactRequest(chatId: number, text: string, button: string | null): Promise<void> {
      await call('sendMessage', {
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: button
          ? { keyboard: [[{ text: button, request_contact: true }]], resize_keyboard: true, one_time_keyboard: true }
          : { remove_keyboard: true },
      });
    },
    /** A file somebody sent to the bot (a courier's selfie); null when Telegram does not hand it over. */
    async download(fileId: string): Promise<Buffer | null> {
      const file = await call<{ file_path?: string; file_size?: number }>('getFile', { file_id: fileId });
      if (!file?.file_path || (file.file_size ?? 0) > MAX_DOWNLOAD_BYTES) return null;
      try {
        const response = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`, { signal: AbortSignal.timeout(20_000) });
        if (!response.ok) return null;
        const bytes = Buffer.from(await response.arrayBuffer());
        return bytes.length <= MAX_DOWNLOAD_BYTES ? bytes : null;
      } catch (error) {
        log().error(error, 'Telegram file download failed');
        return null;
      }
    },
    /** A pin on the map that can be moved for `seconds`; the id of its message, or null. */
    async sendLiveLocation(chatId: number, lat: number, lng: number, seconds: number): Promise<number | null> {
      const message = await call<{ message_id?: number }>('sendLocation', { chat_id: chatId, latitude: lat, longitude: lng, live_period: seconds });
      return message?.message_id ?? null;
    },
    async moveLiveLocation(chatId: number, messageId: number, lat: number, lng: number): Promise<void> {
      await call('editMessageLiveLocation', { chat_id: chatId, message_id: messageId, latitude: lat, longitude: lng });
    },
    async stopLiveLocation(chatId: number, messageId: number): Promise<void> {
      await call('stopMessageLiveLocation', { chat_id: chatId, message_id: messageId });
    },
    /** The @username a private chat has now; null when it has none or Telegram would not say. */
    async chatUsername(chatId: number): Promise<string | null> {
      return (await call<{ username?: string }>('getChat', { chat_id: chatId }))?.username ?? null;
    },
    /** The button next to the input field opens `url` as a mini app: for one chat, or for everyone when `chatId` is left out. */
    async setMenuButton(text: string, url: string, chatId?: number): Promise<void> {
      await call('setChatMenuButton', { ...(chatId !== undefined && { chat_id: chatId }), menu_button: { type: 'web_app', text, web_app: { url } } });
    },
    /** The bot's own username, or null if the token does not work. */
    async username(): Promise<string | null> {
      return (await call<{ username?: string }>('getMe', {}))?.username ?? null;
    },
    /** Tells Telegram where to deliver what people write to the bot and which buttons they press. */
    async setWebhook(url: string, secret: string, updates: string[] = ['message', 'callback_query']): Promise<boolean> {
      return (await call<boolean>('setWebhook', { url, secret_token: secret, allowed_updates: updates })) === true;
    },
  };
}

export type TelegramApi = ReturnType<typeof telegramApi>;

/** A mini app's sign-in is good for a day; Telegram hands out a fresh one every time the app is opened. */
const INIT_DATA_MAX_AGE_SECONDS = 24 * 60 * 60;

/**
 * Who opened a mini app. Telegram gives the page a string of fields signed with the bot's token
 * (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app): the hash is
 * an HMAC of the other fields, sorted, under a key made from the token. Returns the account's id,
 * or null when the signature does not match, the data is older than a day, or there is no user.
 */
export function verifyInitData(token: string, initData: string, now = Date.now()): number | null {
  if (initData.length > 4096) return null;
  const fields = new URLSearchParams(initData);
  const hash = fields.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return null;
  fields.delete('hash');

  const checkString = [...fields.entries()]
    .map(([key, value]) => `${key}=${value}`)
    .sort()
    .join('\n');
  const key = createHmac('sha256', 'WebAppData').update(token).digest();
  const expected = createHmac('sha256', key).update(checkString).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return null;

  const authDate = Number(fields.get('auth_date'));
  if (!Number.isInteger(authDate) || now / 1000 - authDate > INIT_DATA_MAX_AGE_SECONDS) return null;
  try {
    const id = (JSON.parse(fields.get('user') ?? 'null') as { id?: unknown } | null)?.id;
    return typeof id === 'number' && Number.isSafeInteger(id) ? id : null;
  } catch {
    return null;
  }
}

/** Derived from the token, so it needs no setting of its own and changes when the bot does. */
export function webhookSecret(token: string): string {
  return createHmac('sha256', token).update('buyer-bot-webhook').digest('hex');
}

/** "123, -100456" → [123, -100456]. Anything that is not a whole number is left out. */
export function parseChatIds(value: string | undefined): number[] {
  return (value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => /^-?[0-9]+$/.test(part))
    .map(Number);
}

/**
 * The admin chats named in the environment. An admin can be added in either of two ways: another
 * number in TELEGRAM_CHAT_ID after a comma, or a variable of its own whose name starts the same
 * (TELEGRAM_CHAT_ID2, TELEGRAM_CHAT_ID_ALEKSEY, …). Repeats count once.
 */
export function adminChatIdsFromEnv(env: Record<string, string | undefined> = process.env): number[] {
  const names = Object.keys(env)
    .filter((name) => name.startsWith('TELEGRAM_CHAT_ID'))
    .sort();
  return [...new Set(names.flatMap((name) => parseChatIds(env[name])))];
}

/**
 * Tries to connect a bot a few times before giving up. Right after the machine boots the
 * network may not be up yet, and one failed call would leave the bot off until the next restart.
 */
export async function connectWithRetry<T>(
  connect: () => Promise<T | null>,
  { attempts, delayMs, sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) }: { attempts: number; delayMs: number; sleep?: (ms: number) => Promise<void> },
): Promise<T | null> {
  for (let attempt = 1; ; attempt += 1) {
    const bot = await connect();
    if (bot !== null || attempt >= attempts) return bot;
    await sleep(delayMs);
  }
}

/** The address when Telegram can call it: public and https. Otherwise no bot can be connected at all. */
export function publicHttps(publicBaseUrl: string): URL | null {
  const url = new URL(publicBaseUrl);
  return url.protocol === 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ? url : null;
}

/**
 * Connects the delivery bot (COURIER_BOT_TOKEN), where couriers apply and take orders. Like the
 * shop's own bot it needs a public https address; without one the function returns null and
 * the shop simply has no couriers.
 */
export async function connectCourierBot(api: TelegramApi, token: string, publicBaseUrl: string, log: () => Log): Promise<CourierBot | null> {
  const username = await api.username();
  if (!username) {
    log().warn('The delivery bot did not answer: couriers cannot apply.');
    return null;
  }
  const url = publicHttps(publicBaseUrl);
  if (!url) {
    log().warn(`PUBLIC_BASE_URL (${publicBaseUrl}) is not a public https address: Telegram cannot call the delivery bot here.`);
    return null;
  }
  const secret = webhookSecret(token);
  // «edited_message»: a live location's every move comes as an edit of the message that started it.
  if (!(await api.setWebhook(new URL('/api/telegram/courier-webhook', url).href, secret, ['message', 'edited_message', 'callback_query']))) return null;
  log().info(`Delivery bot @${username} is connected: couriers can apply in it.`);
  // The courier's cabinet: one tap from the chat, next to the input field.
  const miniAppUrl = new URL('/courier', url).href;
  void api.setMenuButton('Кабинет', miniAppUrl);
  return {
    username,
    webhookSecret: secret,
    miniAppUrl,
    verifyInitData: (initData) => verifyInitData(token, initData),
    send: api.send,
    sendNote: api.sendNote,
    remove: api.remove,
    sendContactRequest: api.sendContactRequest,
    answer: api.answer,
    download: api.download,
  };
}

/**
 * Connects the bot for two-way use: buyers follow their orders in it, and the admin chats run
 * the shop from it. That needs the bot's username (for the link on the thank-you page) and a
 * public https address Telegram can call. Without either the function returns null: buyers get
 * no link and the owner's messages come without buttons; everything else works as before.
 */
/**
 * A stand-in for the delivery bot in development, where Telegram cannot reach the server: what
 * it would write to couriers goes to the log, and the cabinet opens for whoever says
 * `dev:<telegram id>` (the page does when opened as /courier?dev=<id>). Never used in production.
 */
export function devCourierBot(publicBaseUrl: string, log: () => Log): CourierBot {
  const print = async (chatId: number, text: string) => log().info(`[delivery bot → ${chatId}] ${text}`);
  let lastMessage = 0;
  return {
    username: 'dev_courier_bot',
    webhookSecret: 'dev-courier-webhook',
    miniAppUrl: new URL('/courier', publicBaseUrl).href,
    send: print,
    sendNote: async (chatId, text) => {
      lastMessage += 1;
      log().info(`[delivery bot → ${chatId}, message ${lastMessage}] ${text}`);
      return lastMessage;
    },
    remove: async (chatId, messageId) => log().info(`[delivery bot → ${chatId}] message ${messageId} is taken back`),
    sendContactRequest: print,
    answer: async (_id, text) => log().info(`[delivery bot answer] ${text}`),
    download: async () => null,
    verifyInitData: (initData) => {
      const id = Number(/^dev:(\d+)$/.exec(initData)?.[1]);
      return Number.isSafeInteger(id) ? id : null;
    },
  };
}

export async function connectBot(
  api: TelegramApi,
  token: string,
  publicBaseUrl: string,
  adminChatIds: number[],
  log: () => Log,
): Promise<BuyerBot | null> {
  const username = await api.username();
  if (!username) {
    log().warn('The Telegram bot did not answer: buyers will not be offered notifications.');
    return null;
  }

  const url = new URL(publicBaseUrl);
  const reachable = url.protocol === 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!reachable) {
    log().warn(`PUBLIC_BASE_URL (${publicBaseUrl}) is not a public https address: Telegram cannot call the bot here.`);
    return null;
  }

  const secret = webhookSecret(token);
  if (!(await api.setWebhook(new URL('/api/telegram/webhook', url).href, secret))) return null;
  log().info(`Telegram bot @${username} is connected: buyers can follow their orders in it.`);
  // In the owner's own chats the button next to the input field opens the admin, already signed in.
  // A group has no such button: only private chats (positive ids) get one.
  for (const chatId of adminChatIds.filter((id) => id > 0)) void api.setMenuButton('Админка', new URL('/admin', url).href, chatId);
  return {
    verifyInitData: (initData) => verifyInitData(token, initData),
    sendLiveLocation: api.sendLiveLocation,
    moveLiveLocation: api.moveLiveLocation,
    stopLiveLocation: api.stopLiveLocation,
    chatUsername: api.chatUsername,
    username,
    webhookSecret: secret,
    adminChatIds,
    adminUrl: new URL('/admin', url).href,
    send: api.send,
    edit: api.edit,
    answer: api.answer,
  };
}
