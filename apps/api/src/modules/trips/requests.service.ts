import { Injectable } from '@nestjs/common';
import {
  type CancelPreview,
  type CancelRequest,
  type ChangeTime,
  type CreateRequest,
  intersect,
  type RequestList,
  type RequestsQuery,
  type RequestView,
  type SeatWish,
  serviceDay,
  type Settings,
  type Window,
} from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma, Trip } from '../../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { type Booking, bookingOf, needsSms, riderFields } from './booking.js';
import { cancelInclude, cancelReason } from './cancel-terms.js';
import { checkLimits } from './limits.js';
import { MatchingService } from './matching.service.js';
import {
  dayOf,
  dayWindow,
  earliestDeparture,
  MINUTE_MS,
  requireBookable,
  toDate,
  toMinute,
  wantedTime,
} from './minutes.js';
import { NoShowsService } from './no-shows.service.js';
import { canGoShort, requestInclude, toRequestView } from './request-view.js';
import { VACATED } from './seat-state.js';
import { ACTIVE, WAITING } from './statuses.js';
import { type TripEventInput, TripsService } from './trips.service.js';

type Tx = Prisma.TransactionClient;

@Injectable()
export class RequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly trips: TripsService,
    private readonly matching: MatchingService,
    private readonly notifications: NotificationsService,
    private readonly noShows: NoShowsService,
    private readonly questions: QuestionsService,
  ) {}

  /** SEAT-8: своя заявка. Сервер сразу сажает её в подходящую группу или создаёт новую. */
  async create(tx: Tx, userId: string, input: CreateRequest): Promise<RequestView> {
    const id = await this.add(tx, await bookingOf(tx, userId, input.rider), input);
    return this.view(tx, id, userId);
  }

  /** Возвращает номер заявки: она уже сидит в какой-то поездке. */
  async add(tx: Tx, booking: Booking, input: CreateRequest): Promise<string> {
    const { routeId, seatsCount, seatWish, frontFallback, isUrgent } = input;
    const now = this.clock.now();
    const settings = await this.settings.load(tx);
    const { day, wantedAt, window } = requestedTime(input, now, settings);
    const route = await tx.route.findFirst({ where: { id: routeId, isActive: true } });
    if (!route) throw new AppError('NOT_FOUND');

    await this.matching.lock(tx, { routeId, day }, booking);
    const { userId, phone, isForOther, language, actor } = booking;
    const isByStaff = booking.staffId !== null;
    await checkLimits(tx, settings, { userId, phone, window, isForOther, now, isByStaff });
    const { id } = await tx.request.create({
      data: {
        ...riderFields(booking),
        routeId,
        serviceDate: new Date(day),
        wantedAt: toDate(wantedAt),
        shift: input.isUrgent ? 'any' : input.shift,
        windowStart: toDate(window.start),
        windowEnd: toDate(window.end),
        seatsCount,
        seatWish,
        frontFallback,
        // PRICE-2
        priceBack: route.priceBack,
        priceFront: route.priceFront,
        isUrgent,
        createdAt: now,
      },
    });
    await this.matching.place(tx, id, actor);
    await this.matching.merge(tx, { routeId, day }, id);
    if (needsSms(booking))
      await this.notifications.riderBooked(tx, { requestId: id, phone, language });
    return id;
  }

  /** TIME-10: заявка выходит из группы без водителя и ищет заново. */
  async changeTime(tx: Tx, id: string, userId: string, input: ChangeTime): Promise<RequestView> {
    const found = await tx.request.findFirst({ where: { id, userId } });
    if (!found) throw new AppError('NOT_FOUND');
    // маршрут и день у заявки не меняются, остальное читаем уже после блокировки
    const serviceDay = { routeId: found.routeId, day: dayOf(found) };
    await this.matching.lock(tx, serviceDay, { userId }, { requests: { some: { id } } });
    const request = await tx.request.findUniqueOrThrow({ where: { id }, include: { seats: true } });
    if (!request.tripId || !['searching', 'grouped'].includes(request.status))
      throw new AppError('TRIP_CHANGED');

    const settings = await this.settings.load(tx);
    const { wantedAt, window } = wantedTime(serviceDay.day, input, 'time', settings);
    const now = this.clock.now();
    requireTimeLeft(window, now, settings);
    const { isForOther } = request;
    await checkLimits(tx, settings, { userId, window, isForOther, now, exceptId: id });

    await this.search(tx, request, `user:${userId}`, 'time_changed', {
      wantedAt: toDate(wantedAt),
      shift: input.shift,
      windowStart: toDate(window.start),
      windowEnd: toDate(window.end),
      isUrgent: false,
    });
    return this.view(tx, id, userId);
  }

  /** Заявка выходит из поездки и ищет другую. Перед этим нужен matching.lock. */
  async search(
    tx: Tx,
    request: Prisma.RequestGetPayload<{ include: { seats: true } }>,
    actor: TripEventInput['actor'],
    reason: string,
    change: Prisma.RequestUncheckedUpdateInput = {},
  ): Promise<void> {
    const { id, tripId } = request;
    if (!tripId) throw new Error(`Заявка ${id} без поездки`);
    const chosen = request.seats.filter(({ isLocked }) => isLocked).map(({ seatNo }) => seatNo);
    // эти вопросы были о прежнем времени и прежней поездке
    await this.questions.close(tx, { requestId: id, type: { not: 'ride_confirm' } });
    await tx.tripSeat.updateMany({ where: { requestId: id }, data: VACATED });
    await tx.request.update({
      where: { id },
      data: {
        ...change,
        tripId: null,
        confirmedAt: null,
        agreedSurcharge: null,
        ...(chosen.length > 0 && wishFrom(chosen)),
      },
    });
    const left = { type: 'left', actor, data: { requestId: id, reason } };
    await this.toldDriver(tx, await this.trips.settle(tx, tripId, left));
    await this.matching.place(tx, id, actor);
    // CANC-12: освободившееся место может подойти другой группе
    await this.matching.merge(tx, { routeId: request.routeId, day: dayOf(request) }, id);
  }

  /** SHORT-5: «Выехать втроём». Согласились все: четвёртого не ищем, водители видят доплату. */
  async agreeShort(tx: Tx, id: string, userId: string, agree: boolean): Promise<RequestView> {
    const found = await tx.request.findFirst({ where: { id, userId } });
    if (!found) throw new AppError('NOT_FOUND');
    const serviceDay = { routeId: found.routeId, day: dayOf(found) };
    await this.matching.lock(tx, serviceDay, { userId }, { requests: { some: { id } } });
    const { trip, route, agreedSurcharge } = await tx.request.findUniqueOrThrow({
      where: { id },
      include: { route: true, trip: { include: { seats: true } } },
    });
    if (!trip || !canGoShort(trip)) throw new AppError('TRIP_CHANGED');
    if (agree === (agreedSurcharge !== null)) return this.view(tx, id, userId);
    await tx.request.update({
      where: { id },
      data: { agreedSurcharge: agree ? route.surcharge : null },
    });
    const others = await tx.request.count({
      where: {
        tripId: trip.id,
        id: { not: id },
        status: { in: [...ACTIVE] },
        agreedSurcharge: null,
      },
    });
    // цена группы не изменилась: version не трогаем, иначе водителю помешал бы каждый ответ
    if (others > 0) await this.trips.announce(tx, trip);
    else {
      const type = agree ? 'surcharge_agreed' : 'surcharge_declined';
      await this.trips.settle(tx, trip.id, { type, actor: `user:${userId}` });
      if (!agree) await this.matching.merge(tx, serviceDay, id);
    }
    return this.view(tx, id, userId);
  }

  /** Что будет, если отменить сейчас. */
  async cancelPreview(id: string, userId: string): Promise<CancelPreview> {
    const request = await this.prisma.request.findFirst({
      where: { id, userId },
      include: cancelInclude,
    });
    if (!request) throw new AppError('NOT_FOUND');
    if (!isCancellable(request)) throw new AppError('TRIP_CHANGED');
    const reason = cancelReason(request, this.clock.now(), await this.settings.load());
    const noShowCount = await this.noShows.count(this.prisma, userId);
    return { isFree: reason !== 'late', reason, noShowCount };
  }

  /** CANC-1…CANC-5. Бесплатно или неявка, решаем после блокировки: водитель мог появиться сейчас. */
  async cancel(
    tx: Tx,
    id: string,
    userId: string,
    { acceptNoShow }: CancelRequest,
  ): Promise<RequestView> {
    const found = await tx.request.findFirst({ where: { id, userId } });
    if (!found) throw new AppError('NOT_FOUND');
    const serviceDay = { routeId: found.routeId, day: dayOf(found) };
    await this.matching.lock(tx, serviceDay, { userId }, { requests: { some: { id } } });
    const request = await tx.request.findUniqueOrThrow({ where: { id }, include: cancelInclude });
    const { tripId } = request;
    // ответ на первое нажатие мог потеряться
    if (request.status === 'cancelled_by_passenger') return this.view(tx, id, userId);
    if (!tripId || !isCancellable(request)) throw new AppError('TRIP_CHANGED');
    const now = this.clock.now();
    if (cancelReason(request, now, await this.settings.load(tx)) === 'late') {
      if (!acceptNoShow) throw new AppError('TRIP_CHANGED');
      await this.noShows.add(tx, { userId, requestId: id, tripId, isLateCancel: true });
    }

    await this.leave(tx, { id, tripId }, 'cancelled_by_passenger', `user:${userId}`);
    // CANC-12
    await this.matching.merge(tx, serviceDay);
    await this.questions.close(tx, { requestId: id });
    return this.view(tx, id, userId);
  }

  /** Место свободно, водителю сообщаем. Перед этим нужен lock, после него merge (CANC-12). */
  async leave(
    tx: Tx,
    { id, tripId }: { id: string; tripId: string },
    to: 'cancelled_by_passenger' | 'cancelled_by_service',
    actor: TripEventInput['actor'],
    /** Почему освободил сотрудник. */
    reason = 'cancelled',
  ): Promise<void> {
    await tx.tripSeat.updateMany({ where: { requestId: id }, data: VACATED });
    const trip = await this.trips.settle(
      tx,
      tripId,
      { type: 'left', actor, data: { requestId: id, reason } },
      { closed: [{ id, to }] },
    );
    await this.toldDriver(tx, trip);
  }

  /** «Пассажир отказался». */
  private async toldDriver(tx: Tx, trip: Trip): Promise<void> {
    const { id: tripId, driverId, departsAt, version } = trip;
    if (!driverId || !departsAt) return;
    const { confirm_before_min } = await this.settings.load(tx);
    const isSoon =
      departsAt.getTime() - this.clock.now().getTime() <= confirm_before_min * MINUTE_MS;
    await this.notifications.toDriver(
      tx,
      'passenger_left',
      { tripId, driverId, mark: version },
      isSoon,
    );
  }

  get(id: string, userId: string): Promise<RequestView> {
    return this.view(this.prisma, id, userId);
  }

  async list(userId: string, { scope, cursor, limit }: RequestsQuery): Promise<RequestList> {
    const isActive = scope === 'active';
    const rows = await this.prisma.request.findMany({
      where: {
        userId,
        status: isActive ? { in: [...ACTIVE] } : { notIn: [...ACTIVE] },
        // id это uuid v7: он растёт со временем создания
        ...(cursor && { id: isActive ? { gt: cursor } : { lt: cursor } }),
      },
      include: requestInclude,
      orderBy: { id: isActive ? 'asc' : 'desc' },
      take: limit + 1,
    });
    const settings = await this.settings.load();
    const now = this.clock.now();
    const page = rows.slice(0, limit);
    return {
      items: page.map((row) => toRequestView(row, userId, now, settings)),
      nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  private async view(tx: Tx, id: string, userId: string): Promise<RequestView> {
    const row = await tx.request.findFirst({ where: { id, userId }, include: requestInclude });
    if (!row) throw new AppError('NOT_FOUND');
    return toRequestView(row, userId, this.clock.now(), await this.settings.load(tx));
  }
}

const isCancellable = ({ status }: { status: string }) => WAITING.some((one) => one === status);

/** Было место на схеме, стало пожелание (TIME-10). */
function wishFrom(seats: number[]): { seatWish: SeatWish; frontFallback: 'wait_front' | 'back' } {
  if (seats.length === 4) return { seatWish: 'whole_car', frontFallback: 'back' };
  return seats.includes(1)
    ? { seatWish: 'front', frontFallback: 'wait_front' }
    : { seatWish: 'back', frontFallback: 'back' };
}

function requireTimeLeft(window: Window, now: Date, settings: Settings): void {
  if (window.end < earliestDeparture(now, settings)) throw new AppError('TIME_PASSED');
}

function requestedTime(
  input: CreateRequest,
  now: Date,
  settings: Settings,
): { day: string; wantedAt: number; window: Window } {
  const today = serviceDay(now);
  if (input.isUrgent) {
    // TIME-13: ближайшие часы, но не ночью
    const soon = {
      start: earliestDeparture(now, settings),
      end: toMinute(now) + settings.urgent_before_min,
    };
    const window = intersect(soon, dayWindow(today, settings));
    if (!window) throw new AppError('TIME_PASSED');
    return { day: today, wantedAt: window.start, window };
  }
  const day = input.date;
  requireBookable(day, now, settings);
  const { wantedAt, window } = wantedTime(day, input, 'time', settings);
  requireTimeLeft(window, now, settings);
  return { day, wantedAt, window };
}
