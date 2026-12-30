import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { QuestionsModule } from '../questions/questions.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { DriversModule } from '../drivers/drivers.module.js';
import { DriverCarService } from './driver-car.service.js';
import { DriverTripsController } from './driver-trips.controller.js';
import { DriverTripsService } from './driver-trips.service.js';
import { MatchingService } from './matching.service.js';
import { RequestsController } from './requests.controller.js';
import { RequestsService } from './requests.service.js';
import { RideConfirmService } from './ride-confirm.service.js';
import { RidersFoundService } from './riders-found.service.js';
import { SearchService } from './search.service.js';
import { SeatsService } from './seats.service.js';
import { TripTimersService } from './trip-timers.service.js';
import { TripsController } from './trips.controller.js';
import { TripsService } from './trips.service.js';

@Module({
  imports: [DriversModule, SettingsModule, NotificationsModule, QuestionsModule],
  controllers: [TripsController, RequestsController, DriverTripsController],
  providers: [
    TripsService,
    SeatsService,
    SearchService,
    MatchingService,
    RequestsService,
    DriverCarService,
    DriverTripsService,
    RidersFoundService,
    RideConfirmService,
    TripTimersService,
  ],
  exports: [TripsService, SeatsService, RidersFoundService, TripTimersService, RideConfirmService],
})
export class TripsModule {}
