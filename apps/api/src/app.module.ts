import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { CommonModule } from './common/common.module.js';
import { ErrorFilter } from './common/error.filter.js';
import { RequestLogMiddleware } from './common/request-log.middleware.js';
import { HealthController } from './health.controller.js';
import { AdminModule } from './modules/admin/admin.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { CatalogModule } from './modules/catalog/catalog.module.js';
import { CleanupModule } from './modules/cleanup/cleanup.module.js';
import { DriversModule } from './modules/drivers/drivers.module.js';
import { MoneyModule } from './modules/money/money.module.js';
import { QuestionsModule } from './modules/questions/questions.module.js';
import { RealtimeModule } from './modules/realtime/realtime.module.js';
import { ReviewsModule } from './modules/reviews/reviews.module.js';
import { SafetyModule } from './modules/safety/safety.module.js';
import { SettingsModule } from './modules/settings/settings.module.js';
import { TrackingModule } from './modules/tracking/tracking.module.js';
import { TripsModule } from './modules/trips/trips.module.js';
import { UsersModule } from './modules/users/users.module.js';

@Module({
  imports: [
    CommonModule,
    AdminModule,
    AuthModule,
    CatalogModule,
    SettingsModule,
    TripsModule,
    UsersModule,
    DriversModule,
    MoneyModule,
    QuestionsModule,
    TrackingModule,
    SafetyModule,
    ReviewsModule,
    CleanupModule,
    RealtimeModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_FILTER, useClass: ErrorFilter }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestLogMiddleware).forRoutes('{*path}');
  }
}
