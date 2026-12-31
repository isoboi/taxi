import type { Settings } from '@taxi/shared';
import type { RequestStatus, TripStatus } from '../../generated/prisma/enums.js';
import { type DriverTripRow, groupDeparture } from './driver-trip-view.js';
import { ACTIVE, isWithoutDriver } from './statuses.js';

// Что диспетчеру ещё можно сделать с поездкой. Одно и то же для кнопок в карточке и для действий.

/** NODRV-6: когда поедет поездка с новым водителем. null: назначить или заменить уже нельзя. */
export function assignTime(trip: DriverTripRow, now: Date, settings: Settings): Date | null {
  if (isWithoutDriver(trip.status)) return groupDeparture(trip, now, settings);
  const { status, departsAt, requests } = trip;
  const isTaken = status === 'assigned' || status === 'confirmed';
  return isTaken && requests.length > 0 && departsAt && departsAt > now ? departsAt : null;
}

const CLOSED: ReadonlySet<TripStatus> = new Set(['in_progress', 'completed', 'cancelled']);
/** CANC-22: до «Едем». */
export const isBeforeStart = (status: TripStatus) => !CLOSED.has(status);

const active: readonly RequestStatus[] = ACTIVE;
export const isReleasable = (request: RequestStatus, trip: TripStatus) =>
  active.includes(request) && isBeforeStart(trip);
