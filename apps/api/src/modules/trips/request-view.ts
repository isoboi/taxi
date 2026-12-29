import type { RequestView, SeatNo, Settings } from '@taxi/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import { earliestDeparture, toMinute } from './minutes.js';
import { isWithoutDriver } from './statuses.js';
import { toTripView, tripInclude, type TripRow } from './trip-view.js';

export const requestInclude = {
  seats: { orderBy: { seatNo: 'asc' } },
  trip: { include: tripInclude },
} satisfies Prisma.RequestInclude;
export type RequestViewRow = Prisma.RequestGetPayload<{ include: typeof requestInclude }>;

/** DRV-2, NODRV-4: людей хватает, и группа ещё успеет выехать. */
function isShownToDrivers(trip: TripRow, now: Date, settings: Settings): boolean {
  const people = trip.seats.filter(({ status }) => status === 'taken').length;
  const canLeave = trip.departsAt
    ? trip.departsAt > now
    : toMinute(trip.windowEnd) >= earliestDeparture(now, settings);
  return isWithoutDriver(trip.status) && canLeave && people >= settings.group_min_people;
}

export function toRequestView(
  row: RequestViewRow,
  userId: string,
  now: Date,
  settings: Settings,
): RequestView {
  const { trip, seats } = row;
  return {
    id: row.id,
    status: row.status,
    isUrgent: row.isUrgent,
    wantedAt: row.wantedAt.toISOString(),
    shift: row.shift,
    window: { start: row.windowStart.toISOString(), end: row.windowEnd.toISOString() },
    seatsCount: row.seatsCount,
    seatWish: row.seatWish,
    frontFallback: row.frontFallback,
    seats: seats.map(({ seatNo }) => seatNo as SeatNo),
    price: seats.length > 0 ? seats.reduce((sum, { price }) => sum + price, 0) : null,
    rider: row.isForOther ? { name: row.riderName, phone: row.riderPhone } : null,
    isShownToDrivers: trip !== null && isShownToDrivers(trip, now, settings),
    trip: trip && toTripView(trip, userId, now, settings),
  };
}
