import type { CancelPreview, Settings } from '@taxi/shared';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { askAt, MINUTE_MS } from './minutes.js';
import { isWithoutDriver } from './statuses.js';

export const cancelInclude = {
  trip: { include: { events: { orderBy: { id: 'desc' } } } },
  questions: true,
} satisfies Prisma.RequestInclude;
type Row = Prisma.RequestGetPayload<{ include: typeof cancelInclude }>;

const movedSchema = z.object({ moved: z.record(z.string(), z.tuple([z.string(), z.string()])) });
const WITH_DRIVER = ['driver_found', 'confirmed'];

/** Когда у этого человека появился водитель: группу взяли или его посадили в машину водителя. */
function driverFoundAt({ id, trip }: Row): Date | null {
  const found = trip?.events.find(({ data }) => {
    const move = movedSchema.safeParse(data).data?.moved[id];
    return move && !WITH_DRIVER.includes(move[0]) && WITH_DRIVER.includes(move[1]);
  });
  return found?.createdAt ?? null;
}

/** CANC-1…CANC-5, CANC-17: почему отмена бесплатна. late: уже нет. */
export function cancelReason(row: Row, now: Date, settings: Settings): CancelPreview['reason'] {
  const { trip, confirmedAt, questions, isUrgent, joinedAt } = row;
  if (!trip || isWithoutDriver(trip.status)) return 'no_driver';
  const { departsAt } = trip;
  const isWithin = (from: Date | null, minutes: number) =>
    from !== null && now.getTime() - from.getTime() < minutes * MINUTE_MS;
  if (!departsAt || departsAt.getTime() - now.getTime() > settings.confirm_before_min * MINUTE_MS)
    return 'early';

  // SHORT-3: пока спрашиваем о доплате или ожидании, уйти можно бесплатно
  const isOpen = ({ status, expiresAt }: Row['questions'][number]) =>
    status === 'open' && expiresAt > now;
  if (questions.some((one) => one.type !== 'ride_confirm' && isOpen(one))) return 'question';

  // CANC-2. Спросить ещё не успели: отвечать «нет» было не на что, значит тоже бесплатно
  const from = askAt(departsAt, settings);
  const isAnswerable = questions
    .filter(
      ({ type, status, askedAt }) =>
        type === 'ride_confirm' && status !== 'closed' && askedAt >= from,
    )
    .every(isOpen);
  if (!confirmedAt && departsAt > now && isAnswerable) return 'question';
  if (isUrgent && isWithin(joinedAt, settings.urgent_free_cancel_min)) return 'urgent';
  if (isWithin(driverFoundAt(row), settings.found_free_cancel_min)) return 'driver_found';
  return 'late';
}
