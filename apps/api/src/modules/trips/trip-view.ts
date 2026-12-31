import {
  type DriverCard,
  intersect,
  routeSeatPrices,
  type SeatNo,
  type SeatView,
  serviceMinutes,
  type Settings,
  toTime,
  type TripView,
  type Window,
} from '@taxi/shared';
import type { Prisma, TripSeat } from '../../generated/prisma/client.js';
import type { TripStatus } from '../../generated/prisma/enums.js';
import { toRouteEnd } from '../catalog/route-end.js';
import { earliestDeparture, toMinute, toWindow } from './minutes.js';

/** SEAT-15: в эти поездки ещё можно сесть, если есть место и время не вышло. */
export const JOINABLE = [
  'gathering',
  'full',
  'assigned',
  'confirmed',
] as const satisfies TripStatus[];

export const tripInclude = {
  route: { include: { fromCity: true, toCity: true } },
  fromPlace: true,
  toPlace: true,
  vehicle: true,
  driver: { include: { user: { select: { name: true } } } },
  seats: {
    orderBy: { seatNo: 'asc' },
    include: { request: { select: { userId: true, wantedAt: true, agreedSurcharge: true } } },
  },
} satisfies Prisma.TripInclude;
export type TripRow = Prisma.TripGetPayload<{ include: typeof tripInclude }>;

/** SEAT-2: вышло время, значит место свободно, даже если строку ещё никто не почистил. */
export const isHeld = (seat: TripSeat, now: Date) =>
  seat.status === 'held' && seat.holdExpiresAt !== null && seat.holdExpiresAt >= now;
/** Кто смотрит и держит место: человек в приложении (его id) или сотрудник (CALL-1). */
export type Viewer = string | { staffId: string };
export const heldBy = (who: Viewer) =>
  typeof who === 'string'
    ? { heldById: who, heldByStaffId: null }
    : { heldById: null, heldByStaffId: who.staffId };
export const isHeldBy = (seat: TripSeat, who: Viewer, now: Date) =>
  isHeld(seat, now) &&
  (typeof who === 'string' ? seat.heldById === who : seat.heldByStaffId === who.staffId);
export const isFree = (seat: TripSeat, now: Date) =>
  seat.status === 'free' || (seat.status === 'held' && !isHeld(seat, now));

/** SEAT-12: поля перечислены по одному, чтобы данные попутчиков сюда не попали. */
export function toSeats({ seats, route }: TripRow, who: Viewer, now: Date): SeatView[] {
  const prices = routeSeatPrices(route);
  return seats.map((seat) => {
    const isMine = isHeldBy(seat, who, now) || seat.request?.userId === who;
    const free = isFree(seat, now);
    return {
      seatNo: seat.seatNo as SeatNo,
      status: isMine ? 'mine' : free ? 'free' : isHeld(seat, now) ? 'held' : 'taken',
      // PRICE-2: у свободного места цена сегодняшняя, у занятого та, по которой его взяли
      price: free ? (prices[seat.seatNo - 1] ?? seat.price) : seat.price,
      ...(seat.request && { wantedTime: toTime(serviceMinutes(seat.request.wantedAt)) }),
    };
  });
}

/** До того как место занято: без номера машины и телефона. */
export function toDriverCard({ driver, vehicle }: TripRow, settings: Settings): DriverCard | null {
  if (!driver || !vehicle) return null;
  // REV-2
  const isRated = driver.reviews >= settings.rating_min_reviews && driver.rating;
  return {
    name: driver.user.name,
    rating: isRated ? isRated.toNumber() : null,
    model: vehicle.model,
    color: vehicle.color,
  };
}

/** SEAT-15: время, на которое поездка ещё может выехать. null: сесть в неё уже нельзя. */
export function openWindow(trip: TripRow, now: Date, settings: Settings): Window | null {
  const { departsAt, status } = trip;
  if (!JOINABLE.some((one) => one === status)) return null;
  if (departsAt)
    return departsAt > now ? { start: toMinute(departsAt), end: toMinute(departsAt) } : null;
  return intersect(toWindow(trip), { start: earliestDeparture(now, settings), end: Infinity });
}

export function toTripView(trip: TripRow, userId: string, now: Date, settings: Settings): TripView {
  const { route, fromPlace, departsAt } = trip;
  const held = trip.seats.find((seat) => isHeldBy(seat, userId, now));
  const arriveBy = departsAt && new Date(departsAt.getTime() - fromPlace.arriveBeforeMin * 60_000);
  return {
    id: trip.id,
    status: trip.status,
    from: toRouteEnd(route.fromCity, fromPlace),
    to: toRouteEnd(route.toCity, trip.toPlace),
    window: { start: trip.windowStart.toISOString(), end: trip.windowEnd.toISOString() },
    departsAt: departsAt?.toISOString() ?? null,
    arriveBy: arriveBy?.toISOString() ?? null,
    seats: toSeats(trip, userId, now),
    holdExpiresAt: held?.holdExpiresAt?.toISOString() ?? null,
    driver: toDriverCard(trip, settings),
    version: trip.version,
    now: now.toISOString(),
  };
}
