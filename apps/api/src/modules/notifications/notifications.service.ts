import { Injectable } from '@nestjs/common';
import { Clock } from '../../common/clock.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { Language } from '../../generated/prisma/enums.js';

type NewNotification = Pick<
  Prisma.NotificationCreateManyInput,
  'userId' | 'phone' | 'type' | 'channel' | 'language' | 'params' | 'dedupeKey'
>;

@Injectable()
export class NotificationsService {
  constructor(private readonly clock: Clock) {}

  /** Только запись в той же транзакции. Отправляет worker (T-401): docs/10, раздел 6. */
  private async add(tx: Prisma.TransactionClient, notification: NewNotification): Promise<void> {
    await tx.notification.createMany({
      data: [{ ...notification, createdAt: this.clock.now() }],
      skipDuplicates: true,
    });
  }

  /** Ответ модератора. Текст с причиной worker соберёт из анкеты, личного в params нет. */
  documentResult(
    tx: Prisma.TransactionClient,
    result: { driverId: string; userId: string; language: Language; decision: string; at: Date },
  ): Promise<void> {
    const { driverId, userId, language, decision, at } = result;
    return this.add(tx, {
      type: 'document_result',
      channel: 'push',
      userId,
      language,
      params: { driverId, decision },
      dedupeKey: `document_result:${driverId}:${at.getTime()}:push`,
    });
  }

  /** SEAT-11: у того, кого записали, приложения может не быть. */
  riderBooked(
    tx: Prisma.TransactionClient,
    { requestId, phone, language }: { requestId: string; phone: string; language: Language },
  ): Promise<void> {
    return this.add(tx, {
      type: 'rider_booked',
      channel: 'sms',
      phone,
      language,
      params: { requestId },
      dedupeKey: `rider_booked:${requestId}:sms`,
    });
  }
}
