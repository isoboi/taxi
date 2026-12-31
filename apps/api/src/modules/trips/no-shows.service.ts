import { Injectable } from '@nestjs/common';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { countedNoShows } from '../../common/penalties.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { SettingsService } from '../settings/settings.service.js';

type Tx = Prisma.TransactionClient;

/** Неявки пассажира: CANC-4, CANC-6, CANC-14, CANC-15. */
@Injectable()
export class NoShowsService {
  constructor(
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
  ) {}

  async count(tx: Tx, userId: string): Promise<number> {
    const settings = await this.settings.load(tx);
    return tx.noShow.count({ where: countedNoShows(userId, settings, this.clock.now()) });
  }

  /** userId: кто заказывал. Записал другого: неявка всё равно его (CANC-18). */
  async add(
    tx: Tx,
    noShow: { userId: string | null; requestId: string; tripId: string; isLateCancel: boolean },
  ): Promise<void> {
    await tx.noShow.create({ data: { ...noShow, createdAt: this.clock.now() } });
    const { userId } = noShow;
    if (!userId) return;
    const { noshow_limit } = await this.settings.load(tx);
    if ((await this.count(tx, userId)) >= noshow_limit)
      await this.notifications.passengerRestricted(tx, userId);
  }

  /** Человек всё-таки едет: неявки не было. */
  async forget(tx: Tx, requestId: string): Promise<void> {
    await tx.noShow.updateMany({
      where: { requestId, isLateCancel: false, removedAt: null },
      data: { removedAt: this.clock.now(), removeReason: 'Сел в машину' },
    });
  }

  /** CANC-14. false: её уже сняли раньше. */
  async remove(tx: Tx, id: string, reason: string): Promise<boolean> {
    const { count } = await tx.noShow.updateMany({
      where: { id, removedAt: null },
      data: { removedAt: this.clock.now(), removeReason: reason },
    });
    if (count === 0 && !(await tx.noShow.findUnique({ where: { id } })))
      throw new AppError('NOT_FOUND');
    return count > 0;
  }
}
