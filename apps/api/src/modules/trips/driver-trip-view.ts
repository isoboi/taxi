import {
  CAR_SEATS,
  type DriverTrip,
  type DriverTripList,
  type GroupCard,
  type GroupView,
  type SeatNo,
  serviceMinutes,
  type Settings,
  splitPayment,
  toTime,
} from '@taxi/shared';
import type { Prisma } from '../../generated/prisma/client.js';
import { toRouteEnd } from '../catalog/route-end.js';
import { MINUTE_MS } from './minutes.js';
import { isWithoutDriver } from './statuses.js';
import { planDeparture } from './trips.service.js';

export const driverTripInclude = {
  route: { include: { fromCity: true, toCity: true } },
  fromPlace: true,
  toPlace: true,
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
type Rider = DriverTripRow['requests'][number];

const seatsOf = ({ requests }: DriverTripRow) => requests.flatMap(({ seats }) => seats);
export const peopleOf = (trip: DriverTripRow) => seatsOf(trip).length;
const priceOf = (seats: { price: number }[]) => seats.reduce((sum, { price }) => sum + price, 0);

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
    money: splitPayment(priceOf(seatsOf(trip)), rate),
    freeFrom: freeFrom?.toISOString() ?? null,
  };
}

/** DRV-10: поля перечислены по одному, чтобы имя и телефон сюда не попали. */
function toGroupRider({ seats, wantedAt, user }: Rider, settings: Settings) {
  const isRated = user && user.passengerReviews >= settings.rating_min_reviews;
  return {
    seats: seats.map(({ seatNo }) => seatNo as SeatNo),
    price: priceOf(seats),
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
  riders: trip.requests.map((rider) => toGroupRider(rider, shown.settings)),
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
    money: splitPayment(priceOf(seatsOf(trip)), commissionRate),
  };
}

/** Только для водителя этой поездки: здесь имена и телефоны. */
export function toDriverTrip(trip: DriverTripRow, now: Date, settings: Settings): DriverTrip {
  return {
    ...toDriverTripCard(trip),
    ...places(trip, fixed(trip).departsAt, now),
    riders: trip.requests.map((rider) => ({
      ...toGroupRider(rider, settings),
      requestId: rider.id,
      status: rider.status,
      name: rider.riderName,
      phone: rider.riderPhone,
    })),
  };
}
