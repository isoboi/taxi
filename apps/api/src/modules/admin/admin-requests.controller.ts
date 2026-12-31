import { Body, Controller, Delete, HttpCode, Param, Post } from '@nestjs/common';
import {
  type HoldResult,
  type HoldSeats,
  holdSeatsSchema,
  type StaffRequest,
  type StaffRequestResult,
  staffRequestSchema,
  type StaffSearch,
  type StaffSearchResult,
  staffSearchSchema,
} from '@taxi/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import {
  IdempotencyService,
  OptionalIdempotencyKey,
  RequiredIdempotencyKey,
} from '../../common/idempotency.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { CurrentStaff, Roles } from '../auth/auth.guard.js';
import type { AuthStaff } from '../auth/staff-sessions.service.js';
import { PhoneRequestsService } from '../trips/phone-requests.service.js';
import { SeatsService } from '../trips/seats.service.js';

const idParam = new ZodValidationPipe(z.uuid().toLowerCase());

/** Заявка по звонку. */
@Controller('admin')
@Roles('dispatcher', 'admin')
export class AdminRequestsController {
  constructor(
    private readonly phone: PhoneRequestsService,
    private readonly seats: SeatsService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
  ) {}

  @Post('requests/search')
  @HttpCode(200)
  search(
    @CurrentStaff() { staff }: AuthStaff,
    @Body(new ZodValidationPipe(staffSearchSchema)) body: StaffSearch,
  ): Promise<StaffSearchResult> {
    return this.phone.search(staff.id, body);
  }

  @Post('requests')
  @HttpCode(200)
  create(
    @CurrentStaff() { staff }: AuthStaff,
    @RequiredIdempotencyKey() key: string,
    @Body(new ZodValidationPipe(staffRequestSchema)) body: StaffRequest,
  ): Promise<StaffRequestResult> {
    const call = { key, actorId: staff.id, operation: 'POST /admin/requests', body };
    return this.idempotency.run(call, async (tx) => {
      const { result, booking } = await this.phone.create(tx, staff.id, body);
      await this.audit.write(tx, {
        staffId: staff.id,
        action: 'request.create',
        entity: 'Request',
        entityId: result.requestId,
        // имени и телефона здесь нет: журнал хранят дольше, чем их
        after: { tripId: result.tripId, seats: result.seats, hasAccount: booking.userId !== null },
      });
      return result;
    });
  }

  @Post('trips/:id/hold')
  @HttpCode(200)
  hold(
    @CurrentStaff() { staff }: AuthStaff,
    @Param('id', idParam) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(holdSeatsSchema)) body: HoldSeats,
  ): Promise<HoldResult> {
    const call = { key, actorId: staff.id, operation: `POST /admin/trips/${id}/hold`, body };
    return this.idempotency.run(call, (tx) =>
      this.seats.hold(tx, id, { staffId: staff.id }, body.seats),
    );
  }

  @Delete('trips/:id/hold')
  @HttpCode(204)
  async release(
    @CurrentStaff() { staff }: AuthStaff,
    @Param('id', idParam) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
  ): Promise<void> {
    const operation = `DELETE /admin/trips/${id}/hold`;
    const call = { key, actorId: staff.id, operation, body: null };
    await this.idempotency.run(call, (tx) => this.seats.release(tx, id, { staffId: staff.id }));
  }
}
