import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { type Blocks, type StaffReasonBody, staffReasonBodySchema } from '@taxi/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { IdempotencyService, OptionalIdempotencyKey } from '../../common/idempotency.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { CurrentStaff, Roles } from '../auth/auth.guard.js';
import type { AuthStaff } from '../auth/staff-sessions.service.js';
import { DriverBlocksService } from '../drivers/driver-blocks.service.js';
import { NoShowsService } from '../trips/no-shows.service.js';

const idParam = new ZodValidationPipe(z.uuid().toLowerCase());
const reasonBody = new ZodValidationPipe(staffReasonBodySchema);

/** Блокировки водителей и неявки пассажиров. */
@Controller('admin')
export class AdminPenaltiesController {
  constructor(
    private readonly blocks: DriverBlocksService,
    private readonly noShows: NoShowsService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
  ) {}

  @Get('blocks')
  @Roles('dispatcher', 'moderator', 'admin')
  list(): Promise<Blocks> {
    return this.blocks.adminList();
  }

  /** CANC-11 */
  @Post('blocks/:id/lift')
  @HttpCode(204)
  @Roles('admin')
  lift(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Param('id', idParam) id: string,
    @Body(reasonBody) body: StaffReasonBody,
  ): Promise<void> {
    const operation = `POST /admin/blocks/${id}/lift`;
    return this.idempotency.run({ key, actorId: staff.id, operation, body }, async (tx) => {
      const { reason } = body;
      const driverId = await this.blocks.lift(tx, id, staff.id, reason);
      if (!driverId) return;
      await this.audit.write(tx, {
        staffId: staff.id,
        action: 'driver.unblock',
        entity: 'Driver',
        entityId: driverId,
        after: { blockId: id },
        reason,
      });
    });
  }

  /** CANC-14 */
  @Post('no-shows/:id/remove')
  @HttpCode(204)
  @Roles('dispatcher', 'admin')
  remove(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Param('id', idParam) id: string,
    @Body(reasonBody) body: StaffReasonBody,
  ): Promise<void> {
    const operation = `POST /admin/no-shows/${id}/remove`;
    return this.idempotency.run({ key, actorId: staff.id, operation, body }, async (tx) => {
      const { reason } = body;
      if (!(await this.noShows.remove(tx, id, reason))) return;
      await this.audit.write(tx, {
        staffId: staff.id,
        action: 'no_show.remove',
        entity: 'NoShow',
        entityId: id,
        reason,
      });
    });
  }
}
