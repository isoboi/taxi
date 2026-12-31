import { intersect, type Settings, type Window } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { countedNoShows, daysAfter } from '../../common/penalties.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { toWindow } from './minutes.js';
import { ACTIVE } from './statuses.js';

/**
 * TIME-9, CANC-6. exceptId: меняют эту заявку, новой не будет. Перед этим нужен lockUser или
 * lockPhone: иначе две заявки сразу не увидят друг друга.
 */
export async function checkLimits(
  tx: Prisma.TransactionClient,
  settings: Settings,
  input: {
    /** null: аккаунта нет, заявки ищем по телефону (CALL-3). */
    userId: string | null;
    phone?: string;
    window: Window;
    isForOther: boolean;
    now: Date;
    exceptId?: string;
    /** CALL-2: ограничение за неявки сотруднику не мешает. */
    isByStaff?: boolean;
  },
): Promise<void> {
  const { userId, phone = '' } = input;
  // пока ждали блокировку, аккаунт удалили: новая заявка вернула бы его имя и телефон
  if (userId && (await tx.user.count({ where: { id: userId, deletedAt: null } })) === 0)
    throw new AppError('UNAUTHORIZED');
  if (!input.exceptId && !input.isByStaff && userId) {
    const until = await restrictedUntil(tx, settings, userId, input.now);
    if (until) throw new AppError('PASSENGER_RESTRICTED', { until: until.toISOString() });
  }
  const rows = await tx.request.findMany({
    where: { ...(userId ? { userId } : { riderPhone: phone }), status: { in: [...ACTIVE] } },
    select: { id: true, isForOther: true, windowStart: true, windowEnd: true },
  });
  const active = rows.filter(({ id }) => id !== input.exceptId);
  if (active.length >= settings.max_active_requests) throw new AppError('TOO_MANY_REQUESTS_ACTIVE');
  if (input.isForOther) return;
  const other = active.find(
    // нашли по телефону: едет он сам, даже если записал его кто-то другой
    (row) => !(userId && row.isForOther) && intersect(input.window, toWindow(row)),
  );
  if (other)
    throw new AppError('TIME_CONFLICT', {
      busy: { start: other.windowStart.toISOString(), end: other.windowEnd.toISOString() },
    });
}

/** CANC-6: до какого дня новые заявки только через диспетчера. null: ограничения нет. */
export async function restrictedUntil(
  tx: Prisma.TransactionClient,
  settings: Settings,
  userId: string,
  now: Date,
): Promise<Date | null> {
  const { noshow_limit, noshow_days } = settings;
  const rows = await tx.noShow.findMany({
    where: countedNoShows(userId, settings, now),
    orderBy: { createdAt: 'desc' },
    take: noshow_limit,
  });
  const last = rows[noshow_limit - 1];
  // когда эта выйдет из счёта, неявок станет меньше предела
  return last ? daysAfter(last.createdAt, noshow_days) : null;
}
