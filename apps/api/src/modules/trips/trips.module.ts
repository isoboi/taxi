import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { SeatsService } from './seats.service.js';
import { TripsController } from './trips.controller.js';
import { TripsService } from './trips.service.js';

@Module({
  imports: [SettingsModule, NotificationsModule],
  controllers: [TripsController],
  providers: [TripsService, SeatsService],
  exports: [TripsService],
})
export class TripsModule {}
