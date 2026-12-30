import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  type Answer,
  type AnswerByKey,
  type Answered,
  answerByKeySchema,
  answerSchema,
  type QuestionList,
  type QuestionView,
} from '@taxi/shared';
import { z } from 'zod';
import { AnswerKeyService } from '../../common/answer-key.service.js';
import { AppError } from '../../common/app-error.js';
import { IdempotencyService, OptionalIdempotencyKey } from '../../common/idempotency.js';
import { LiveService } from '../../common/live.service.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { type AuthUser, CurrentUser, Public } from '../auth/auth.guard.js';
import { QuestionsService } from './questions.service.js';

@Controller('questions')
export class QuestionsController {
  constructor(
    private readonly questions: QuestionsService,
    private readonly idempotency: IdempotencyService,
    private readonly keys: AnswerKeyService,
    private readonly live: LiveService,
  ) {}

  @Get()
  list(@CurrentUser() user: AuthUser): Promise<QuestionList> {
    return this.questions.list(user.id);
  }

  @Get(':id')
  one(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(z.uuid().toLowerCase())) id: string,
  ): Promise<QuestionView> {
    return this.questions.one(id, user.id);
  }

  @Post(':id/answer')
  @HttpCode(200)
  answer(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodValidationPipe(z.uuid().toLowerCase())) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(answerSchema)) body: Answer,
  ): Promise<Answered> {
    const call = { key, actorId: user.id, operation: `POST /questions/${id}/answer`, body };
    return this.idempotency.run(call, (tx) => this.questions.answer(tx, id, user.id, body.answer));
  }

  /** Кнопка в уведомлении. Приложение закрыто, вход мог устареть: вместо него ключ вопроса. */
  @Public()
  @Post(':id/answer-by-key')
  @HttpCode(200)
  answerByKey(
    @Param('id', new ZodValidationPipe(z.uuid().toLowerCase())) id: string,
    @Body(new ZodValidationPipe(answerByKeySchema)) { key, answer }: AnswerByKey,
  ): Promise<Answered> {
    if (!this.keys.isValid(id, key)) throw new AppError('FORBIDDEN');
    return this.live.transaction((tx) => this.questions.answerAsOwner(tx, id, answer));
  }
}
