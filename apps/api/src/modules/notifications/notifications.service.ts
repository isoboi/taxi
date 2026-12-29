import { Injectable } from '@nestjs/common';
import { Clock } from '../../common/clock.js';
import type { Prisma } from '../../generated/prisma/client.js';

type NewNotification = Pick<
  Prisma.NotificationCreateManyInput,
  'userId' | 'phone' | 'type' | 'channel' | 'language' | 'params' | 'dedupeKey'
>;

@Injectable()
export class NotificationsService {
  constructor(private readonly clock: Clock) {}

  /** Только запись в той же транзакции. Отправляет worker (T-401): docs/10, раздел 6. */
  async add(tx: Prisma.TransactionClient, notification: NewNotification): Promise<void> {
    await tx.notification.createMany({
      data: [{ ...notification, createdAt: this.clock.now() }],
      skipDuplicates: true,
    });
  }
}
