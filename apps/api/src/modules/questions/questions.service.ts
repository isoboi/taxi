import { Injectable, Logger } from '@nestjs/common';
import type { Answered, Settings } from '@taxi/shared';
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
const MINUTE_MS = 60_000;

/** Что значит вопрос для поездки. Модуль вопроса регистрирует это при запуске. */
export interface QuestionHandler {
  answers: readonly string[];
  /** Через сколько минут напомнить тем, кто молчит. */
  reminders?: (settings: Settings) => { pushMin: number; smsMin: number };
  /** Поездку и людей блокируем до самого вопроса: порядок в docs/04, раздел 6. */
  lock: (tx: Tx, question: Question) => Promise<void>;
  onAnswer: (tx: Tx, question: Question, answer: string) => Promise<void>;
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
      where: { id, OR: [{ userId }, { request: { userId } }] },
    });
    if (!seen) throw new AppError('NOT_FOUND');
    const handler = this.handler(seen.type);
    if (!handler.answers.includes(answer))
      throw new AppError('VALIDATION', { fields: [{ path: 'answer', code: 'custom' }] });

    const question = await this.lock(tx, seen);
    if (question.status === 'answered' && question.answer) return { id, answer: question.answer };
    const now = this.clock.now();
    // срок вышел, а worker ещё не дошёл: на экране у человека время уже кончилось
    if (question.status !== 'open' || question.expiresAt <= now)
      throw new AppError('QUESTION_CLOSED');
    const answered = await tx.question.update({
      where: { id },
      data: { status: 'answered', answer, answeredAt: now },
    });
    await handler.onAnswer(tx, answered, answer);
    return { id, answer };
  }

  /** Вопрос больше не нужен: поездка изменилась. Перед этим нужна блокировка поездки. */
  async close(
    tx: Tx,
    where: ({ tripId: string } | { requestId: string }) & { type?: QuestionType },
  ): Promise<void> {
    // порядок по id: два закрытия сразу не ждут друг друга вечно
    const open = await tx.question.findMany({
      where: { ...where, status: 'open' },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    for (const { id } of open) await lockQuestion(tx, id);
    await tx.question.updateMany({
      where: { id: { in: open.map(({ id }) => id) }, status: 'open' },
      data: { status: 'closed' },
    });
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
        const expired = await tx.question.update({
          where: { id: question.id },
          data: { status: 'expired' },
        });
        await this.handler(question.type).onExpire(tx, expired);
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
