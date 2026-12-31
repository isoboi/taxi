import { Injectable } from '@nestjs/common';
import {
  CAR_SEATS,
  intersect,
  pickDeparture,
  routeSeatPrices,
  type Settings,
  type Window,
} from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { LiveService } from '../../common/live.service.js';
import type { Prisma, Request, Trip } from '../../generated/prisma/client.js';
import type { RequestStatus, TripStatus } from '../../generated/prisma/enums.js';
import { currentPlace } from '../catalog/current-place.js';
import {
  type NoticeRider,
  NotificationsService,
  riderSelect,
} from '../notifications/notifications.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { SettingsService } from '../settings/settings.service.js';
import {
  isLocked,
  lockDay,
  lockDriver,
  lockSeats,
  lockTrip,
  ownNewTrip,
} from '../../common/locks.js';
import { type Booking, lockBooker } from './booking.js';
import { askAt, dayOf, earliestDeparture, toDate, toMinute, toWindow } from './minutes.js';
import { ACTIVE, canMoveRequest, canMoveTrip, isWithoutDriver } from './statuses.js';

type Tx = Prisma.TransactionClient;

const WITH_DRIVER: ReadonlySet<string> = new Set<RequestStatus>(['driver_found', 'confirmed']);

export interface TripEventInput {
  /** Что произошло: joined, left, driver_took, merged. */
  type: string;
  actor: 'system' | `user:${string}` | `staff:${string}`;
  data?: Prisma.InputJsonObject;
}

export interface NewTrip {
  routeId: string;
  /** День по Душанбе: 2026-12-26. */
  day: string;
  windowStart: Date;
  windowEnd: Date;
  isUrgent?: boolean;
  isDriverCar?: boolean;
  /** MEET-2: люди уже знают место встречи. Без этого берём сегодняшнее. */
  places?: { fromPlaceId: string; toPlaceId: string };
}

interface TripChange {
  tripId: string;
  to?: TripStatus;
  set?: Omit<Prisma.TripUncheckedUpdateInput, 'id' | 'status' | 'version'>;
  requests?: { id: string; to: RequestStatus }[];
  event: TripEventInput;
}

@Injectable()
export class TripsService {
  constructor(
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly live: LiveService,
    private readonly notifications: NotificationsService,
    private readonly questions: QuestionsService,
  ) {}

  /** Всё, что нужно, чтобы менять состав поездки, в одном верном порядке. */
  async lock(
    tx: Tx,
    tripId: string,
    who: { booking?: Pick<Booking, 'userId' | 'phone'>; driverId?: string } = {},
  ): Promise<void> {
    // маршрут и день у поездки не меняются, поэтому прочитать их можно до блокировки
    const trip = await tx.trip.findUnique({
      where: { id: tripId },
      select: { routeId: true, serviceDate: true },
    });
    if (!trip) throw new AppError('NOT_FOUND');
    await lockDay(tx, trip.routeId, dayOf(trip));
    if (who.booking) await lockBooker(tx, who.booking);
    if (who.driverId) await lockDriver(tx, who.driverId);
    await lockTrip(tx, tripId);
    await lockSeats(tx, [tripId]);
  }

  /** Пустая поездка с четырьмя местами. Перед этим нужен lockDay. */
  async create(tx: Tx, input: NewTrip, event: TripEventInput): Promise<Trip> {
    const { routeId, day, places, ...rest } = input;
    if (!isLocked(tx, 'day', `${routeId}:${day}`)) throw new Error('Сначала lockDay');
    const now = this.clock.now();
    const city = { include: { places: currentPlace(now) } };
    const route = await tx.route.findFirst({
      where: { id: routeId, isActive: true },
      include: { fromCity: city, toCity: city },
    });
    const from = route?.fromCity.places[0];
    const to = route?.toCity.places[0];
    if (!route || !from || !to) throw new AppError('NOT_FOUND');
    const trip = await tx.trip.create({
      data: {
        ...rest,
        routeId,
        serviceDate: new Date(day),
        fromPlaceId: from.id,
        toPlaceId: to.id,
        ...places,
        createdAt: now,
        seats: {
          create: routeSeatPrices(route).map((price, i) => ({ seatNo: i + 1, price })),
        },
        events: { create: { ...event, createdAt: now } },
      },
    });
    ownNewTrip(tx, trip.id);
    return trip;
  }

  /**
   * Единственное место, где меняются статусы поездки и заявок. Один вызов это одно событие:
   * version растёт на 1, в TripEvent одна строка.
   */
  async change(tx: Tx, change: TripChange): Promise<Trip> {
    const { tripId, to, set, requests = [], event } = change;
    if (!isLocked(tx, 'trip', tripId)) throw new Error('Сначала lockTrip');
    const now = this.clock.now();
    const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId } });
    const moved: Record<string, [string, string]> = {};

    if (to && to !== trip.status) {
      if (!canMoveTrip(trip.status, to)) throw new AppError('TRIP_CHANGED');
      moved.trip = [trip.status, to];
    }

    const current = await tx.request.findMany({
      where: { tripId, id: { in: requests.map(({ id }) => id) } },
      select: { ...riderSelect, status: true },
    });
    const statuses = new Map(current.map(({ id, status }) => [id, status]));
    for (const { id, to: next } of requests) {
      const status = statuses.get(id);
      if (status === next) continue;
      if (!status || !canMoveRequest(status, next)) throw new AppError('TRIP_CHANGED');
      moved[id] = [status, next];
      await tx.request.update({
        where: { id },
        data: { status: next, ...(next.startsWith('cancelled') && { cancelledAt: now }) },
      });
    }

    const driverLeft = to && isWithoutDriver(to) && !isWithoutDriver(trip.status);
    const updated = await tx.trip.update({
      where: { id: tripId },
      data: {
        ...set,
        ...(to && { status: to }),
        // departsAt остаётся: у пассажиров место, время и цена те же (CANC-7)
        ...(driverLeft && {
          driverId: null,
          vehicleId: null,
          commissionRate: null,
          assignedAt: null,
          driverConfirmedAt: null,
          isDriverCar: false,
        }),
        version: { increment: 1 },
      },
    });
    await tx.tripEvent.create({
      data: {
        tripId,
        type: event.type,
        actor: event.actor,
        createdAt: now,
        data: { ...event.data, moved },
      },
    });
    // водитель найден: и когда группу взяли, и когда человек сел в машину с водителем
    const found = current.filter(({ id, status }) => {
      const next = moved[id]?.[1];
      return !WITH_DRIVER.has(status) && next !== undefined && WITH_DRIVER.has(next);
    });
    if (found.length > 0) await this.notifyFound(tx, updated, found, event);
    // ушёл водитель: машина и до этого была полной, у этого своё сообщение
    if (moved.trip?.[0] === 'gathering' && moved.trip[1] === 'full') {
      const where = { tripId, status: { in: [...ACTIVE] } };
      const riders = await tx.request.findMany({ where, select: riderSelect });
      await this.notifications.toRiders(tx, 'trip_full', { tripId, mark: updated.version }, riders);
    }
    await this.announce(
      tx,
      updated,
      requests.map(({ id }) => id),
    );
    return updated;
  }

  private async notifyFound(
    tx: Tx,
    { id: tripId, driverId, version }: Trip,
    riders: NoticeRider[],
    { type, actor }: TripEventInput,
  ): Promise<void> {
    await this.notifications.toRiders(tx, 'driver_found', { tripId, mark: version }, riders);
    // водитель взял пассажира сам: ему об этом не пишем
    const isNew = type === 'merged' || type === 'joined';
    if (!driverId || !isNew) return;
    const driver = await tx.driver.findUniqueOrThrow({ where: { id: driverId } });
    if (actor === `user:${driver.userId}`) return;
    const requestIds = riders.map(({ id }) => id);
    await this.notifications.seatTaken(tx, { tripId, version, driverId, requestIds });
  }

  /**
   * SEAT-13: поездка или её места изменились, открытые экраны обновятся сами.
   * also: заявки, которые только что закрылись, их людям тоже нужно узнать.
   */
  async announce(
    tx: Tx,
    trip: Pick<Trip, 'id' | 'routeId' | 'serviceDate'>,
    also: string[] = [],
  ): Promise<void> {
    const { id: tripId, routeId } = trip;
    const date = dayOf(trip);
    const riders = await tx.request.findMany({
      where: { tripId, OR: [{ status: { in: [...ACTIVE] } }, { id: { in: also } }] },
      select: { id: true, userId: true },
    });
    this.live.toWatchers(tx, { kind: 'trip', tripId }, 'trip.changed', { tripId });
    this.live.toWatchers(tx, { kind: 'cars', routeId, date }, 'cars.changed', { routeId, date });
    for (const { id: requestId, userId } of riders)
      if (userId) this.live.toUser(tx, userId, 'request.changed', { requestId });
  }

  /**
   * Приводит поездку в порядок после того, как изменились люди или места: общее время,
   * полная ли машина, статусы заявок. Вызывать в той же транзакции, после lock().
   * closed: заявки, которые этим же событием закрываются. Их места уже освобождены.
   */
  async settle(
    tx: Tx,
    tripId: string,
    event: TripEventInput,
    {
      releaseDriver = false,
      closed = [],
      fixSurcharge = false,
    }: {
      releaseDriver?: boolean;
      closed?: TripChange['requests'];
      /** Водитель сам попросил доплату: можно закрепить и с ним (SHORT-1). */
      fixSurcharge?: boolean;
    } = {},
  ): Promise<Trip> {
    for (const kind of ['trip', 'seats'] as const)
      if (!isLocked(tx, kind, tripId)) throw new Error('Сначала lock');
    // люди водителя уезжают вместе с ним
    if (releaseDriver)
      await tx.tripSeat.updateMany({ where: { tripId, status: 'own' }, data: { status: 'free' } });

    const trip = await tx.trip.findUniqueOrThrow({
      where: { id: tripId },
      include: {
        requests: {
          where: { status: { in: [...ACTIVE] }, id: { notIn: closed.map(({ id }) => id) } },
        },
      },
    });
    const { requests } = trip;
    const hasDriver = !isWithoutDriver(trip.status) && !releaseDriver;

    if (requests.length === 0) {
      // DRV-13: машина водителя ждёт новых пассажиров
      const own = await tx.tripSeat.count({ where: { tripId, status: 'own' } });
      // после начала посадки новых уже не будет: едем, только если есть свои люди
      const canWait = trip.status !== 'boarding' || own > 0;
      const isWaiting = trip.isDriverCar && hasDriver && canWait;
      return this.change(tx, {
        tripId,
        ...(!isWaiting && { to: 'cancelled' }),
        set: { surcharge: 0 },
        requests: closed,
        event,
      });
    }

    const set: TripChange['set'] = {};
    let { departsAt } = trip;
    const taken = await tx.tripSeat.count({
      where: { tripId, status: { in: ['taken', 'own'] } },
    });
    // SHORT-2, SHORT-5: доплату платят трое, и только если согласны все. С водителем, который
    // взял их по обычной цене, она сама не появится
    const own = await tx.tripSeat.count({ where: { tripId, status: 'own' } });
    const isThree = own === 0 && taken === CAR_SEATS - 1;
    const agreed = requests.flatMap(({ agreedSurcharge }) => agreedSurcharge ?? []);
    const isAgreed = isThree && agreed.length === requests.length;
    const canFix = !hasDriver || fixSurcharge;
    set.surcharge = isAgreed ? trip.surcharge || (canFix ? Math.min(...agreed) : 0) : 0;
    // SHORT-4: нашёлся четвёртый, цена обычная. Уйдёт он: о доплате спросим заново
    if (taken === CAR_SEATS && agreed.length > 0)
      await tx.request.updateMany({ where: { tripId }, data: { agreedSurcharge: null } });
    const isIncomplete = hasDriver && taken < CAR_SEATS;
    if (!isIncomplete || !isThree)
      await this.questions.close(tx, {
        tripId,
        type: { in: isIncomplete ? ['surcharge'] : ['short_trip', 'surcharge'] },
      });
    if (!departsAt) {
      const window = commonWindow(requests);
      set.windowStart = toDate(window.start);
      set.windowEnd = toDate(window.end);
      if (taken === CAR_SEATS)
        departsAt = planDeparture(requests, this.clock.now(), await this.settings.load(tx));
      if (departsAt) set.departsAt = departsAt;
    }
    // времени уже не назначить: полной машину не называем, дальше решает NODRV-4
    const isFull = taken === CAR_SEATS && departsAt !== null;

    // CONF-5: сел, когда до выезда оставалось мало, значит уже подтвердил
    const settings = await this.settings.load(tx);
    const confirmed = requests.filter(
      ({ confirmedAt, joinedAt }) =>
        !confirmedAt && joinedAt && departsAt && joinedAt > askAt(departsAt, settings),
    );
    for (const request of confirmed) request.confirmedAt = this.clock.now();
    if (confirmed.length > 0)
      await tx.request.updateMany({
        where: { id: { in: confirmed.map(({ id }) => id) } },
        data: { confirmedAt: this.clock.now() },
      });

    const nextStatus = (confirmedAt: Date | null): RequestStatus => {
      // CONF-8: ответ «Да, еду» действует и с новым водителем
      if (hasDriver) return confirmedAt ? 'confirmed' : 'driver_found';
      return requests.length > 1 ? 'grouped' : 'searching';
    };
    return this.change(tx, {
      tripId,
      ...(!hasDriver && { to: isFull ? 'full' : 'gathering' }),
      set,
      requests: [
        ...closed,
        ...requests
          .filter(({ status }) => status !== 'onboard')
          .map(({ id, confirmedAt }) => ({
            id,
            to: nextStatus(confirmedAt),
          })),
      ],
      event,
    });
  }
}

type Timed = Pick<Request, 'wantedAt' | 'windowStart' | 'windowEnd'>;

/** TIME-3. null: общий промежуток уже прошёл. */
export function planDeparture(requests: Timed[], now: Date, settings: Settings): Date | null {
  const minute = pickDeparture(
    requests.map(({ wantedAt }) => toMinute(wantedAt)),
    commonWindow(requests),
    settings.departure_round_min,
    earliestDeparture(now, settings),
  );
  return minute === null ? null : toDate(minute);
}

/** TIME-2 */
function commonWindow(requests: Timed[]): Window {
  const windows = requests.map(toWindow);
  const common = windows.reduce<Window | null>((all, window) => all && intersect(all, window), {
    start: -Infinity,
    end: Infinity,
  });
  if (!common) throw new Error('В поездке люди без общего времени');
  return common;
}
