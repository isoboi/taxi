import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { TripsModule } from '../trips/trips.module.js';
import { LiveGateway } from './live.gateway.js';

@Module({ imports: [AuthModule, TripsModule], providers: [LiveGateway] })
export class RealtimeModule {}
