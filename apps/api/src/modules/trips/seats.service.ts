import { Injectable } from '@nestjs/common';
import {
  type HoldResult,
  intersect,
  routeSeatPrices,
  type SeatNo,
  type Settings,
  type TakeResult,
  type TakeSeats,
  type TripView,
  type Window,
} from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { checkLimits } from './limits.js';
import { lockSeats, lockUser } from './locks.js';
import {
  dayOf,
  earliestDeparture,
  MINUTE_MS,
  toDate,
  toMinute,
  toWindow,
  wantedTime,
} from './minutes.js';
import { FREE } from './seat-state.js';
import { isFree, isHeldBy, toSeats, toTripView, tripInclude, type TripRow } from './trip-view.js';
import { TripsService } from './trips.service.js';

type Tx = Prisma.TransactionClient;

/** SEAT-15: в эти поездки ещё можно сесть, если есть место и время не вышло. */
const JOINABLE = ['gathering', 'full', 'assigned', 'confirmed'];

@Injectable()
export class SeatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly trips: TripsService,
    private readonly notifications: NotificationsService,
  ) {}

  /** SEAT-3: просмотр ничего не держит. */
  async view(tripId: string, userId: string): Promise<TripView> {
    const settings = await this.settings.load();
    const trip = await this.load(this.prisma, tripId);
    const isMember = trip.seats.some(({ request }) => request?.userId === userId);
    if (!isMember && !JOINABLE.includes(trip.status)) throw new AppError('NOT_FOUND');
    return toTripView(trip, userId, this.clock.now(), settings);
  }

  async hold(tx: Tx, tripId: string, userId: string, seats: SeatNo[]): Promise<HoldResult> {
    // SEAT-14: прежний выбор может быть в другой машине. Два запроса одного человека идут по очереди
    await lockUser(tx, userId);
    const held = await tx.tripSeat.findMany({
      where: { heldById: userId },
      select: { tripId: true },
      distinct: ['tripId'],
    });
    await lockSeats(tx, [tripId, ...held.map((seat) => seat.tripId)]);

    const now = this.clock.now();
    const settings = await this.settings.load(tx);
    const trip = await this.load(tx, tripId);
    this.openTime(trip, userId, now, settings);
    this.requireSeats(trip, userId, seats, now);

    await tx.tripSeat.updateMany({ where: { heldById: userId }, data: FREE });
    const holdExpiresAt = new Date(now.getTime() + settings.seat_hold_sec * 1000);
    const prices = routeSeatPrices(trip.route);
    for (const seat of trip.seats.filter(({ seatNo }) => seats.includes(seatNo as SeatNo)))
      await tx.tripSeat.update({
        where: { id: seat.id },
        data: {
          status: 'held',
          heldById: userId,
          heldByStaffId: null,
          holdExpiresAt,
          // PRICE-7: цена та, что была на экране, пока человек держит место
          price: isHeldBy(seat, userId, now) ? seat.price : (prices[seat.seatNo - 1] ?? seat.price),
        },
      });
    return {
      now: now.toISOString(),
      expiresAt: holdExpiresAt.toISOString(),
      seats: toSeats(await this.load(tx, tripId), userId, now),
    };
  }

  async release(tx: Tx, tripId: string, userId: string): Promise<void> {
    await lockSeats(tx, [tripId]);
    await tx.tripSeat.updateMany({ where: { tripId, heldById: userId }, data: FREE });
  }

  async take(tx: Tx, tripId: string, userId: string, input: TakeSeats): Promise<TakeResult> {
    await this.trips.lock(tx, tripId, { userId });
    const now = this.clock.now();
    const settings = await this.settings.load(tx);
    const trip = await this.load(tx, tripId);
    const open = this.openTime(trip, userId, now, settings);
    this.requireSeats(trip, userId, input.seats, now);
    const seats = trip.seats.filter(
      (seat) => input.seats.includes(seat.seatNo as SeatNo) && isHeldBy(seat, userId, now),
    );
    if (seats.length < input.seats.length) throw new AppError('HOLD_EXPIRED');

    const time = requestTime(trip, open, input, settings);
    const { rider } = input;
    await checkLimits(tx, settings, { userId, window: time.window, isForOther: !!rider });

    const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    const phone = rider?.phone ?? user.phone;
    if (!phone) throw new AppError('UNAUTHORIZED');
    const priceOf = (isFront: boolean, current: number) =>
      seats.find(({ seatNo }) => (seatNo === 1) === isFront)?.price ?? current;
    const isUrgent =
      trip.departsAt !== null &&
      trip.departsAt.getTime() - now.getTime() < settings.urgent_before_min * MINUTE_MS;

    const { id: requestId } = await tx.request.create({
      data: {
        userId,
        tripId,
        routeId: trip.routeId,
        serviceDate: trip.serviceDate,
        wantedAt: toDate(time.wantedAt),
        shift: input.search?.shift ?? 'exact',
        windowStart: toDate(time.window.start),
        windowEnd: toDate(time.window.end),
        seatsCount: seats.length,
        seatWish: 'any',
        priceFront: priceOf(true, trip.route.priceFront),
        priceBack: priceOf(false, trip.route.priceBack),
        isUrgent: trip.isUrgent || isUrgent,
        riderName: rider?.name ?? user.name,
        riderPhone: phone,
        isForOther: rider !== undefined,
        joinedAt: now,
        createdAt: now,
      },
    });
    // SEAT-10: место выбрано на схеме, система его не меняет
    await tx.tripSeat.updateMany({
      where: { id: { in: seats.map(({ id }) => id) } },
      data: { ...FREE, status: 'taken', requestId, isLocked: true },
    });
    await tx.tripSeat.updateMany({ where: { tripId, heldById: userId }, data: FREE });
    await this.trips.settle(tx, tripId, {
      type: 'joined',
      actor: `user:${userId}`,
      data: { requestId, seats: input.seats },
    });
    if (rider)
      await this.notifications.riderBooked(tx, { requestId, phone, language: user.language });

    const { status } = await tx.request.findUniqueOrThrow({ where: { id: requestId } });
    return {
      requestId,
      status,
      price: seats.reduce((sum, { price }) => sum + price, 0),
      trip: toTripView(await this.load(tx, tripId), userId, now, settings),
    };
  }

  private async load(tx: Tx, tripId: string): Promise<TripRow> {
    const trip = await tx.trip.findUnique({ where: { id: tripId }, include: tripInclude });
    if (!trip) throw new AppError('NOT_FOUND');
    return trip;
  }

  /** SEAT-15. Возвращает время, на которое эта поездка ещё может выехать. */
  private openTime(trip: TripRow, userId: string, now: Date, settings: Settings): Window {
    // водитель не пассажир в своей машине
    if (trip.driver?.userId === userId) throw new AppError('FORBIDDEN');
    const { departsAt } = trip;
    const time = departsAt
      ? departsAt > now && { start: toMinute(departsAt), end: toMinute(departsAt) }
      : intersect(toWindow(trip), { start: earliestDeparture(now, settings), end: Infinity });
    if (!time || !JOINABLE.includes(trip.status)) throw new AppError('TRIP_CLOSED');
    return time;
  }

  /** SEAT-5, SEAT-6: подходят только свободные места и свои удержанные, причём все сразу. */
  private requireSeats(trip: TripRow, userId: string, wanted: SeatNo[], now: Date): void {
    const isBusy = (seat: TripRow['seats'][number]) =>
      !isFree(seat, now) && !isHeldBy(seat, userId, now);
    if (!trip.seats.some((seat) => wanted.includes(seat.seatNo as SeatNo) && isBusy(seat))) return;
    const isFull = trip.seats.every(({ status }) => status === 'taken' || status === 'own');
    throw new AppError(isFull ? 'TRIP_FULL' : 'SEAT_TAKEN', { seats: toSeats(trip, userId, now) });
  }
}

/** Желаемое время и промежуток новой заявки в минутах. */
function requestTime(
  trip: TripRow,
  open: Window,
  { search, seenTime }: TakeSeats,
  settings: Settings,
): { wantedAt: number; window: Window } {
  if (search) {
    const { wantedAt, window } = wantedTime(dayOf(trip), search, 'search.time', settings);
    // TIME-4: время внутри промежутка, согласия не спрашиваем
    if (intersect(open, window)) return { wantedAt, window };
    requireSeen(trip, open, seenTime);
    return { wantedAt, window: open };
  }
  requireSeen(trip, open, seenTime);
  return { wantedAt: open.start, window: open };
}

/** TIME-6, TIME-12: человек согласен только с тем временем, которое видел на экране. */
function requireSeen(trip: TripRow, open: Window, seen: TakeSeats['seenTime']): void {
  const [start, end] = [toMinute(new Date(seen.start)), toMinute(new Date(seen.end))];
  if (open.start >= start && open.end <= end) return;
  throw new AppError('TRIP_TIME_CHANGED', {
    window: { start: trip.windowStart.toISOString(), end: trip.windowEnd.toISOString() },
    departsAt: trip.departsAt?.toISOString() ?? null,
  });
}
