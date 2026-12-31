import { Module } from '@nestjs/common';
import { MoneyModule } from '../money/money.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { QuestionsModule } from '../questions/questions.module.js';
import { SafetyModule } from '../safety/safety.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { DriversModule } from '../drivers/drivers.module.js';
import { AttentionService } from './attention.service.js';
import { BoardingService } from './boarding.service.js';
import { DriverCancelService } from './driver-cancel.service.js';
import { DriverCarService } from './driver-car.service.js';
import { DriverTripsController } from './driver-trips.controller.js';
import { DriverTripsService } from './driver-trips.service.js';
import { InCarService } from './in-car.service.js';
import { MatchingService } from './matching.service.js';
import { NoShowsService } from './no-shows.service.js';
import { NoDriverService } from './no-driver.service.js';
import { PhoneRequestsService } from './phone-requests.service.js';
import { QuestionDetailsService } from './question-details.service.js';
import { RequestsController } from './requests.controller.js';
import { RequestsService } from './requests.service.js';
import { RideConfirmService } from './ride-confirm.service.js';
import { GroupReadyService } from './group-ready.service.js';
import { RidersFoundService } from './riders-found.service.js';
import { SearchService } from './search.service.js';
import { SeatsService } from './seats.service.js';
import { ShortTripService } from './short-trip.service.js';
import { StaffTripViewsService } from './staff-trip-views.service.js';
import { StaffTripsService } from './staff-trips.service.js';
import { TimeOffersService } from './time-offers.service.js';
import { TripTimersService } from './trip-timers.service.js';
import { TripsController } from './trips.controller.js';
import { TripsService } from './trips.service.js';

@Module({
  imports: [
    MoneyModule,
    SafetyModule,
    DriversModule,
    SettingsModule,
    NotificationsModule,
    QuestionsModule,
  ],
  controllers: [TripsController, RequestsController, DriverTripsController],
  providers: [
    TripsService,
    SeatsService,
    SearchService,
    MatchingService,
    RequestsService,
    PhoneRequestsService,
    BoardingService,
    InCarService,
    DriverCancelService,
    DriverCarService,
    NoShowsService,
    DriverTripsService,
    GroupReadyService,
    RidersFoundService,
    RideConfirmService,
    ShortTripService,
    NoDriverService,
    TimeOffersService,
    QuestionDetailsService,
    TripTimersService,
    AttentionService,
    StaffTripsService,
    StaffTripViewsService,
  ],
  exports: [
    StaffTripsService,
    StaffTripViewsService,
    BoardingService,
    AttentionService,
    PhoneRequestsService,
    TripsService,
    SeatsService,
    GroupReadyService,
    RidersFoundService,
    TripTimersService,
    RideConfirmService,
    NoDriverService,
    NoShowsService,
  ],
})
export class TripsModule {}
