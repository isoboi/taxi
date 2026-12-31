import { Injectable } from '@nestjs/common';
import { Clock } from '../../common/clock.js';
import type { Prisma, Question } from '../../generated/prisma/client.js';
import type { Language } from '../../generated/prisma/enums.js';
import type { NoticeName } from './types.js';

type Tx = Prisma.TransactionClient;
type NewNotification = Pick<
  Prisma.NotificationCreateManyInput,
  'userId' | 'phone' | 'channel' | 'language' | 'params' | 'dedupeKey'
> & { type: NoticeName };

export const riderSelect = {
  id: true,
  userId: true,
  riderPhone: true,
  isForOther: true,
  user: { select: { language: true } },
} satisfies Prisma.RequestSelect;
export type NoticeRider = Prisma.RequestGetPayload<{ select: typeof riderSelect }>;

/** Уходит и тому, кого записали: приложения у него может не быть (SEAT-11). */
const FOR_OTHER = new Set<NoticeName>([
  'driver_found',
  'time_changed',
  'seat_changed',
  'driver_cancelled',
  'driver_arrived',
  'request_released',
  'request_closed',
  'cancelled_by_staff',
]);
/** docs/10, раздел 2: SMS всегда, даже если push дошёл. */
const ALWAYS_SMS = new Set<NoticeName>(['driver_found', 'driver_cancelled', 'cancelled_by_staff']);

/**
 * Только запись в той же транзакции. Отправляет worker (docs/10, раздел 6): имя, машину и время
 * он берёт из поездки в момент отправки, поэтому старое не уйдёт, а личного в params нет.
 */
@Injectable()
export class NotificationsService {
  constructor(private readonly clock: Clock) {}

  private async add(tx: Tx, notifications: NewNotification[]): Promise<void> {
    const now = this.clock.now();
    await tx.notification.createMany({
      data: notifications.map((one) => ({ ...one, createdAt: now, nextAttemptAt: now })),
      skipDuplicates: true,
    });
  }

  /**
   * Пассажиру: push тому, кто заказал, SMS тому, кто поедет. Заказавшему без приложения SMS
   * отправит worker, когда увидит, что push некуда слать.
   * mark: чем это событие отличается от прошлого такого же.
   */
  async toRiders(
    tx: Tx,
    type:
      | 'driver_found'
      | 'time_changed'
      | 'trip_full'
      | 'seat_changed'
      | 'driver_cancelled'
      | 'driver_arrived'
      | 'request_released'
      | 'no_driver_alert'
      | 'request_closed'
      | 'cancelled_by_staff',
    { tripId, mark }: { tripId: string; mark: string | number },
    riders: NoticeRider[],
  ): Promise<void> {
    await this.add(
      tx,
      riders.flatMap(({ id: requestId, userId, riderPhone, isForOther, user }) => {
        const base = { type, language: user?.language ?? 'ru', params: { tripId, requestId } };
        const key = `${type}:${requestId}:${tripId}:${mark}`;
        const hasSms = ALWAYS_SMS.has(type) || !userId || (isForOther && FOR_OTHER.has(type));
        return [
          ...(userId
            ? [{ ...base, channel: 'push' as const, userId, dedupeKey: `${key}:push` }]
            : []),
          ...(hasSms
            ? [{ ...base, channel: 'sms' as const, phone: riderPhone, dedupeKey: `${key}:sms` }]
            : []),
        ];
      }),
    );
  }

  /** Вопрос человеку. mark: первый раз или повтор. */
  async asked(
    tx: Tx,
    question: Pick<Question, 'id' | 'type' | 'tripId' | 'requestId'>,
    userId: string,
    { channel, mark }: { channel: 'push' | 'sms'; mark: string },
  ): Promise<void> {
    const { language, phone } = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    if (channel === 'sms' && !phone) return;
    const { id: questionId, tripId, requestId } = question;
    const type = questionNotice(question);
    await this.add(tx, [
      {
        type,
        channel,
        language,
        ...(channel === 'push' ? { userId } : { phone }),
        // пассажир мог перейти в другую машину: его поездку worker возьмёт из заявки
        params: requestId ? { questionId, requestId } : { questionId, tripId },
        dedupeKey: `${type}:${questionId}:${mark}:${channel}`,
      },
    ]);
  }

  /** О поездке или о самом водителе. withSms: SMS в любом случае. */
  async toDriver(
    tx: Tx,
    type:
      | 'trip_lost'
      | 'passenger_left'
      | 'short_agreed'
      | 'driver_blocked'
      | 'driver_unblocked'
      | 'trip_assigned'
      | 'trip_reassigned'
      | 'trip_closed',
    { tripId, driverId, mark }: { tripId?: string; driverId: string; mark: string | number },
    withSms: boolean,
  ): Promise<void> {
    const { user } = await tx.driver.findUniqueOrThrow({
      where: { id: driverId },
      select: { user: true },
    });
    const base = { type, language: user.language, params: { ...(tripId && { tripId }), driverId } };
    const key = `${type}:${tripId ?? driverId}:${driverId}:${mark}`;
    await this.add(tx, [
      { ...base, channel: 'push', userId: user.id, dedupeKey: `${key}:push` },
      ...(withSms && user.phone
        ? [{ ...base, channel: 'sms' as const, phone: user.phone, dedupeKey: `${key}:sms` }]
        : []),
    ]);
  }

  /** BOARD-4: человек на стоянке, а водитель отметил «Не пришёл». SMS всегда: дело срочное. */
  async passengerWaiting(
    tx: Tx,
    { tripId, requestId, driverId }: { tripId: string; requestId: string; driverId: string },
  ): Promise<void> {
    const { user } = await tx.driver.findUniqueOrThrow({
      where: { id: driverId },
      select: { user: true },
    });
    const type = 'passenger_waiting';
    const base = { type, language: user.language, params: { tripId, requestId } } as const;
    const key = `${type}:${requestId}:${tripId}`;
    await this.add(tx, [
      { ...base, channel: 'push', userId: user.id, dedupeKey: `${key}:push` },
      ...(user.phone
        ? [{ ...base, channel: 'sms' as const, phone: user.phone, dedupeKey: `${key}:sms` }]
        : []),
    ]);
  }

  /** CANC-6 */
  async passengerRestricted(tx: Tx, userId: string): Promise<void> {
    const { language } = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    await this.add(tx, [
      {
        type: 'passenger_restricted',
        channel: 'push',
        userId,
        language,
        params: { userId },
        dedupeKey: `passenger_restricted:${userId}:${this.clock.now().getTime()}:push`,
      },
    ]);
  }

  /** Ответ модератора. Причину worker возьмёт из анкеты. */
  documentResult(
    tx: Tx,
    result: { driverId: string; userId: string; language: Language; decision: string; at: Date },
  ): Promise<void> {
    const { driverId, userId, language, decision, at } = result;
    return this.add(tx, [
      {
        type: 'document_result',
        channel: 'push',
        userId,
        language,
        params: { driverId, decision },
        dedupeKey: `document_result:${driverId}:${at.getTime()}:push`,
      },
    ]);
  }

  /** SEAT-11: у того, кого записали, приложения может не быть. */
  riderBooked(
    tx: Tx,
    { requestId, phone, language }: { requestId: string; phone: string; language: Language },
  ): Promise<void> {
    return this.add(tx, [
      {
        type: 'rider_booked',
        channel: 'sms',
        phone,
        language,
        params: { requestId },
        dedupeKey: `rider_booked:${requestId}:sms`,
      },
    ]);
  }

  /** DRV-5: пассажир сел в машину водителя сам. */
  async seatTaken(tx: Tx, { tripId, version, driverId, requestIds }: SeatTaken): Promise<void> {
    const { userId, user } = await tx.driver.findUniqueOrThrow({
      where: { id: driverId },
      select: { userId: true, user: { select: { language: true } } },
    });
    await this.add(
      tx,
      requestIds.map((requestId) => ({
        type: 'seat_taken',
        channel: 'push',
        userId,
        language: user.language,
        params: { tripId, requestId },
        dedupeKey: `seat_taken:${requestId}:${tripId}:${version}:push`,
      })),
    );
  }

  /** «Нашли ещё». requests: о ком уже сказали, второй раз о них не пишем. */
  ridersFound(
    tx: Tx,
    found: {
      tripId: string;
      userId: string;
      language: Language;
      requests: string[];
      count: number;
    },
  ): Promise<void> {
    const { tripId, userId, language, requests, count } = found;
    return this.add(tx, [
      {
        type: 'riders_found',
        channel: 'push',
        userId,
        language,
        params: { tripId, requests, count },
        dedupeKey: `riders_found:${tripId}:${this.clock.now().getTime()}:push`,
      },
    ]);
  }

  /** Водитель внутри второй части: по ней ищут сообщения новее, а у другого водителя оно своё. */
  groupReadyKey = (tripId: string, driverId: string) => `group_ready:${tripId}.${driverId}:push`;

  /** COM-1. Ставку и дату worker возьмёт из правила. */
  commissionChange(
    tx: Tx,
    ruleId: string,
    drivers: { id: string; userId: string; user: { language: Language } }[],
  ): Promise<void> {
    return this.add(
      tx,
      drivers.map(({ id: driverId, userId, user }) => ({
        type: 'commission_change',
        channel: 'push',
        userId,
        language: user.language,
        params: { ruleId, driverId },
        dedupeKey: `commission_change:${ruleId}.${driverId}:push`,
      })),
    );
  }

  /** DRV-18 */
  groupReady(
    tx: Tx,
    ready: { tripId: string; driverId: string; userId: string; language: Language },
  ): Promise<void> {
    const { tripId, driverId, userId, language } = ready;
    return this.add(tx, [
      {
        type: 'group_ready',
        channel: 'push',
        userId,
        language,
        params: { tripId, driverId },
        dedupeKey: this.groupReadyKey(tripId, driverId),
      },
    ]);
  }
}

function questionNotice({ type, requestId }: Pick<Question, 'type' | 'requestId'>): NoticeName {
  switch (type) {
    case 'ride_confirm':
      return requestId ? 'ride_confirm' : 'driver_confirm';
    case 'short_trip':
      return 'short_trip';
    case 'surcharge':
      return 'short_surcharge';
    case 'wait_longer':
      return 'short_wait';
    case 'no_driver_choice':
    case 'in_car':
    case 'time_offer':
      return type;
    default:
      throw new Error(`Для вопроса ${type} нет уведомления`);
  }
}

interface SeatTaken {
  tripId: string;
  version: number;
  driverId: string;
  requestIds: string[];
}
