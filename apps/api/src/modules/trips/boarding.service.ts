import { Injectable } from '@nestjs/common';
import {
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
import type { Prisma } from '../../generated/prisma/client.js';
import type { TripStatus } from '../../generated/prisma/enums.js';
import { NotificationsService, riderSelect } from '../notifications/notifications.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { type DriverTripRow, hasOwnPeople, toDriverTrip } from './driver-trip-view.js';
import { DriverTripsService } from './driver-trips.service.js';
import { MINUTE_MS } from './minutes.js';
import { NoShowsService } from './no-shows.service.js';
import { FREE, VACATED } from './seat-state.js';
import { WAITING } from './statuses.js';
import { TripsService } from './trips.service.js';

type Tx = Prisma.TransactionClient;
type Rider = DriverTripRow['requests'][number];

const isWaiting = ({ status }: Rider) => WAITING.some((one) => one === status);

/**
 * Посадка, выезд и завершение: BOARD-1…BOARD-8. Без сети нажатия приходят позже и по порядку,
 * поэтому сроки считаем по времени телефона, а повтор уже сделанного не ошибка.
 */
@Injectable()
export class BoardingService {
  constructor(
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly trips: TripsService,
    private readonly driverTrips: DriverTripsService,
    private readonly noShows: NoShowsService,
    private readonly questions: QuestionsService,
    private readonly notifications: NotificationsService,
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
    if (rider.status === 'no_show') await this.noShows.forget(tx, requestId);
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
    await this.settleNoShow(tx, tripId, rider);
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

  private async finish(
    tx: Tx,
    trip: DriverTripRow,
    completedAt: Date,
    actor: 'system' | `user:${string}`,
  ): Promise<void> {
    const { id: tripId, driverId } = trip;
    if (!driverId) throw new Error(`Поездка ${tripId} без водителя`);
    const onboard = trip.requests.filter(({ status }) => status === 'onboard');
    await this.trips.change(tx, {
      tripId,
      to: 'completed',
      set: { completedAt },
      requests: onboard.map(({ id }) => ({ id, to: 'completed' })),
      event: { type: 'completed', actor },
    });
    await tx.driver.update({ where: { id: driverId }, data: { tripsDone: { increment: 1 } } });
  }

  /** Человек точно не поехал. Не пришёл никто: водителю ехать не с кем, это не его отмена. */
  private async settleNoShow(tx: Tx, tripId: string, rider: Rider): Promise<void> {
    const { id: requestId, userId } = rider;
    await this.noShows.add(tx, { userId, requestId, tripId, isLateCancel: false });
    const trip = await this.driverTrips.load(tx, tripId);
    const isEmpty = trip.requests.every(({ status }) => status === 'no_show');
    if (trip.status !== 'boarding' || !isEmpty || hasOwnPeople(trip)) return;
    await this.trips.change(tx, {
      tripId,
      to: 'cancelled',
      event: { type: 'nobody_came', actor: 'system' },
    });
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
