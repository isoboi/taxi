import { CAR_SEATS, type RequestView, type SeatNo, type Settings } from '@taxi/shared';
import type { Prisma, Trip, TripSeat } from '../../generated/prisma/client.js';
import { canReviewTrip } from '../reviews/review-time.js';
import { areContactsVisible } from './contacts.js';
import { earliestDeparture, toMinute } from './minutes.js';
import { isWithoutDriver } from './statuses.js';
import { toTripView, tripInclude, type TripRow } from './trip-view.js';

export const requestInclude = {
  seats: { orderBy: { seatNo: 'asc' } },
  trip: {
    include: {
      ...tripInclude,
      driver: { include: { user: { select: { name: true, phone: true } } } },
      reviews: { select: { authorId: true } },
    },
  },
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

/** SHORT-5: водителя нет, занято ровно три места. */
export const canGoShort = ({ status, seats }: Pick<Trip, 'status'> & { seats: TripSeat[] }) =>
  isWithoutDriver(status) &&
  seats.filter((seat) => seat.status === 'taken').length === CAR_SEATS - 1 &&
  !seats.some((seat) => seat.status === 'own');

function toShort({ seats, trip, agreedSurcharge }: RequestViewRow): RequestView['short'] {
  if (!trip || seats.length === 0 || !canGoShort(trip)) return null;
  const surcharge = agreedSurcharge ?? trip.route.surcharge;
  return {
    price: seats.reduce((sum, { price }) => sum + price + surcharge, 0),
    hasAgreed: agreedSurcharge !== null,
    agreedSeats: trip.seats.filter(({ request }) => typeof request?.agreedSurcharge === 'number')
      .length,
  };
}

/** Номер и телефон только тому, кто едет в этой машине. «Не пришёл» тоже: он может её искать. */
function toCar(
  { trip, status }: RequestViewRow,
  now: Date,
  settings: Settings,
): RequestView['car'] {
  if (!trip?.driver || !trip.vehicle || status.startsWith('cancelled')) return null;
  return {
    plate: trip.vehicle.plate,
    phone: areContactsVisible(trip, now, settings) ? trip.driver.user.phone : null,
  };
}

export function toRequestView(
  row: RequestViewRow,
  userId: string,
  now: Date,
  settings: Settings,
): RequestView {
  const { trip, seats } = row;
  const surcharge = trip?.surcharge ?? 0;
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
    price: seats.length > 0 ? seats.reduce((sum, { price }) => sum + price + surcharge, 0) : null,
    rider: row.isForOther ? { name: row.riderName, phone: row.riderPhone } : null,
    isShownToDrivers: trip !== null && isShownToDrivers(trip, now, settings),
    short: toShort(row),
    trip: trip && toTripView(trip, userId, now, settings),
    car: toCar(row, now, settings),
    canReview:
      row.status === 'completed' &&
      trip !== null &&
      canReviewTrip(trip, now, settings) &&
      !trip.reviews.some(({ authorId }) => authorId === userId),
  };
}
