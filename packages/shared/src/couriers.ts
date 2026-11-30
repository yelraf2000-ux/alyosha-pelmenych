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
  createdAt: string;
  approvedAt: string | null;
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
