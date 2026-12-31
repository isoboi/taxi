import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import {
  type CommissionRules,
  type CommissionRuleView,
  type CreateCommissionRule,
  createCommissionRuleSchema,
  type LedgerCorrection,
  ledgerCorrectionSchema,
  type LedgerEntryView,
  type LedgerPage,
  type LedgerQuery,
  ledgerQuerySchema,
} from '@taxi/shared';
import { AuditService } from '../../common/audit.service.js';
import {
  IdempotencyService,
  OptionalIdempotencyKey,
  RequiredIdempotencyKey,
} from '../../common/idempotency.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { CurrentStaff, Roles } from '../auth/auth.guard.js';
import type { AuthStaff } from '../auth/staff-sessions.service.js';
import { BalanceService } from '../money/balance.service.js';
import { CommissionRulesService } from '../money/commission-rules.service.js';

/** Комиссия и журнал денег: только главный администратор. */
@Controller('admin')
@Roles('admin')
export class AdminMoneyController {
  constructor(
    private readonly rules: CommissionRulesService,
    private readonly balance: BalanceService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
  ) {}

  @Get('commission-rules')
  commissionRules(): Promise<CommissionRules> {
    return this.rules.list();
  }

  /** COM-1 */
  @Post('commission-rules')
  @HttpCode(200)
  createRule(
    @CurrentStaff() { staff }: AuthStaff,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(createCommissionRuleSchema)) body: CreateCommissionRule,
  ): Promise<CommissionRuleView> {
    const operation = 'POST /admin/commission-rules';
    return this.idempotency.run({ key, actorId: staff.id, operation, body }, async (tx) => {
      const { view, previous } = await this.rules.create(tx, body, staff.id);
      await this.audit.write(tx, {
        staffId: staff.id,
        action: 'commission.create',
        entity: 'CommissionRule',
        entityId: view.id,
        before: { rate: previous },
        after: { ...body },
      });
      return view;
    });
  }

  @Get('ledger')
  ledger(@Query(new ZodValidationPipe(ledgerQuerySchema)) query: LedgerQuery): Promise<LedgerPage> {
    return this.balance.list(query);
  }

  @Post('ledger/correction')
  @HttpCode(200)
  correct(
    @CurrentStaff() { staff }: AuthStaff,
    @RequiredIdempotencyKey() key: string,
    @Body(new ZodValidationPipe(ledgerCorrectionSchema)) body: LedgerCorrection,
  ): Promise<LedgerEntryView> {
    const operation = 'POST /admin/ledger/correction';
    return this.idempotency.run({ key, actorId: staff.id, operation, body }, async (tx) => {
      const entry = await this.balance.correct(tx, body, staff.id, key);
      const { driverId, amount, comment } = body;
      await this.audit.write(tx, {
        staffId: staff.id,
        action: 'ledger.correct',
        entity: 'LedgerEntry',
        entityId: entry.id,
        after: { driverId, amount },
        reason: comment,
      });
      return entry;
    });
  }
}
