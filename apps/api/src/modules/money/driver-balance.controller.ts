import { Controller, Get, Query } from '@nestjs/common';
import { type BalanceQuery, balanceQuerySchema, type DriverBalance } from '@taxi/shared';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { BalanceService } from './balance.service.js';

@Controller('driver')
export class DriverBalanceController {
  constructor(private readonly balance: BalanceService) {}

  @Get('balance')
  one(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(balanceQuerySchema)) query: BalanceQuery,
  ): Promise<DriverBalance> {
    return this.balance.ofDriver(user.id, query);
  }
}
