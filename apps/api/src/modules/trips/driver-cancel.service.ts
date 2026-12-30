import { Injectable } from '@nestjs/common';
import type { CancelTrip, TripCancel } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { CancelReason } from '../../generated/prisma/enums.js';
import { DriverBlocksService } from '../drivers/driver-blocks.service.js';
import { NotificationsService, riderSelect } from '../notifications/notifications.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { MatchingService } from './matching.service.js';
import { dayOf } from './minutes.js';
import { ACTIVE } from './statuses.js';
import { type TripEventInput, TripsService } from './trips.service.js';

type Tx = Prisma.TransactionClient;

const include = {
  requests: { where: { status: { in: [...ACTIVE] } }, select: { id: true } },
} satisfies Prisma.TripInclude;
type Row = Prisma.TripGetPayload<{ include: typeof include }>;

/** Водитель отказался от взятой поездки или промолчал: CANC-7, CANC-8, CANC-9. */
@Injectable()
export class DriverCancelService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly trips: TripsService,
    private readonly matching: MatchingService,
    private readonly blocks: DriverBlocksService,
    private readonly questions: QuestionsService,
    private readonly notifications: NotificationsService,
  ) {}

  async preview(userId: string, tripId: string): Promise<TripCancel> {
    const driver = await this.prisma.driver.findUnique({ where: { userId } });
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, include });
    if (!driver || trip?.driverId !== driver.id) throw new AppError('NOT_FOUND');
    this.requireOpen(trip);
    if (trip.requests.length > 0) return this.blocks.preview(this.prisma, driver);
    return { ...(await this.blocks.current(this.prisma, driver)), number: null };
  }

  async cancel(tx: Tx, userId: string, tripId: string, input: CancelTrip): Promise<TripCancel> {
    // id водителя, маршрут и день не меняются: прочитать их можно до блокировки
    const driver = await tx.driver.findUnique({ where: { userId } });
    const seen = await tx.trip.findUnique({ where: { id: tripId } });
    if (!driver || !seen) throw new AppError('NOT_FOUND');
    const driverId = driver.id;
    const day = { routeId: seen.routeId, day: dayOf(seen) };
    await this.matching.lock(tx, day, { driverId }, { id: tripId });

    const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId }, include });
    if (trip.driverId !== driverId) {
      // ответ на первое нажатие мог потеряться, или срок ответа вышел раньше
      const isDone = await tx.driverCancellation.count({ where: { driverId, tripId } });
      if (!isDone) throw new AppError('NOT_FOUND');
      return this.blocks.current(tx, driver);
    }
    const withoutRiders = async () => ({
      ...(await this.blocks.current(tx, driver)),
      number: null,
    });
    if (trip.status === 'cancelled') return withoutRiders();
    this.requireOpen(trip);
    const actor = `user:${userId}` as const;
    // DRV-19: последний пассажир ушёл, пока водитель выбирал причину
    if (trip.requests.length === 0) {
      await this.trips.change(tx, {
        tripId,
        to: 'cancelled',
        event: { type: 'withdrawn', actor },
      });
      return withoutRiders();
    }
    const result = await this.release(tx, tripId, { ...input, actor });
    await this.questions.close(tx, { tripId, type: 'ride_confirm', userId });
    return result;
  }

  /** Перед этим нужен matching.lock с водителем. Места, время и цена у людей остаются. */
  async release(
    tx: Tx,
    tripId: string,
    {
      reason,
      comment,
      actor,
      isCounted = true,
    }: {
      reason: CancelReason;
      comment?: string | undefined;
      actor: TripEventInput['actor'];
      /** CANC-13: отказ на вопрос «Ехать ли с тремя» в счёт не идёт. */
      isCounted?: boolean;
    },
  ): Promise<TripCancel> {
    const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId } });
    const { driverId } = trip;
    if (!driverId) throw new Error(`Поездка ${tripId} без водителя`);
    const cancellation = { tripId, reason, comment, isCounted };
    const result = await this.blocks.record(tx, driverId, cancellation);
    const { version } = await this.trips.settle(
      tx,
      tripId,
      { type: 'driver_cancelled', actor, data: { driverId, reason } },
      { releaseDriver: true },
    );
    const where = { tripId, status: { in: [...ACTIVE] } };
    const riders = await tx.request.findMany({ where, select: riderSelect });
    await this.notifications.toRiders(tx, 'driver_cancelled', { tripId, mark: version }, riders);
    // отменил сам: результат он видит на экране
    if (reason === 'no_answer')
      await this.notifications.toDriver(tx, 'trip_lost', { tripId, driverId, mark: version }, true);
    await this.matching.merge(tx, { routeId: trip.routeId, day: dayOf(trip) });
    return result;
  }

  /** Время выезда прошло: это уже не отмена, а «не приехал». */
  private requireOpen({ status, departsAt }: Row): void {
    const isOpen = status === 'assigned' || status === 'confirmed';
    if (!isOpen || !departsAt || departsAt <= this.clock.now()) throw new AppError('TRIP_CLOSED');
  }
}
