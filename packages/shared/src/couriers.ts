// Couriers: people who signed up in the delivery bot and, once the owner has approved them, may
// take orders. What the admin shows of them and what it may change.

import { z } from 'zod';

/**
 * registering: still answering the bot's questions; pending: waiting for the owner;
 * approved: may take orders; blocked: may not (a refused application is blocked too).
 */
export const COURIER_STATUSES = ['registering', 'pending', 'approved', 'blocked'] as const;
export type CourierStatus = (typeof COURIER_STATUSES)[number];

/** A new courier is a novice until the owner (or enough clean deliveries) makes him trusted. */
export const COURIER_LEVELS = ['novice', 'trusted'] as const;
export type CourierLevel = (typeof COURIER_LEVELS)[number];

export const COURIER_STATUS_LABELS: Record<CourierStatus, string> = {
  registering: 'Заполняет анкету',
  pending: 'Ждёт подтверждения',
  approved: 'Работает',
  blocked: 'Заблокирован',
};

export const COURIER_LEVEL_LABELS: Record<CourierLevel, string> = { novice: 'Новичок', trusted: 'Проверенный' };

/** How a courier gets around. The bot asks it with buttons, so it is always one of these. */
export const COURIER_TRANSPORTS = ['foot', 'bicycle', 'scooter', 'motorcycle', 'car'] as const;
export type CourierTransport = (typeof COURIER_TRANSPORTS)[number];

export const COURIER_TRANSPORT_LABELS: Record<CourierTransport, string> = {
  foot: 'Пешком',
  bicycle: 'Велосипед',
  scooter: 'Самокат',
  motorcycle: 'Мотоцикл или скутер',
  car: 'Автомобиль',
};

/** The bot offers these as buttons; a courier from elsewhere types his own. */
export const YEREVAN_DISTRICTS = [
  'Кентрон',
  'Арабкир',
  'Аван',
  'Ачапняк',
  'Давташен',
  'Канакер-Зейтун',
  'Малатия-Себастия',
  'Нор Норк',
  'Норк-Мараш',
  'Нубарашен',
  'Шенгавит',
  'Эребуни',
] as const;

export const COURIER_NAME_MAX = 40;
export const COURIER_DISTRICT_MAX = 60;

export interface AdminCourier {
  id: number;
  firstName: string;
  lastName: string;
  district: string;
  /** Null only for someone who applied before the bot asked for it. */
  transport: CourierTransport | null;
  phone: string;
  /** Without @; null when the account has none. */
  telegramUsername: string | null;
  status: Exclude<CourierStatus, 'registering'>;
  level: CourierLevel;
  /** New orders are offered to the owner's favourites first. */
  isFavourite: boolean;
  /** The owner looked at the courier's ID when they met. Nothing of the ID is stored. */
  idSeen: boolean;
  /** The owner's own note. The courier never sees it. */
  ownerNote: string | null;
  hasSelfie: boolean;
  /** Orders he has brought to buyers. */
  deliveredCount: number;
  /** Orders he has taken and not finished. */
  activeCount: number;
  /** Fees of delivered orders the owner has not paid him yet. */
  owedAmd: number;
  /** Orders he took and gave back before the pickup. */
  releasedCount: number;
  /** Orders he took and was late to pick up (see `PICKUP_LATE_MINUTES`). */
  lateCount: number;
  /** Deliveries during which his live location went off while it was required. */
  trackingLostCount: number;
  /** From the pickup to the door, on average; null before his first delivery. */
  avgDeliveryMinutes: number | null;
  /** When he last opened the cabinet or wrote to the bot; null: never since this was counted. */
  lastSeenAt: string | null;
  location: CourierLocation | null;
  createdAt: string;
  approvedAt: string | null;
}

/** One order a courier took, in the owner's record of him. An order he gave back is not here: it went on to someone else. */
export interface CourierHistoryDelivery {
  id: number;
  orderId: number;
  orderNumber: string;
  status: Exclude<DeliveryStatus, 'offered'>;
  feeAmd: number;
  area: string | null;
  address: string | null;
  distanceM: number | null;
  acceptedAt: string;
  deliveredAt: string | null;
  cancelledAt: string | null;
  /** When the owner paid him for it; null: not yet, or there is nothing to pay. */
  feePaidAt: string | null;
  /** From taking the order to the buyer's door; null until it is delivered. */
  minutes: number | null;
}

/** One press of «Выплачено»: the sum, and the deliveries it covered. */
export interface CourierPayout {
  paidAt: string;
  amountAmd: number;
  deliveries: { orderId: number; orderNumber: string; feeAmd: number }[];
}

/** Everything the owner sees about one courier's work and money, newest first. */
export interface CourierHistory {
  courier: AdminCourier;
  deliveries: CourierHistoryDelivery[];
  payouts: CourierPayout[];
  owedAmd: number;
  paidAmd: number;
  /** By the shop's calendar. */
  paidThisMonthAmd: number;
}

/** What the owner may change on a courier; any subset, but not nothing. */
export const courierPatchSchema = z
  .object({
    status: z.enum(['approved', 'blocked']),
    level: z.enum(COURIER_LEVELS),
    transport: z.enum(COURIER_TRANSPORTS),
    isFavourite: z.boolean(),
    idSeen: z.boolean(),
    /** Empty takes the note away. */
    note: z.string().trim().max(2000),
  })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0);
export type CourierPatch = z.output<typeof courierPatchSchema>;

// ---------- Deliveries ----------

/**
 * offered: waiting for a courier to take it; accepted: a courier is coming for it;
 * picked_up: on its way to the buyer; delivered; cancelled (by the owner, or with its order).
 */
export const DELIVERY_STATUSES = ['offered', 'accepted', 'picked_up', 'delivered', 'cancelled'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
  offered: 'Ищем курьера',
  accepted: 'Курьер едет за заказом',
  picked_up: 'В пути к покупателю',
  delivered: 'Доставлен',
  cancelled: 'Отменена',
};

/** How long the owner's favourites have a new order to themselves before everyone else is told. */
export const FAVOURITES_HEAD_START_MINUTES = 3;
/** An order nobody took for this long: the owner is told. */
export const UNCLAIMED_ALERT_MINUTES = 10;
/** A courier who took an order and has not picked it up for this long is late: the owner is told. */
export const PICKUP_LATE_MINUTES = 40;
/** A novice takes one order at a time, and only orders whose goods cost no more than this. */
export const NOVICE_MAX_ORDER_AMD = 20_000;
/** This many delivered orders make a novice a trusted courier. */
export const TRUSTED_AFTER_DELIVERIES = 5;

/** Where a courier was last seen by the delivery bot, from the live location he shares in it. */
export interface CourierLocation {
  lat: number;
  lng: number;
  at: string;
  /** He is sharing right now; false: this is where the sharing stopped. */
  live: boolean;
}

/** Wrong codes a courier may enter before only the owner can close the delivery. */
export const DELIVERY_CODE_ATTEMPTS = 5;

/** A delivery as the owner sees it, on its order's page. */
export interface AdminDelivery {
  id: number;
  orderId: number;
  orderNumber: string;
  status: DeliveryStatus;
  /** What the owner pays the courier for it. */
  feeAmd: number;
  /** Where to, roughly: all a courier sees before he takes the order. */
  area: string | null;
  /** Metres by road from the shop; null when the order was not priced by distance. */
  distanceM: number | null;
  /** What the shop wrote for the courier about this order, oldest first. */
  notes: DeliveryNote[];
  /** The buyer tells it to the courier at the door. null: the shop has switched the code off. */
  code: string | null;
  /** Too many wrong codes: only the owner can close it now. */
  codeLocked: boolean;
  /** Who took it; null while it is on offer. */
  courier: { id: number; name: string; phone: string } | null;
  /** Offered to this courier alone; null: to everyone approved. */
  onlyCourier: { id: number; name: string } | null;
  feePaid: boolean;
  /** Still with the owner's favourites only; everyone else is told after the head start. */
  favouritesOnly: boolean;
  /** The courier was late to pick it up. */
  late: boolean;
  /** His live location went off on the way, while it was required. */
  trackingLost: boolean;
  /** Where the courier who has it is; null: nobody has it, or he never shared a location. */
  courierLocation: CourierLocation | null;
  offeredAt: string;
  acceptedAt: string | null;
  pickedUpAt: string | null;
  deliveredAt: string | null;
}

export const DELIVERY_NOTE_MAX = 300;
/** How many notes one delivery can carry. */
export const DELIVERY_NOTES_MAX = 20;

/** Something the shop wrote to the courier about one order. In the bot each is a message of its own. */
export interface DeliveryNote {
  id: number;
  text: string;
  createdAt: string;
}

/**
 * The owner sends an order out: what the delivery costs, a rough «where to», and one courier or
 * everyone. `feeAmd` is the price of the delivery (ignored for an order priced by distance, which
 * has its band's); `shopAmd` is how much of it the shop keeps, and the courier is offered the rest.
 */
export const deliveryOfferSchema = z.object({
  feeAmd: z.number().int().min(0).max(1_000_000),
  shopAmd: z.number().int().min(0).max(1_000_000).optional(),
  area: z.string().trim().max(COURIER_DISTRICT_MAX),
  courierId: z.number().int().positive().nullable(),
  /** The shop's first note for the courier; he reads it once the order is his. */
  note: z.string().trim().max(DELIVERY_NOTE_MAX).default(''),
});

/** One more note from the owner while the delivery is under way. */
export const deliveryNoteSchema = z.object({ note: z.string().trim().min(1).max(DELIVERY_NOTE_MAX) });
export type DeliveryOfferInput = z.input<typeof deliveryOfferSchema>;

// ---------- The courier's own cabinet (the mini app) ----------

/** An order nobody has taken yet. No address and no buyer: those come after accepting. */
export interface CourierOffer {
  id: number;
  orderNumber: string;
  feeAmd: number;
  area: string | null;
  /** Metres by road from the shop to the buyer; null when it was not measured. */
  distanceM: number | null;
  items: { name: string; qty: number }[];
  /** Offered to this courier alone. */
  personal: boolean;
  /**
   * Why this courier cannot take it right now: a novice with an order in hand (`busy`), or a
   * novice and an order too large for one (`too_big`). Null: he can.
   */
  blocked: 'busy' | 'too_big' | null;
  offeredAt: string;
}

/** An order the courier has taken and not finished. */
export interface CourierJob {
  id: number;
  orderNumber: string;
  status: 'accepted' | 'picked_up';
  feeAmd: number;
  area: string | null;
  distanceM: number | null;
  items: { name: string; qty: number }[];
  address: string;
  customerName: string;
  customerPhone: string;
  comment: string | null;
  /** The shop's own words about this order, apart from the buyer's comment; oldest first. */
  shopNotes: { id: number; text: string }[];
  /** Entrance, floor, flat, intercom; null when the buyer gave none. */
  addressDetails: string | null;
  /** The shop has marked the order «Собран»: it is ready to be picked up. */
  orderPacked: boolean;
  /** Wrong codes left before only the shop can close it; 0: locked. */
  codeAttemptsLeft: number;
  /** false: the shop has switched the code off, «Доставил» closes the delivery by itself. */
  codeRequired: boolean;
  acceptedAt: string;
  pickedUpAt: string | null;
}

export interface CourierPastJob {
  id: number;
  orderNumber: string;
  feeAmd: number;
  area: string | null;
  deliveredAt: string;
  feePaid: boolean;
}

export interface CourierHome {
  courier: { firstName: string; lastName: string; level: CourierLevel };
  /** Where orders are picked up. */
  pickupAddress: string;
  shopPhone: string;
  /** `required`: no «Забрал заказ» without a live location; `live`: he is sharing one now. */
  tracking: { required: boolean; live: boolean };
  offers: CourierOffer[];
  active: CourierJob[];
  /** The latest finished ones, newest first. */
  history: CourierPastJob[];
  totals: { delivered: number; owedAmd: number; paidAmd: number };
}

export const deliveryCodeSchema = z.object({ code: z.string().trim().regex(/^\d{4}$/) });

/** Why the cabinet will not open for an account. */
export type CourierAccessError = 'not_registered' | 'pending' | 'blocked';

// ---------- The way there ----------

/** Every address of the shop is in this city; a typed address that does not name it gets it added. */
const CITY = 'Ереван';
const NAMES_CITY = /ереван|yerevan|երևան/i;

/**
 * A link that opens Yandex Maps with the route between two addresses as people typed them, with
 * its kilometres and minutes. `from: null` leaves the start empty: on a phone Yandex offers
 * «Моё местоположение» there. It is an ordinary link to Yandex's own site: no key, no API, and
 * nothing of Yandex's is stored here.
 */
const inCity = (address: string) => (NAMES_CITY.test(address) ? address.trim() : `${CITY}, ${address.trim()}`);

export function yandexRouteUrl(from: string | null, to: string): string {
  return `https://yandex.com/maps/?rtext=${from ? encodeURIComponent(inCity(from)) : ''}~${encodeURIComponent(inCity(to))}&rtt=auto`;
}

/** Yandex's embeddable map (the page behind «Поделиться → Встроить карту»), shown in a frame. */
const WIDGET = 'https://yandex.com/map-widget/v1/';

/** The embeddable map with one typed address found on it; with no address yet, the city as a whole. */
export function yandexPlaceWidgetUrl(address: string): string {
  if (!address.trim()) return `${WIDGET}?ll=44.5136%2C40.1811&z=12`;
  return `${WIDGET}?mode=search&text=${encodeURIComponent(inCity(address))}&z=16`;
}

/** The embeddable map with the route between two typed addresses, its kilometres and minutes. */
export function yandexRouteWidgetUrl(from: string, to: string): string {
  return `${WIDGET}?mode=routes&rtext=${encodeURIComponent(inCity(from))}~${encodeURIComponent(inCity(to))}&rtt=auto`;
}
