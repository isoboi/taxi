import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../common/clock.js';
import { eachSafely } from '../../common/each.js';
import { LiveService } from '../../common/live.service.js';
import { lockSeats } from '../../common/locks.js';
import { PrismaService } from '../../common/prisma.service.js';
import { MatchingService, type ServiceDay } from './matching.service.js';
import { dayOf } from './minutes.js';
import { FREE } from './seat-state.js';
import { TripsService } from './trips.service.js';

/** Работа по времени. Сроки лежат в базе, поэтому перезапуск worker и Redis ничего не теряет. */
@Injectable()
export class TripTimersService {
  private readonly logger = new Logger('Timers');

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly live: LiveService,
    private readonly trips: TripsService,
    private readonly matching: MatchingService,
  ) {}

  /** SEAT-2, SEAT-13: удержание кончилось, открытые экраны узнают об этом сразу. */
  async releaseHolds(): Promise<void> {
    // как в isHeld: в последнюю миллисекунду место ещё держат
    const expired = { status: 'held', holdExpiresAt: { lt: this.clock.now() } } as const;
    const trips = await this.prisma.trip.findMany({ where: { seats: { some: expired } } });
    await eachSafely(this.logger, trips, async (trip) => {
      const isReleased = await this.live.transaction(async (tx) => {
        await lockSeats(tx, [trip.id]);
        // пока ждали, человек мог выбрать место заново или занять его
        const { count } = await tx.tripSeat.updateMany({
          where: { tripId: trip.id, ...expired },
          data: FREE,
        });
        if (count > 0) await this.trips.announce(tx, trip);
        return count > 0;
      });
      // пока место держали, эту группу не объединяли
      if (isReleased) await this.mergeDay({ routeId: trip.routeId, day: dayOf(trip) });
    });
  }

  /** TIME-14: повторный проход, на случай пропущенного события. */
  async mergeAll(): Promise<void> {
    const days = await this.matching.openDays();
    await eachSafely(
      this.logger,
      days.map((one) => ({ ...one, id: `${one.routeId} ${one.day}` })),
      (one) => this.mergeDay(one),
    );
  }

  private async mergeDay(day: ServiceDay): Promise<void> {
    // сначала смотрим без блокировки: почти всегда объединять нечего, а людей она задержала бы
    if (!(await this.matching.canMerge(day))) return;
    await this.live.transaction(async (tx) => {
      await this.matching.lock(tx, day);
      await this.matching.merge(tx, day);
    });
  }
}
