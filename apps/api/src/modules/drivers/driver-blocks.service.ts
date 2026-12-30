import { Injectable } from '@nestjs/common';
import type { Blocks, Cancellations, Settings, TripCancel } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { lockDriver } from '../../common/locks.js';
import { countedCancellations, daysAfter } from '../../common/penalties.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Driver, Prisma } from '../../generated/prisma/client.js';
import type { CancelReason } from '../../generated/prisma/enums.js';
import { toRouteEnd } from '../catalog/route-end.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SettingsService } from '../settings/settings.service.js';

type Tx = Prisma.TransactionClient;

const include = {
  trip: {
    include: {
      route: { include: { fromCity: true, toCity: true } },
      fromPlace: true,
      toPlace: true,
    },
  },
} satisfies Prisma.DriverCancellationInclude;
type Row = Prisma.DriverCancellationGetPayload<{ include: typeof include }>;

const active = (now: Date) => ({ liftedAt: null, startsAt: { lte: now }, endsAt: { gt: now } });

/** Счёт отмен и блокировка водителя: CANC-8, CANC-10, CANC-11. */
@Injectable()
export class DriverBlocksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Что будет, если отменить сейчас. */
  async preview(tx: Tx, driver: Driver): Promise<TripCancel & { number: number }> {
    const now = this.clock.now();
    const settings = await this.settings.load(tx);
    const number = (await this.count(tx, driver, settings, now)) + 1;
    const block = await tx.driverBlock.findFirst({
      where: { driverId: driver.id, ...active(now) },
    });
    // CANC-16: отказался ещё раз во время блокировки, срок считаем заново
    const isBlocked = block !== null || number >= settings.cancel_limit;
    return {
      number,
      blockedUntil: isBlocked ? daysAfter(now, settings.block_days).toISOString() : null,
    };
  }

  /** Записывает отмену. Перед этим нужен lockDriver: иначе две отмены сразу не увидят друг друга. */
  async record(
    tx: Tx,
    driverId: string,
    cancellation: {
      tripId: string;
      reason: CancelReason;
      comment?: string | undefined;
      isCounted: boolean;
    },
  ): Promise<TripCancel> {
    const now = this.clock.now();
    const driver = await tx.driver.findUniqueOrThrow({ where: { id: driverId } });
    const result = await this.preview(tx, driver);
    const { comment = null, isCounted, ...rest } = cancellation;
    await tx.driverCancellation.create({
      data: { ...rest, driverId, comment, isCounted, createdAt: now },
    });
    if (!isCounted) return this.current(tx, driver);
    if (!result.blockedUntil) return result;
    const endsAt = new Date(result.blockedUntil);
    const { count } = await tx.driverBlock.updateMany({
      where: { driverId, ...active(now) },
      data: { endsAt },
    });
    if (count === 0)
      await tx.driverBlock.create({
        data: { driverId, reason: 'cancel_limit', startsAt: now, endsAt },
      });
    await this.notifications.toDriver(
      tx,
      'driver_blocked',
      { driverId, mark: now.getTime() },
      true,
    );
    return result;
  }

  /** Повтор отмены: что получилось в первый раз. */
  async current(tx: Tx, driver: Driver): Promise<TripCancel & { number: number }> {
    const now = this.clock.now();
    const block = await tx.driverBlock.findFirst({
      where: { driverId: driver.id, ...active(now) },
      orderBy: { endsAt: 'desc' },
    });
    return {
      number: await this.count(tx, driver, await this.settings.load(tx), now),
      blockedUntil: block?.endsAt.toISOString() ?? null,
    };
  }

  async history(userId: string): Promise<Cancellations> {
    const driver = await this.prisma.driver.findUnique({ where: { userId } });
    if (!driver) return { items: [] };
    const rows = await this.prisma.driverCancellation.findMany({
      where: countedCancellations(driver, await this.settings.load(), this.clock.now()),
      include,
      orderBy: { createdAt: 'desc' },
    });
    return { items: rows.map(toView) };
  }

  async adminList(): Promise<Blocks> {
    const now = this.clock.now();
    const settings = await this.settings.load();
    const since = { gt: daysAfter(now, -settings.cancel_days) };
    const drivers = await this.prisma.driver.findMany({
      where: {
        user: { deletedAt: null },
        OR: [{ blocks: { some: active(now) } }, { cancellations: { some: { createdAt: since } } }],
      },
      include: {
        user: true,
        blocks: { where: active(now), orderBy: { endsAt: 'desc' } },
        cancellations: { where: { createdAt: since }, include, orderBy: { createdAt: 'desc' } },
      },
    });
    const items = drivers.map(({ id, user, blocks: [block], cancelsCountFrom, cancellations }) => {
      const rows = cancellations.map((row) => ({
        ...toView(row),
        isCounted: row.isCounted && (!cancelsCountFrom || row.createdAt > cancelsCountFrom),
      }));
      return {
        driverId: id,
        name: user.name,
        phone: user.phone,
        block: block
          ? {
              id: block.id,
              startsAt: block.startsAt.toISOString(),
              endsAt: block.endsAt.toISOString(),
            }
          : null,
        count: rows.filter(({ isCounted }) => isCounted).length,
        cancellations: rows,
      };
    });
    return {
      items: items
        .filter(({ block, count }) => block || (count > 0 && count >= settings.cancel_limit - 1))
        // заблокированные сверху, кого откроют раньше, тот первый
        .sort((a, b) => (a.block?.endsAt ?? '9999').localeCompare(b.block?.endsAt ?? '9999')),
    };
  }

  /** CANC-11. Ответ: чью блокировку сняли, null: её уже сняли раньше. */
  async lift(tx: Tx, id: string, staffId: string, reason: string): Promise<string | null> {
    const found = await tx.driverBlock.findUnique({ where: { id } });
    if (!found) throw new AppError('NOT_FOUND');
    const { driverId } = found;
    await lockDriver(tx, driverId);
    const now = this.clock.now();
    const { count } = await tx.driverBlock.updateMany({
      where: { id, ...active(now) },
      data: { liftedAt: now, liftedById: staffId, liftReason: reason },
    });
    if (count === 0) return null;
    await tx.driver.update({ where: { id: driverId }, data: { cancelsCountFrom: now } });
    await this.notifications.toDriver(
      tx,
      'driver_unblocked',
      { driverId, mark: now.getTime() },
      true,
    );
    return driverId;
  }

  private count(tx: Tx, driver: Driver, settings: Settings, now: Date): Promise<number> {
    return tx.driverCancellation.count({ where: countedCancellations(driver, settings, now) });
  }
}

const toView = ({ reason, comment, createdAt, trip }: Row) => ({
  reason,
  comment,
  createdAt: createdAt.toISOString(),
  from: toRouteEnd(trip.route.fromCity, trip.fromPlace),
  to: toRouteEnd(trip.route.toCity, trip.toPlace),
  departsAt: trip.departsAt?.toISOString() ?? null,
});
