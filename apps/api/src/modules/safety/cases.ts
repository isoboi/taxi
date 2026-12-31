import { AppError } from '../../common/app-error.js';
import type { Prisma, Staff } from '../../generated/prisma/client.js';
import type { CaseStatus } from '../../generated/prisma/enums.js';
import { toRouteEnd } from '../catalog/route-end.js';

type Tx = Prisma.TransactionClient;

/** Общее у SOS и жалобы: кто взял, чем закончилось, какая поездка. */
interface CaseTable {
  updateMany(args: {
    where: { id: string; status: CaseStatus | { not: CaseStatus }; assigneeId?: string };
    data: { status: CaseStatus; assigneeId: string | null; resolution?: string };
  }): PromiseLike<{ count: number }>;
  findUnique(args: { where: { id: string } }): PromiseLike<{ status: CaseStatus } | null>;
}

/** ATT-2: кто первый, того и случай. Ответ: взяли именно сейчас. */
export async function takeCase(table: CaseTable, id: string, staffId: string): Promise<boolean> {
  const { count } = await table.updateMany({
    where: { id, status: 'open' },
    data: { status: 'in_work', assigneeId: staffId },
  });
  const row = await table.findUnique({ where: { id } });
  if (!row || row.status === 'resolved') throw new AppError('NOT_FOUND');
  return count > 0;
}

/** ATT-2. Ответ: был ли у случая ответственный. */
export async function releaseCase(
  table: CaseTable,
  id: string,
  { id: staffId, role }: Pick<Staff, 'id' | 'role'>,
): Promise<boolean> {
  const { count } = await table.updateMany({
    where: { id, status: 'in_work', ...(role !== 'admin' && { assigneeId: staffId }) },
    data: { status: 'open', assigneeId: null },
  });
  if (count === 0 && (await table.findUnique({ where: { id } }))?.status === 'in_work')
    throw new AppError('FORBIDDEN');
  return count > 0;
}

/** Повтор не меняет первое решение. Ответ: решили именно сейчас. */
export async function resolveCase(
  table: CaseTable,
  id: string,
  staffId: string,
  resolution: string,
): Promise<boolean> {
  const { count } = await table.updateMany({
    where: { id, status: { not: 'resolved' } },
    data: { status: 'resolved', resolution, assigneeId: staffId },
  });
  return count > 0;
}

export const caseTripInclude = {
  route: { include: { fromCity: true, toCity: true } },
  fromPlace: true,
  toPlace: true,
  driver: { include: { user: true } },
  vehicle: true,
} satisfies Prisma.TripInclude;
type CaseTrip = Prisma.TripGetPayload<{ include: typeof caseTripInclude }>;

export function toCaseTrip(trip: CaseTrip) {
  const { route, fromPlace, toPlace, driver, vehicle, departsAt } = trip;
  return {
    tripId: trip.id,
    from: toRouteEnd(route.fromCity, fromPlace),
    to: toRouteEnd(route.toCity, toPlace),
    departsAt: departsAt?.toISOString() ?? null,
    driver: driver ? { id: driver.id, name: driver.user.name, phone: driver.user.phone } : null,
    plate: vehicle?.plate ?? null,
  };
}

export async function assigneesOf(rows: { assigneeId: string | null }[], tx: Tx) {
  const ids = rows.flatMap(({ assigneeId }) => assigneeId ?? []);
  const staff = await tx.staff.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true },
  });
  return ({ assigneeId }: { assigneeId: string | null }) =>
    staff.find(({ id }) => id === assigneeId) ?? null;
}
