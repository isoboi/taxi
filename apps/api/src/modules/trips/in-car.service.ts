import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { Attention } from '@taxi/shared';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma, Question } from '../../generated/prisma/client.js';
import { toRouteEnd } from '../catalog/route-end.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { areContactsVisible } from './contacts.js';
import { hasOwnPeople } from './driver-trip-view.js';
import { DriverTripsService } from './driver-trips.service.js';
import { NoShowsService } from './no-shows.service.js';
import { QuestionDetailsService } from './question-details.service.js';
import { TripsService } from './trips.service.js';

type Tx = Prisma.TransactionClient;
const TYPE = 'in_car';
const NOT_SEEN = 'not_seen';

/** «Вы в машине?»: водитель отметил «Не пришёл», спрашиваем самого человека (BOARD-4). */
@Injectable()
export class InCarService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly trips: TripsService,
    private readonly driverTrips: DriverTripsService,
    private readonly noShows: NoShowsService,
    private readonly questions: QuestionsService,
    private readonly details: QuestionDetailsService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    this.questions.register(TYPE, {
      answers: () => ['yes', NOT_SEEN, 'no'],
      // диспетчер решает, только когда человек машину не нашёл. Уже решил другой: увидит его ответ
      staffAnswers: ({ answer, answeredByStaffId }) =>
        answer === NOT_SEEN || answeredByStaffId ? ['no', 'excused'] : [],
      undecided: [NOT_SEEN],
      view: (tx, question) => this.details.load(tx, question),
      isActual: (tx, question) => this.isActual(tx, question),
      lock: (tx, { tripId }) => this.trips.lock(tx, tripId ?? ''),
      onAnswer: (tx, question, answer, actor) => this.onAnswer(tx, question, answer, actor),
      onExpire: (tx, question) => this.settle(tx, question),
    });
  }

  /** Водитель отметил «Не пришёл». Неявку засчитаем после ответа или молчания. */
  async missed(
    tx: Tx,
    tripId: string,
    { id: requestId, userId }: { id: string; userId: string | null },
  ): Promise<void> {
    // заказал по телефону, приложения нет: спросить некого
    if (!userId) return this.settle(tx, { tripId, requestId });
    const { in_car_answer_min: answerMin } = await this.settings.load(tx);
    const question = await this.questions.ask(tx, { type: TYPE, tripId, requestId, answerMin });
    if (question)
      await this.notifications.asked(tx, question, userId, { channel: 'push', mark: 'first' });
  }

  /** Водитель увидел человека и отметил «Сел в машину». */
  async found(tx: Tx, requestId: string): Promise<void> {
    await this.questions.close(tx, { requestId, type: TYPE });
    await this.noShows.forget(tx, requestId);
  }

  private async isActual(tx: Tx, { tripId, requestId, answer }: Question): Promise<boolean> {
    const request = await tx.request.findUniqueOrThrow({
      where: { id: requestId ?? '' },
      include: { trip: true },
    });
    if (request.status !== 'no_show' || request.tripId !== tripId) return false;
    // поездки уже нет, но решить, была ли неявка, диспетчер всё равно может
    return request.trip?.status !== 'cancelled' || answer === NOT_SEEN;
  }

  private async onAnswer(
    tx: Tx,
    question: Question,
    answer: string,
    actor: `user:${string}` | `staff:${string}`,
  ): Promise<void> {
    const { tripId, requestId } = question;
    if (!tripId || !requestId) throw new Error(`Вопрос ${question.id} без заявки`);
    if (answer === 'no') return this.settle(tx, question);
    if (answer === 'excused') return this.closeEmpty(tx, tripId);

    const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId } });
    if (answer === NOT_SEEN) {
      const { driverId } = trip;
      if (driverId) await this.notifications.passengerWaiting(tx, { tripId, requestId, driverId });
      return;
    }
    await this.trips.change(tx, {
      tripId,
      requests: [{ id: requestId, to: trip.status === 'completed' ? 'completed' : 'onboard' }],
      event: { type: 'in_car', actor, data: { requestId } },
    });
    await tx.tripSeat.updateMany({
      where: { tripId, requestId, boardedAt: null },
      data: { boardedAt: this.clock.now() },
    });
  }

  /** Человек точно не поехал. */
  private async settle(
    tx: Tx,
    { tripId, requestId }: Pick<Question, 'tripId' | 'requestId'>,
  ): Promise<void> {
    if (!tripId || !requestId) throw new Error('Неявка без заявки');
    const { userId } = await tx.request.findUniqueOrThrow({ where: { id: requestId } });
    await this.noShows.add(tx, { userId, requestId, tripId, isLateCancel: false });
    await this.closeEmpty(tx, tripId);
  }

  /** BOARD-10: не пришёл никто. Пока кто-то может ответить «я здесь», водитель ждёт. */
  private async closeEmpty(tx: Tx, tripId: string): Promise<void> {
    const trip = await this.driverTrips.load(tx, tripId);
    const isEmpty = trip.requests.every(({ status }) => status === 'no_show');
    if (trip.status !== 'boarding' || !isEmpty || hasOwnPeople(trip)) return;
    const waiting = await tx.question.count({
      where: {
        tripId,
        type: TYPE,
        OR: [{ status: 'open' }, { status: 'answered', answer: NOT_SEEN }],
      },
    });
    if (waiting > 0) return;
    await this.trips.change(tx, {
      tripId,
      to: 'cancelled',
      event: { type: 'nobody_came', actor: 'system' },
    });
  }

  /** Случаи диспетчера: не видит машину и спор «я в машине». */
  async attention(): Promise<Attention['items']> {
    const now = this.clock.now();
    const settings = await this.settings.load();
    const rows = await this.prisma.question.findMany({
      where: {
        type: TYPE,
        status: 'answered',
        OR: [
          { answer: NOT_SEEN, request: { status: 'no_show' } },
          { answer: 'yes', request: { status: { in: ['onboard', 'completed'] } } },
        ],
      },
      include: {
        request: true,
        trip: {
          include: {
            route: { include: { fromCity: true, toCity: true } },
            fromPlace: true,
            toPlace: true,
            driver: { include: { user: true } },
          },
        },
      },
    });
    return rows.flatMap(({ id, answer, answeredAt, request, trip }) => {
      if (!request || !trip?.departsAt || !trip.driver) return [];
      const { completedAt, driver } = trip;
      // доехали: спорить не о чем. Ответил уже после завершения: разбираемся, пока видны телефоны
      const isLate = completedAt && answeredAt && answeredAt > completedAt;
      const isOpen = !completedAt || (isLate && areContactsVisible(trip, now, settings));
      if (answer === 'yes' && !isOpen) return [];
      return {
        type: answer === 'yes' ? ('in_car_dispute' as const) : ('passenger_waiting' as const),
        id,
        assignee: null,
        questionId: id,
        requestId: request.id,
        tripId: trip.id,
        departsAt: trip.departsAt.toISOString(),
        from: toRouteEnd(trip.route.fromCity, trip.fromPlace),
        to: toRouteEnd(trip.route.toCity, trip.toPlace),
        riderName: request.riderName,
        riderPhone: request.riderPhone,
        driver: { id: driver.id, name: driver.user.name, phone: driver.user.phone },
      };
    });
  }
}
