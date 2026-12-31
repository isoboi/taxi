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
import { QuestionsService } from '../questions/questions.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { checkLimits } from './limits.js';
import { lockSeats, lockStaff, lockUser } from '../../common/locks.js';
import { type Booking, bookingOf, needsSms, riderFields } from './booking.js';
import { dayOf, MINUTE_MS, toDate, toMinute, wantedTime } from './minutes.js';
import { MatchingService } from './matching.service.js';
import { RequestsService } from './requests.service.js';
import { SearchService } from './search.service.js';
import { FREE } from './seat-state.js';
import { isWithoutDriver, WAITING } from './statuses.js';
import {
  heldBy,
  isFree,
  isHeldBy,
  JOINABLE,
  openWindow,
  toSeats,
  toTripView,
  tripInclude,
  type TripRow,
  type Viewer,
} from './trip-view.js';
import { TripsService } from './trips.service.js';

type Tx = Prisma.TransactionClient;

@Injectable()
export class SeatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly trips: TripsService,
    private readonly notifications: NotificationsService,
    private readonly search: SearchService,
    private readonly matching: MatchingService,
    private readonly requests: RequestsService,
    private readonly questions: QuestionsService,
  ) {}

  /** SEAT-3: просмотр ничего не держит. */
  async view(tripId: string, userId: string): Promise<TripView> {
    const settings = await this.settings.load();
    const trip = await this.load(this.prisma, tripId);
    const isMember = trip.seats.some(({ request }) => request?.userId === userId);
    if (!isMember && !JOINABLE.some((one) => one === trip.status)) throw new AppError('NOT_FOUND');
    return toTripView(trip, userId, this.clock.now(), settings);
  }

  /** Кому можно открыть поездку, тому можно и слушать её перемены. */
  async canView(tripId: string, userId: string): Promise<boolean> {
    const count = await this.prisma.trip.count({
      where: {
        id: tripId,
        OR: [{ status: { in: [...JOINABLE] } }, { seats: { some: { request: { userId } } } }],
      },
    });
    return count > 0;
  }

  async hold(tx: Tx, tripId: string, who: Viewer, seats: SeatNo[]): Promise<HoldResult> {
    // SEAT-14: прежний выбор может быть в другой машине. Два запроса одного человека идут по очереди
    await (typeof who === 'string' ? lockUser(tx, who) : lockStaff(tx, who.staffId));
    const held = await tx.tripSeat.findMany({
      where: heldBy(who),
      select: { tripId: true },
      distinct: ['tripId'],
    });
    await lockSeats(tx, [tripId, ...held.map((seat) => seat.tripId)]);

    const now = this.clock.now();
    const settings = await this.settings.load(tx);
    const trip = await this.load(tx, tripId);
    this.openTime(trip, who, now, settings);
    // SHORT-5. Кто выбрал место раньше, чем все согласились, тот его займёт (SHORT-4)
    if (trip.surcharge > 0) throw new AppError('TRIP_CLOSED');
    await this.requireSeats(tx, trip, who, seats, now);

    await tx.tripSeat.updateMany({ where: heldBy(who), data: FREE });
    const holdExpiresAt = new Date(now.getTime() + settings.seat_hold_sec * 1000);
    const prices = routeSeatPrices(trip.route);
    for (const seat of trip.seats.filter(({ seatNo }) => seats.includes(seatNo as SeatNo)))
      await tx.tripSeat.update({
        where: { id: seat.id },
        data: {
          ...heldBy(who),
          status: 'held',
          holdExpiresAt,
          // PRICE-7: цена та, что была на экране, пока человек держит место
          price: isHeldBy(seat, who, now) ? seat.price : (prices[seat.seatNo - 1] ?? seat.price),
        },
      });
    await this.trips.announce(tx, trip);
    const others = held.filter((seat) => seat.tripId !== tripId).map((seat) => seat.tripId);
    for (const other of await tx.trip.findMany({ where: { id: { in: others } } }))
      await this.trips.announce(tx, other);
    return {
      now: now.toISOString(),
      expiresAt: holdExpiresAt.toISOString(),
      seats: toSeats(await this.load(tx, tripId), who, now),
    };
  }

  async release(tx: Tx, tripId: string, who: Viewer): Promise<void> {
    await lockSeats(tx, [tripId]);
    const { count } = await tx.tripSeat.updateMany({
      where: { tripId, ...heldBy(who) },
      data: FREE,
    });
    if (count > 0)
      await this.trips.announce(tx, await tx.trip.findUniqueOrThrow({ where: { id: tripId } }));
  }

  async take(tx: Tx, tripId: string, userId: string, input: TakeSeats): Promise<TakeResult> {
    const { replaces } = input;
    const booking = await bookingOf(tx, userId, input.rider);
    if (replaces) await this.lockBoth(tx, tripId, userId, replaces);
    else await this.trips.lock(tx, tripId, { booking });
    const trip = await this.load(tx, tripId);
    const old = replaces ? await this.replaced(tx, trip, userId, replaces) : null;
    const { requestId, price } = await this.sit(tx, trip, userId, booking, input, old?.id);

    // CANC-5: водителя у неё не было, поэтому бесплатно. Место уже есть в новой машине
    if (old) {
      await this.requests.leave(tx, old, 'cancelled_by_passenger', `user:${userId}`);
      await this.questions.close(tx, { requestId: old.id });
    }

    const { status } = await tx.request.findUniqueOrThrow({ where: { id: requestId } });
    const [now, settings] = [this.clock.now(), await this.settings.load(tx)];
    const view = toTripView(await this.load(tx, tripId), userId, now, settings);
    return { requestId, status, price, trip: view };
  }

  /** Сотрудник записывает человека на места, которые держит сам. Возвращает номер заявки. */
  async takeByStaff(
    tx: Tx,
    tripId: string,
    staffId: string,
    booking: Booking,
    input: Omit<TakeSeats, 'rider' | 'replaces'>,
  ): Promise<string> {
    await this.trips.lock(tx, tripId, { booking });
    const trip = await this.load(tx, tripId);
    const { requestId } = await this.sit(tx, trip, { staffId }, booking, input);
    return requestId;
  }

  /** SEAT-5: места держит holder, поедет booking. Нужен lock поездки и человека. */
  private async sit(
    tx: Tx,
    trip: TripRow,
    holder: Viewer,
    booking: Booking,
    input: Omit<TakeSeats, 'rider' | 'replaces'>,
    exceptId?: string,
  ): Promise<{ requestId: string; price: number }> {
    const { id: tripId } = trip;
    const now = this.clock.now();
    const settings = await this.settings.load(tx);
    const open = this.openTime(trip, booking.userId, now, settings);
    await this.requireSeats(tx, trip, holder, input.seats, now);
    const seats = trip.seats.filter(
      (seat) => input.seats.includes(seat.seatNo as SeatNo) && isHeldBy(seat, holder, now),
    );
    if (seats.length < input.seats.length) throw new AppError('HOLD_EXPIRED');

    const time = requestTime(trip, open, input, settings);
    const { userId, phone, isForOther, language, actor } = booking;
    await checkLimits(tx, settings, {
      userId,
      phone,
      window: time.window,
      isForOther,
      now,
      isByStaff: booking.staffId !== null,
      ...(exceptId && { exceptId }),
    });

    const priceOf = (isFront: boolean, current: number) =>
      seats.find(({ seatNo }) => (seatNo === 1) === isFront)?.price ?? current;
    const isUrgent =
      trip.departsAt !== null &&
      trip.departsAt.getTime() - now.getTime() < settings.urgent_before_min * MINUTE_MS;

    const { id: requestId } = await tx.request.create({
      data: {
        ...riderFields(booking),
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
        joinedAt: now,
        createdAt: now,
      },
    });
    // SEAT-10: место выбрано на схеме, система его не меняет
    await tx.tripSeat.updateMany({
      where: { id: { in: seats.map(({ id }) => id) } },
      data: { ...FREE, status: 'taken', requestId, isLocked: true },
    });
    await tx.tripSeat.updateMany({ where: { tripId, ...heldBy(holder) }, data: FREE });
    await this.trips.settle(tx, tripId, {
      type: 'joined',
      actor,
      data: { requestId, seats: input.seats },
    });
    if (needsSms(booking)) await this.notifications.riderBooked(tx, { requestId, phone, language });
    return { requestId, price: seats.reduce((sum, { price }) => sum + price, 0) };
  }

  /** NODRV-2: в новую машину и из старой одним шагом, иначе человек мог бы остаться без места. */
  private async lockBoth(tx: Tx, tripId: string, userId: string, id: string): Promise<void> {
    // маршрут и день не меняются: прочитать их можно до блокировки
    const request = await tx.request.findFirst({ where: { id, userId } });
    if (!request) throw new AppError('NOT_FOUND');
    const day = { routeId: request.routeId, day: dayOf(request) };
    const also = { OR: [{ id: tripId }, { requests: { some: { id } } }] };
    await this.matching.lock(tx, day, { userId }, also);
  }

  private async replaced(tx: Tx, trip: TripRow, userId: string, id: string) {
    const old = await tx.request.findFirstOrThrow({
      where: { id, userId },
      include: { trip: true },
    });
    const { tripId, status, routeId, serviceDate } = old;
    const isSameDay =
      routeId === trip.routeId && serviceDate.getTime() === trip.serviceDate.getTime();
    const canLeave =
      WAITING.some((one) => one === status) && old.trip && isWithoutDriver(old.trip.status);
    if (!tripId || tripId === trip.id || !isSameDay || !canLeave)
      throw new AppError('TRIP_CHANGED');
    return { id, tripId };
  }

  private async load(tx: Tx, tripId: string): Promise<TripRow> {
    const trip = await tx.trip.findUnique({ where: { id: tripId }, include: tripInclude });
    if (!trip) throw new AppError('NOT_FOUND');
    return trip;
  }

  /** SEAT-15. Возвращает время, на которое эта поездка ещё может выехать. */
  private openTime(trip: TripRow, who: Viewer | null, now: Date, settings: Settings): Window {
    // водитель не пассажир в своей машине
    if (who && trip.driver?.userId === who) throw new AppError('FORBIDDEN');
    const time = openWindow(trip, now, settings);
    if (!time) throw new AppError('TRIP_CLOSED');
    return time;
  }

  /** SEAT-5, SEAT-6: подходят только свободные места и свои удержанные, причём все сразу. */
  private async requireSeats(
    tx: Tx,
    trip: TripRow,
    who: Viewer,
    wanted: SeatNo[],
    now: Date,
  ): Promise<void> {
    const isBusy = (seat: TripRow['seats'][number]) =>
      !isFree(seat, now) && !isHeldBy(seat, who, now);
    if (!trip.seats.some((seat) => wanted.includes(seat.seatNo as SeatNo) && isBusy(seat))) return;
    const isFull = trip.seats.every(({ status }) => status === 'taken' || status === 'own');
    const seats = toSeats(trip, who, now);
    if (!isFull) throw new AppError('SEAT_TAKEN', { seats });
    const alternatives = await this.search.alternatives(tx, trip, who, wanted.length);
    throw new AppError('TRIP_FULL', { seats, alternatives });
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
