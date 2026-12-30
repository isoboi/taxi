import type { Settings } from '@taxi/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import { MINUTE_MS } from './minutes.js';

/** Поездка водителя: когда выезд и с какого времени он снова свободен. */
interface Busy {
  start: number;
  end: number;
}

/** DRV-9: когда водитель занят. Прошлые поездки тоже: после них нужен отдых. */
export async function busyTimes(
  tx: Prisma.TransactionClient,
  driverId: string,
  settings: Settings,
  exceptTripId?: string,
): Promise<Busy[]> {
  const rows = await tx.trip.findMany({
    where: {
      driverId,
      status: { not: 'cancelled' },
      departsAt: { not: null },
      ...(exceptTripId && { id: { not: exceptTripId } }),
    },
    select: { departsAt: true, route: { select: { durationMin: true } } },
  });
  return rows.flatMap((row) => {
    if (!row.departsAt) return [];
    const start = row.departsAt.getTime();
    return [{ start, end: start + restOf(row, settings) }];
  });
}

/** Дорога и отдых после неё. */
export const restOf = ({ route }: { route: { durationMin: number } }, settings: Settings) =>
  (route.durationMin + settings.driver_rest_hours * 60) * MINUTE_MS;

/**
 * DRV-9: null, если выезд ни с чем не пересекается. Иначе ближайшее время после, когда поездка
 * такой же длины поместится: следующая поездка может быть близко.
 */
export function freeFrom(departsAt: Date, length: number, busy: Busy[]): Date | null {
  let start = departsAt.getTime();
  for (const one of [...busy].sort((a, b) => a.start - b.start))
    if (start < one.end && one.start < start + length) start = one.end;
  return start === departsAt.getTime() ? null : new Date(start);
}
