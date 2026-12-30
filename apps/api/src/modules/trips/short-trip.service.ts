import { Injectable, type OnModuleInit } from '@nestjs/common';
import { CAR_SEATS, intersect, type Settings } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import type { Prisma, Question } from '../../generated/prisma/client.js';
import { NotificationsService, riderSelect } from '../notifications/notifications.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { DriverCancelService } from './driver-cancel.service.js';
import { busyTimes, freeFrom, restOf } from './driver-schedule.js';
import { MatchingService } from './matching.service.js';
import { dayOf, dayWindow, MINUTE_MS, toMinute, toWindow } from './minutes.js';
import { missingSeats, payloadOf, QuestionDetailsService } from './question-details.service.js';
import { RequestsService } from './requests.service.js';
import { WAITING } from './statuses.js';
import { type TripEventInput, TripsService } from './trips.service.js';

type Tx = Prisma.TransactionClient;
type Actor = TripEventInput['actor'];

const include = {
  route: true,
  seats: true,
  driver: { select: { id: true, userId: true } },
  questions: { where: { type: 'short_trip' } },
  requests: { where: { status: { in: [...WAITING] } }, include: { seats: true } },
} satisfies Prisma.TripInclude;
type Row = Prisma.TripGetPayload<{ include: typeof include }>;

const WAIT = 'wait_';

/** Водитель уже решил, едет ли неполной машиной. Больше об этом не спрашиваем. */
export const hasDecided = (questions: Question[], assignedAt: Date | null) =>
  questions.some(
    ({ type, answer, askedAt }) =>
      type === 'short_trip' &&
      assignedAt !== null &&
      askedAt >= assignedAt &&
      (answer === 'go' || answer?.startsWith(WAIT)),
  );

/** Не хватает человека: docs/06, раздел 7. */
@Injectable()
export class ShortTripService implements OnModuleInit {
  constructor(
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly trips: TripsService,
    private readonly matching: MatchingService,
    private readonly requests: RequestsService,
    private readonly driverCancel: DriverCancelService,
    private readonly questions: QuestionsService,
    private readonly details: QuestionDetailsService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    const view = (tx: Tx, question: Question) => this.details.load(tx, question);
    this.questions.register('short_trip', {
      answers: (question) => payloadOf(question).options ?? [],
      reminders: ({ confirm_push2_min, confirm_sms_min }) => ({
        pushMin: confirm_push2_min,
        smsMin: confirm_sms_min,
      }),
      view,
      isActual: (tx, question) => this.isDriverActual(tx, question),
      lock: (tx, question) => this.lockDriver(tx, question),
      onAnswer: (tx, question, answer, actor) => this.onDriver(tx, question, answer, actor),
      // отказаться он мог бесплатно (CANC-13), поэтому молчание считаем отменой, как в CONF-3
      onExpire: async (tx, { tripId }) => {
        const silent = { reason: 'no_answer', actor: 'system' } as const;
        await this.driverCancel.release(tx, tripId ?? '', silent);
      },
      remind: async (tx, question, channel) => {
        const { userId } = question;
        if (userId && (await this.isDriverActual(tx, question)))
          await this.notifications.asked(tx, question, userId, { channel, mark: 'again' });
      },
    });
    const rider = {
      answers: () => ['yes', 'no'],
      view,
      isActual: (tx: Tx, question: Question) => this.isRiderActual(tx, question),
      lock: (tx: Tx, question: Question) => this.lockRider(tx, question),
    };
    this.questions.register('surcharge', {
      ...rider,
      onAnswer: (tx, question, answer, actor) =>
        answer === 'yes' ? this.agreed(tx, question, actor) : this.declined(tx, question),
      onExpire: (tx, question) => this.declined(tx, question),
    });
    this.questions.register('wait_longer', {
      ...rider,
      onAnswer: (tx, question, answer, actor) =>
        answer === 'yes' ? this.waits(tx, question) : this.goesSearching(tx, question, actor),
      onExpire: (tx, question) => this.goesSearching(tx, question, 'system'),
    });
  }

  /** SHORT-1, SHORT-6: вместо «Вы едете?». Перед этим нужна блокировка поездки. */
  async askDriver(tx: Tx, tripId: string, answerMin: number): Promise<void> {
    const settings = await this.settings.load(tx);
    const trip = await this.load(tx, tripId);
    const { driver, departsAt, route } = trip;
    if (!driver || !departsAt) return;
    const people = trip.requests.flatMap(({ seats }) => seats).length;
    const wasRefused = trip.questions.some(
      ({ answer, askedAt }) =>
        answer === 'surcharge' && trip.assignedAt && askedAt >= trip.assignedAt,
    );
    const canSurcharge = people === CAR_SEATS - 1 && !wasRefused && route.surcharge > 0;
    const busy = await busyTimes(tx, driver.id, settings);
    const waits = waitChoices(settings).filter((minutes) =>
      canWait(trip, later(departsAt, minutes), busy, settings),
    );
    const question = await this.questions.ask(tx, {
      type: 'short_trip',
      tripId,
      userId: driver.userId,
      answerMin,
      payload: {
        options: [
          'go',
          ...(canSurcharge ? ['surcharge'] : []),
          ...waits.map((minutes) => `${WAIT}${minutes}`),
          'refuse',
        ],
        departsAt: departsAt.toISOString(),
        ...(canSurcharge && { surcharge: route.surcharge }),
      },
    });
    if (question)
      await this.notifications.asked(tx, question, driver.userId, {
        channel: 'push',
        mark: 'first',
      });
  }

  private async onDriver(tx: Tx, question: Question, answer: string, actor: Actor): Promise<void> {
    const trip = await this.load(tx, question.tripId ?? '');
    const tripId = trip.id;
    if (answer === 'refuse') {
      const refusal = { reason: 'plans_changed', actor, isCounted: false } as const;
      await this.driverCancel.release(tx, tripId, refusal);
      return;
    }
    if (answer === 'surcharge') return this.askRiders(tx, trip, question, actor);
    // едут по обычной цене: прежнее согласие на доплату больше ничего не значит
    await this.forgetAgreed(tx, tripId);
    if (answer === 'go') {
      await this.trips.change(tx, {
        tripId,
        to: 'confirmed',
        set: { driverConfirmedAt: this.clock.now() },
        event: { type: 'driver_confirmed', actor, data: { people: 'short' } },
      });
      return;
    }
    await this.wait(tx, trip, Number(answer.slice(WAIT.length)), actor);
  }

  private async askRiders(tx: Tx, trip: Row, question: Question, actor: Actor): Promise<void> {
    const { surcharge = 0, departsAt } = payloadOf(question);
    const silent = trip.requests.filter(({ agreedSurcharge }) => agreedSurcharge === null);
    // все согласились ещё до водителя
    if (silent.length === 0) return this.fix(tx, trip.id, actor);
    const { surcharge_answer_min } = await this.settings.load(tx);
    await this.ask(tx, 'surcharge', trip, silent, surcharge_answer_min, { surcharge, departsAt });
  }

  /** «Подождать»: выезд сдвигаем сразу, кому не подходит, того спрашиваем. */
  private async wait(tx: Tx, trip: Row, minutes: number, actor: Actor): Promise<void> {
    const { id: tripId, departsAt, driver, windowEnd, routeId } = trip;
    if (!departsAt || !driver) throw new Error(`Поездка ${tripId} без времени`);
    const settings = await this.settings.load(tx);
    const to = later(departsAt, minutes);
    const busy = await busyTimes(tx, driver.id, settings);
    // пока думал, взял другую поездку
    if (!canWait(trip, to, busy, settings)) throw new AppError('TIME_CONFLICT');
    const { version } = await this.trips.change(tx, {
      tripId,
      to: 'confirmed',
      set: {
        departsAt: to,
        windowEnd: windowEnd > to ? windowEnd : to,
        driverConfirmedAt: this.clock.now(),
      },
      event: {
        type: 'time_changed',
        actor,
        data: { from: departsAt.toISOString(), to: to.toISOString() },
      },
    });
    // CONF-11: о новом времени спросим за два часа до него
    await this.questions.close(tx, { tripId, type: 'ride_confirm' });
    const at = { start: toMinute(to), end: toMinute(to) };
    const isFine = (request: Row['requests'][number]) => intersect(toWindow(request), at) !== null;
    const fine = trip.requests.filter(isFine).map(({ id }) => id);
    const riders = await tx.request.findMany({
      where: { id: { in: fine } },
      select: riderSelect,
    });
    await this.notifications.toRiders(tx, 'time_changed', { tripId, mark: version }, riders);
    const others = trip.requests.filter((request) => !isFine(request));
    await this.ask(tx, 'wait_longer', trip, others, settings.surcharge_answer_min, {
      departsAt: to.toISOString(),
    });
    // новое время может подойти тому, кто ещё ждёт
    await this.matching.merge(tx, { routeId, day: dayOf(trip) });
  }

  private async ask(
    tx: Tx,
    type: 'surcharge' | 'wait_longer',
    trip: Row,
    requests: Row['requests'],
    minutes: number,
    payload: Prisma.InputJsonObject,
  ): Promise<void> {
    const now = this.clock.now();
    const leftMin = ((trip.departsAt?.getTime() ?? 0) - now.getTime()) / MINUTE_MS;
    for (const { id: requestId, userId } of requests) {
      const question = await this.questions.ask(tx, {
        type,
        tripId: trip.id,
        requestId,
        ...(userId && { userId }),
        answerMin: Math.min(minutes, leftMin),
        payload,
      });
      if (question && userId)
        await this.notifications.asked(tx, question, userId, { channel: 'push', mark: 'first' });
    }
  }

  private async agreed(tx: Tx, question: Question, actor: Actor): Promise<void> {
    const { requestId, tripId } = question;
    await tx.request.update({
      where: { id: requestId ?? '' },
      // согласен ехать дороже, значит едет
      data: {
        agreedSurcharge: payloadOf(question).surcharge ?? 0,
        confirmedAt: this.clock.now(),
      },
    });
    await this.questions.close(tx, { requestId, type: 'ride_confirm' });
    await this.fix(tx, tripId ?? '', actor);
  }

  /** Согласны все трое: сумма закреплена, выезд подтверждён. */
  private async fix(tx: Tx, tripId: string, actor: Actor): Promise<void> {
    const event = { type: 'surcharge_agreed', actor };
    const trip = await this.trips.settle(tx, tripId, event, { fixSurcharge: true });
    const { surcharge, driverId } = trip;
    if (surcharge === 0 || !driverId) return;
    const { version } = await this.trips.change(tx, {
      tripId,
      to: 'confirmed',
      set: { driverConfirmedAt: this.clock.now() },
      event: { type: 'driver_confirmed', actor: 'system' },
    });
    const agreed = { tripId, driverId, mark: version };
    await this.notifications.toDriver(tx, 'short_agreed', agreed, false);
  }

  /** Не согласен или промолчал: место за ним, водителя worker спросит ещё раз, уже без доплаты. */
  private async declined(tx: Tx, { tripId }: Question): Promise<void> {
    await this.forgetAgreed(tx, tripId ?? '');
    await this.questions.close(tx, { tripId, type: 'surcharge' });
    await this.trips.announce(tx, await tx.trip.findUniqueOrThrow({ where: { id: tripId ?? '' } }));
  }

  private async forgetAgreed(tx: Tx, tripId: string): Promise<void> {
    await tx.request.updateMany({ where: { tripId }, data: { agreedSurcharge: null } });
  }

  private async waits(tx: Tx, { requestId, tripId }: Question): Promise<void> {
    const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId ?? '' } });
    const where = { id: requestId ?? '' };
    const { windowEnd } = await tx.request.findUniqueOrThrow({ where });
    if (trip.departsAt && trip.departsAt > windowEnd)
      await tx.request.update({ where, data: { windowEnd: trip.departsAt } });
    await this.trips.announce(tx, trip);
  }

  /** SHORT-3, TIME-5: новое время не подходит, заявка бесплатно ищет своё. */
  private async goesSearching(tx: Tx, { requestId }: Question, actor: Actor): Promise<void> {
    const where = { id: requestId ?? '' };
    const request = await tx.request.findUniqueOrThrow({ where, include: { seats: true } });
    await this.requests.search(tx, request, actor, 'driver_waits');
  }

  private async isDriverActual(tx: Tx, question: Question): Promise<boolean> {
    const trip = await this.load(tx, question.tripId ?? '');
    return (
      trip.driver?.userId === question.userId &&
      (trip.status === 'assigned' || trip.status === 'confirmed') &&
      trip.requests.length > 0 &&
      missingSeats(trip.seats) > 0 &&
      (!trip.driverConfirmedAt || trip.driverConfirmedAt < question.askedAt) &&
      this.isSameTime(trip, question)
    );
  }

  private async isRiderActual(tx: Tx, question: Question): Promise<boolean> {
    const trip = await this.load(tx, question.tripId ?? '');
    return (
      trip.requests.some(({ id }) => id === question.requestId) && this.isSameTime(trip, question)
    );
  }

  private isSameTime({ departsAt }: Row, question: Question): boolean {
    return (
      departsAt !== null &&
      departsAt > this.clock.now() &&
      departsAt.toISOString() === payloadOf(question).departsAt
    );
  }

  private async lockDriver(tx: Tx, { tripId, userId }: Question): Promise<void> {
    // маршрут и день не меняются: прочитать их можно до блокировки
    const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId ?? '' } });
    const driver = await tx.driver.findUniqueOrThrow({ where: { userId: userId ?? '' } });
    const day = { routeId: trip.routeId, day: dayOf(trip) };
    await this.matching.lock(tx, day, { driverId: driver.id }, { id: trip.id });
  }

  private async lockRider(tx: Tx, { tripId, requestId }: Question): Promise<void> {
    const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId ?? '' } });
    const day = { routeId: trip.routeId, day: dayOf(trip) };
    const also = { OR: [{ id: trip.id }, { requests: { some: { id: requestId ?? '' } } }] };
    await this.matching.lock(tx, day, undefined, also);
  }

  private load(tx: Tx, id: string): Promise<Row> {
    return tx.trip.findUniqueOrThrow({ where: { id }, include });
  }
}

/** Половина срока или весь. */
const waitChoices = ({ short_wait_min }: Settings) => [
  Math.round(short_wait_min / 2),
  short_wait_min,
];
const later = (at: Date, minutes: number) => new Date(at.getTime() + minutes * MINUTE_MS);

function canWait(
  trip: Row,
  to: Date,
  busy: Awaited<ReturnType<typeof busyTimes>>,
  settings: Settings,
): boolean {
  const { end } = dayWindow(dayOf(trip), settings);
  return toMinute(to) <= end && !freeFrom(to, restOf(trip, settings), busy, trip.id);
}
