import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module.js';
import { TripsService } from './trips.service.js';

@Module({ imports: [SettingsModule], providers: [TripsService], exports: [TripsService] })
export class TripsModule {}
