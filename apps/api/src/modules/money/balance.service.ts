import { Injectable } from '@nestjs/common';
import {
  type BalanceQuery,
  type DriverBalance,
  type LedgerCorrection,
  type LedgerEntryView,
  type LedgerPage,
  type LedgerQuery,
  splitPayment,
} from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { lockDriver } from '../../common/locks.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Driver, Prisma } from '../../generated/prisma/client.js';
import { driverTripInclude, totalOf } from '../trips/driver-trip-view.js';
import { loadRules, rateOn } from './commission.js';
import { staffNames } from './staff-names.js';

type Tx = Prisma.TransactionClient;
const include = { driver: { include: { user: true } } } satisfies Prisma.LedgerEntryInclude;
type EntryRow = Prisma.LedgerEntryGetPayload<{ include: typeof include }>;
const UNFINISHED = { notIn: ['completed', 'cancelled'] } satisfies Prisma.EnumTripStatusFilter;

/** Баланс водителя это сумма строк журнала. Строки только добавляются. */
@Injectable()
export class BalanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  /** COM-5. passengers: сколько заплатили те, кто поехал (COM-4). */
  async charge(
    tx: Tx,
    trip: { id: string; driverId: string; commissionRate: number | null },
    passengers: number,
  ): Promise<void> {
    const { id: tripId, driverId, commissionRate } = trip;
    if (commissionRate === null) throw new Error(`Поездка ${tripId} без ставки`);
    const { commission } = splitPayment(passengers, commissionRate);
    if (commission === 0) return;
    await tx.ledgerEntry.createMany({
      data: {
        ...{ driverId, tripId, type: 'commission', amount: -commission },
        idempotencyKey: `commission:${tripId}`,
        createdAt: this.clock.now(),
      },
      skipDuplicates: true,
    });
  }

  /**
   * COM-7: зовём после того, как поездка уже записана за водителем: так в сумму попадают и она,
   * и все взятые раньше. Не хватило: ошибка отменяет всю транзакцию.
   */
  async requireEnough(tx: Tx, driverId: string, tripId: string): Promise<void> {
    const trips = await tx.trip.findMany({
      where: { driverId, status: UNFINISHED },
      include: driverTripInclude,
    });
    const dues = trips.map((trip) => ({
      id: trip.id,
      due: splitPayment(totalOf(trip), trip.commissionRate ?? 0).commission,
    }));
    // за эту поездку платить нечего: старый долг взять её не мешает
    if (!dues.some(({ id, due }) => id === tripId && due > 0)) return;
    const need = dues.reduce((sum, { due }) => sum + due, 0);
    const balance = await balanceOf(tx, driverId);
    if (balance < need) throw new AppError('LOW_BALANCE', { need, balance });
  }

  of(tx: Tx, driverId: string): Promise<number> {
    return balanceOf(tx, driverId);
  }

  async ofDriver(userId: string, { cursor, limit }: BalanceQuery): Promise<DriverBalance> {
    const driver = await this.prisma.driver.findUnique({ where: { userId } });
    if (!driver || !(await this.isPaying(driver))) return { enabled: false };
    const rows = await this.prisma.ledgerEntry.findMany({
      where: { driverId: driver.id, ...(cursor && { id: { lt: cursor } }) },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    // комментарий сотрудника водителю не показываем: он для своих
    const items = rows.slice(0, limit).map(({ id, type, amount, tripId, createdAt }) => ({
      ...{ id, type, amount, tripId },
      createdAt: createdAt.toISOString(),
    }));
    return {
      enabled: true,
      balance: await balanceOf(this.prisma, driver.id),
      items,
      nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
    };
  }

  async list({ driverId, type, cursor, limit }: LedgerQuery): Promise<LedgerPage> {
    const rows = await this.prisma.ledgerEntry.findMany({
      where: {
        ...(driverId && { driverId }),
        ...(type && { type }),
        ...(cursor && { id: { lt: cursor } }),
      },
      include,
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const items = await this.views(this.prisma, rows.slice(0, limit));
    return {
      items,
      balance: driverId ? await balanceOf(this.prisma, driverId) : null,
      nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
    };
  }

  /** Ошибку исправляем новой строкой: старую база изменить не даст. */
  async correct(
    tx: Tx,
    { driverId, amount, comment }: LedgerCorrection,
    staffId: string,
    key: string,
  ): Promise<LedgerEntryView> {
    // пока водитель берёт поездку, его баланс не меняем
    await lockDriver(tx, driverId);
    if (!(await tx.driver.findUnique({ where: { id: driverId } }))) throw new AppError('NOT_FOUND');
    const row = await tx.ledgerEntry.create({
      data: {
        ...{ driverId, amount, comment, type: 'correction', createdById: staffId },
        idempotencyKey: `correction:${key}`,
        createdAt: this.clock.now(),
      },
      include,
    });
    const [view] = await this.views(tx, [row]);
    if (!view) throw new Error('Поправка не сохранилась');
    return view;
  }

  /** COM-6: есть ли у водителя комиссия хоть где-то, сейчас или в уже взятой поездке. */
  private async isPaying(driver: Driver): Promise<boolean> {
    const now = this.clock.now();
    const [rules, routes, taken] = await Promise.all([
      loadRules(this.prisma, { startsAt: { lte: now } }),
      this.prisma.route.findMany({ where: { isActive: true }, select: { id: true } }),
      this.prisma.trip.count({
        where: { driverId: driver.id, status: UNFINISHED, commissionRate: { gt: 0 } },
      }),
    ]);
    return taken > 0 || routes.some(({ id }) => (rateOn(rules, driver, id, now) ?? 0) > 0);
  }

  private async views(tx: Tx, rows: EntryRow[]): Promise<LedgerEntryView[]> {
    const staffOf = await staffNames(tx, rows);
    return rows.map((row) => {
      const { id, type, amount, tripId, comment, createdAt, driver } = row;
      return {
        ...{ id, type, amount, tripId, comment },
        driver: { id: driver.id, name: driver.user.name, phone: driver.user.phone },
        staff: staffOf(row),
        createdAt: createdAt.toISOString(),
      };
    });
  }
}

async function balanceOf(tx: Tx, driverId: string): Promise<number> {
  const { _sum } = await tx.ledgerEntry.aggregate({ where: { driverId }, _sum: { amount: true } });
  return _sum.amount ?? 0;
}
