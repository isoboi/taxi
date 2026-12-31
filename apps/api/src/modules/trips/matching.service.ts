import { Injectable } from '@nestjs/common';
import {
  type Candidate,
  chooseTrip,
  intersect,
  planMerge,
  planSeats,
  type Rider,
  type SeatNo,
  type SeatPlan,
  serviceDay,
} from '@taxi/shared';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { NotificationsService, riderSelect } from '../notifications/notifications.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { lockDay, lockDriver, lockSeats, lockTrips, lockUser } from '../../common/locks.js';
import { type Booking, lockBooker } from './booking.js';
import { dayOf, earliestDeparture, toMinute, toWindow } from './minutes.js';
import { FREE, VACATED } from './seat-state.js';
import { ACTIVE, isWithoutDriver } from './statuses.js';
import { isHeld } from './trip-view.js';
import { type TripEventInput, TripsService } from './trips.service.js';

type Tx = Prisma.TransactionClient;

export interface ServiceDay {
  routeId: string;
  day: string;
}

const include = {
  seats: { orderBy: { seatNo: 'asc' } },
  requests: { where: { status: { in: [...ACTIVE] } }, include: { seats: true } },
  driver: { select: { userId: true } },
} satisfies Prisma.TripInclude;
export type Row = Prisma.TripGetPayload<{ include: typeof include }>;
export type RequestRow = Row['requests'][number];

/** Подбор поверх базы. Сами правила: packages/shared/src/matching.ts, docs/06. */
@Injectable()
export class MatchingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly trips: TripsService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Блокирует все поездки дня, куда можно сесть: состав и выбор мест больше не изменятся. */
  async lock(
    tx: Tx,
    { routeId, day }: ServiceDay,
    who?: { userId: string } | { driverId: string } | Booking,
    also?: Prisma.TripWhereInput,
  ): Promise<void> {
    await lockDay(tx, routeId, day);
    if (who && 'staffId' in who) await lockBooker(tx, who);
    else if (who && 'userId' in who) await lockUser(tx, who.userId);
    else if (who) await lockDriver(tx, who.driverId);
    const open = await tx.trip.findMany({
      where: {
        // also: поездка самой заявки или группа водителя нужна всегда, даже полная
        OR: [this.open({ routeId, day }), ...(also ? [also] : [])],
      },
      select: { id: true },
    });
    const ids = open.map(({ id }) => id);
    await lockTrips(tx, ids);
    await lockSeats(tx, ids);
  }

  /** Сажает заявку без поездки в лучшую группу или создаёт новую. Перед этим нужен lock. */
  async place(tx: Tx, requestId: string, actor: TripEventInput['actor']): Promise<void> {
    const now = this.clock.now();
    const request = await tx.request.findUniqueOrThrow({
      where: { id: requestId },
      include: { seats: true },
    });
    const { routeId, windowStart, windowEnd, isUrgent } = request;
    const day = dayOf(request);
    const rider = toRider(request, false);
    const rows = (await this.load(tx, { routeId, day })).filter(
      // водитель не пассажир в своей машине
      ({ driver }) => !driver || driver.userId !== request.userId,
    );
    const earliest = earliestDeparture(now, await this.settings.load(tx));
    const match = chooseTrip(
      rider,
      rows.map((row) => toCandidate(row, now)),
      earliest,
    );
    const tripId =
      match?.tripId ??
      (
        await this.trips.create(
          tx,
          { routeId, day, windowStart, windowEnd, isUrgent },
          { type: 'created', actor },
        )
      ).id;
    const seats = match?.seats ?? planSeats([rider], []);
    if (!seats) throw new Error(`Заявка ${requestId} не помещается в пустую машину`);

    await tx.request.update({ where: { id: requestId }, data: { tripId, joinedAt: now } });
    await this.seat(tx, tripId, seats);
    const data = { requestId, seats: seats.get(requestId) ?? [] };
    await this.trips.settle(tx, tripId, { type: 'joined', actor, data });
  }

  /**
   * Объединяет неполные группы дня, пока есть что объединять. Перед этим нужен lock.
   * seen: чья это заявка, тот увидит своё место в ответе, сообщать ему незачем.
   */
  async merge(tx: Tx, day: ServiceDay, seen?: string): Promise<void> {
    for (;;) {
      const pair = await this.findPair(tx, day);
      if (!pair) return;
      const { target, source, seats } = pair;
      const moved = source.requests.map(({ id }) => id);
      await tx.tripSeat.updateMany({ where: { tripId: source.id }, data: VACATED });
      await tx.request.updateMany({
        where: { id: { in: moved } },
        data: { tripId: target.id },
      });
      await this.seat(tx, target.id, seats, source.requests, seen);
      const event = { type: 'merged', actor: 'system' } as const;
      await this.trips.settle(tx, source.id, { ...event, data: { into: target.id } });
      await this.trips.settle(tx, target.id, {
        ...event,
        data: { from: source.id, requests: moved },
      });
    }
  }

  /** DRV-5, DRV-6: одна заявка переходит в машину водителя, попутчики остаются. Нужен lock. */
  async move(
    tx: Tx,
    request: Pick<RequestRow, 'id' | 'tripId' | 'seats'>,
    targetId: string,
    seats: SeatPlan,
    actor: TripEventInput['actor'],
    { reason = 'driver_took', seen }: { reason?: string; seen?: string } = {},
  ): Promise<void> {
    const { id: requestId, tripId: sourceId } = request;
    if (!sourceId) throw new Error(`Заявка ${requestId} без поездки`);
    await tx.tripSeat.updateMany({ where: { requestId }, data: VACATED });
    await tx.request.update({ where: { id: requestId }, data: { tripId: targetId } });
    await this.seat(tx, targetId, seats, [request], seen);
    await this.trips.settle(tx, sourceId, {
      type: 'left',
      actor,
      data: { requestId, reason, into: targetId },
    });
  }

  /** Есть ли что объединять. Без блокировки, поэтому ответ только подсказка. */
  async canMerge(day: ServiceDay): Promise<boolean> {
    return (await this.findPair(this.prisma, day)) !== undefined;
  }

  /** Дни, где есть хотя бы две открытые поездки. */
  async openDays(): Promise<ServiceDay[]> {
    const days = await this.prisma.trip.groupBy({
      by: ['routeId', 'serviceDate'],
      where: { ...this.joinable(), serviceDate: { gte: new Date(serviceDay(this.clock.now())) } },
      having: { id: { _count: { gt: 1 } } },
      orderBy: [{ serviceDate: 'asc' }, { routeId: 'asc' }],
    });
    return days.map((one) => ({ routeId: one.routeId, day: dayOf(one) }));
  }

  private async findPair(tx: Tx, day: ServiceDay) {
    const now = this.clock.now();
    const earliest = earliestDeparture(now, await this.settings.load(tx));
    const rows = (await this.load(tx, day)).filter(
      // кто-то выбирает место прямо сейчас: не меняем схему у него на глазах
      ({ seats, requests }) => requests.length > 0 && !seats.some((seat) => isHeld(seat, now)),
    );
    return findPair(rows, now, earliest);
  }

  private open({ routeId, day }: ServiceDay): Prisma.TripWhereInput {
    return { ...this.joinable(), routeId, serviceDate: new Date(day) };
  }

  private joinable(): Prisma.TripWhereInput {
    return {
      status: { in: ['gathering', 'assigned', 'confirmed'] },
      // SHORT-5: договорились ехать втроём, четвёртого не ищем
      surcharge: 0,
      OR: [{ departsAt: null }, { departsAt: { gt: this.clock.now() } }],
      // DRV-5: в машину, которую водитель собирает сам, людей берёт он
      NOT: { isDriverCar: true, driverId: { not: null } },
    };
  }

  /** Поездки дня, куда ещё можно сесть. */
  load(tx: Tx, day: ServiceDay): Promise<Row[]> {
    return tx.trip.findMany({ where: this.open(day), include, orderBy: { id: 'asc' } });
  }

  /**
   * Записывает рассадку. Меняются только те места, где человек действительно другой.
   * from: кто пришёл из другой поездки, с прежними местами. Выбрал место сам: на новом это
   * тоже помним (SEAT-10).
   * seen: см. merge().
   */
  private async seat(
    tx: Tx,
    tripId: string,
    plan: SeatPlan,
    from: Pick<RequestRow, 'id' | 'seats'>[] = [],
    seen?: string,
  ): Promise<void> {
    const seats = await tx.tripSeat.findMany({ where: { tripId } });
    const requests = await tx.request.findMany({
      where: { id: { in: [...plan.keys()] } },
      select: { ...riderSelect, priceFront: true, priceBack: true },
    });
    const chosen = from
      .filter((one) => one.seats.some(({ isLocked }) => isLocked))
      .map(({ id }) => id);
    const before = new Map(from.map(({ id, seats: old }) => [id, sumOf(old)]));
    const after = new Map<string, number>();
    const add = (map: Map<string, number>, id: string, price: number) =>
      map.set(id, (map.get(id) ?? 0) + price);
    const owners = new Map(
      requests.flatMap((request) =>
        (plan.get(request.id) ?? []).map((seatNo) => [seatNo, request]),
      ),
    );
    for (const seat of seats) {
      const owner = owners.get(seat.seatNo as SeatNo);
      // PRICE-2: цена из заявки, а не сегодняшняя
      const price = owner && (seat.seatNo === 1 ? owner.priceFront : owner.priceBack);
      const isSame = owner && seat.requestId === owner.id;
      if (seat.requestId) add(before, seat.requestId, seat.price);
      if (owner) add(after, owner.id, isSame ? seat.price : (price ?? 0));
      if (owner ? seat.requestId === owner.id : seat.status !== 'taken') continue;
      await tx.tripSeat.update({
        where: { id: seat.id },
        data: owner
          ? {
              ...FREE,
              status: 'taken',
              requestId: owner.id,
              price,
              isLocked: chosen.includes(owner.id),
            }
          : VACATED,
      });
    }
    // SEAT-16: место и цена другие, человек должен узнать об этом сразу
    const changed = requests.filter(({ id }) => {
      const old = before.get(id);
      return id !== seen && old !== undefined && old !== after.get(id);
    });
    const mark = this.clock.now().getTime();
    await this.notifications.toRiders(tx, 'seat_changed', { tripId, mark }, changed);
  }
}

const sumOf = (seats: { price: number }[]) => seats.reduce((sum, { price }) => sum + price, 0);

/** Куда сядет заявка в машине, которая едет в departsAt. null: не подходит время или места. */
export function seatsIn(
  car: Row,
  request: RequestRow,
  source: Pick<Row, 'fromPlaceId' | 'toPlaceId'>,
  departsAt: Date,
  now: Date,
): SeatPlan | null {
  const at = toMinute(departsAt);
  if (!intersect(toWindow(request), { start: at, end: at })) return null;
  return seatsBeside(car, request, source, now);
}

/** То же, но время не смотрим: другое время человеку только предложат (TIME-5). */
export function seatsBeside(
  car: Row,
  request: RequestRow,
  source: Pick<Row, 'fromPlaceId' | 'toPlaceId'>,
  now: Date,
): SeatPlan | null {
  // MEET-2: место встречи у человека не меняется
  if (source.fromPlaceId !== car.fromPlaceId || source.toPlaceId !== car.toPlaceId) return null;
  const { riders, blockedSeats } = toCandidate(car, now);
  return planSeats([...riders, toRider(request, false)], blockedSeats);
}

/** Куда сядет заявка в пустой машине. */
export function seatsAlone(request: RequestRow): SeatPlan {
  const seats = planSeats([toRider(request, false)], []);
  if (!seats) throw new Error(`Заявка ${request.id} не помещается в пустую машину`);
  return seats;
}

function toRider(request: RequestRow, hasDriver: boolean): Rider {
  const seats = request.seats.map(({ seatNo }) => seatNo as SeatNo).sort((a, b) => a - b);
  // SEAT-10: выбрал сам или группу уже взял водитель
  const isLocked = seats.length > 0 && (hasDriver || request.seats.some((seat) => seat.isLocked));
  return {
    id: request.id,
    createdAt: request.createdAt.getTime(),
    wantedAt: toMinute(request.wantedAt),
    window: toWindow(request),
    seatsCount: request.seatsCount,
    wish: request.seatWish,
    frontFallback: request.frontFallback,
    currentSeats: seats,
    ...(isLocked && { lockedSeats: seats }),
  };
}

function toCandidate(row: Row, now: Date): Candidate {
  const hasDriver = !isWithoutDriver(row.status);
  return {
    tripId: row.id,
    window: toWindow(row),
    ...(row.departsAt && { departsAt: toMinute(row.departsAt) }),
    riders: row.requests.map((request) => toRider(request, hasDriver)),
    blockedSeats: row.seats
      .filter((seat) => seat.status === 'own' || isHeld(seat, now))
      .map(({ seatNo }) => seatNo as SeatNo),
  };
}

/** Остаётся группа с водителем, потом с назначенным временем, потом созданная раньше. */
function findPair(rows: Row[], now: Date, earliest: number) {
  const rank = (row: Row) => (isWithoutDriver(row.status) ? (row.departsAt ? 1 : 2) : 0);
  const order = [...rows].sort(
    (a, b) =>
      rank(a) - rank(b) || a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1),
  );
  const people = (row: Row) => row.requests.reduce((sum, { seatsCount }) => sum + seatsCount, 0);
  const pairs = order.flatMap((target, i) =>
    order.slice(i + 1).flatMap((source) => {
      const isPossible =
        isWithoutDriver(source.status) &&
        // MEET-2: место встречи у людей не меняется
        source.fromPlaceId === target.fromPlaceId &&
        source.toPlaceId === target.toPlaceId &&
        !source.requests.some(({ userId }) => userId && userId === target.driver?.userId);
      const seats =
        isPossible && planMerge(toCandidate(target, now), toCandidate(source, now), earliest);
      return seats ? [{ target, source, seats, people: people(target) + people(source) }] : [];
    }),
  );
  return pairs.sort((a, b) => b.people - a.people)[0];
}
