import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  type AdminDriver,
  type AdminDriversPage,
  type AdminDriversQuery,
  adminDriversQuerySchema,
  type DriverDecision,
  driverDecisionSchema,
  type StaffRole,
} from '@taxi/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { IdempotencyService, OptionalIdempotencyKey } from '../../common/idempotency.js';
import { lockDriver } from '../../common/locks.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { CurrentStaff, Roles } from '../auth/auth.guard.js';
import type { AuthStaff } from '../auth/staff-sessions.service.js';
import { DriversService } from '../drivers/drivers.service.js';

const idParam = new ZodValidationPipe(z.uuid());

/** Документы видят модератор и главный администратор (docs/09-admin.md, раздел 2). */
const seesDocuments = (role: StaffRole) => role !== 'dispatcher';

/** В журнал только статусы: номеров и сроков документов там быть не должно. */
const summary = ({ status, documents }: AdminDriver) => ({
  status,
  documents: Object.fromEntries((documents ?? []).map((one) => [one.type, one.status])),
});

@Controller('admin/drivers')
export class AdminDriversController {
  constructor(
    private readonly drivers: DriversService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Roles('dispatcher', 'moderator', 'admin')
  list(
    @Query(new ZodValidationPipe(adminDriversQuerySchema)) query: AdminDriversQuery,
  ): Promise<AdminDriversPage> {
    return this.drivers.adminList(query);
  }

  @Get(':id')
  @Roles('dispatcher', 'moderator', 'admin')
  one(
    @CurrentStaff() { staff }: AuthStaff,
    @Param('id', idParam) id: string,
  ): Promise<AdminDriver> {
    return this.drivers.adminOne(id, seesDocuments(staff.role));
  }

  @Post(':id/decision')
  @HttpCode(200)
  @Roles('moderator', 'admin')
  decide(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Param('id', idParam) id: string,
    @Body(new ZodValidationPipe(driverDecisionSchema)) body: DriverDecision,
  ): Promise<AdminDriver> {
    const operation = `POST /admin/drivers/${id}/decision`;
    const reason =
      body.decision === 'reject'
        ? body.reason
        : body.decision === 'needs_photo'
          ? body.retake.map((one) => `${one.type}: ${one.reason}`).join('; ')
          : undefined;
    return this.idempotency.run({ key, actorId: staff.id, operation, body }, (tx) =>
      this.change(tx, id, staff.id, { action: `driver.${body.decision}`, reason }, () =>
        this.drivers.decide(tx, id, staff.id, body),
      ),
    );
  }

  /** DOC-5: разрешить подать документы снова. */
  @Post(':id/reopen')
  @HttpCode(200)
  @Roles('dispatcher', 'admin')
  async reopen(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Param('id', idParam) id: string,
  ): Promise<AdminDriver> {
    const operation = `POST /admin/drivers/${id}/reopen`;
    const call = { key, actorId: staff.id, operation, body: null };
    return this.idempotency.run(call, async (tx) => {
      const after = await this.change(tx, id, staff.id, { action: 'driver.reopen' }, () =>
        this.drivers.reopen(tx, id),
      );
      return { ...after, documents: seesDocuments(staff.role) ? after.documents : null };
    });
  }

  private async change(
    tx: Prisma.TransactionClient,
    id: string,
    staffId: string,
    record: {
      action: `driver.${DriverDecision['decision'] | 'reopen'}`;
      reason?: string | undefined;
    },
    action: () => Promise<unknown>,
  ): Promise<AdminDriver> {
    // «что было» читаем под блокировкой, иначе в журнал попало бы уже чужое изменение
    await lockDriver(tx, id);
    const before = await this.drivers.adminOne(id, true, tx);
    await action();
    const after = await this.drivers.adminOne(id, true, tx);
    await this.audit.write(tx, {
      ...record,
      staffId,
      entity: 'Driver',
      entityId: id,
      before: summary(before),
      after: summary(after),
    });
    return after;
  }
}
