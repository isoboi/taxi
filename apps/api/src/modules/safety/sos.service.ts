import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { AttentionTaken, CaseQuery, Sos, SosEntry, SosPage, SosSent } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { DutyService } from '../../common/duty.service.js';
import { alertDuty } from '../../common/error-reports.js';
import { LiveService } from '../../common/live.service.js';
import { lockUser } from '../../common/locks.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma, Staff } from '../../generated/prisma/client.js';
import { SettingsService } from '../settings/settings.service.js';
import {
  assigneesOf,
  caseTripInclude,
  releaseCase,
  resolveCase,
  takeCase,
  toCaseTrip,
} from './cases.js';

type Tx = Prisma.TransactionClient;

const include = {
  user: true,
  trip: { include: caseTripInclude },
} satisfies Prisma.SosEventInclude;
type SosRow = Prisma.SosEventGetPayload<{ include: typeof include }>;

const NO_TRIP = {
  tripId: null,
  from: null,
  to: null,
  departsAt: null,
  driver: null,
  plate: null,
};

/** SAFE-1, SAFE-7. */
@Injectable()
export class SosService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly duty: DutyService,
    private readonly live: LiveService,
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
    // SAFE-1: диспетчер узнаёт сразу. Нажали ещё раз: место могло измениться
    if (open) this.live.toStaff(tx, 'attention.changed', {});
    else this.live.toStaff(tx, 'sos.created', { id });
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
    const isNew = await takeCase(tx.sosEvent, id, staffId);
    const row = await tx.sosEvent.findUniqueOrThrow({ where: { id } });
    return { assignee: (await assigneesOf([row], tx))(row), isNew };
  }

  /** ATT-2. Ответ: был ли у случая ответственный. */
  release(tx: Tx, id: string, staff: Pick<Staff, 'id' | 'role'>): Promise<boolean> {
    return releaseCase(tx.sosEvent, id, staff);
  }

  /** isNew: решили именно сейчас. Повтор не меняет первое решение. */
  async resolve(
    tx: Tx,
    id: string,
    staffId: string,
    resolution: string,
  ): Promise<{ entry: SosEntry; isNew: boolean }> {
    const isNew = await resolveCase(tx.sosEvent, id, staffId, resolution);
    if (isNew) this.live.toStaff(tx, 'attention.changed', {});
    const row = await tx.sosEvent.findUnique({ where: { id }, include });
    const [entry] = row ? await this.toEntries([row], tx) : [];
    if (!entry) throw new AppError('NOT_FOUND');
    return { entry, isNew };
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
    const assignee = await assigneesOf(rows, tx);
    return rows.map((row) => {
      const { id, trip, user, lat, lng, status, resolution } = row;
      return {
        type: 'sos',
        id,
        assignee: assignee(row),
        createdAt: row.createdAt.toISOString(),
        position: lat !== null && lng !== null ? { lat, lng } : null,
        person: { name: user.name, phone: user.phone, isDriver: trip?.driver?.userId === user.id },
        ...(trip ? toCaseTrip(trip) : NO_TRIP),
        status,
        resolution,
      };
    });
  }
}
