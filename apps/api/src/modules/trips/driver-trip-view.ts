import {
  CAR_SEATS,
  intersect,
  type DriverTrip,
  type DriverTripList,
  type GroupCard,
  type GroupView,
  type SeatNo,
  serviceMinutes,
  type Settings,
  splitPayment,
  toTime,
  type Window,
} from '@taxi/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import { toRouteEnd } from '../catalog/route-end.js';
import { canReviewTrip } from '../reviews/review-time.js';
import { areContactsVisible } from './contacts.js';
import {
  dayOf,
  dayWindow,
  earliestDeparture,
  MINUTE_MS,
  toDate,
  toMinute,
  toWindow,
} from './minutes.js';
import { isWithoutDriver } from './statuses.js';
import { planDeparture } from './trips.service.js';

export const driverTripInclude = {
  route: { include: { fromCity: true, toCity: true } },
  fromPlace: true,
  toPlace: true,
  seats: { orderBy: { seatNo: 'asc' } },
  reviews: { select: { targetId: true } },
  requests: {
    where: { status: { notIn: ['cancelled_by_passenger', 'cancelled_by_service'] } },
    orderBy: { createdAt: 'asc' },
    include: {
      seats: { orderBy: { seatNo: 'asc' } },
      user: { select: { passengerRating: true, passengerReviews: true, language: true } },
    },
  },
} satisfies Prisma.TripInclude;
export type DriverTripRow = Prisma.TripGetPayload<{ include: typeof driverTripInclude }>;
export type RiderRow = DriverTripRow['requests'][number];

// BOARD-8: не пришедший не платит
const seatsOf = ({ requests }: DriverTripRow) =>
  requests.filter(({ status }) => status !== 'no_show').flatMap(({ seats }) => seats);
export const peopleOf = (trip: DriverTripRow) => seatsOf(trip).length;
const ownSeatsOf = ({ seats }: DriverTripRow) =>
  seats.filter(({ status }) => status === 'own').map(({ seatNo }) => seatNo as SeatNo);
/** «Свои пассажиры»: водитель сам назвал, сколько может ждать. */
export const hasOwnPeople = (trip: DriverTripRow) => ownSeatsOf(trip).length > 0;
export const priceOf = (seats: { price: number }[]) =>
  seats.reduce((sum, { price }) => sum + price, 0);

/** Сколько заплатят все пассажиры, вместе с доплатой за пустое место (COM-4). */
export const totalOf = (trip: DriverTripRow) =>
  priceOf(seatsOf(trip)) + trip.surcharge * peopleOf(trip);

/** Когда группа поедет, если взять её сейчас. null: эту группу взять уже нельзя. */
export function groupDeparture(trip: DriverTripRow, now: Date, settings: Settings): Date | null {
  if (!isWithoutDriver(trip.status) || trip.requests.length === 0) return null;
  if (trip.departsAt) return trip.departsAt > now ? trip.departsAt : null;
  return planDeparture(trip.requests, now, settings);
}

export interface Shown {
  now: Date;
  settings: Settings;
  departsAt: Date;
  rate: number;
}

export function toGroupCard(
  trip: DriverTripRow,
  { now, settings, departsAt, rate }: Shown,
  freeFrom: Date | null,
): GroupCard {
  const people = peopleOf(trip);
  return {
    id: trip.id,
    departsAt: departsAt.toISOString(),
    people,
    isFull: people === CAR_SEATS,
    isUrgent: departsAt.getTime() - now.getTime() < settings.urgent_before_min * MINUTE_MS,
    money: splitPayment(totalOf(trip), rate),
    freeFrom: freeFrom?.toISOString() ?? null,
  };
}

/** DRV-10: поля перечислены по одному, чтобы имя и телефон сюда не попали. */
export function toGroupRider(
  { seats, wantedAt, user }: RiderRow,
  settings: Settings,
  surcharge = 0,
) {
  const isRated = user && user.passengerReviews >= settings.rating_min_reviews;
  return {
    seats: seats.map(({ seatNo }) => seatNo as SeatNo),
    price: priceOf(seats) + surcharge * seats.length,
    wantedTime: toTime(serviceMinutes(wantedAt)),
    rating: isRated ? (user.passengerRating?.toNumber() ?? null) : null,
  };
}

function places(trip: DriverTripRow, departsAt: Date, now: Date) {
  const { route, fromPlace, toPlace, version } = trip;
  return {
    from: toRouteEnd(route.fromCity, fromPlace),
    to: toRouteEnd(route.toCity, toPlace),
    arriveBy: new Date(departsAt.getTime() - fromPlace.arriveBeforeMin * MINUTE_MS).toISOString(),
    version,
    now: now.toISOString(),
  };
}

export const toGroupView = (
  trip: DriverTripRow,
  shown: Shown,
  freeFrom: Date | null,
): GroupView => ({
  ...toGroupCard(trip, shown, freeFrom),
  ...places(trip, shown.departsAt, shown.now),
  riders: trip.requests.map((rider) => toGroupRider(rider, shown.settings, trip.surcharge)),
});

/** У взятой поездки время и ставка уже закреплены (COM-3). */
function fixed({ id, departsAt, commissionRate }: DriverTripRow) {
  if (!departsAt || commissionRate === null)
    throw new Error(`Поездка ${id} без времени или ставки`);
  return { departsAt, commissionRate };
}

export function toDriverTripCard(trip: DriverTripRow): DriverTripList['items'][number] {
  const { departsAt, commissionRate } = fixed(trip);
  return {
    id: trip.id,
    status: trip.status,
    from: toRouteEnd(trip.route.fromCity, trip.fromPlace),
    to: toRouteEnd(trip.route.toCity, trip.toPlace),
    departsAt: departsAt.toISOString(),
    people: peopleOf(trip),
    ownSeats: ownSeatsOf(trip),
    money: splitPayment(totalOf(trip), commissionRate),
  };
}

/** Границы промежутка заявки для экрана. */
export const toRiderWindow = ({ windowStart, windowEnd }: RiderRow) => ({
  start: windowStart.toISOString(),
  end: windowEnd.toISOString(),
});

/**
 * DRV-11: когда может выехать «Моя машина». Удобно всем взятым, и до старого, и до нового
 * выезда остаётся время на «Вы едете?». Только свои люди: ждать этого вопроса некому (DRV-18).
 * null: менять уже нельзя.
 */
export function timeRange(trip: DriverTripRow, now: Date, settings: Settings) {
  const { departsAt, isDriverCar, status } = trip;
  const { confirm_before_min, departure_round_min: stepMin } = settings;
  const isOwn = hasOwnPeople(trip);
  const isOnlyOwn = isOwn && trip.requests.length === 0;
  const earliest = isOnlyOwn
    ? earliestDeparture(now, settings)
    : Math.ceil(now.getTime() / MINUTE_MS) + confirm_before_min;
  if (!isDriverCar || (status !== 'assigned' && status !== 'confirmed')) return null;
  if (!departsAt || (isOnlyOwn ? departsAt <= now : toMinute(departsAt) < earliest)) return null;
  const common = [
    { start: earliest, end: Infinity },
    ...trip.requests.map(toWindow),
  ].reduce<Window | null>(
    (all, window) => all && intersect(all, window),
    // DRV-18: своим людям обещано уехать в эти пределы
    isOwn ? toWindow(trip) : dayWindow(dayOf(trip), settings),
  );
  if (!common) return null;
  const start = Math.ceil(common.start / stepMin) * stepMin;
  const end = Math.floor(common.end / stepMin) * stepMin;
  if (start > end) return null;
  return { start: toDate(start).toISOString(), end: toDate(end).toISOString(), stepMin };
}

/** Только для водителя этой поездки: здесь имена и телефоны. */
export function toDriverTrip(trip: DriverTripRow, now: Date, settings: Settings): DriverTrip {
  return {
    ...toDriverTripCard(trip),
    ...places(trip, fixed(trip).departsAt, now),
    isDriverCar: trip.isDriverCar,
    timeRange: timeRange(trip, now, settings),
    riders: trip.requests.map((rider) => ({
      ...toGroupRider(rider, settings, trip.surcharge),
      requestId: rider.id,
      status: rider.status,
      window: toRiderWindow(rider),
      name: rider.riderName,
      phone: areContactsVisible(trip, now, settings) ? rider.riderPhone : null,
      canReview:
        rider.userId !== null &&
        rider.status === 'completed' &&
        canReviewTrip(trip, now, settings) &&
        !trip.reviews.some(({ targetId }) => targetId === rider.userId),
    })),
  };
}
