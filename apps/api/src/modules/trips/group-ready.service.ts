import { Injectable } from '@nestjs/common';
import { atDushanbe, serviceDay } from '@taxi/shared';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import { closedBy, driverInclude, isValidOn } from '../drivers/driver-view.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { busyTimes, freeFrom, restOf } from './driver-schedule.js';
import { driverTripInclude, groupDeparture, peopleOf } from './driver-trip-view.js';
import { isRider } from './driver-trips.service.js';
import { dayOf } from './minutes.js';

/** DRV-18: «Группа собрана» водителям, которые могут её взять. Проверяет worker раз в минуту. */
@Injectable()
export class GroupReadyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
  ) {}

  async check(): Promise<void> {
    const now = this.clock.now();
    const settings = await this.settings.load();
    const today = serviceDay(now);
    const trips = await this.prisma.trip.findMany({
      where: { status: { in: ['gathering', 'full'] }, serviceDate: { gte: new Date(today) } },
      include: driverTripInclude,
    });
    const groups = trips
      .flatMap((trip) => {
        const departsAt = groupDeparture(trip, now, settings);
        return departsAt && peopleOf(trip) >= settings.group_min_people
          ? [{ trip, departsAt }]
          : [];
      })
      // лимит на день общий: ближайшие важнее
      .sort((a, b) => a.departsAt.getTime() - b.departsAt.getTime());
    if (groups.length === 0) return;

    const drivers = await this.prisma.driver.findMany({
      where: {
        status: 'approved',
        user: {
          deletedAt: null,
          // отправлять некуда: лимит на это не тратим
          devices: { some: { app: 'driver', pushEnabled: true } },
        },
      },
      include: { ...driverInclude, user: true, mutedRoutes: true },
    });
    const open = drivers.filter((driver) => closedBy(driver, now) === null);
    const tripIds = groups.map(({ trip }) => trip.id);
    const [told, refused, counts] = await Promise.all([
      this.prisma.notification.findMany({
        where: { type: 'group_ready', userId: { in: open.map(({ userId }) => userId) } },
        select: { dedupeKey: true },
      }),
      this.prisma.driverCancellation.findMany({
        where: { tripId: { in: tripIds } },
        select: { driverId: true, tripId: true },
      }),
      this.prisma.notification.groupBy({
        by: ['userId'],
        where: {
          type: 'group_ready',
          createdAt: { gte: atDushanbe(today, 0) },
          // не дошло: водитель его не видел
          status: { notIn: ['skipped', 'failed'] },
        },
        _count: true,
      }),
    ]);
    const known = new Set(told.map(({ dedupeKey }) => dedupeKey));
    const left = new Set(refused.map(({ driverId, tripId }) => `${driverId} ${tripId}`));

    for (const driver of open) {
      const { id: driverId, userId, user, mutedRoutes } = driver;
      let rest =
        settings.group_ready_per_day - (counts.find((one) => one.userId === userId)?._count ?? 0);
      const suitable = groups.filter(
        ({ trip }) =>
          !known.has(this.notifications.groupReadyKey(trip.id, driverId)) &&
          !left.has(`${driverId} ${trip.id}`) &&
          !mutedRoutes.some(({ routeId }) => routeId === trip.routeId) &&
          // DRV-15
          !isRider(trip, userId) &&
          // DOC-1
          isValidOn(driver, dayOf(trip)),
      );
      if (rest <= 0 || suitable.length === 0) continue;
      // DRV-9
      const busy = await busyTimes(this.prisma, driverId, settings);
      for (const { trip, departsAt } of suitable) {
        if (rest <= 0) break;
        if (freeFrom(departsAt, restOf(trip, settings), busy)) continue;
        const { language } = user;
        await this.notifications.groupReady(this.prisma, {
          tripId: trip.id,
          driverId,
          userId,
          language,
        });
        rest--;
      }
    }
  }
}
