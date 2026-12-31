import { Body, Controller, Delete, HttpCode, Param, Post } from '@nestjs/common';
import {
  type FindUser,
  findUserSchema,
  type FoundUser,
  type StaffReasonBody,
  staffReasonBodySchema,
} from '@taxi/shared';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { CurrentStaff, Roles } from '../auth/auth.guard.js';
import type { AuthStaff } from '../auth/staff-sessions.service.js';
import { AccountsService } from '../users/accounts.service.js';

/** REG-5: приложения у человека нет, он позвонил. */
@Controller('admin/users')
@Roles('dispatcher', 'admin')
export class AdminUsersController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly audit: AuditService,
  ) {}

  @Post('search')
  @HttpCode(200)
  search(@Body(new ZodValidationPipe(findUserSchema)) { phone }: FindUser): Promise<FoundUser> {
    return this.accounts.find(phone);
  }

  /** Повтор ничего не меняет и второй записи в журнал не даёт. */
  @Delete(':id')
  @HttpCode(204)
  remove(
    @CurrentStaff() { staff }: AuthStaff,
    @Param('id', new ZodValidationPipe(z.uuid().toLowerCase())) id: string,
    @Body(new ZodValidationPipe(staffReasonBodySchema)) { reason }: StaffReasonBody,
  ): Promise<void> {
    return this.accounts.remove(id, (tx) =>
      this.audit.write(tx, {
        staffId: staff.id,
        action: 'user.delete',
        entity: 'User',
        entityId: id,
        reason,
      }),
    );
  }
}
