import { Injectable, Logger } from '@nestjs/common';
import {
  type Attention,
  type Board,
  CAR_SEATS,
  type CompleteTrip,
  type DriverTrip,
  type ExtraPassenger,
  type NoShowMark,
  type Pressed,
} from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { eachSafely } from '../../common/each.js';
import { LiveService } from '../../common/live.service.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { TripStatus } from '../../generated/prisma/enums.js';
import { toRouteEnd } from '../catalog/route-end.js';
import { NotificationsService, riderSelect } from '../notifications/notifications.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { BalanceService } from '../money/balance.service.js';
import { SettingsService } from '../settings/settings.service.js';
import {
  driverTripInclude,
  type DriverTripRow,
  hasOwnPeople,
  peopleOf,
  priceOf,
  toDriverTrip,
} from './driver-trip-view.js';
import { DriverTripsService } from './driver-trips.service.js';
import { InCarService } from './in-car.service.js';
import { MINUTE_MS } from './minutes.js';
import { FREE, VACATED } from './seat-state.js';
import { ACTIVE, WAITING } from './statuses.js';
import { TripsService } from './trips.service.js';

type Tx = Prisma.TransactionClient;
type Rider = DriverTripRow['requests'][number];

/** Водитель есть, поездка не закончилась. */
const WITH_DRIVER = [
  'assigned',
  'confirmed',
  'boarding',
  'in_progress',
] as const satisfies TripStatus[];
const isRiding = ({ status }: Rider) => ACTIVE.some((one) => one === status);
const isWaiting = ({ status }: Rider) => WAITING.some((one) => one === status);

/**
 * Посадка, выезд и завершение: BOARD-1…BOARD-8. Без сети нажатия приходят позже и по порядку,
 * поэтому сроки считаем по времени телефона, а повтор уже сделанного не ошибка.
 */
@Injectable()
export class BoardingService {
  private readonly logger = new Logger('Boarding');

  constructor(
    private readonly prisma: PrismaService,
    private readonly live: LiveService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly trips: TripsService,
    private readonly driverTrips: DriverTripsService,
    private readonly inCar: InCarService,
    private readonly questions: QuestionsService,
    private readonly notifications: NotificationsService,
    private readonly balance: BalanceService,
  ) {}

  /** «Я подъехал»: открывает посадку. */
  async arrive(tx: Tx, userId: string, tripId: string, { at }: Pressed): Promise<DriverTrip> {
    const trip = await this.lock(tx, userId, tripId);
    if (isAfter(trip.status, 'confirmed')) return this.view(tx, tripId);
    if (trip.status !== 'assigned' && trip.status !== 'confirmed')
      throw new AppError('TRIP_CLOSED');
    const pressedAt = this.pressedAt(at);
    requireTime(pressedAt, departureOf(trip), -trip.fromPlace.arriveBeforeMin);
    const actor = `user:${userId}` as const;
    // приехал, значит едет: спрашивать об этом уже не нужно
    if (trip.status === 'assigned')
      await this.trips.change(tx, {
        tripId,
        to: 'confirmed',
        set: { driverConfirmedAt: this.clock.now() },
        event: { type: 'driver_confirmed', actor },
      });
    await this.questions.close(tx, {
      tripId,
      type: { in: ['ride_confirm', 'short_trip'] },
      userId,
    });
    const { version } = await this.trips.change(tx, {
      tripId,
      to: 'boarding',
      event: { type: 'driver_arrived', actor, data: { at: pressedAt.toISOString() } },
    });
    const where = { tripId, status: { in: [...WAITING] } };
    const riders = await tx.request.findMany({ where, select: riderSelect });
    await this.notifications.toRiders(tx, 'driver_arrived', { tripId, mark: version }, riders);
    return this.view(tx, tripId);
  }

  /** BOARD-2, BOARD-6 */
  async board(tx: Tx, userId: string, tripId: string, input: Board): Promise<DriverTrip> {
    const trip = await this.lock(tx, userId, tripId);
    const { requestId, seats } = input;
    const rider = riderOf(trip, requestId);
    // вся машина куплена одним человеком: лишних мест в ней нет
    const count = rider.seatWish === 'whole_car' ? rider.seats.length : seats;
    if (rider.status === 'onboard' && rider.seats.length === count) return this.view(tx, tripId);
    requireBoarding(trip);
    if (rider.status === 'onboard' || count > rider.seats.length)
      throw new AppError('TRIP_CHANGED');

    const pressedAt = this.pressedAt(input.at);
    // платит за одно: оставляем то место, что дешевле
    const kept = [...rider.seats].sort((a, b) => a.price - b.price || a.seatNo - b.seatNo);
    const freed = kept.splice(count);
    await tx.tripSeat.updateMany({
      where: { id: { in: kept.map(({ id }) => id) } },
      data: { boardedAt: pressedAt },
    });
    await tx.tripSeat.updateMany({
      where: { id: { in: freed.map(({ id }) => id) } },
      data: VACATED,
    });
    // отметил «Не пришёл» по ошибке, человек успел
    if (rider.status === 'no_show') await this.inCar.found(tx, requestId);
    await this.trips.change(tx, {
      tripId,
      requests: [{ id: requestId, to: 'onboard' }],
      event: {
        type: 'boarded',
        actor: `user:${userId}`,
        data: { requestId, seats: count, at: pressedAt.toISOString() },
      },
    });
    return this.view(tx, tripId);
  }

  /** BOARD-3, BOARD-8 */
  async noShow(tx: Tx, userId: string, tripId: string, input: NoShowMark): Promise<DriverTrip> {
    const trip = await this.lock(tx, userId, tripId);
    const { requestId } = input;
    const rider = trip.requests.find(({ id }) => id === requestId);
    if (!rider) {
      // отменил заявку раньше, чем дошло нажатие: он и так не едет
      const isGone = await tx.request.count({ where: { id: requestId, tripId } });
      if (!isGone) throw new AppError('NOT_FOUND');
      return this.view(tx, tripId);
    }
    if (rider.status === 'no_show') return this.view(tx, tripId);
    requireBoarding(trip);
    const pressedAt = this.pressedAt(input.at);
    const { board_wait_min } = await this.settings.load(tx);
    requireTime(pressedAt, departureOf(trip), board_wait_min);
    await this.trips.change(tx, {
      tripId,
      requests: [{ id: requestId, to: 'no_show' }],
      event: {
        type: 'no_show',
        actor: `user:${userId}`,
        data: { requestId, at: pressedAt.toISOString() },
      },
    });
    await this.inCar.missed(tx, tripId, rider);
    return this.view(tx, tripId);
  }

  /** BOARD-5: пришли вдвоём на одно место. */
  async addPassenger(
    tx: Tx,
    userId: string,
    tripId: string,
    input: ExtraPassenger,
  ): Promise<DriverTrip> {
    const trip = await this.lock(tx, userId, tripId);
    const { requestId, seatNo } = input;
    const rider = riderOf(trip, requestId);
    const seat = trip.seats.find((one) => one.seatNo === seatNo);
    if (!seat) throw new AppError('NOT_FOUND');
    if (seat.requestId === requestId && rider.status === 'onboard') return this.view(tx, tripId);
    requireBoarding(trip);
    if (rider.status !== 'onboard') throw new AppError('TRIP_CHANGED');
    // место того, кто не пришёл, тоже свободно
    const owner = trip.requests.find(({ id }) => id === seat.requestId);
    if (seat.status === 'own' || (seat.requestId && owner?.status !== 'no_show'))
      throw new AppError('SEAT_TAKEN');

    const pressedAt = this.pressedAt(input.at);
    await tx.tripSeat.update({
      where: { id: seat.id },
      data: { ...FREE, status: 'taken', requestId, boardedAt: pressedAt },
    });
    const noShows = trip.requests.filter(({ status }) => status === 'no_show').map(({ id }) => id);
    const people = await tx.tripSeat.count({
      where: {
        tripId,
        OR: [{ status: 'own' }, { status: 'taken', requestId: { notIn: noShows } }],
      },
    });
    await this.trips.change(tx, {
      tripId,
      // SHORT-4: пустого места больше нет, платить за него не нужно
      ...(people === CAR_SEATS && { set: { surcharge: 0 } }),
      event: {
        type: 'extra_passenger',
        actor: `user:${userId}`,
        data: { requestId, seatNo, at: pressedAt.toISOString() },
      },
    });
    return this.view(tx, tripId);
  }

  /** «Все в машине, едем». */
  async start(tx: Tx, userId: string, tripId: string, { at }: Pressed): Promise<DriverTrip> {
    const trip = await this.lock(tx, userId, tripId);
    if (isAfter(trip.status, 'boarding')) return this.view(tx, tripId);
    requireBoarding(trip);
    const isSomeone = hasOwnPeople(trip) || trip.requests.some((one) => one.status === 'onboard');
    if (!isSomeone || trip.requests.some(isWaiting)) throw new AppError('TRIP_CHANGED');
    await this.trips.change(tx, {
      tripId,
      to: 'in_progress',
      set: { startedAt: this.pressedAt(at) },
      event: { type: 'started', actor: `user:${userId}` },
    });
    return this.view(tx, tripId);
  }

  /** «Завершить поездку». */
  async complete(
    tx: Tx,
    userId: string,
    tripId: string,
    { at, payments }: CompleteTrip,
  ): Promise<DriverTrip> {
    const trip = await this.lock(tx, userId, tripId);
    for (const { requestId } of payments) riderOf(trip, requestId);
    if (trip.status !== 'in_progress' && trip.status !== 'completed')
      throw new AppError(trip.status === 'cancelled' ? 'TRIP_CLOSED' : 'TRIP_CHANGED');
    // уже завершили без водителя: оплату всё равно запишем, но сказанное раньше не меняем
    for (const { requestId, method } of payments)
      await tx.tripSeat.updateMany({
        where: { tripId, requestId, paidBy: null, request: { status: { not: 'no_show' } } },
        data: { paidBy: method },
      });
    if (trip.status === 'in_progress') {
      const pressedAt = this.pressedAt(at);
      const { startedAt } = trip;
      // часы телефона могли перевести в дороге
      const completedAt = startedAt && pressedAt < startedAt ? startedAt : pressedAt;
      await this.finish(tx, trip, completedAt, `user:${userId}`);
    }
    return this.view(tx, tripId);
  }

  /**
   * BOARD-11: водитель забыл завершить. Кого он не отметил, считаем поехавшими, неявку никому
   * не ставим. Зовёт worker.
   */
  async completeForgotten(): Promise<void> {
    const { auto_complete_after_min } = await this.settings.load();
    const due = await this.overdue(auto_complete_after_min);
    await eachSafely(this.logger, due, ({ id, driverId }) =>
      this.live.transaction(async (tx) => {
        if (!driverId) return;
        await this.trips.lock(tx, id, { driverId });
        const trip = await this.driverTrips.load(tx, id);
        // пока ждали, водитель завершил сам
        if (!WITH_DRIVER.some((one) => one === trip.status)) return;
        const isSomeone = hasOwnPeople(trip) || trip.requests.some(isRiding);
        if (isSomeone) return this.finish(tx, trip, this.clock.now(), 'system');
        // никто не сел или не пришёл: такая поездка не состоялась
        await this.trips.change(tx, {
          tripId: id,
          to: 'cancelled',
          event: { type: 'nobody_came', actor: 'system' },
        });
      }),
    );
  }

  /** «Поездка не завершена вовремя»: диспетчер звонит водителю. */
  async attention(): Promise<Attention['items']> {
    const { complete_alert_after_min } = await this.settings.load();
    const trips = await this.overdue(complete_alert_after_min);
    return trips.flatMap((trip) => {
      const { id, driver, departsAt } = trip;
      if (!driver || !departsAt || !(hasOwnPeople(trip) || trip.requests.some(isRiding))) return [];
      return {
        type: 'trip_not_completed' as const,
        id,
        assignee: null,
        tripId: id,
        from: toRouteEnd(trip.route.fromCity, trip.fromPlace),
        to: toRouteEnd(trip.route.toCity, trip.toPlace),
        departsAt: departsAt.toISOString(),
        driver: { id: driver.id, name: driver.user.name, phone: driver.user.phone },
        people: peopleOf(trip),
      };
    });
  }

  /** Должны были приехать больше afterMin минут назад, а поездка ещё идёт. */
  private async overdue(afterMin: number) {
    const limit = this.clock.now().getTime() - afterMin * MINUTE_MS;
    const trips = await this.prisma.trip.findMany({
      where: { status: { in: [...WITH_DRIVER] }, departsAt: { lte: new Date(limit) } },
      include: { ...driverTripInclude, driver: { include: { user: true } } },
      orderBy: { departsAt: 'asc' },
    });
    return trips.filter(
      ({ departsAt, route }) =>
        departsAt && departsAt.getTime() + route.durationMin * MINUTE_MS <= limit,
    );
  }

  private async finish(
    tx: Tx,
    trip: DriverTripRow,
    completedAt: Date,
    actor: 'system' | `user:${string}`,
  ): Promise<void> {
    const { id: tripId, driverId, surcharge, commissionRate } = trip;
    if (!driverId) throw new Error(`Поездка ${tripId} без водителя`);
    const riding = trip.requests.filter(isRiding);
    await this.trips.change(tx, {
      tripId,
      to: 'completed',
      set: { completedAt },
      requests: riding.map(({ id }) => ({ id, to: 'completed' })),
      event: { type: 'completed', actor },
    });
    await tx.driver.update({ where: { id: driverId }, data: { tripsDone: { increment: 1 } } });
    // COM-4: только с тех, кто поехал
    const seats = riding.flatMap((rider) => rider.seats);
    const passengers = priceOf(seats) + surcharge * seats.length;
    await this.balance.charge(tx, { id: tripId, driverId, commissionRate }, passengers);
  }

  private async lock(tx: Tx, userId: string, tripId: string): Promise<DriverTripRow> {
    // чужая поездка не отличается от несуществующей
    const found = await tx.trip.findFirst({ where: { id: tripId, driver: { userId } } });
    if (!found?.driverId) throw new AppError('NOT_FOUND');
    await this.trips.lock(tx, tripId, { driverId: found.driverId });
    const trip = await this.driverTrips.load(tx, tripId);
    if (trip.driverId !== found.driverId) throw new AppError('NOT_FOUND');
    return trip;
  }

  private async view(tx: Tx, tripId: string): Promise<DriverTrip> {
    const trip = await this.driverTrips.load(tx, tripId);
    return toDriverTrip(trip, this.clock.now(), await this.settings.load(tx));
  }

  /** BOARD-9: часы телефона могут спешить, будущего времени не бывает. */
  private pressedAt(at: string): Date {
    const now = this.clock.now();
    const pressed = new Date(at);
    return pressed > now ? now : pressed;
  }
}

const ORDER: TripStatus[] = ['confirmed', 'boarding', 'in_progress', 'completed'];
const isAfter = (status: TripStatus, than: TripStatus) =>
  ORDER.indexOf(status) > ORDER.indexOf(than);

function riderOf({ requests }: DriverTripRow, requestId: string): Rider {
  const rider = requests.find(({ id }) => id === requestId);
  if (!rider) throw new AppError('TRIP_CHANGED');
  return rider;
}

function requireBoarding({ status }: DriverTripRow): void {
  if (status === 'boarding') return;
  const isOver = status === 'completed' || status === 'cancelled';
  throw new AppError(isOver ? 'TRIP_CLOSED' : 'TRIP_CHANGED');
}

function departureOf({ id, departsAt }: DriverTripRow): Date {
  if (!departsAt) throw new Error(`Поездка ${id} без времени`);
  return departsAt;
}

/** Не раньше чем через minutes после выезда. */
function requireTime(at: Date, departsAt: Date, minutes: number): void {
  const left = departsAt.getTime() + minutes * MINUTE_MS - at.getTime();
  if (left > 0) throw new AppError('TOO_EARLY', { minutes: Math.ceil(left / MINUTE_MS) });
}
