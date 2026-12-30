import type { Settings } from '@taxi/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import { MINUTE_MS } from './minutes.js';

/** Поездка водителя: когда выезд и с какого времени он снова свободен. */
interface Busy {
  tripId: string;
  start: number;
  end: number;
}

/** DRV-9: когда водитель занят. Прошлые поездки тоже: после них нужен отдых. */
export async function busyTimes(
  tx: Prisma.TransactionClient,
  driverId: string,
  settings: Settings,
): Promise<Busy[]> {
  const rows = await tx.trip.findMany({
    where: { driverId, status: { not: 'cancelled' }, departsAt: { not: null } },
    select: { id: true, departsAt: true, route: { select: { durationMin: true } } },
  });
  return rows.flatMap((row) => {
    if (!row.departsAt) return [];
    const start = row.departsAt.getTime();
    return [{ tripId: row.id, start, end: start + restOf(row, settings) }];
  });
}

/** Дорога и отдых после неё. */
export const restOf = ({ route }: { route: { durationMin: number } }, settings: Settings) =>
  (route.durationMin + settings.driver_rest_hours * 60) * MINUTE_MS;

/**
 * DRV-9: null, если выезд ни с чем не пересекается. Иначе ближайшее время после, когда поездка
 * такой же длины поместится: следующая поездка может быть близко.
 */
export function freeFrom(
  departsAt: Date,
  length: number,
  busy: Busy[],
  exceptTripId?: string,
): Date | null {
  let start = departsAt.getTime();
  for (const one of busy
    .filter(({ tripId }) => tripId !== exceptTripId)
    .sort((a, b) => a.start - b.start))
    if (start < one.end && one.start < start + length) start = one.end;
  return start === departsAt.getTime() ? null : new Date(start);
}
