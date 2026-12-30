import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Attention } from '@taxi/shared';
import { Clock } from '../../common/clock.js';
import { eachSafely } from '../../common/each.js';
import { LiveService } from '../../common/live.service.js';
import { isNight } from '../../common/night.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma, Question } from '../../generated/prisma/client.js';
import { toRouteEnd } from '../catalog/route-end.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { DriverCancelService } from './driver-cancel.service.js';
import { MatchingService } from './matching.service.js';
import { askAt, dayOf, MINUTE_MS } from './minutes.js';
import { missingSeats, QuestionDetailsService } from './question-details.service.js';
import { RequestsService } from './requests.service.js';
import { hasDecided, ShortTripService } from './short-trip.service.js';
import { isWithoutDriver, WAITING } from './statuses.js';
import { TripsService } from './trips.service.js';

type Tx = Prisma.TransactionClient;
const TYPE = 'ride_confirm';
/** Раньше чем за двое суток не спрашиваем даже накануне вечером. */
const HORIZON_MS = 48 * 60 * MINUTE_MS;

const include = {
  driver: { select: { id: true, userId: true } },
  seats: true,
  questions: { where: { type: { in: [TYPE, 'short_trip', 'surcharge'] } } },
  requests: {
    where: { status: { in: [...WAITING] } },
    include: { questions: { where: { type: TYPE } } },
  },
} satisfies Prisma.TripInclude;
type Row = Prisma.TripGetPayload<{ include: typeof include }>;

/** «Вы едете?»: docs/06, раздел 6. Вопрос с requestId пассажиру, без него водителю. */
@Injectable()
export class RideConfirmService implements OnModuleInit {
  private readonly logger = new Logger('RideConfirm');

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly live: LiveService,
    private readonly trips: TripsService,
    private readonly matching: MatchingService,
    private readonly requests: RequestsService,
    private readonly driverCancel: DriverCancelService,
    private readonly shortTrips: ShortTripService,
    private readonly questions: QuestionsService,
    private readonly details: QuestionDetailsService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    this.questions.register(TYPE, {
      answers: this.answers,
      staffAnswers: this.staffAnswers,
      reminders: ({ confirm_push2_min, confirm_sms_min }) => ({
        pushMin: confirm_push2_min,
        smsMin: confirm_sms_min,
      }),
      view: (tx, question) => this.details.load(tx, question),
      isActual: (tx, question) => this.isActual(tx, question),
      lock: (tx, question) => this.lock(tx, question),
      onAnswer: (tx, question, answer, actor) => this.onAnswer(tx, question, answer, actor),
      onExpire: (tx, question) => this.onExpire(tx, question),
      remind: (tx, question, channel) => this.remind(tx, question, channel),
    });
  }

  /** Водитель отказывается на экране отмены с причиной (CANC-9). Пока не отказался, срок идёт. */
  private readonly answers = ({ requestId }: Question) => (requestId ? ['yes', 'no'] : ['yes']);
  private readonly staffAnswers = ({ requestId }: Question) =>
    requestId ? ['yes', 'no', 'keep'] : ['yes'];

  /** CONF-1, CONF-6. Зовёт worker. */
  async askDue(): Promise<void> {
    const now = this.clock.now();
    const settings = await this.settings.load();
    const trips = await this.prisma.trip.findMany({
      where: {
        status: { in: ['gathering', 'full', 'assigned', 'confirmed'] },
        departsAt: { gt: now, lt: new Date(now.getTime() + HORIZON_MS) },
      },
      include,
      orderBy: { departsAt: 'asc' },
    });
    const due = trips.filter((trip) => this.silent(trip, now, settings).length > 0);
    await eachSafely(this.logger, due, ({ id }) =>
      this.live.transaction(async (tx) => {
        await this.trips.lock(tx, id);
        const trip = await tx.trip.findUniqueOrThrow({ where: { id }, include });
        const { departsAt } = trip;
        if (!departsAt) return;
        const leftMin = (departsAt.getTime() - now.getTime()) / MINUTE_MS;
        const answerMin = Math.min(settings.confirm_deadline_min, leftMin);
        for (const { userId, requestId } of this.silent(trip, now, settings)) {
          // SHORT-1: машина неполная, сначала решает водитель
          if (!requestId && isShort(trip)) {
            await this.shortTrips.askDriver(tx, id, answerMin);
            continue;
          }
          const question = await this.questions.ask(tx, {
            type: TYPE,
            tripId: id,
            answerMin,
            ...(requestId && { requestId }),
            ...(userId && { userId }),
          });
          if (question && userId)
            await this.notifications.asked(tx, question, userId, {
              channel: 'push',
              mark: 'first',
            });
        }
      }),
    );
  }

  /** Кого пора спросить. */
  private silent(
    trip: Row,
    now: Date,
    settings: Parameters<typeof askAt>[1],
  ): { userId: string | null; requestId?: string }[] {
    const { departsAt, driver, driverConfirmedAt, requests, questions } = trip;
    if (!departsAt || departsAt <= now || requests.length === 0) return [];
    const from = askAt(departsAt, settings);
    if (now < from) return [];
    // время назначили уже ночью: до обычных двух часов не будим
    const usual = departsAt.getTime() - settings.confirm_before_min * MINUTE_MS;
    if (isNight(now, settings) && now.getTime() < usual) return [];
    const isAsked = (asked: Question[]) =>
      asked.some(({ status, askedAt }) => status !== 'closed' && askedAt >= from);
    const riders = requests
      .filter((request) => !request.confirmedAt && !isAsked(request.questions))
      .map(({ id, userId }) => ({ userId, requestId: id }));
    // подтвердил до сдвига времени: о новом времени спрашиваем снова
    const needsDriver =
      driver &&
      !isWithoutDriver(trip.status) &&
      (!driverConfirmedAt || driverConfirmedAt < from) &&
      !isDriverAsked(questions, driver.userId, from);
    return [...(needsDriver ? [{ userId: driver.userId }] : []), ...riders];
  }

  private async isActual(tx: Tx, question: Question): Promise<boolean> {
    const { requestId, askedAt, userId } = question;
    const settings = await this.settings.load(tx);
    const isFor = (departsAt: Date | null | undefined) =>
      !!departsAt && departsAt > this.clock.now() && askedAt >= askAt(departsAt, settings);
    if (requestId) {
      const request = await tx.request.findUniqueOrThrow({
        where: { id: requestId },
        include: { trip: true },
      });
      const isWaiting = WAITING.some((status) => status === request.status);
      return isWaiting && !request.confirmedAt && isFor(request.trip?.departsAt);
    }
    const trip = await tx.trip.findUniqueOrThrow({
      where: { id: question.tripId ?? '' },
      include,
    });
    return (
      trip.driver?.userId === userId &&
      (trip.status === 'assigned' || trip.status === 'confirmed') &&
      trip.requests.length > 0 &&
      (!trip.driverConfirmedAt || trip.driverConfirmedAt < askedAt) &&
      isFor(trip.departsAt)
    );
  }

  private async lock(tx: Tx, { tripId, requestId, userId }: Question): Promise<void> {
    // маршрут и день не меняются: прочитать их можно до блокировки
    if (requestId) {
      const request = await tx.request.findUniqueOrThrow({ where: { id: requestId } });
      const day = { routeId: request.routeId, day: dayOf(request) };
      const also = { requests: { some: { id: requestId } } };
      await this.matching.lock(tx, day, undefined, also);
      return;
    }
    const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId ?? '' } });
    const driver = await tx.driver.findUniqueOrThrow({ where: { userId: userId ?? '' } });
    const day = { routeId: trip.routeId, day: dayOf(trip) };
    await this.matching.lock(tx, day, { driverId: driver.id }, { id: trip.id });
  }

  private async onAnswer(
    tx: Tx,
    { tripId, requestId }: Question,
    answer: string,
    actor: `user:${string}` | `staff:${string}`,
  ): Promise<void> {
    const now = this.clock.now();
    if (!requestId) {
      await this.trips.change(tx, {
        tripId: tripId ?? '',
        to: 'confirmed',
        set: { driverConfirmedAt: now },
        event: { type: 'driver_confirmed', actor },
      });
      return;
    }
    const request = await tx.request.findUniqueOrThrow({
      where: { id: requestId },
      include: { trip: true, user: { select: { language: true } } },
    });
    const { trip } = request;
    if (!trip) throw new Error(`Заявка ${requestId} без поездки`);
    if (answer === 'yes') {
      await tx.request.update({ where: { id: requestId }, data: { confirmedAt: now } });
      // без водителя статус тот же. version не трогаем: иначе водителю, который сейчас
      // берёт группу, каждый ответ отвечал бы «группа изменилась» (DRV-14)
      if (isWithoutDriver(trip.status)) await this.trips.announce(tx, trip);
      else
        await this.trips.settle(tx, trip.id, {
          type: 'rider_confirmed',
          actor,
          data: { requestId },
        });
      return;
    }
    // CANC-2, CONF-7: бесплатно и не неявка
    const isStaff = actor.startsWith('staff:');
    const to = isStaff ? 'cancelled_by_service' : 'cancelled_by_passenger';
    await this.requests.leave(tx, { id: requestId, tripId: trip.id }, to, actor);
    if (isStaff)
      await this.notifications.toRiders(
        tx,
        'request_released',
        { tripId: trip.id, mark: now.getTime() },
        [request],
      );
    await this.matching.merge(tx, { routeId: trip.routeId, day: dayOf(trip) });
  }

  /** CONF-3, CANC-7. Пассажир молчит (CONF-4): место за ним, он попадает в attention(). */
  private async onExpire(tx: Tx, { tripId, requestId }: Question): Promise<void> {
    if (requestId) return;
    await this.driverCancel.release(tx, tripId ?? '', { reason: 'no_answer', actor: 'system' });
  }

  private async remind(tx: Tx, question: Question, channel: 'push' | 'sms'): Promise<void> {
    const { userId } = question;
    if (userId && (await this.isActual(tx, question)))
      await this.notifications.asked(tx, question, userId, { channel, mark: 'again' });
  }

  /** CONF-4: кому звонит диспетчер. Без аккаунта спросить некому, такой здесь сразу. */
  async attention(): Promise<Attention> {
    const city = { include: { fromCity: true, toCity: true } };
    const rows = await this.prisma.question.findMany({
      where: {
        type: TYPE,
        OR: [{ status: 'expired' }, { status: 'open', userId: null }],
        request: {
          status: { in: [...WAITING] },
          confirmedAt: null,
          trip: { departsAt: { gt: this.clock.now() } },
        },
      },
      include: {
        request: {
          include: {
            user: true,
            seats: { orderBy: { seatNo: 'asc' } },
            trip: { include: { route: city, fromPlace: true, toPlace: true } },
          },
        },
      },
      orderBy: { request: { trip: { departsAt: 'asc' } } },
    });
    const settings = await this.settings.load();
    return {
      items: rows.flatMap(({ id, askedAt, request }) => {
        const trip = request?.trip;
        if (!request || !trip?.departsAt || askedAt < askAt(trip.departsAt, settings)) return [];
        const { user, isForOther } = request;
        return {
          type: 'passenger_silent' as const,
          questionId: id,
          requestId: request.id,
          tripId: trip.id,
          departsAt: trip.departsAt.toISOString(),
          from: toRouteEnd(trip.route.fromCity, trip.fromPlace),
          to: toRouteEnd(trip.route.toCity, trip.toPlace),
          seats: request.seats.map(({ seatNo }) => seatNo),
          riderName: request.riderName,
          riderPhone: request.riderPhone,
          bookedBy: isForOther && user ? { name: user.name, phone: user.phone } : null,
          hasDriver: !isWithoutDriver(trip.status),
        };
      }),
    };
  }
}

/** Есть свободное место, и водитель ещё не решил, едет ли так. */
const isShort = ({ seats, surcharge, questions, assignedAt }: Row) =>
  missingSeats(seats) > 0 && surcharge === 0 && !hasDecided(questions, assignedAt);

function isDriverAsked(questions: Question[], userId: string, from: Date): boolean {
  const mine = questions.filter(
    (one) =>
      !one.requestId && one.userId === userId && one.status !== 'closed' && one.askedAt >= from,
  );
  // просил доплату: ждём пассажиров, а если они против, спрашиваем его ещё раз
  const isPending = questions.some(({ type, status }) => type === 'surcharge' && status === 'open');
  return isPending || mine.some(({ answer }) => answer !== 'surcharge');
}
