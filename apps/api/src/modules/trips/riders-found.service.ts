import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { DriverCarService } from './driver-car.service.js';
import { MINUTE_MS } from './minutes.js';

const toldSchema = z.object({ requests: z.array(z.string()) });

/** DRV-5: «Нашли пассажиров» водителю «Моей машины». Проверяет worker раз в минуту. */
@Injectable()
export class RidersFoundService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly cars: DriverCarService,
    private readonly notifications: NotificationsService,
  ) {}

  async check(): Promise<void> {
    const now = this.clock.now();
    const { riders_found_gap_min } = await this.settings.load();
    const cars = await this.prisma.trip.findMany({
      where: {
        isDriverCar: true,
        status: { in: ['assigned', 'confirmed'] },
        departsAt: { gt: now },
        seats: { some: { status: 'free' } },
      },
      select: { id: true, driver: { select: { user: true } } },
    });
    for (const { id: tripId, driver } of cars) {
      if (!driver) continue;
      const told = await this.prisma.notification.findMany({
        where: { dedupeKey: { startsWith: `riders_found:${tripId}:` } },
        orderBy: { createdAt: 'desc' },
      });
      const last = told[0]?.createdAt.getTime() ?? 0;
      if (now.getTime() - last < riders_found_gap_min * MINUTE_MS) continue;
      const known = new Set(told.flatMap(({ params }) => toldSchema.parse(params).requests));
      const found = (await this.offers(driver.user.id, tripId)).filter(
        ({ requestId }) => !known.has(requestId),
      );
      if (found.length === 0) continue;
      await this.notifications.ridersFound(this.prisma, {
        tripId,
        userId: driver.user.id,
        language: driver.user.language,
        requests: found.map(({ requestId }) => requestId),
        count: found.reduce((sum, { seats }) => sum + seats.length, 0),
      });
    }
  }

  private async offers(userId: string, tripId: string) {
    try {
      return (await this.cars.offers(userId, tripId)).items;
    } catch (error) {
      // документ закончился или водитель заблокирован: новых людей ему сейчас нельзя
      if (error instanceof AppError) return [];
      throw error;
    }
  }
}
