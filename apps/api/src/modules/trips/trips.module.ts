import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { MatchingService } from './matching.service.js';
import { RequestsController } from './requests.controller.js';
import { RequestsService } from './requests.service.js';
import { SearchService } from './search.service.js';
import { SeatsService } from './seats.service.js';
import { TripsController } from './trips.controller.js';
import { TripsService } from './trips.service.js';

@Module({
  imports: [SettingsModule, NotificationsModule],
  controllers: [TripsController, RequestsController],
  providers: [TripsService, SeatsService, SearchService, MatchingService, RequestsService],
  exports: [TripsService, SeatsService],
})
export class TripsModule {}
