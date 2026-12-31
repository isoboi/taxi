import { Injectable } from '@nestjs/common';
import type { Locations, Track } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { RequestStatus } from '../../generated/prisma/enums.js';
import { arrivesAt, positionOf, trackInclude } from './arrival.js';

type Tx = Prisma.TransactionClient;

/** Кто едет в этой машине. Не пришёл или отменил: следить за ней уже незачем. */
export const RIDING = [
  'driver_found',
  'confirmed',
  'onboard',
  'completed',
] satisfies RequestStatus[];

/** Где машина и когда приедет: SAFE-2, SAFE-4. */
@Injectable()
export class TrackingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  /** SAFE-4: остаётся только то, что снято между «Едем» и «Завершить». */
  async save(tx: Tx, userId: string, tripId: string, { points }: Locations): Promise<void> {
    const trip = await tx.trip.findFirst({ where: { id: tripId, driver: { userId } } });
    if (!trip) throw new AppError('NOT_FOUND');
    const { status, startedAt, completedAt } = trip;
    if (status === 'cancelled') throw new AppError('TRIP_CLOSED');
    // «Едем» ещё не дошло: телефон пришлёт точки снова после него
    if (status !== 'in_progress' && status !== 'completed') throw new AppError('TRIP_CHANGED');
    if (!startedAt) return;
    const now = this.clock.now();
    const kept = points
      // BOARD-9: будущего времени не бывает
      .map(({ lat, lng, at }) => ({ lat, lng, at: new Date(at) > now ? now : new Date(at) }))
      .filter(({ at }) => at >= startedAt && (!completedAt || at <= completedAt));
    await tx.tripLocation.createMany({
      data: kept.map(({ lat, lng, at }) => ({ tripId, lat, lng, recordedAt: at })),
      skipDuplicates: true,
    });
  }

  /** Чужая поездка не отличается от несуществующей. */
  async track(userId: string, tripId: string, withLine: boolean): Promise<Track> {
    const trip = await this.prisma.trip.findFirst({
      where: { id: tripId, requests: { some: { userId, status: { in: RIDING } } } },
      include: trackInclude,
    });
    if (!trip) throw new AppError('NOT_FOUND');
    const now = this.clock.now();
    return {
      status: trip.status,
      position: positionOf(trip),
      arrivesAt: arrivesAt(trip, now)?.toISOString() ?? null,
      polyline: withLine ? trip.route.polyline : null,
      now: now.toISOString(),
    };
  }
}
