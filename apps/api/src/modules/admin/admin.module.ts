import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DriversModule } from '../drivers/drivers.module.js';
import { FilesModule } from '../files/files.module.js';
import { AdminAuditController } from './admin-audit.controller.js';
import { AdminDriversController } from './admin-drivers.controller.js';
import { AdminFilesController } from './admin-files.controller.js';
import { AdminStaffController } from './admin-staff.controller.js';

/** Правил здесь нет: только права, журнал и вызов тех же сервисов, что у приложений. */
@Module({
  imports: [AuthModule, DriversModule, FilesModule],
  controllers: [
    AdminAuditController,
    AdminDriversController,
    AdminFilesController,
    AdminStaffController,
  ],
})
export class AdminModule {}
