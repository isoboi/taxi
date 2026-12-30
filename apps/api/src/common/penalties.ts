import type { Settings } from '@taxi/shared';
import type { Prisma } from '../generated/prisma/client.js';

const DAY_MS = 24 * 60 * 60 * 1000;
export const daysAfter = (at: Date, days: number) => new Date(at.getTime() + days * DAY_MS);

/** CANC-6: неявки, которые сейчас в счёте. */
export const countedNoShows = (userId: string, { noshow_days }: Settings, now: Date) =>
  ({
    userId,
    removedAt: null,
    createdAt: { gt: daysAfter(now, -noshow_days) },
  }) satisfies Prisma.NoShowWhereInput;

/** CANC-8, CANC-11: отмены водителя, которые сейчас в счёте. */
export function countedCancellations(
  { id: driverId, cancelsCountFrom }: { id: string; cancelsCountFrom: Date | null },
  { cancel_days }: Settings,
  now: Date,
) {
  const from = daysAfter(now, -cancel_days);
  const gt = cancelsCountFrom && cancelsCountFrom > from ? cancelsCountFrom : from;
  return {
    driverId,
    isCounted: true,
    createdAt: { gt },
  } satisfies Prisma.DriverCancellationWhereInput;
}
