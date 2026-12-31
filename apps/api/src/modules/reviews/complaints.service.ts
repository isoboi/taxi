import { Injectable } from '@nestjs/common';
import type {
  CaseChange,
  CaseQuery,
  ComplaintEntry,
  ComplaintPage,
  ComplaintSent,
} from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { LiveService } from '../../common/live.service.js';
import { lockUser } from '../../common/locks.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma, Staff } from '../../generated/prisma/client.js';
import {
  assigneesOf,
  caseTripInclude,
  releaseCase,
  resolveCase,
  takeCase,
  toCaseTrip,
} from '../safety/cases.js';
import { SettingsService } from '../settings/settings.service.js';
import { isReviewTimeOver } from './review-time.js';

type Tx = Prisma.TransactionClient;
const include = {
  author: true,
  trip: { include: caseTripInclude },
} satisfies Prisma.ComplaintInclude;
type ComplaintRow = Prisma.ComplaintGetPayload<{ include: typeof include }>;

/** REV-6 */
@Injectable()
export class ComplaintsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly live: LiveService,
  ) {}

  async send(tx: Tx, authorId: string, tripId: string, text: string): Promise<ComplaintSent> {
    await lockUser(tx, authorId);
    const trip = await tx.trip.findFirst({
      where: {
        id: tripId,
        OR: [
          { driver: { userId: authorId } },
          // не пришедший тоже может: вдруг отметка неверная
          { requests: { some: { userId: authorId, status: { not: 'cancelled_by_passenger' } } } },
        ],
      },
    });
    if (!trip) throw new AppError('NOT_FOUND');
    if (!trip.driverId) throw new AppError('TRIP_CHANGED');
    if (isReviewTimeOver(trip, this.clock.now(), await this.settings.load(tx)))
      throw new AppError('TRIP_CLOSED');
    // ответ потерялся, и человек отправил то же самое ещё раз
    const same = { tripId, authorId, text, status: { not: 'resolved' } } as const;
    const { id } =
      (await tx.complaint.findFirst({ where: same })) ??
      (await tx.complaint.create({
        data: { tripId, authorId, text, createdAt: this.clock.now() },
      }));
    this.live.toStaff(tx, 'attention.changed', {});
    return { id };
  }

  async list({ status, cursor, limit }: CaseQuery): Promise<ComplaintPage> {
    const rows = await this.prisma.complaint.findMany({
      where: { ...(status && { status }), ...(cursor && { id: { lt: cursor } }) },
      include,
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const items = await this.toEntries(rows.slice(0, limit), this.prisma);
    return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
  }

  /** isNew: изменилось именно сейчас. */
  async change(
    tx: Tx,
    id: string,
    staff: Pick<Staff, 'id' | 'role'>,
    change: CaseChange,
  ): Promise<{ entry: ComplaintEntry; isNew: boolean }> {
    const isNew =
      change.status === 'in_work'
        ? await takeCase(tx.complaint, id, staff.id)
        : change.status === 'open'
          ? await releaseCase(tx.complaint, id, staff)
          : await resolveCase(tx.complaint, id, staff.id, change.resolution);
    if (isNew) this.live.toStaff(tx, 'attention.changed', {});
    const row = await tx.complaint.findUnique({ where: { id }, include });
    const [entry] = row ? await this.toEntries([row], tx) : [];
    if (!entry) throw new AppError('NOT_FOUND');
    return { entry, isNew };
  }

  private async toEntries(rows: ComplaintRow[], tx: Tx): Promise<ComplaintEntry[]> {
    const assignee = await assigneesOf(rows, tx);
    return rows.map((row) => {
      const { id, author, trip, text, status, resolution, createdAt } = row;
      const isDriver = trip.driver?.userId === author.id;
      return {
        id,
        assignee: assignee(row),
        createdAt: createdAt.toISOString(),
        text,
        person: { name: author.name, phone: author.phone, isDriver },
        ...toCaseTrip(trip),
        status,
        resolution,
      };
    });
  }
}
