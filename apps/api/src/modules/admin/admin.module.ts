import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { DriversModule } from '../drivers/drivers.module.js';
import { FilesModule } from '../files/files.module.js';
import { MoneyModule } from '../money/money.module.js';
import { QuestionsModule } from '../questions/questions.module.js';
import { ReviewsModule } from '../reviews/reviews.module.js';
import { SafetyModule } from '../safety/safety.module.js';
import { TripsModule } from '../trips/trips.module.js';
import { UsersModule } from '../users/users.module.js';
import { AdminAttentionController } from './admin-attention.controller.js';
import { AdminAuditController } from './admin-audit.controller.js';
import { AdminCasesController } from './admin-cases.controller.js';
import { AdminCatalogController } from './admin-catalog.controller.js';
import { AdminDriversController } from './admin-drivers.controller.js';
import { AdminFilesController } from './admin-files.controller.js';
import { AdminMoneyController } from './admin-money.controller.js';
import { AdminPenaltiesController } from './admin-penalties.controller.js';
import { AdminRequestsController } from './admin-requests.controller.js';
import { AdminStaffController } from './admin-staff.controller.js';
import { AdminTripsController } from './admin-trips.controller.js';
import { AdminUsersController } from './admin-users.controller.js';

/** Правил здесь нет: только права, журнал и вызов тех же сервисов, что у приложений. */
@Module({
  imports: [
    AuthModule,
    CatalogModule,
    DriversModule,
    FilesModule,
    MoneyModule,
    ReviewsModule,
    SafetyModule,
    TripsModule,
    QuestionsModule,
    UsersModule,
  ],
  controllers: [
    AdminAttentionController,
    AdminAuditController,
    AdminCasesController,
    AdminCatalogController,
    AdminDriversController,
    AdminFilesController,
    AdminMoneyController,
    AdminPenaltiesController,
    AdminRequestsController,
    AdminStaffController,
    AdminTripsController,
    AdminUsersController,
  ],
})
export class AdminModule {}
