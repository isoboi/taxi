import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  type Answered,
  type Attention,
  type AttentionTaken,
  type AttentionType,
  attentionTypeSchema,
  type StaffAnswer,
  staffAnswerSchema,
  type Summary,
} from '@taxi/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { IdempotencyService, OptionalIdempotencyKey } from '../../common/idempotency.js';
import { LiveService } from '../../common/live.service.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { CurrentStaff, Roles } from '../auth/auth.guard.js';
import type { AuthStaff } from '../auth/staff-sessions.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { AttentionService } from '../trips/attention.service.js';

const idParam = new ZodValidationPipe(z.uuid().toLowerCase());
const typeParam = new ZodValidationPipe(attentionTypeSchema);

@Controller('admin')
export class AdminAttentionController {
  constructor(
    private readonly cases: AttentionService,
    private readonly questions: QuestionsService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly live: LiveService,
  ) {}

  @Get('attention')
  @Roles('dispatcher', 'moderator', 'admin')
  attention(): Promise<Attention> {
    return this.cases.list();
  }

  @Get('summary')
  @Roles('dispatcher', 'moderator', 'admin')
  summary(): Promise<Summary> {
    return this.cases.summary();
  }

  /** ATT-2 */
  @Post('attention/:type/:id/take')
  @HttpCode(200)
  @Roles('dispatcher', 'admin')
  take(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Param('type', typeParam) type: AttentionType,
    @Param('id', idParam) id: string,
  ): Promise<AttentionTaken> {
    const operation = `POST /admin/attention/${type}/${id}/take`;
    return this.idempotency.run({ key, actorId: staff.id, operation, body: null }, async (tx) => {
      const { assignee, isNew } = await this.cases.take(tx, type, id, staff.id);
      if (isNew) await this.log(tx, staff.id, 'attention.take', type, id);
      return { assignee };
    });
  }

  @Delete('attention/:type/:id/take')
  @HttpCode(204)
  @Roles('dispatcher', 'admin')
  release(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Param('type', typeParam) type: AttentionType,
    @Param('id', idParam) id: string,
  ): Promise<void> {
    const operation = `DELETE /admin/attention/${type}/${id}/take`;
    return this.idempotency.run({ key, actorId: staff.id, operation, body: null }, async (tx) => {
      if (await this.cases.release(tx, type, id, staff))
        await this.log(tx, staff.id, 'attention.release', type, id);
    });
  }

  @Post('questions/:id/answer')
  @HttpCode(200)
  @Roles('dispatcher', 'admin')
  answer(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Param('id', idParam) id: string,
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
      this.live.toStaff(tx, 'attention.changed', {});
      return result;
    });
  }

  private log(
    tx: Prisma.TransactionClient,
    staffId: string,
    action: 'attention.take' | 'attention.release',
    type: AttentionType,
    id: string,
  ): Promise<void> {
    this.live.toStaff(tx, 'attention.changed', {});
    const entityId = `${type}:${id}`;
    return this.audit.write(tx, { staffId, action, entity: 'Attention', entityId });
  }
}
