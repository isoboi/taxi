import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { AttentionTaken, CaseQuery, Sos, SosEntry, SosPage, SosSent } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { DutyService } from '../../common/duty.service.js';
import { alertDuty } from '../../common/error-reports.js';
import { lockUser } from '../../common/locks.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma, Staff } from '../../generated/prisma/client.js';
import { toRouteEnd } from '../catalog/route-end.js';
import { SettingsService } from '../settings/settings.service.js';

type Tx = Prisma.TransactionClient;

const include = {
  user: true,
  trip: {
    include: {
      route: { include: { fromCity: true, toCity: true } },
      fromPlace: true,
      toPlace: true,
      driver: { include: { user: true } },
      vehicle: true,
    },
  },
} satisfies Prisma.SosEventInclude;
type SosRow = Prisma.SosEventGetPayload<{ include: typeof include }>;

/** SAFE-1, SAFE-7. */
@Injectable()
export class SosService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly duty: DutyService,
  ) {}

  onModuleInit(): void {
    this.duty.watch(() => this.checkTaken());
  }

  async send(tx: Tx, userId: string, { tripId, lat, lng }: Sos): Promise<SosSent> {
    // человек жмёт несколько раз подряд: случай у диспетчера всё равно один
    await lockUser(tx, userId);
    const known = tripId && (await this.isInTrip(tx, userId, tripId)) ? tripId : null;
    const data = {
      ...(known && { tripId: known }),
      ...(lat !== null && lng !== null && { lat, lng }),
    };
    const open = await tx.sosEvent.findFirst({ where: { userId, status: { not: 'resolved' } } });
    const { id } = open
      ? await tx.sosEvent.update({ where: { id: open.id }, data })
      : await tx.sosEvent.create({ data: { ...data, userId, createdAt: this.clock.now() } });
    return { id };
  }

  /** Для «Требует внимания»: все нерешённые. */
  async attention(): Promise<SosEntry[]> {
    const rows = await this.prisma.sosEvent.findMany({
      where: { status: { not: 'resolved' } },
      include,
    });
    return this.toEntries(rows);
  }

  async list({ status, cursor, limit }: CaseQuery): Promise<SosPage> {
    const rows = await this.prisma.sosEvent.findMany({
      where: { ...(status && { status }), ...(cursor && { id: { lt: cursor } }) },
      include,
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const items = await this.toEntries(rows.slice(0, limit));
    return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
  }

  /** ATT-2 */
  async take(tx: Tx, id: string, staffId: string): Promise<AttentionTaken & { isNew: boolean }> {
    const { count } = await tx.sosEvent.updateMany({
      where: { id, status: 'open' },
      data: { status: 'in_work', assigneeId: staffId },
    });
    const row = await tx.sosEvent.findUnique({ where: { id } });
    if (!row || row.status === 'resolved') throw new AppError('NOT_FOUND');
    const names = await this.names([row], tx);
    return { assignee: names(row), isNew: count > 0 };
  }

  /** ATT-2. Ответ: был ли у случая ответственный. */
  async release(tx: Tx, id: string, staff: Pick<Staff, 'id' | 'role'>): Promise<boolean> {
    const { count } = await tx.sosEvent.updateMany({
      where: { id, status: 'in_work', ...(staff.role !== 'admin' && { assigneeId: staff.id }) },
      data: { status: 'open', assigneeId: null },
    });
    if (count === 0 && (await tx.sosEvent.count({ where: { id, status: 'in_work' } })) > 0)
      throw new AppError('FORBIDDEN');
    return count > 0;
  }

  /** isNew: решили именно сейчас. Повтор не меняет первое решение. */
  async resolve(
    tx: Tx,
    id: string,
    staffId: string,
    resolution: string,
  ): Promise<{ entry: SosEntry; isNew: boolean }> {
    const { count } = await tx.sosEvent.updateMany({
      where: { id, status: { not: 'resolved' } },
      data: { status: 'resolved', resolution, assigneeId: staffId },
    });
    const row = await tx.sosEvent.findUnique({ where: { id }, include });
    const [entry] = row ? await this.toEntries([row], tx) : [];
    if (!entry) throw new AppError('NOT_FOUND');
    return { entry, isNew: count > 0 };
  }

  /** SAFE-8: сигнал сохранился, но его никто не увидел. */
  private async checkTaken(): Promise<void> {
    const { sos_alert_after_min } = await this.settings.load();
    const createdAt = { lte: new Date(this.clock.now().getTime() - sos_alert_after_min * 60_000) };
    const lost = await this.prisma.sosEvent.findFirst({
      where: { status: 'open', createdAt },
      select: { id: true },
    });
    if (lost) alertDuty('sos', 'SOS никто не взял в работу');
  }

  private async isInTrip(tx: Tx, userId: string, id: string): Promise<boolean> {
    const count = await tx.trip.count({
      where: {
        id,
        OR: [
          { driver: { userId } },
          {
            requests: {
              some: {
                userId,
                status: { notIn: ['cancelled_by_passenger', 'cancelled_by_service'] },
              },
            },
          },
        ],
      },
    });
    return count > 0;
  }

  private async toEntries(rows: SosRow[], tx: Tx = this.prisma): Promise<SosEntry[]> {
    const names = await this.names(rows, tx);
    return rows.map((row) => {
      const { id, trip, user, lat, lng, status, resolution } = row;
      const driver = trip?.driver;
      return {
        type: 'sos',
        id,
        assignee: names(row),
        createdAt: row.createdAt.toISOString(),
        position: lat !== null && lng !== null ? { lat, lng } : null,
        person: { name: user.name, phone: user.phone, isDriver: driver?.userId === user.id },
        tripId: trip?.id ?? null,
        from: trip && toRouteEnd(trip.route.fromCity, trip.fromPlace),
        to: trip && toRouteEnd(trip.route.toCity, trip.toPlace),
        departsAt: trip?.departsAt?.toISOString() ?? null,
        driver: driver ? { id: driver.id, name: driver.user.name, phone: driver.user.phone } : null,
        plate: trip?.vehicle?.plate ?? null,
        status,
        resolution,
      };
    });
  }

  private async names(rows: { assigneeId: string | null }[], tx: Tx) {
    const ids = rows.flatMap(({ assigneeId }) => assigneeId ?? []);
    const staff = await tx.staff.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });
    return ({ assigneeId }: { assigneeId: string | null }) =>
      staff.find(({ id }) => id === assigneeId) ?? null;
  }
}
