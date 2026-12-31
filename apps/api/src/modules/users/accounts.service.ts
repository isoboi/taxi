import { Injectable } from '@nestjs/common';
import type { FoundUser, KeepReason } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { LiveService, userRoom } from '../../common/live.service.js';
import { lockDriver, lockPhone, lockUser } from '../../common/locks.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { FileStorage } from '../files/file-storage.js';
import { BalanceService } from '../money/balance.service.js';
import { ACTIVE } from '../trips/statuses.js';

type Tx = Prisma.TransactionClient;
interface Account {
  id: string;
  phone: string | null;
  driver: { id: string } | null;
}
const include = { driver: { select: { id: true } } } satisfies Prisma.UserInclude;
const UNFINISHED = { notIn: ['completed', 'cancelled'] } satisfies Prisma.EnumTripStatusFilter;
/** Вместо имени: на экранах прошлых поездок оно ещё нужно, а язык у них разный. */
const NOBODY = '—';

/** REG-5: удаление аккаунта. Строки поездок и денег остаются, человека в них больше нет. */
@Injectable()
export class AccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly live: LiveService,
    private readonly balance: BalanceService,
    private readonly storage: FileStorage,
  ) {}

  async find(phone: string): Promise<FoundUser> {
    const user = await this.prisma.user.findUnique({ where: { phone }, include });
    if (!user) return { user: null };
    const { id, name, language, createdAt, driver } = user;
    return {
      user: {
        ...{ id, name, phone, language },
        isDriver: driver !== null,
        createdAt: createdAt.toISOString(),
        keepReason: await this.keepReason(this.prisma, user),
      },
    };
  }

  /** record: запись в журнал в той же транзакции. Уже удалён: ничего не делаем. */
  async remove(userId: string, record?: (tx: Tx) => Promise<void>): Promise<void> {
    const files = await this.live.transaction(async (tx) => {
      const seen = await tx.user.findUnique({ where: { id: userId }, include });
      if (!seen) throw new AppError('NOT_FOUND');
      await lockUser(tx, userId);
      // по этому номеру его мог записать и диспетчер
      if (seen.phone) await lockPhone(tx, seen.phone);
      if (seen.driver) await lockDriver(tx, seen.driver.id);
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, include });
      if (user.deletedAt) return null;
      const reason = await this.keepReason(tx, user);
      if (reason) throw new AppError('ACCOUNT_IN_USE', { reason });
      await this.erasePerson(tx, user);
      const unused = user.driver ? await this.eraseDriver(tx, user.driver.id) : [];
      await record?.(tx);
      return unused;
    });
    // связь закрываем и файлы удаляем только после сохранения: отменённое не вернуть
    this.live.disconnect(userRoom(userId));
    for (const key of files ?? []) await this.storage.remove(key);
  }

  private async keepReason(tx: Tx, { id, phone, driver }: Account): Promise<KeepReason | null> {
    const trips = await tx.request.count({
      where: {
        OR: [{ userId: id }, ...(phone ? [{ riderPhone: phone }] : [])],
        AND: {
          OR: [
            { status: { in: [...ACTIVE] } },
            // отметили «Не пришёл», а человек может быть в машине (BOARD-4)
            { status: 'no_show', trip: { status: UNFINISHED } },
          ],
        },
      },
    });
    if (trips > 0) return 'trip';
    if (driver && (await tx.trip.count({ where: { driverId: driver.id, status: UNFINISHED } })) > 0)
      return 'trip';
    if ((await tx.sosEvent.count({ where: { userId: id, status: { not: 'resolved' } } })) > 0)
      return 'sos';
    const balance = driver ? await this.balance.of(tx, driver.id) : 0;
    return balance < 0 ? 'debt' : balance > 0 ? 'balance' : null;
  }

  private async erasePerson(tx: Tx, { id: userId, phone }: Account): Promise<void> {
    const now = this.clock.now();
    await tx.user.update({
      where: { id: userId },
      data: { name: NOBODY, phone: null, deletedAt: now },
    });
    await tx.device.deleteMany({ where: { userId } });
    await tx.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now },
    });
    // и те, кого записал он, и те поездки, куда записали его
    const requests = await tx.request.findMany({
      where: { OR: [{ userId }, ...(phone ? [{ riderPhone: phone }] : [])] },
      select: { id: true },
    });
    const ids = requests.map(({ id }) => id);
    await tx.request.updateMany({
      where: { id: { in: ids } },
      data: { riderName: NOBODY, riderPhone: '' },
    });
    await tx.notification.updateMany({
      where: { userId, status: 'pending' },
      data: { status: 'skipped', error: 'аккаунт удалён' },
    });
    // SMS тем, кого он записал: их телефон есть только здесь, а номер заявки в params
    await tx.$executeRaw`
      UPDATE "Notification" SET phone = NULL
       WHERE phone IS NOT NULL
         AND ("userId" = ${userId}::uuid OR phone = ${phone}
              OR params->>'requestId' = ANY(${ids}::text[]))`;
    // в сохранённых ответах есть имя и телефон
    await tx.idempotencyKey.deleteMany({ where: { actorId: userId } });
    if (phone) await tx.otpCode.deleteMany({ where: { phone } });
    await tx.question.updateMany({
      where: { userId, status: 'open' },
      data: { status: 'closed' },
    });
    await tx.review.updateMany({ where: { authorId: userId }, data: { comment: null } });
    await tx.sosEvent.updateMany({ where: { userId }, data: { lat: null, lng: null } });
  }

  /** Ответ: какие файлы больше не нужны. */
  private async eraseDriver(tx: Tx, driverId: string): Promise<string[]> {
    const { qrFileKey, documents, vehicles } = await tx.driver.findUniqueOrThrow({
      where: { id: driverId },
      include: { documents: { select: { fileKey: true } }, vehicles: { select: { id: true } } },
    });
    await tx.driverDocument.deleteMany({ where: { driverId } });
    await tx.driver.update({
      where: { id: driverId },
      data: { status: 'draft', statusReason: null, qrFileKey: null },
    });
    // машина нужна прошлым поездкам. Номер в базе не повторяется, поэтому вместо него свой
    for (const { id } of vehicles)
      await tx.vehicle.update({
        where: { id },
        data: { plate: `${NOBODY}${id.slice(-12)}`, isActive: false },
      });
    await tx.driverCancellation.updateMany({ where: { driverId }, data: { comment: null } });
    return [...documents.map(({ fileKey }) => fileKey), ...(qrFileKey ? [qrFileKey] : [])];
  }
}
