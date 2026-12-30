import { Injectable } from '@nestjs/common';
import {
  type AcceptGroup,
  type DriverTrip,
  type DriverTripList,
  type DriverTripsQuery,
  type GroupsQuery,
  type GroupsResult,
  type GroupView,
  type Settings,
} from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { DriverRow } from '../drivers/driver-view.js';
import { DriversService } from '../drivers/drivers.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { commissionRate } from './commission.js';
import {
  driverTripInclude,
  type DriverTripRow,
  groupDeparture,
  peopleOf,
  toDriverTrip,
  toDriverTripCard,
  toGroupCard,
  toGroupView,
} from './driver-trip-view.js';
import { MatchingService } from './matching.service.js';
import { dayOf, MINUTE_MS, requireBookable } from './minutes.js';
import { isWithoutDriver } from './statuses.js';
import { TripsService } from './trips.service.js';

type Tx = Prisma.TransactionClient;
/** Чужая поездка водителя: когда выезд и с какого времени он снова свободен. */
interface Busy {
  start: number;
  end: number;
}

@Injectable()
export class DriverTripsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly drivers: DriversService,
    private readonly matching: MatchingService,
    private readonly trips: TripsService,
    private readonly notifications: NotificationsService,
  ) {}

  /** DRV-2: группы, которые можно взять целиком, ближайшие сверху. */
  async groups(userId: string, { routeId, date }: GroupsQuery): Promise<GroupsResult> {
    const now = this.clock.now();
    const settings = await this.settings.load();
    requireBookable(date, now, settings);
    const driver = await this.drivers.requireOpen(this.prisma, userId, date);
    const [rows, busy, rate] = await Promise.all([
      this.prisma.trip.findMany({
        where: { routeId, serviceDate: new Date(date), status: { in: ['gathering', 'full'] } },
        include: driverTripInclude,
      }),
      this.busy(this.prisma, driver.id, settings),
      commissionRate(this.prisma, driver, routeId, now),
    ]);
    const items = rows.flatMap((trip) => {
      const departsAt = groupDeparture(trip, now, settings);
      if (!departsAt || peopleOf(trip) < settings.group_min_people || isRider(trip, userId))
        return [];
      const free = freeFrom(departsAt, restOf(trip, settings), busy);
      return [toGroupCard(trip, { now, settings, departsAt, rate }, free)];
    });
    // время в ISO одной длины: порядок строк это порядок времени
    items.sort((a, b) => (a.departsAt < b.departsAt ? -1 : 1));
    return { now: now.toISOString(), items };
  }

  async group(userId: string, tripId: string): Promise<GroupView> {
    const now = this.clock.now();
    const settings = await this.settings.load();
    const trip = await this.load(this.prisma, tripId);
    const driver = await this.drivers.requireOpen(this.prisma, userId, dayOf(trip));
    const departsAt = requireOpenGroup(trip, userId, now, settings);
    const [busy, rate] = await Promise.all([
      this.busy(this.prisma, driver.id, settings),
      commissionRate(this.prisma, driver, trip.routeId, now),
    ]);
    const free = freeFrom(departsAt, restOf(trip, settings), busy);
    return toGroupView(trip, { now, settings, departsAt, rate }, free);
  }

  /** DRV-8: группу получает первый. Проверки идут после блокировок, поэтому второй её уже видит. */
  async accept(tx: Tx, userId: string, tripId: string, seen: AcceptGroup): Promise<DriverTrip> {
    // id водителя, маршрут и день не меняются: прочитать их можно до блокировки
    const driverId = (await tx.driver.findUnique({ where: { userId } }))?.id;
    if (!driverId) throw new AppError('DRIVER_NOT_APPROVED');
    const { routeId, serviceDate } = await this.load(tx, tripId);
    const day = dayOf({ serviceDate });
    await this.matching.lock(tx, { routeId, day }, { driverId }, { id: tripId });

    const now = this.clock.now();
    const settings = await this.settings.load(tx);
    const trip = await this.load(tx, tripId);
    // ответ на первое нажатие мог потеряться
    if (trip.driverId === driverId) return toDriverTrip(trip, now, settings);
    const driver = await this.drivers.requireOpen(tx, userId, day);
    const departsAt = requireOpenGroup(trip, userId, now, settings);
    // DRV-14: на экране были другие люди или другое время
    if (trip.version !== seen.version || departsAt.getTime() !== new Date(seen.departsAt).getTime())
      throw new AppError('TRIP_CHANGED');
    const free = freeFrom(
      departsAt,
      restOf(trip, settings),
      await this.busy(tx, driverId, settings),
    );
    if (free) throw new AppError('TIME_CONFLICT', { freeFrom: free.toISOString() });

    await this.assign(tx, trip, driver, departsAt, settings);
    // DRV-2: свободное место сразу предлагаем тем, кто ещё ждёт
    await this.matching.merge(tx, { routeId, day });
    const taken = await this.load(tx, tripId);
    for (const { id, userId: riderId, riderPhone, user } of taken.requests)
      await this.notifications.driverFound(tx, {
        tripId,
        requestId: id,
        userId: riderId,
        phone: riderPhone,
        language: user?.language ?? 'ru',
        at: now,
      });
    return toDriverTrip(taken, now, settings);
  }

  async list(userId: string, query: DriverTripsQuery): Promise<DriverTripList> {
    const { scope, cursor, limit } = query;
    const isPast = scope === 'past';
    const last = cursor
      ? await this.prisma.trip.findFirst({
          where: { id: cursor, driver: { userId } },
          select: { id: true },
        })
      : null;
    if (cursor && !last) throw new AppError('NOT_FOUND');
    const rows = await this.prisma.trip.findMany({
      where: {
        driver: { userId },
        status: { [isPast ? 'in' : 'notIn']: ['completed', 'cancelled'] },
      },
      include: driverTripInclude,
      orderBy: [{ departsAt: isPast ? 'desc' : 'asc' }, { id: 'asc' }],
      ...(last && { cursor: last, skip: 1 }),
      take: limit + 1,
    });
    const items = rows.slice(0, limit).map(toDriverTripCard);
    return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
  }

  /** Чужая поездка не отличается от несуществующей. */
  async one(userId: string, id: string): Promise<DriverTrip> {
    const trip = await this.prisma.trip.findFirst({
      where: { id, driver: { userId } },
      include: driverTripInclude,
    });
    if (!trip) throw new AppError('NOT_FOUND');
    return toDriverTrip(trip, this.clock.now(), await this.settings.load());
  }

  private async assign(
    tx: Tx,
    { id: tripId, routeId }: DriverTripRow,
    driver: DriverRow,
    departsAt: Date,
    settings: Settings,
  ): Promise<void> {
    const now = this.clock.now();
    const vehicleId = driver.vehicles[0]?.id;
    if (!vehicleId) throw new AppError('DRIVER_NOT_APPROVED');
    const actor = `user:${driver.userId}` as const;
    await this.trips.change(tx, {
      tripId,
      to: 'assigned',
      set: {
        driverId: driver.id,
        vehicleId,
        departsAt,
        assignedAt: now,
        // COM-3: дальше ставка этой поездки не меняется
        commissionRate: await commissionRate(tx, driver, routeId, now),
      },
      event: { type: 'driver_took', actor },
    });
    // CONF-5: «Успею, беру» это и взятие, и подтверждение
    if (departsAt.getTime() - now.getTime() < settings.confirm_before_min * MINUTE_MS)
      await this.trips.change(tx, {
        tripId,
        to: 'confirmed',
        set: { driverConfirmedAt: now },
        event: { type: 'driver_confirmed', actor },
      });
    await this.trips.settle(tx, tripId, { type: 'driver_found', actor: 'system' });
  }

  private async load(tx: Tx, id: string): Promise<DriverTripRow> {
    const trip = await tx.trip.findUnique({ where: { id }, include: driverTripInclude });
    if (!trip) throw new AppError('NOT_FOUND');
    return trip;
  }

  /** DRV-9: когда водитель занят. Прошлые поездки тоже: после них нужен отдых. */
  private async busy(tx: Tx, driverId: string, settings: Settings): Promise<Busy[]> {
    const rows = await tx.trip.findMany({
      where: { driverId, status: { not: 'cancelled' }, departsAt: { not: null } },
      select: { departsAt: true, route: { select: { durationMin: true } } },
    });
    return rows.flatMap((row) => {
      if (!row.departsAt) return [];
      const start = row.departsAt.getTime();
      return [{ start, end: start + restOf(row, settings) }];
    });
  }
}

/** Дорога и отдых после неё. */
const restOf = ({ route }: { route: { durationMin: number } }, settings: Settings) =>
  (route.durationMin + settings.driver_rest_hours * 60) * MINUTE_MS;

const isRider = ({ requests }: DriverTripRow, userId: string) =>
  requests.some((request) => request.userId === userId);

/**
 * DRV-9: null, если выезд ни с чем не пересекается. Иначе ближайшее время после, когда поездка
 * такой же длины поместится: следующая поездка может быть близко.
 */
function freeFrom(departsAt: Date, length: number, busy: Busy[]): Date | null {
  let start = departsAt.getTime();
  for (const one of [...busy].sort((a, b) => a.start - b.start))
    if (start < one.end && one.start < start + length) start = one.end;
  return start === departsAt.getTime() ? null : new Date(start);
}

/** Группу ещё можно взять. Ответ: когда она поедет. */
function requireOpenGroup(
  trip: DriverTripRow,
  userId: string,
  now: Date,
  settings: Settings,
): Date {
  if (trip.driverId) throw new AppError('GROUP_TAKEN');
  if (!isWithoutDriver(trip.status)) throw new AppError('TRIP_CLOSED');
  // DRV-15
  if (isRider(trip, userId)) throw new AppError('FORBIDDEN');
  const departsAt = groupDeparture(trip, now, settings);
  if (!departsAt) throw new AppError('TRIP_CLOSED');
  // DRV-2: люди ушли, теперь это не группа
  if (peopleOf(trip) < settings.group_min_people) throw new AppError('TRIP_CLOSED');
  return departsAt;
}
