import { Injectable } from '@nestjs/common';
import type { DriverReviews, TripReview } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { lockDriver, lockUser } from '../../common/locks.js';
import type { Prisma, Trip } from '../../generated/prisma/client.js';
import { SettingsService } from '../settings/settings.service.js';
import { isReviewTimeOver } from './review-time.js';

type Tx = Prisma.TransactionClient;
type NewReview = Omit<Prisma.ReviewCreateManyInput, 'tripId' | 'authorId' | 'createdAt'>;

const GOOD = 5;

/** REV-1…REV-5. */
@Injectable()
export class ReviewsService {
  constructor(
    private readonly clock: Clock,
    private readonly settings: SettingsService,
  ) {}

  /** Пассажир оценивает водителя. Вторая оценка первую не меняет. */
  async rateDriver(tx: Tx, userId: string, tripId: string, review: TripReview): Promise<void> {
    const trip = await tx.trip.findFirst({
      // не пришедший и отменивший не ехали: оценивать им нечего
      where: {
        id: tripId,
        requests: { some: { userId, status: { in: ['onboard', 'completed'] } } },
      },
      include: { driver: true },
    });
    if (!trip?.driver) throw new AppError('NOT_FOUND');
    await this.requireOpen(tx, trip);
    const { id: driverId, userId: targetId } = trip.driver;
    // рейтинг считаем по всем оценкам: две сразу не должны потерять одну из них
    await lockDriver(tx, driverId);
    await this.save(tx, trip.id, userId, [{ ...review, targetId }]);
    const { _avg, _count } = await tx.review.aggregate({
      // у этого же человека бывают и оценки как пассажира
      where: { targetId, trip: { driverId } },
      _avg: { stars: true },
      _count: true,
    });
    await tx.driver.update({
      where: { id: driverId },
      data: { rating: rounded(_avg.stars), reviews: _count },
    });
  }

  /** REV-4 */
  async rateRiders(tx: Tx, userId: string, tripId: string, reviews: DriverReviews): Promise<void> {
    const trip = await tx.trip.findFirst({
      where: { id: tripId, driver: { userId } },
      include: {
        requests: { where: { userId: { not: null }, status: { in: ['onboard', 'completed'] } } },
      },
    });
    if (!trip) throw new AppError('NOT_FOUND');
    await this.requireOpen(tx, trip);
    const target = (id: string) => trip.requests.find((one) => one.id === id)?.userId;
    const rows =
      'allGood' in reviews
        ? trip.requests.flatMap(({ userId: targetId }) =>
            targetId ? [{ targetId, stars: GOOD, comment: null }] : [],
          )
        : reviews.riders.map(({ requestId, stars, comment }) => {
            const targetId = target(requestId);
            if (!targetId) throw new AppError('NOT_FOUND');
            return { targetId, stars, comment };
          });
    const people = [...new Set(rows.map(({ targetId }) => targetId))].sort();
    for (const id of people) await lockUser(tx, id);
    await this.save(tx, trip.id, userId, rows);
    for (const targetId of people) {
      const { _avg, _count } = await tx.review.aggregate({
        where: { targetId, trip: { driver: { userId: { not: targetId } } } },
        _avg: { stars: true },
        _count: true,
      });
      await tx.user.update({
        where: { id: targetId },
        data: { passengerRating: rounded(_avg.stars), passengerReviews: _count },
      });
    }
  }

  private async requireOpen(tx: Tx, trip: Trip): Promise<void> {
    if (trip.status !== 'completed') throw new AppError('TRIP_CHANGED');
    if (isReviewTimeOver(trip, this.clock.now(), await this.settings.load(tx)))
      throw new AppError('TRIP_CLOSED');
  }

  private async save(tx: Tx, tripId: string, authorId: string, rows: NewReview[]): Promise<void> {
    const createdAt = this.clock.now();
    await tx.review.createMany({
      data: rows.map((row) => ({ ...row, tripId, authorId, createdAt })),
      skipDuplicates: true,
    });
  }
}

/** В базе два знака. */
const rounded = (stars: number | null) => stars && Math.round(stars * 100) / 100;
