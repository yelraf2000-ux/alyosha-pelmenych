import { randomInt } from 'node:crypto';

/** Four digits, leading zeros kept: what the buyer tells the courier at the door. */
export function newDeliveryCode(): string {
  return String(randomInt(0, 10_000)).padStart(4, '0');
}
