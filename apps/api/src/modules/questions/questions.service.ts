import { Injectable, Logger } from '@nestjs/common';
import type { Answered, QuestionList, QuestionView, Settings } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { Clock } from '../../common/clock.js';
import { eachSafely } from '../../common/each.js';
import { LiveService } from '../../common/live.service.js';
import { lockQuestion } from '../../common/locks.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma, Question } from '../../generated/prisma/client.js';
import type { QuestionType } from '../../generated/prisma/enums.js';
import { SettingsService } from '../settings/settings.service.js';

type Tx = Prisma.TransactionClient;
type Actor = `user:${string}` | `staff:${string}`;
const MINUTE_MS = 60_000;
/** «Не дозвонились, место оставляем»: потом диспетчер может ответить ещё раз. */
const KEEP = 'keep';

export type QuestionDetails = Pick<
  QuestionView,
  'from' | 'to' | 'departsAt' | 'price' | 'surchargePrice' | 'others' | 'alternatives'
>;

/** Что значит вопрос для поездки. Модуль вопроса регистрирует это при запуске. */
export interface QuestionHandler {
  answers: (question: Question) => readonly string[];
  /** Что может записать диспетчер, в том числе когда срок уже вышел (CONF-7). */
  staffAnswers?: (question: Question) => readonly string[];
  /** После этих ответов последнее слово за диспетчером (BOARD-4). */
  undecided?: readonly string[];
  /** Поездка изменилась, и отвечать уже не на что. Зовём под блокировкой. */
  isActual: (tx: Tx, question: Question) => Promise<boolean>;
  /** Через сколько минут напомнить тем, кто молчит. */
  reminders?: (settings: Settings) => { pushMin: number; smsMin: number };
  /** Поездку и людей блокируем до самого вопроса: порядок в docs/04, раздел 6. */
  lock: (tx: Tx, question: Question) => Promise<void>;
  /** Что показать на экране вопроса. */
  view: (tx: Tx, question: Question) => Promise<QuestionDetails>;
  onAnswer: (tx: Tx, question: Question, answer: string, actor: Actor) => Promise<void>;
  onExpire: (tx: Tx, question: Question) => Promise<void>;
  /** Записать напоминание. Отправит worker. */
  remind?: (tx: Tx, question: Question, channel: 'push' | 'sms') => Promise<void>;
}

export interface NewQuestion {
  type: QuestionType;
  /** Сколько минут на ответ. Считаем от этого момента, даже если worker опоздал спросить. */
  answerMin: number;
  tripId?: string;
  requestId?: string;
  userId?: string;
  payload?: Prisma.InputJsonObject;
}

@Injectable()
export class QuestionsService {
  private readonly logger = new Logger('Questions');
  private readonly handlers = new Map<QuestionType, QuestionHandler>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly live: LiveService,
  ) {}

  register(type: QuestionType, handler: QuestionHandler): void {
    if (this.handlers.has(type)) throw new Error(`Вопрос ${type} уже есть`);
    this.handlers.set(type, handler);
  }

  /** null: такой же вопрос уже открыт, второй раз не спрашиваем. */
  async ask(tx: Tx, { answerMin, ...question }: NewQuestion): Promise<Question | null> {
    this.handler(question.type);
    const askedAt = this.clock.now();
    const [created] = await tx.question.createManyAndReturn({
      data: [
        { ...question, askedAt, expiresAt: new Date(askedAt.getTime() + answerMin * MINUTE_MS) },
      ],
      skipDuplicates: true,
    });
    return created ?? null;
  }

  /** Главный первый ответ: повторный получает его же, даже если нажали другую кнопку. */
  async answer(tx: Tx, id: string, userId: string, answer: string): Promise<Answered> {
    const seen = await tx.question.findFirst({
      where: { id, ...ownedBy(userId) },
    });
    if (!seen) throw new AppError('NOT_FOUND');
    const handler = this.handler(seen.type);
    requireKnown(handler.answers(seen), answer);

    const question = await this.lock(tx, seen);
    if (question.status === 'answered' && question.answer) return { id, answer: question.answer };
    const now = this.clock.now();
    // срок вышел, а worker ещё не дошёл: на экране у человека время уже кончилось
    if (question.status !== 'open' || question.expiresAt <= now)
      throw new AppError('QUESTION_CLOSED');
    if (!(await handler.isActual(tx, question))) throw new AppError('QUESTION_CLOSED');
    const answered = await tx.question.update({
      where: { id },
      data: { status: 'answered', answer, answeredAt: now },
    });
    await handler.onAnswer(tx, answered, answer, `user:${userId}`);
    return { id, answer };
  }

  /** Кто отвечает, доказал ключ вопроса, а не вход. */
  async answerAsOwner(tx: Tx, id: string, answer: string): Promise<Answered> {
    const question = await tx.question.findUnique({ where: { id }, include: { request: true } });
    const userId = question?.userId ?? question?.request?.userId;
    if (!userId) throw new AppError('NOT_FOUND');
    return this.answer(tx, id, userId, answer);
  }

  /** CONF-7: ответ, который диспетчер узнал по телефону. */
  async staffAnswer(tx: Tx, id: string, staffId: string, answer: string): Promise<Answered> {
    const seen = await tx.question.findUnique({ where: { id } });
    if (!seen) throw new AppError('NOT_FOUND');
    const handler = this.handler(seen.type);
    requireKnown(handler.staffAnswers?.(seen) ?? [], answer);
    const question = await this.lock(tx, seen);
    const undecided = [KEEP, ...(handler.undecided ?? [])];
    if (question.status === 'answered' && question.answer && !undecided.includes(question.answer))
      return { id, answer: question.answer };
    if (question.status === 'closed' || !(await handler.isActual(tx, question)))
      throw new AppError('QUESTION_CLOSED');
    const answered = await tx.question.update({
      where: { id },
      data: {
        status: 'answered',
        answer,
        answeredAt: this.clock.now(),
        answeredByStaffId: staffId,
      },
    });
    if (answer !== KEEP) await handler.onAnswer(tx, answered, answer, `staff:${staffId}`);
    return { id, answer };
  }

  /**
   * Вопрос больше не нужен: поездка изменилась. Перед этим нужна блокировка поездки: она же
   * не даёт в это время ответить, поэтому сами вопросы заранее не блокируем.
   */
  async close(tx: Tx, where: Prisma.QuestionWhereInput): Promise<void> {
    await tx.question.updateMany({
      where: { ...where, status: 'open' },
      data: { status: 'closed' },
    });
  }

  /** На что человеку нужно ответить сейчас, самое срочное сверху. */
  async list(userId: string): Promise<QuestionList> {
    const now = this.clock.now();
    const rows = await this.prisma.question.findMany({
      where: { ...ownedBy(userId), status: 'open', expiresAt: { gt: now } },
      orderBy: { expiresAt: 'asc' },
    });
    const items = await Promise.all(rows.map((row) => this.toView(row)));
    return { items: items.filter(({ status }) => status === 'open') };
  }

  async one(id: string, userId: string): Promise<QuestionView> {
    const question = await this.prisma.question.findFirst({ where: { id, ...ownedBy(userId) } });
    if (!question) throw new AppError('NOT_FOUND');
    return this.toView(question);
  }

  private async toView(question: Question): Promise<QuestionView> {
    const { id, type, answer, expiresAt, tripId, requestId } = question;
    const handler = this.handler(type);
    const now = this.clock.now();
    let { status } = question;
    // worker до него ещё не дошёл, а отвечать уже поздно или не на что
    if (status === 'open' && !(await handler.isActual(this.prisma, question))) status = 'closed';
    else if (status === 'open' && expiresAt <= now) status = 'expired';
    return {
      id,
      type,
      status,
      answer,
      options: [...handler.answers(question)],
      expiresAt: expiresAt.toISOString(),
      now: now.toISOString(),
      tripId,
      requestId,
      ...(await handler.view(this.prisma, question)),
    };
  }

  /** Срок вышел. Зовёт worker. */
  async expireDue(): Promise<void> {
    const due = await this.prisma.question.findMany({
      where: { status: 'open', expiresAt: { lte: this.clock.now() } },
      orderBy: { expiresAt: 'asc' },
    });
    await eachSafely(this.logger, due, (seen) =>
      this.live.transaction(async (tx) => {
        const question = await this.lock(tx, seen);
        // ответили или закрыли, пока мы ждали
        if (question.status !== 'open') return;
        const handler = this.handler(question.type);
        const isActual = await handler.isActual(tx, question);
        const expired = await tx.question.update({
          where: { id: question.id },
          data: { status: isActual ? 'expired' : 'closed' },
        });
        if (isActual) await handler.onExpire(tx, expired);
      }),
    );
  }

  /** CONF-2: повтор и SMS тем, кто молчит. Зовёт worker. */
  async remindDue(): Promise<void> {
    const settings = await this.settings.load();
    for (const [type, { reminders, remind }] of this.handlers) {
      if (!reminders || !remind) continue;
      const { pushMin, smsMin } = reminders(settings);
      for (const [channel, field, afterMin] of [
        ['push', 'remindedAt', pushMin],
        ['sms', 'smsAt', smsMin],
      ] as const) {
        const now = this.clock.now();
        const where = { status: 'open', [field]: null, expiresAt: { gt: now } } as const;
        const due = await this.prisma.question.findMany({
          where: {
            ...where,
            type,
            askedAt: { lte: new Date(now.getTime() - afterMin * MINUTE_MS) },
          },
        });
        await eachSafely(this.logger, due, ({ id }) =>
          this.live.transaction(async (tx) => {
            const [question] = await tx.question.updateManyAndReturn({
              where: { ...where, id },
              data: { [field]: now },
            });
            // уже ответил или напомнил другой worker
            if (question) await remind(tx, question, channel);
          }),
        );
      }
    }
  }

  private async lock(tx: Tx, question: Question): Promise<Question> {
    await this.handler(question.type).lock(tx, question);
    await lockQuestion(tx, question.id);
    return tx.question.findUniqueOrThrow({ where: { id: question.id } });
  }

  private handler(type: QuestionType): QuestionHandler {
    const handler = this.handlers.get(type);
    if (!handler) throw new Error(`Вопрос ${type} ещё не сделан`);
    return handler;
  }
}

function requireKnown(answers: readonly string[], answer: string): void {
  if (!answers.includes(answer))
    throw new AppError('VALIDATION', { fields: [{ path: 'answer', code: 'custom' }] });
}

const ownedBy = (userId: string) => ({ OR: [{ userId }, { request: { userId } }] });
