import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  type AdminTrip,
  type AdminTripsPage,
  type AdminTripsQuery,
  adminTripsQuerySchema,
  type AssignDriver,
  assignDriverSchema,
  type StaffReasonBody,
  staffReasonBodySchema,
} from '@taxi/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { IdempotencyService, OptionalIdempotencyKey } from '../../common/idempotency.js';
import { LiveService } from '../../common/live.service.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { CurrentStaff, Roles } from '../auth/auth.guard.js';
import type { AuthStaff } from '../auth/staff-sessions.service.js';
import { StaffTripViewsService } from '../trips/staff-trip-views.service.js';
import { StaffTripsService } from '../trips/staff-trips.service.js';

const idParam = new ZodValidationPipe(z.uuid().toLowerCase());
const reasonBody = new ZodValidationPipe(staffReasonBodySchema);

/** «Поездки и заявки». */
@Controller('admin')
export class AdminTripsController {
  constructor(
    private readonly trips: StaffTripsService,
    private readonly views: StaffTripViewsService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly live: LiveService,
  ) {}

  @Post('trips/search')
  @HttpCode(200)
  @Roles('dispatcher', 'moderator', 'admin')
  search(
    @Body(new ZodValidationPipe(adminTripsQuerySchema)) body: AdminTripsQuery,
  ): Promise<AdminTripsPage> {
    return this.views.list(body);
  }

  @Get('trips/:id')
  @Roles('dispatcher', 'moderator', 'admin')
  one(@Param('id', idParam) id: string): Promise<AdminTrip> {
    return this.views.one(id);
  }

  /** NODRV-6 */
  @Post('trips/:id/assign-driver')
  @HttpCode(204)
  @Roles('dispatcher', 'admin')
  assign(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Param('id', idParam) id: string,
    @Body(new ZodValidationPipe(assignDriverSchema)) body: AssignDriver,
  ): Promise<void> {
    const operation = `POST /admin/trips/${id}/assign-driver`;
    return this.idempotency.run({ key, actorId: staff.id, operation, body }, async (tx) => {
      if (!(await this.trips.assign(tx, id, staff.id, body))) return;
      this.live.toStaff(tx, 'attention.changed', {});
      await this.audit.write(tx, {
        staffId: staff.id,
        action: 'trip.assign',
        entity: 'Trip',
        entityId: id,
        before: { driverId: body.currentDriverId },
        after: { driverId: body.driverId },
        reason: body.reason,
      });
    });
  }

  /** CANC-22 */
  @Post('trips/:id/cancel')
  @HttpCode(204)
  @Roles('dispatcher', 'admin')
  cancel(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Param('id', idParam) id: string,
    @Body(reasonBody) body: StaffReasonBody,
  ): Promise<void> {
    const operation = `POST /admin/trips/${id}/cancel`;
    return this.idempotency.run({ key, actorId: staff.id, operation, body }, async (tx) => {
      const { reason } = body;
      if (!(await this.trips.cancel(tx, id, staff.id, reason))) return;
      this.live.toStaff(tx, 'attention.changed', {});
      await this.audit.write(tx, {
        staffId: staff.id,
        action: 'trip.cancel',
        entity: 'Trip',
        entityId: id,
        reason,
      });
    });
  }

  /** CANC-22 */
  @Post('requests/:id/release')
  @HttpCode(204)
  @Roles('dispatcher', 'admin')
  release(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Param('id', idParam) id: string,
    @Body(reasonBody) body: StaffReasonBody,
  ): Promise<void> {
    const operation = `POST /admin/requests/${id}/release`;
    return this.idempotency.run({ key, actorId: staff.id, operation, body }, async (tx) => {
      const { reason } = body;
      if (!(await this.trips.release(tx, id, staff.id, reason))) return;
      this.live.toStaff(tx, 'attention.changed', {});
      await this.audit.write(tx, {
        staffId: staff.id,
        action: 'request.release',
        entity: 'Request',
        entityId: id,
        reason,
      });
    });
  }
}
