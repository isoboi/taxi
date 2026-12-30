import { Injectable } from '@nestjs/common';
import {
  type AcceptRequest,
  type DriverTrip,
  type GroupsQuery,
  type SeatNo,
  type SeatPlan,
  type Settings,
  splitPayment,
  type WaitingRider,
  type WaitingRiders,
} from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { DriversService } from '../drivers/drivers.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { commissionRate } from './commission.js';
import { busyTimes, freeFrom, restOf } from './driver-schedule.js';
import {
  driverTripInclude,
  peopleOf,
  priceOf,
  timeRange,
  toDriverTrip,
  toGroupRider,
  toRiderWindow,
} from './driver-trip-view.js';
import { DriverTripsService, isRider } from './driver-trips.service.js';
import { MatchingService, seatsAlone, seatsIn } from './matching.service.js';
import { dayOf, MINUTE_MS, requireBookable } from './minutes.js';
import { planDeparture, TripsService } from './trips.service.js';

type Tx = Prisma.TransactionClient;

const include = {
  ...driverTripInclude,
  seats: { orderBy: { seatNo: 'asc' } },
  driver: { select: { userId: true } },
} satisfies Prisma.TripInclude;
type Row = Prisma.TripGetPayload<{ include: typeof include }>;
type RequestRow = Row['requests'][number];

/** Что получится, если взять эту заявку сейчас. */
interface Option {
  /** «Моя машина», где есть место. null: нужна новая. */
  car: Row | null;
  seats: SeatPlan;
  departsAt: Date;
  freeFrom: Date | null;
}

interface Context {
  now: Date;
  settings: Settings;
  /** Свои машины этого маршрута и дня, ближайшие первыми. */
  cars: Row[];
  busy: Awaited<ReturnType<typeof busyTimes>>;
  rate: number;
}

/** «Заявки» и «Моя машина»: водитель берёт людей по одному. */
@Injectable()
export class DriverCarService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly drivers: DriversService,
    private readonly matching: MatchingService,
    private readonly trips: TripsService,
    private readonly driverTrips: DriverTripsService,
    private readonly notifications: NotificationsService,
  ) {}

  /** DRV-3, DRV-4: те, кто ждёт по одному и по двое. */
  async requests(userId: string, { routeId, date }: GroupsQuery): Promise<WaitingRiders> {
    const now = this.clock.now();
    const settings = await this.settings.load();
    requireBookable(date, now, settings);
    const driver = await this.drivers.requireOpen(this.prisma, userId, date);
    const day = { routeId, serviceDate: new Date(date) };
    const [context, waiting] = await Promise.all([
      this.context(this.prisma, driver, day, now, settings),
      this.waiting(this.prisma, userId, day, settings),
    ]);
    const items = waiting.flatMap(({ request, trip }) => {
      const option = optionFor(request, trip, context);
      return option ? [toWaitingRider(request, option, context)] : [];
    });
    items.sort((a, b) => (a.departsAt < b.departsAt ? -1 : a.departsAt > b.departsAt ? 1 : 0));
    return { now: now.toISOString(), items };
  }

  /** DRV-5: кто из ждущих поместится в эту машину. Пропущенных не повторяем. */
  async offers(userId: string, tripId: string): Promise<WaitingRiders> {
    const now = this.clock.now();
    const settings = await this.settings.load();
    const car = await this.ownCar(userId, tripId);
    const driver = await this.drivers.requireOpen(this.prisma, userId, dayOf(car));
    const [context, waiting, skips] = await Promise.all([
      this.context(this.prisma, driver, car, now, settings),
      this.waiting(this.prisma, userId, car, settings),
      this.prisma.offerSkip.findMany({ where: { tripId } }),
    ]);
    const skipped = new Set(skips.map(({ requestId }) => requestId));
    const only = { ...context, cars: context.cars.filter(({ id }) => id === tripId) };
    const items = waiting.flatMap(({ request, trip }) => {
      if (skipped.has(request.id)) return [];
      const option = optionFor(request, trip, only);
      return option?.car ? [toWaitingRider(request, option, only)] : [];
    });
    return { now: now.toISOString(), items };
  }

  async skip(userId: string, tripId: string, requestId: string): Promise<WaitingRiders> {
    const { routeId, serviceDate } = await this.ownCar(userId, tripId);
    const request = await this.prisma.request.findFirst({
      where: { id: requestId, routeId, serviceDate },
      select: { id: true },
    });
    if (!request) throw new AppError('NOT_FOUND');
    await this.prisma.offerSkip.createMany({
      data: [{ tripId, requestId, createdAt: this.clock.now() }],
      skipDuplicates: true,
    });
    return this.offers(userId, tripId);
  }

  /** Как и группу, заявку получает первый: проверки идут после блокировок. */
  async accept(
    tx: Tx,
    userId: string,
    requestId: string,
    seen: AcceptRequest,
  ): Promise<DriverTrip> {
    const driverId = (await tx.driver.findUnique({ where: { userId } }))?.id;
    if (!driverId) throw new AppError('DRIVER_NOT_APPROVED');
    // маршрут и день у заявки не меняются, остальное читаем уже после блокировки
    const found = await tx.request.findUnique({ where: { id: requestId } });
    if (!found) throw new AppError('NOT_FOUND');
    const { routeId, serviceDate } = found;
    const day = dayOf(found);
    await this.matching.lock(
      tx,
      { routeId, day },
      { driverId },
      { driverId, isDriverCar: true, routeId, serviceDate },
    );

    const now = this.clock.now();
    const settings = await this.settings.load(tx);
    const taken = await tx.trip.findFirst({
      where: { driverId, requests: { some: { id: requestId } } },
      include: driverTripInclude,
    });
    // ответ на первое нажатие мог потеряться
    if (taken?.requests.some(({ id }) => id === requestId))
      return toDriverTrip(taken, now, settings);
    const driver = await this.drivers.requireOpen(tx, userId, day);
    // DRV-15
    if (found.userId === userId) throw new AppError('FORBIDDEN');
    const context = await this.context(tx, driver, { routeId, serviceDate }, now, settings);
    const waiting = await this.waiting(tx, userId, { routeId, serviceDate }, settings);
    const place = waiting.find(({ request }) => request.id === requestId);
    if (!place) throw new AppError('REQUEST_TAKEN');
    const { request, trip } = place;
    const option = optionFor(request, trip, context);
    if (!option) throw new AppError('TRIP_CLOSED');
    // DRV-14: пока смотрел, машина заполнилась или пассажир сменил время
    if ((option.car?.id ?? null) !== seen.tripId) throw new AppError('TRIP_CHANGED');
    if (option.freeFrom)
      throw new AppError('TIME_CONFLICT', { freeFrom: option.freeFrom.toISOString() });
    const shown = toWaitingRider(request, option, context);
    if (
      shown.price !== seen.price ||
      option.departsAt.getTime() !== new Date(seen.departsAt).getTime()
    )
      throw new AppError('TRIP_CHANGED');

    const actor = `user:${userId}` as const;
    const { car, seats, departsAt } = option;
    let tripId = car?.id;
    if (car) {
      await this.matching.move(tx, request, car.id, seats, actor);
      await this.trips.settle(tx, car.id, { type: 'joined', actor, data: { requestId } });
      await this.driverTrips.confirmIfSoon(tx, car.id, actor, settings);
    } else {
      // Пассажир один: его поездка сама становится машиной водителя. Кто выбирает в ней
      // место прямо сейчас, его не потеряет (SEAT-1)
      tripId = trip.id;
      if (trip.requests.length > 1) {
        const { windowStart, windowEnd, isUrgent } = request;
        const { fromPlaceId, toPlaceId } = trip;
        const places = { fromPlaceId, toPlaceId };
        const input = { routeId, day, windowStart, windowEnd, isUrgent, places };
        tripId = (await this.trips.create(tx, input, { type: 'created', actor })).id;
        await this.matching.move(tx, request, tripId, seats, actor);
      }
      await this.driverTrips.assign(tx, { id: tripId, routeId }, driver, departsAt, settings, true);
    }
    if (!tripId) throw new Error('Нет поездки');
    // DRV-6: оставшемуся сразу ищем других попутчиков
    await this.matching.merge(tx, { routeId, day });
    const result = await this.driverTrips.load(tx, tripId);
    for (const rider of result.requests)
      if (rider.id === requestId) await this.driverTrips.notifyFound(tx, rider);
    return toDriverTrip(result, now, settings);
  }

  /** DRV-11 */
  async changeTime(tx: Tx, userId: string, tripId: string, to: Date): Promise<DriverTrip> {
    const { driverId } = await this.ownCar(userId, tripId, tx);
    if (!driverId) throw new AppError('NOT_FOUND');
    await this.trips.lock(tx, tripId, { driverId });
    const now = this.clock.now();
    const settings = await this.settings.load(tx);
    const trip = await this.driverTrips.load(tx, tripId);
    if (trip.driverId !== driverId) throw new AppError('NOT_FOUND');
    if (trip.departsAt?.getTime() === to.getTime()) return toDriverTrip(trip, now, settings);
    const range = timeRange(trip, now, settings);
    // сел новый пассажир или время вышло: приложение покажет новые пределы
    if (!range || to < new Date(range.start) || to > new Date(range.end))
      throw new AppError('TRIP_CHANGED');
    if (to.getTime() % (range.stepMin * MINUTE_MS) !== 0)
      throw new AppError('VALIDATION', { fields: [{ path: 'departsAt', code: 'custom' }] });
    const busy = await busyTimes(tx, driverId, settings, tripId);
    const free = freeFrom(to, restOf(trip, settings), busy);
    if (free) throw new AppError('TIME_CONFLICT', { freeFrom: free.toISOString() });

    const { version } = await this.trips.change(tx, {
      tripId,
      set: { departsAt: to },
      event: {
        type: 'time_changed',
        actor: `user:${userId}`,
        data: { from: trip.departsAt?.toISOString() ?? null, to: to.toISOString() },
      },
    });
    for (const { id: requestId, userId: riderId, riderPhone, user } of trip.requests)
      await this.notifications.timeChanged(tx, {
        tripId,
        version,
        requestId,
        userId: riderId,
        phone: riderPhone,
        language: user?.language ?? 'ru',
      });
    return toDriverTrip(await this.driverTrips.load(tx, tripId), now, settings);
  }

  /** Чужая машина и взятая группа не отличаются от несуществующей. */
  private async ownCar(userId: string, id: string, tx: Tx = this.prisma) {
    const car = await tx.trip.findFirst({ where: { id, isDriverCar: true, driver: { userId } } });
    if (!car) throw new AppError('NOT_FOUND');
    return car;
  }

  private async context(
    tx: Tx,
    driver: Parameters<typeof commissionRate>[1],
    { routeId, serviceDate }: { routeId: string; serviceDate: Date },
    now: Date,
    settings: Settings,
  ): Promise<Context> {
    const cars = await tx.trip.findMany({
      where: {
        routeId,
        serviceDate,
        driverId: driver.id,
        isDriverCar: true,
        status: { in: ['assigned', 'confirmed'] },
        departsAt: { gt: now },
      },
      include,
      orderBy: [{ departsAt: 'asc' }, { id: 'asc' }],
    });
    const busy = await busyTimes(tx, driver.id, settings);
    return { now, settings, cars, busy, rate: await commissionRate(tx, driver, routeId, now) };
  }

  private async waiting(
    tx: Tx,
    userId: string,
    { routeId, serviceDate }: { routeId: string; serviceDate: Date },
    settings: Settings,
  ): Promise<{ request: RequestRow; trip: Row }[]> {
    const rows = await tx.trip.findMany({
      where: { routeId, serviceDate, status: 'gathering' },
      include,
      orderBy: { id: 'asc' },
    });
    return rows
      .filter((trip) => peopleOf(trip) < settings.group_min_people && !isRider(trip, userId))
      .flatMap((trip) => trip.requests.map((request) => ({ request, trip })));
  }
}

function optionFor(
  request: RequestRow,
  trip: Row,
  { now, settings, cars, busy }: Context,
): Option | null {
  for (const car of cars) {
    const seats = seatsIn(car, request, trip, now);
    if (seats && car.departsAt) return { car, seats, departsAt: car.departsAt, freeFrom: null };
  }
  // время, которое людям уже сообщили, не меняем (TIME-11)
  const departsAt = trip.departsAt ?? planDeparture([request], now, settings);
  if (!departsAt || departsAt <= now) return null;
  const free = freeFrom(departsAt, restOf(trip, settings), busy);
  // один в поездке: остаётся на своём месте
  const seats =
    trip.requests.length > 1
      ? seatsAlone(request)
      : new Map([[request.id, request.seats.map(({ seatNo }) => seatNo as SeatNo)]]);
  return { car: null, seats, departsAt, freeFrom: free };
}

/** DRV-10: поля перечислены по одному, чтобы имя и телефон сюда не попали. */
function toWaitingRider(
  request: RequestRow,
  { car, seats, departsAt, freeFrom: free }: Option,
  { now, settings, rate }: Context,
): WaitingRider {
  const seatNos = [...(seats.get(request.id) ?? [])].sort((a, b) => a - b);
  // PRICE-2: цена из заявки
  const placed = seatNos.map((seatNo) => ({
    seatNo,
    price: seatNo === 1 ? request.priceFront : request.priceBack,
  }));
  const current = request.seats.map(({ seatNo }) => seatNo);
  const isSame = !car && seatNos.every((seatNo) => current.includes(seatNo));
  const price = priceOf(isSame ? request.seats : placed);
  const { wantedTime, rating } = toGroupRider(request, settings);
  return {
    requestId: request.id,
    wantedTime,
    window: toRiderWindow(request),
    wish: request.seatWish,
    seats: seatNos,
    price,
    rating,
    tripId: car?.id ?? null,
    departsAt: departsAt.toISOString(),
    isUrgent: departsAt.getTime() - now.getTime() < settings.urgent_before_min * MINUTE_MS,
    money: splitPayment(price, car?.commissionRate ?? rate),
    freeFrom: free?.toISOString() ?? null,
  };
}
