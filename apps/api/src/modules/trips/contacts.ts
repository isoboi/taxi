import type { Settings } from '@taxi/shared';
import type { Trip } from '../../generated/prisma/client.js';

const HOUR_MS = 60 * 60_000;

/** SAFE-3: телефоны видны до contacts_visible_hours после завершения. Отменена: после выезда. */
export function areContactsVisible(
  { status, completedAt, departsAt }: Pick<Trip, 'status' | 'completedAt' | 'departsAt'>,
  now: Date,
  { contacts_visible_hours }: Settings,
): boolean {
  if (status !== 'completed' && status !== 'cancelled') return true;
  const from = completedAt ?? departsAt;
  return from !== null && now.getTime() < from.getTime() + contacts_visible_hours * HOUR_MS;
}
