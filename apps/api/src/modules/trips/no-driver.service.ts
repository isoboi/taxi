import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Attention, Settings } from '@taxi/shared';
import { Clock } from '../../common/clock.js';
import { eachSafely } from '../../common/each.js';
import { LiveService } from '../../common/live.service.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma, Question } from '../../generated/prisma/client.js';
import { toRouteEnd } from '../catalog/route-end.js';
import { NotificationsService, riderSelect } from '../notifications/notifications.service.js';
import { type QuestionDetails, QuestionsService } from '../questions/questions.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { checkLimits } from './limits.js';
import { MatchingService } from './matching.service.js';
import { dayOf, dayWindow, isTimeToAsk, MINUTE_MS, toDate, toMinute } from './minutes.js';
import { payloadOf, QuestionDetailsService } from './question-details.service.js';
import { RequestsService } from './requests.service.js';
import { SearchService } from './search.service.js';
import { isWithoutDriver, WAITING } from './statuses.js';
import { tripInclude } from './trip-view.js';
import { TripsService } from './trips.service.js';

type Tx = Prisma.TransactionClient;
const TYPE = 'no_driver_choice';
/** Раньше чем за двое суток не спрашиваем даже накануне вечером. */
const HORIZON_MS = 48 * 60 * MINUTE_MS;

const include = { seats: true, trip: true } satisfies Prisma.RequestInclude;
type Row = Prisma.RequestGetPayload<{ include: typeof include }>;

/** Водителя или времени нет: docs/02, NODRV-1…NODRV-4. */
@Injectable()
export class NoDriverService implements OnModuleInit {
  private readonly logger = new Logger('NoDriver');

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly live: LiveService,
    private readonly trips: TripsService,
    private readonly matching: MatchingService,
    private readonly requests: RequestsService,
    private readonly search: SearchService,
    private readonly questions: QuestionsService,
    private readonly details: QuestionDetailsService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    this.questions.register(TYPE, {
      // «Другая машина» это POST /trips/{id}/take с replaces: там человек выбирает место
      answers: (question) => payloadOf(question).options ?? [],
      view: (tx, question) => this.view(tx, question),
      isActual: async (tx, { requestId, payload }) => {
        const request = await tx.request.findUniqueOrThrow({
          where: { id: requestId ?? '' },
          include,
        });
        const until = untilOf(request);
        return until !== null && isSame(until, payload);
      },
      lock: async (tx, { requestId }) => {
        // маршрут и день не меняются: прочитать их можно до блокировки
        const request = await tx.request.findUniqueOrThrow({ where: { id: requestId ?? '' } });
        await this.lock(tx, request);
      },
      onAnswer: (tx, question, answer, actor) =>
        answer === 'later' ? this.goLater(tx, question, actor) : this.cancel(tx, question, actor),
      // закрывает closeDue: там и те, кого спросить нельзя
      onExpire: () => Promise.resolve(),
    });
  }

  /** NODRV-1: пассажирам один раз, что ищем вместе с диспетчером. */
  async alertDue(): Promise<void> {
    const now = this.clock.now();
    const settings = await this.settings.load();
    const trips = await this.prisma.trip.findMany({
      where: {
        status: { in: ['gathering', 'full'] },
        // срочным об этом сказано сразу, на экране поиска
        isUrgent: false,
        departsAt: { gt: now, lt: new Date(now.getTime() + HORIZON_MS) },
        requests: { some: { status: { in: [...WAITING] } } },
        // «Водитель отменил, ищем другого» они уже получили
        driverCancellations: { none: {} },
      },
    });
    const due = trips.filter(
      ({ departsAt, alertedFor }) =>
        departsAt &&
        alertedFor?.getTime() !== departsAt.getTime() &&
        isTimeToAsk(departsAt, now, settings, settings.no_driver_alert_before_min),
    );
    await eachSafely(this.logger, due, ({ id: tripId, departsAt }) =>
      this.live.transaction(async (tx) => {
        await this.trips.lock(tx, tripId);
        const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId } });
        const isSameTime = trip.departsAt?.getTime() === departsAt?.getTime();
        if (!trip.departsAt || !isWithoutDriver(trip.status) || !isSameTime) return;
        await tx.trip.update({ where: { id: tripId }, data: { alertedFor: trip.departsAt } });
        const riders = await tx.request.findMany({
          where: { tripId, status: { in: [...WAITING] } },
          select: riderSelect,
        });
        const mark = trip.departsAt.getTime();
        await this.notifications.toRiders(tx, 'no_driver_alert', { tripId, mark }, riders);
      }),
    );
  }

  /** NODRV-2, NODRV-3, NODRV-4 */
  async askDue(): Promise<void> {
    const now = this.clock.now();
    const settings = await this.settings.load();
    const rows = await this.prisma.request.findMany({
      where: {
        ...withoutDriver,
        userId: { not: null },
        OR: endsWithin({ gt: now, lt: new Date(now.getTime() + HORIZON_MS) }),
      },
      include: { ...include, questions: { where: { type: TYPE } } },
      orderBy: { createdAt: 'asc' },
    });
    const due = rows.filter((row) => {
      const until = untilOf(row);
      const before = row.isUrgent
        ? settings.urgent_choice_before_min
        : settings.no_driver_choice_before_min;
      return (
        until &&
        isTimeToAsk(until, now, settings, before) &&
        !row.questions.some(({ status, payload }) => status !== 'closed' && isSame(until, payload))
      );
    });
    await eachSafely(this.logger, due, (seen) =>
      this.live.transaction(async (tx) => {
        await this.lock(tx, seen);
        const request = await tx.request.findUniqueOrThrow({ where: { id: seen.id }, include });
        const until = untilOf(request);
        const { id: requestId, tripId, userId, trip } = request;
        // пока ждали блокировку, водитель нашёлся или время изменилось: посмотрим в другой раз
        if (!until || !tripId || !userId || until.getTime() !== untilOf(seen)?.getTime()) return;
        // прежний вопрос был о другом сроке
        await this.questions.close(tx, { requestId, type: TYPE });
        const question = await this.questions.ask(tx, {
          type: TYPE,
          tripId,
          requestId,
          userId,
          answerMin: (until.getTime() - now.getTime()) / MINUTE_MS,
          payload: {
            options: laterWindow(request, settings) ? ['later', 'cancel'] : ['cancel'],
            departsAt: trip?.departsAt?.toISOString() ?? null,
            until: until.toISOString(),
          },
        });
        if (question)
          await this.notifications.asked(tx, question, userId, { channel: 'push', mark: 'first' });
      }),
    );
  }

  /** NODRV-4: время вышло, заявка закрывается без последствий. */
  async closeDue(): Promise<void> {
    const rows = await this.prisma.request.findMany({
      where: { ...withoutDriver, OR: endsWithin({ lte: this.clock.now() }) },
      include,
    });
    await eachSafely(this.logger, rows, ({ id, ...seen }) =>
      this.live.transaction(async (tx) => {
        await this.lock(tx, { id, ...seen });
        const request = await tx.request.findUniqueOrThrow({ where: { id }, include });
        const until = untilOf(request);
        const { tripId } = request;
        if (!tripId || !until || until > this.clock.now()) return;
        await this.requests.leave(tx, { id, tripId }, 'cancelled_by_service', 'system');
        await this.questions.close(tx, { requestId: id });
        const rider = await tx.request.findUniqueOrThrow({ where: { id }, select: riderSelect });
        const mark = until.getTime();
        await this.notifications.toRiders(tx, 'request_closed', { tripId, mark }, [rider]);
      }),
    );
  }

  private async view(tx: Tx, question: Question): Promise<QuestionDetails> {
    const request = await tx.request.findUniqueOrThrow({
      where: { id: question.requestId ?? '' },
      include: { trip: { include: tripInclude } },
    });
    const { trip, seatsCount } = request;
    const user = question.userId ?? '';
    return {
      ...(await this.details.load(tx, question)),
      alternatives: trip ? await this.search.alternatives(tx, trip, user, seatsCount) : [],
    };
  }

  private async goLater(tx: Tx, { requestId }: Question, actor: `${string}:${string}`) {
    const now = this.clock.now();
    const settings = await this.settings.load(tx);
    const request = await tx.request.findUniqueOrThrow({
      where: { id: requestId ?? '' },
      include,
    });
    const later = laterWindow(request, settings);
    const { id, userId, isForOther } = request;
    if (!later || !userId) throw new Error(`Заявку ${id} отложить нельзя`);
    const window = { start: toMinute(later.windowStart), end: toMinute(later.windowEnd) };
    await checkLimits(tx, settings, { userId, window, isForOther, now, exceptId: id });
    await this.requests.search(tx, request, actor as `user:${string}`, 'later', later);
  }

  private async cancel(tx: Tx, { requestId }: Question, actor: `${string}:${string}`) {
    const request = await tx.request.findUniqueOrThrow({ where: { id: requestId ?? '' } });
    const { id, tripId, routeId } = request;
    if (!tripId) throw new Error(`Заявка ${id} без поездки`);
    const by = actor as `user:${string}`;
    await this.requests.leave(tx, { id, tripId }, 'cancelled_by_passenger', by);
    await this.questions.close(tx, { requestId: id });
    await this.matching.merge(tx, { routeId, day: dayOf(request) });
  }

  /** NODRV-1, NODRV-3: кому нужен водитель. Срочные здесь сразу. */
  async attention(): Promise<Attention['items']> {
    const now = this.clock.now();
    const settings = await this.settings.load();
    const soon = { gt: now, lt: new Date(now.getTime() + HORIZON_MS) };
    const trips = await this.prisma.trip.findMany({
      where: {
        status: { in: ['gathering', 'full'] },
        requests: { some: { status: { in: [...WAITING] } } },
        OR: [{ departsAt: soon }, { departsAt: null, windowEnd: soon }],
      },
      include: {
        route: { include: { fromCity: true, toCity: true } },
        fromPlace: true,
        toPlace: true,
        requests: {
          where: { status: { in: [...WAITING] } },
          include: { seats: { orderBy: { seatNo: 'asc' } } },
        },
      },
    });
    return trips.flatMap((trip) => {
      const { id, departsAt, windowEnd, route, isUrgent, requests } = trip;
      const until = departsAt ?? windowEnd;
      const before = settings.no_driver_alert_before_min;
      if (!isUrgent && !isTimeToAsk(until, now, settings, before)) return [];
      return {
        type: 'no_driver' as const,
        id,
        assignee: null,
        tripId: id,
        from: toRouteEnd(route.fromCity, trip.fromPlace),
        to: toRouteEnd(route.toCity, trip.toPlace),
        departsAt: departsAt?.toISOString() ?? null,
        until: until.toISOString(),
        isUrgent,
        riders: requests.map((one) => ({
          requestId: one.id,
          name: one.riderName,
          phone: one.riderPhone,
          seats: one.seats.map(({ seatNo }) => seatNo),
        })),
      };
    });
  }

  private lock(tx: Tx, request: Pick<Row, 'id' | 'userId' | 'routeId' | 'serviceDate'>) {
    const { id, userId, routeId } = request;
    const who = userId ? { userId } : undefined;
    const day = { routeId, day: dayOf(request) };
    return this.matching.lock(tx, day, who, { requests: { some: { id } } });
  }
}

const withoutDriver = {
  status: { in: [...WAITING] },
  trip: { status: { in: ['gathering', 'full'] } },
} satisfies Prisma.RequestWhereInput;

const endsWithin = (at: Prisma.DateTimeFilter) => [
  { trip: { departsAt: at } },
  { windowEnd: at, trip: { departsAt: null } },
];

/** До какого времени ищем: выезд, а пока его нет, конец промежутка. null: искать уже не нужно. */
function untilOf({ status, trip, windowEnd }: Row): Date | null {
  if (!trip || !isWithoutDriver(trip.status) || !WAITING.some((one) => one === status)) return null;
  return trip.departsAt ?? windowEnd;
}

const isSame = (until: Date, payload: Question['payload']) =>
  payloadOf({ payload } as Question).until === until.toISOString();

/**
 * «Выехать позже». Выезд был назначен: теперь едем строго после него, иначе подбор вернул бы
 * человека в ту же группу на то же время. null: сегодня позже уже не ездят.
 */
function laterWindow(request: Row, settings: Settings) {
  const { trip, windowStart, windowEnd, wantedAt } = request;
  const departsAt = trip?.departsAt;
  const from = toMinute(departsAt ?? windowEnd);
  const { end } = dayWindow(dayOf(request), settings);
  const to = Math.min(from + settings.later_search_min, end);
  if (to < from + settings.departure_round_min) return null;
  return {
    windowStart: departsAt ? toDate(from + settings.departure_round_min) : windowStart,
    windowEnd: toDate(to),
    wantedAt: departsAt ? toDate(to) : wantedAt,
  };
}
