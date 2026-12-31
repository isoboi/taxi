import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import {
  type CaseQuery,
  caseQuerySchema,
  type Resolution,
  resolutionSchema,
  type SosEntry,
  type SosPage,
} from '@taxi/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { IdempotencyService, OptionalIdempotencyKey } from '../../common/idempotency.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { CurrentStaff, Roles } from '../auth/auth.guard.js';
import type { AuthStaff } from '../auth/staff-sessions.service.js';
import { SosService } from '../safety/sos.service.js';

/** «Споры и SOS». Взять и отпустить SOS можно в «Требует внимания». */
@Controller('admin')
export class AdminCasesController {
  constructor(
    private readonly sos: SosService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
  ) {}

  @Get('sos')
  @Roles('dispatcher', 'admin')
  list(@Query(new ZodValidationPipe(caseQuerySchema)) query: CaseQuery): Promise<SosPage> {
    return this.sos.list(query);
  }

  @Patch('sos/:id')
  @Roles('dispatcher', 'admin')
  resolve(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Param('id', new ZodValidationPipe(z.uuid().toLowerCase())) id: string,
    @Body(new ZodValidationPipe(resolutionSchema)) body: Resolution,
  ): Promise<SosEntry> {
    const operation = `PATCH /admin/sos/${id}`;
    return this.idempotency.run({ key, actorId: staff.id, operation, body }, async (tx) => {
      const { entry, isNew } = await this.sos.resolve(tx, id, staff.id, body.resolution);
      if (isNew)
        await this.audit.write(tx, {
          staffId: staff.id,
          action: 'sos.resolve',
          entity: 'SosEvent',
          entityId: id,
          reason: body.resolution,
        });
      return entry;
    });
  }
}
