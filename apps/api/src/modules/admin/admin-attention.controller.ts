import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { type Answered, type Attention, type StaffAnswer, staffAnswerSchema } from '@taxi/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { IdempotencyService, OptionalIdempotencyKey } from '../../common/idempotency.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { CurrentStaff, Roles } from '../auth/auth.guard.js';
import type { AuthStaff } from '../auth/staff-sessions.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { NoDriverService } from '../trips/no-driver.service.js';
import { RideConfirmService } from '../trips/ride-confirm.service.js';

@Controller('admin')
export class AdminAttentionController {
  constructor(
    private readonly confirms: RideConfirmService,
    private readonly noDriver: NoDriverService,
    private readonly questions: QuestionsService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
  ) {}

  @Get('attention')
  @Roles('dispatcher', 'moderator', 'admin')
  async attention(): Promise<Attention> {
    const found = await Promise.all([this.noDriver.attention(), this.confirms.attention()]);
    const until = (one: Attention['items'][number]) =>
      one.type === 'no_driver' ? one.until : one.departsAt;
    // время в ISO одной длины: порядок строк это порядок времени
    return { items: found.flat().sort((a, b) => (until(a) < until(b) ? -1 : 1)) };
  }

  @Post('questions/:id/answer')
  @HttpCode(200)
  @Roles('dispatcher', 'admin')
  answer(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Param('id', new ZodValidationPipe(z.uuid().toLowerCase())) id: string,
    @Body(new ZodValidationPipe(staffAnswerSchema)) body: StaffAnswer,
  ): Promise<Answered> {
    const operation = `POST /admin/questions/${id}/answer`;
    return this.idempotency.run({ key, actorId: staff.id, operation, body }, async (tx) => {
      const result = await this.questions.staffAnswer(tx, id, staff.id, body.answer);
      await this.audit.write(tx, {
        staffId: staff.id,
        action: 'question.answer',
        entity: 'Question',
        entityId: id,
        // человек мог ответить сам раньше: пишем то, что действует
        after: { answer: result.answer },
      });
      return result;
    });
  }
}
