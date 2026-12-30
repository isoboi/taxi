import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import {
  type CreateStaff,
  createStaffSchema,
  resetStaffSchema,
  type StaffAccess,
  type StaffView,
  type UpdateStaff,
  updateStaffSchema,
} from '@taxi/shared';
import { z } from 'zod';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { CurrentStaff, Roles } from '../auth/auth.guard.js';
import { StaffService } from '../auth/staff.service.js';
import type { AuthStaff } from '../auth/staff-sessions.service.js';

const idParam = new ZodValidationPipe(z.uuid());

/** Без Idempotency-Key: сохранённый для повтора ответ держал бы временный пароль открытым. */
@Roles('admin')
@Controller('admin/staff')
export class AdminStaffController {
  constructor(private readonly staff: StaffService) {}

  @Get()
  list(): Promise<StaffView[]> {
    return this.staff.list();
  }

  @Post()
  create(
    @CurrentStaff() { staff }: AuthStaff,
    @Body(new ZodValidationPipe(createStaffSchema)) body: CreateStaff,
  ): Promise<StaffAccess> {
    return this.staff.create(staff.id, body);
  }

  @Patch(':id')
  update(
    @CurrentStaff() { staff }: AuthStaff,
    @Param('id', idParam) id: string,
    @Body(new ZodValidationPipe(updateStaffSchema)) body: UpdateStaff,
  ): Promise<StaffView> {
    return this.staff.update(staff.id, id, body);
  }

  @Post(':id/reset')
  @HttpCode(200)
  reset(
    @CurrentStaff() { staff }: AuthStaff,
    @Param('id', idParam) id: string,
    @Body(new ZodValidationPipe(resetStaffSchema)) { reason }: { reason: string },
  ): Promise<StaffAccess> {
    return this.staff.reset(staff.id, id, reason);
  }
}
