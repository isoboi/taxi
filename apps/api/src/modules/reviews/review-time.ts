import type { Settings } from '@taxi/shared';
import type { Trip } from '../../generated/prisma/client.js';

const DAY_MS = 24 * 60 * 60_000;
type Ended = Pick<Trip, 'status' | 'completedAt' | 'departsAt' | 'updatedAt'>;

/** Срок REV-1 после конца поездки. Отменена: считаем от выезда, как в SAFE-3. */
export function isReviewTimeOver(trip: Ended, now: Date, { review_days }: Settings): boolean {
  const { status, completedAt, departsAt, updatedAt } = trip;
  if (status !== 'completed' && status !== 'cancelled') return false;
  const from = completedAt ?? departsAt ?? updatedAt;
  return now.getTime() >= from.getTime() + review_days * DAY_MS;
}

/** REV-1, REV-5: оценка только после завершения. */
export const canReviewTrip = (trip: Ended, now: Date, settings: Settings) =>
  trip.status === 'completed' && !isReviewTimeOver(trip, now, settings);
