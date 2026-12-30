import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { CAR_SEATS, intersect, type SeatPlan, type Settings } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { eachSafely } from '../../common/each.js';
import { LiveService } from '../../common/live.service.js';
import { isNight } from '../../common/night.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma, Question } from '../../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { checkLimits } from './limits.js';
import {
  MatchingService,
  type RequestRow,
  type Row,
  seatsBeside,
  type ServiceDay,
} from './matching.service.js';
import { dayOf, earliestDeparture, MINUTE_MS, toDate, toMinute, toWindow } from './minutes.js';
import { payloadOf, QuestionDetailsService } from './question-details.service.js';
import { isWithoutDriver, WAITING } from './statuses.js';
import { TripsService } from './trips.service.js';

type Tx = Prisma.TransactionClient;
const TYPE = 'time_offer';

interface Offer {
  request: RequestRow;
  target: Row;
  seats: SeatPlan;
  /** Минута выезда, которую предлагаем. */
  at: number;
  gap: number;
}

/** Есть машина чуть раньше или позже: docs/02, TIME-5 и TIME-7. */
@Injectable()
export class TimeOffersService implements OnModuleInit {
  private readonly logger = new Logger('TimeOffers');

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly live: LiveService,
    private readonly trips: TripsService,
    private readonly matching: MatchingService,
    private readonly questions: QuestionsService,
    private readonly details: QuestionDetailsService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    this.questions.register(TYPE, {
      answers: () => ['yes', 'no'],
      view: (tx, question) => this.details.load(tx, question),
      // место не держим: его могли занять (TIME-7)
      isActual: async (tx, question) => (await this.current(tx, question)) !== null,
      lock: async (tx, { requestId }) => {
        // маршрут и день не меняются: прочитать их можно до блокировки
        const request = await tx.request.findUniqueOrThrow({ where: { id: requestId ?? '' } });
        const { id, userId, routeId } = request;
        const day = { routeId, day: dayOf(request) };
        const who = userId ? { userId } : undefined;
        await this.matching.lock(tx, day, who, { requests: { some: { id } } });
      },
      onAnswer: async (tx, question, answer, actor) => {
        if (answer === 'yes') await this.accept(tx, question, actor);
      },
      // TIME-5: остаётся в поиске
      onExpire: () => Promise.resolve(),
    });
  }

  /** Зовёт worker. */
  async offerDue(): Promise<void> {
    // ночью не пишем: утром предложение ещё будет
    if (isNight(this.clock.now(), await this.settings.load())) return;
    const days = (await this.matching.openDays()).map((day) => ({
      ...day,
      id: `${day.routeId} ${day.day}`,
    }));
    await eachSafely(this.logger, days, async (day) => {
      // сначала смотрим без блокировки: почти всегда предложить нечего
      const requestIds = (await this.find(this.prisma, day)).map(({ request }) => request.id);
      for (const requestId of new Set(requestIds)) await this.offer(day, requestId);
    });
  }

  private async offer(day: ServiceDay, requestId: string): Promise<void> {
    await this.live.transaction(async (tx) => {
      const { userId } = await tx.request.findUniqueOrThrow({ where: { id: requestId } });
      if (!userId) return;
      await this.matching.lock(tx, day, { userId });
      const best = (await this.find(tx, day)).find(({ request }) => request.id === requestId);
      if (!best) return;
      const { request, target, seats, at } = best;
      const now = this.clock.now();
      const settings = await this.settings.load(tx);
      if (!(await this.isAllowed(tx, request, at, settings))) return;
      const mine = seats.get(requestId) ?? [];
      const question = await this.questions.ask(tx, {
        type: TYPE,
        tripId: target.id,
        requestId,
        userId,
        answerMin: Math.min(settings.time_offer_min, at - now.getTime() / MINUTE_MS),
        payload: {
          departsAt: toDate(at).toISOString(),
          price: mine.reduce<number>(
            (sum, seatNo) => sum + (seatNo === 1 ? request.priceFront : request.priceBack),
            0,
          ),
        },
      });
      if (question)
        await this.notifications.asked(tx, question, userId, { channel: 'push', mark: 'first' });
    });
  }

  /** TIME-9: на это время у человека может быть другая своя поездка. */
  private async isAllowed(tx: Tx, request: RequestRow, at: number, settings: Settings) {
    try {
      await this.limits(tx, request, at, settings);
      return true;
    } catch (error) {
      if (error instanceof AppError) return false;
      throw error;
    }
  }

  private limits(tx: Tx, request: RequestRow, at: number, settings: Settings): Promise<void> {
    const { id, userId, isForOther } = request;
    return checkLimits(tx, settings, {
      userId: userId ?? '',
      window: stretch(request, at),
      isForOther,
      now: this.clock.now(),
      exceptId: id,
    });
  }

  /** Кому что предложить, лучшее сверху: сначала с водителем, потом ближе по времени. */
  private async find(tx: Tx, day: ServiceDay): Promise<Offer[]> {
    const rows = await this.matching.load(tx, day);
    const settings = await this.settings.load(tx);
    const waiting = rows
      .filter(isSearching)
      .flatMap((source) => source.requests.map((request) => ({ source, request })));
    const asked = await tx.question.findMany({
      where: {
        type: TYPE,
        requestId: { in: waiting.map(({ request }) => request.id) },
        status: { not: 'closed' },
      },
    });
    const offers = waiting.flatMap(({ source, request }) => {
      const mine = asked.filter(({ requestId }) => requestId === request.id);
      // TIME-7: одно предложение сразу
      if (!request.userId || mine.some(({ status }) => status === 'open')) return [];
      return rows
        .filter(({ id }) => !mine.some(({ tripId }) => tripId === id))
        .flatMap((target) => this.fit(source, request, target, settings) ?? []);
    });
    return offers.sort(
      (a, b) =>
        Number(isWithoutDriver(a.target.status)) - Number(isWithoutDriver(b.target.status)) ||
        a.gap - b.gap ||
        (a.target.id < b.target.id ? -1 : 1),
    );
  }

  /** asked: уже предложенное время. Оно должно ещё подходить машине. */
  private fit(
    source: Row,
    request: RequestRow,
    target: Row,
    settings: Settings,
    asked?: number,
  ): Offer | null {
    const now = this.clock.now();
    if (target.id === source.id || target.driver?.userId === request.userId) return null;
    const people = target.seats.filter(({ status }) => status === 'taken' || status === 'own');
    // группу без водителя предлагаем, только если этот человек её соберёт
    if (isWithoutDriver(target.status) && people.length + request.seatsCount !== CAR_SEATS)
      return null;
    const open = intersect(
      target.departsAt
        ? { start: toMinute(target.departsAt), end: toMinute(target.departsAt) }
        : toWindow(target),
      { start: earliestDeparture(now, settings), end: Infinity },
    );
    const window = toWindow(request);
    // время и так подходит: этим занимается подбор
    if (!open || intersect(open, window)) return null;
    const at = asked ?? (open.start > window.end ? open.start : open.end);
    const gap = Math.max(at - window.end, window.start - at);
    if (gap > settings.offer_gap_min || at < open.start || at > open.end) return null;
    const seats = seatsBeside(target, request, source, now);
    return seats && { request, target, seats, at, gap };
  }

  private async current(tx: Tx, question: Question): Promise<Offer | null> {
    const { requestId, tripId } = question;
    const { departsAt } = payloadOf(question);
    const found = await tx.request.findUniqueOrThrow({ where: { id: requestId ?? '' } });
    const rows = await this.matching.load(tx, { routeId: found.routeId, day: dayOf(found) });
    const target = rows.find(({ id }) => id === tripId);
    const source = rows.find(({ id }) => id === found.tripId);
    const request = source?.requests.find(({ id }) => id === requestId);
    if (!target || !source || !request || !departsAt || !isSearching(source)) return null;
    const settings = await this.settings.load(tx);
    return this.fit(source, request, target, settings, toMinute(new Date(departsAt)));
  }

  private async accept(
    tx: Tx,
    question: Question,
    actor: `user:${string}` | `staff:${string}`,
  ): Promise<void> {
    const offer = await this.current(tx, question);
    if (!offer) throw new AppError('QUESTION_CLOSED');
    const { request, target, seats, at } = offer;
    const { id } = request;
    await this.limits(tx, request, at, await this.settings.load(tx));
    const window = stretch(request, at);
    await tx.request.update({
      where: { id },
      data: {
        windowStart: toDate(window.start),
        windowEnd: toDate(window.end),
        joinedAt: this.clock.now(),
        confirmedAt: null,
        agreedSurcharge: null,
      },
    });
    await this.questions.close(tx, { requestId: id });
    await this.matching.move(tx, request, target.id, seats, actor, {
      reason: 'time_offer',
      seen: id,
    });
    await this.trips.settle(tx, target.id, {
      type: 'joined',
      actor,
      data: { requestId: id, seats: seats.get(id) ?? [] },
    });
    // CANC-12
    await this.matching.merge(tx, { routeId: request.routeId, day: dayOf(request) }, id);
  }
}

/** Ещё ищет: водителя нет и время не назначено. */
const isSearching = ({ status, departsAt, requests }: Row) =>
  status === 'gathering' &&
  !departsAt &&
  requests.some((request) => WAITING.some((one) => one === request.status));

/** Промежуток вместе с новым временем: человек на него согласен. */
function stretch(request: RequestRow, at: number) {
  const { start, end } = toWindow(request);
  return { start: Math.min(start, at), end: Math.max(end, at) };
}
