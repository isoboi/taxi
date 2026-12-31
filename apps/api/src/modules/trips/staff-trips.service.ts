import { Injectable } from '@nestjs/common';
import type { AssignDriver } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { DriversService } from '../drivers/drivers.service.js';
import { NotificationsService, riderSelect } from '../notifications/notifications.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { busyTimes, freeFrom, restOf } from './driver-schedule.js';
import { DriverTripsService, isRider } from './driver-trips.service.js';
import { MatchingService } from './matching.service.js';
import { dayOf } from './minutes.js';
import { RequestsService } from './requests.service.js';
import { VACATED } from './seat-state.js';
import { assignTime, isBeforeStart, isReleasable } from './staff-terms.js';
import { ACTIVE } from './statuses.js';
import { TripsService } from './trips.service.js';

type Tx = Prisma.TransactionClient;

/**
 * Что диспетчер делает с поездкой по телефону: NODRV-6, CANC-22. Ответ каждого действия: сделали
 * именно сейчас, а не раньше.
 */
@Injectable()
export class StaffTripsService {
  constructor(
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly drivers: DriversService,
    private readonly driverTrips: DriverTripsService,
    private readonly matching: MatchingService,
    private readonly trips: TripsService,
    private readonly requests: RequestsService,
    private readonly questions: QuestionsService,
    private readonly notifications: NotificationsService,
  ) {}

  /** NODRV-6: проверки те же, что у водителя, который берёт группу сам. */
  async assign(
    tx: Tx,
    tripId: string,
    staffId: string,
    { driverId, currentDriverId, reason }: AssignDriver,
  ): Promise<boolean> {
    // маршрут, день и человек у водителя не меняются: прочитать их можно до блокировки
    const { routeId, serviceDate } = await this.driverTrips.load(tx, tripId);
    const found = await tx.driver.findUnique({ where: { id: driverId } });
    if (!found) throw new AppError('NOT_FOUND');
    const { userId } = found;
    const day = dayOf({ serviceDate });
    await this.matching.lock(tx, { routeId, day }, { driverId }, { id: tripId });

    const now = this.clock.now();
    const settings = await this.settings.load(tx);
    const trip = await this.driverTrips.load(tx, tripId);
    // ответ на первое нажатие мог потеряться
    if (trip.driverId === driverId) return false;
    if (trip.driverId !== currentDriverId) throw new AppError('TRIP_CHANGED');
    const departsAt = assignTime(trip, now, settings);
    if (!departsAt) throw new AppError('TRIP_CLOSED');
    const driver = await this.drivers.requireOpen(tx, userId, day);
    // DRV-15
    if (isRider(trip, userId)) throw new AppError('FORBIDDEN');
    const busy = await busyTimes(tx, driverId, settings);
    const free = freeFrom(departsAt, restOf(trip, settings), busy);
    if (free) throw new AppError('TIME_CONFLICT', { freeFrom: free.toISOString() });

    if (currentDriverId) await this.takeAway(tx, tripId, currentDriverId, staffId, reason);
    await this.driverTrips.assign(tx, trip, driver, departsAt, settings, { staffId });
    const { version: mark } = await tx.trip.findUniqueOrThrow({ where: { id: tripId } });
    await this.notifications.toDriver(tx, 'trip_assigned', { tripId, driverId, mark }, true);
    await this.matching.merge(tx, { routeId, day });
    return true;
  }

  /** Прежнему водителю это не отмена. Пассажирам о новом напишет driver_found. */
  private async takeAway(
    tx: Tx,
    tripId: string,
    driverId: string,
    staffId: string,
    reason: string | undefined,
  ): Promise<void> {
    const { userId } = await tx.driver.findUniqueOrThrow({ where: { id: driverId } });
    const { version: mark } = await this.trips.settle(
      tx,
      tripId,
      {
        type: 'driver_replaced',
        actor: `staff:${staffId}`,
        data: { driverId, ...(reason && { reason }) },
      },
      { releaseDriver: true },
    );
    await this.questions.close(tx, { tripId, userId, requestId: null });
    await this.notifications.toDriver(tx, 'trip_reassigned', { tripId, driverId, mark }, true);
  }

  /** CANC-22: вся поездка. */
  async cancel(tx: Tx, tripId: string, staffId: string, reason: string): Promise<boolean> {
    await this.trips.lock(tx, tripId);
    const trip = await tx.trip.findUniqueOrThrow({
      where: { id: tripId },
      include: { requests: { where: { status: { in: [...ACTIVE] } }, select: riderSelect } },
    });
    if (trip.status === 'cancelled') return false;
    if (!isBeforeStart(trip.status)) throw new AppError('TRIP_CLOSED');
    const { driverId, requests } = trip;
    await tx.tripSeat.updateMany({ where: { tripId }, data: VACATED });
    const { version: mark } = await this.trips.change(tx, {
      tripId,
      to: 'cancelled',
      set: { surcharge: 0 },
      requests: requests.map(({ id }) => ({ id, to: 'cancelled_by_service' })),
      event: { type: 'cancelled_by_staff', actor: `staff:${staffId}`, data: { reason } },
    });
    await this.questions.close(tx, {
      OR: [{ tripId }, { requestId: { in: requests.map(({ id }) => id) } }],
    });
    await this.notifications.toRiders(tx, 'cancelled_by_staff', { tripId, mark }, requests);
    if (driverId)
      await this.notifications.toDriver(tx, 'trip_closed', { tripId, driverId, mark }, true);
    return true;
  }

  /** CANC-22: один человек. Остальные едут дальше. */
  async release(tx: Tx, id: string, staffId: string, reason: string): Promise<boolean> {
    const seen = await tx.request.findUnique({ where: { id } });
    if (!seen) throw new AppError('NOT_FOUND');
    const day = { routeId: seen.routeId, day: dayOf(seen) };
    await this.matching.lock(tx, day, undefined, { requests: { some: { id } } });
    const request = await tx.request.findUniqueOrThrow({
      where: { id },
      select: { ...riderSelect, status: true, trip: true },
    });
    const { trip, status } = request;
    if (status === 'cancelled_by_service') return false;
    if (!trip || !isReleasable(status, trip.status)) throw new AppError('TRIP_CLOSED');
    const tripId = trip.id;
    const actor = `staff:${staffId}` as const;
    await this.requests.leave(tx, { id, tripId }, 'cancelled_by_service', actor, reason);
    await this.questions.close(tx, { requestId: id });
    const mark = this.clock.now().getTime();
    await this.notifications.toRiders(tx, 'cancelled_by_staff', { tripId, mark }, [request]);
    // CANC-12
    await this.matching.merge(tx, day);
    return true;
  }
}
