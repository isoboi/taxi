import { intersect, type Settings, type Window } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { toWindow } from './minutes.js';
import { ACTIVE } from './statuses.js';

/** TIME-9. Перед этим нужен lockUser: иначе две заявки сразу не увидят друг друга. */
export async function checkLimits(
  tx: Prisma.TransactionClient,
  settings: Settings,
  input: { userId: string; window: Window; isForOther: boolean; exceptId?: string },
): Promise<void> {
  const rows = await tx.request.findMany({
    where: { userId: input.userId, status: { in: [...ACTIVE] } },
    select: { id: true, isForOther: true, windowStart: true, windowEnd: true },
  });
  const active = rows.filter(({ id }) => id !== input.exceptId);
  if (active.length >= settings.max_active_requests) throw new AppError('TOO_MANY_REQUESTS_ACTIVE');
  if (input.isForOther) return;
  const other = active.find((row) => !row.isForOther && intersect(input.window, toWindow(row)));
  if (other)
    throw new AppError('TIME_CONFLICT', {
      busy: { start: other.windowStart.toISOString(), end: other.windowEnd.toISOString() },
    });
}
