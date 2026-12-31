import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import {
  type CaseChange,
  caseChangeSchema,
  type CaseQuery,
  caseQuerySchema,
  type ComplaintEntry,
  type ComplaintPage,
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
import { ComplaintsService } from '../reviews/complaints.service.js';
import { SosService } from '../safety/sos.service.js';

const COMPLAINT_ACTION = {
  open: 'complaint.release',
  in_work: 'complaint.take',
  resolved: 'complaint.resolve',
} as const;

/** «Споры и SOS». Взять и отпустить SOS можно в «Требует внимания». */
@Controller('admin')
export class AdminCasesController {
  constructor(
    private readonly sos: SosService,
    private readonly complaints: ComplaintsService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
  ) {}

  @Get('sos')
  @Roles('dispatcher', 'moderator', 'admin')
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

  @Get('complaints')
  @Roles('dispatcher', 'moderator', 'admin')
  complaintList(
    @Query(new ZodValidationPipe(caseQuerySchema)) query: CaseQuery,
  ): Promise<ComplaintPage> {
    return this.complaints.list(query);
  }

  /** ATT-2, REV-6 */
  @Patch('complaints/:id')
  @Roles('dispatcher', 'admin')
  changeComplaint(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Param('id', new ZodValidationPipe(z.uuid().toLowerCase())) id: string,
    @Body(new ZodValidationPipe(caseChangeSchema)) body: CaseChange,
  ): Promise<ComplaintEntry> {
    const operation = `PATCH /admin/complaints/${id}`;
    return this.idempotency.run({ key, actorId: staff.id, operation, body }, async (tx) => {
      const { entry, isNew } = await this.complaints.change(tx, id, staff, body);
      if (isNew)
        await this.audit.write(tx, {
          staffId: staff.id,
          action: COMPLAINT_ACTION[body.status],
          entity: 'Complaint',
          entityId: id,
          reason: body.status === 'resolved' ? body.resolution : undefined,
        });
      return entry;
    });
  }
}
