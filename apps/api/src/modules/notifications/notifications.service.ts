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

  /**
   * Водитель найден: push и всегда SMS. SMS идёт тому, кто поедет (SEAT-11), push тому, кто
   * заказал. Имя и машину worker возьмёт из поездки.
   */
  async driverFound(
    tx: Prisma.TransactionClient,
    found: {
      tripId: string;
      requestId: string;
      userId: string | null;
      phone: string;
      language: Language;
      at: Date;
    },
  ): Promise<void> {
    const { tripId, requestId, userId, phone, language, at } = found;
    const type = 'driver_found';
    const base = { type, language, params: { tripId, requestId } };
    const key = `${type}:${requestId}:${at.getTime()}`;
    if (userId) await this.add(tx, { ...base, channel: 'push', userId, dedupeKey: `${key}:push` });
    await this.add(tx, { ...base, channel: 'sms', phone, dedupeKey: `${key}:sms` });
  }

  /** TIME-4: водитель сдвинул выезд внутри промежутка пассажира, согласия не спрашиваем. */
  async timeChanged(
    tx: Prisma.TransactionClient,
    changed: {
      tripId: string;
      version: number;
      requestId: string;
      userId: string | null;
      phone: string;
      language: Language;
    },
  ): Promise<void> {
    const { tripId, version, requestId, userId, phone, language } = changed;
    const type = 'time_changed';
    // у заявки по звонку приложения нет
    const to = userId ? { channel: 'push' as const, userId } : { channel: 'sms' as const, phone };
    await this.add(tx, {
      type,
      language,
      params: { tripId, requestId },
      ...to,
      dedupeKey: `${type}:${requestId}:${tripId}:${version}:${to.channel}`,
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
