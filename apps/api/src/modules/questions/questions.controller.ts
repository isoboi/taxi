import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  type Answer,
  type Answered,
  answerSchema,
  type QuestionList,
  type QuestionView,
} from '@taxi/shared';
import { z } from 'zod';
import { IdempotencyService, OptionalIdempotencyKey } from '../../common/idempotency.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { QuestionsService } from './questions.service.js';

@Controller('questions')
export class QuestionsController {
  constructor(
    private readonly questions: QuestionsService,
    private readonly idempotency: IdempotencyService,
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
}
