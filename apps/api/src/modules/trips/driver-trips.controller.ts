import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  type AcceptGroup,
  acceptGroupSchema,
  type DriverTrip,
  type DriverTripList,
  type DriverTripsQuery,
  driverTripsQuerySchema,
  type GroupsQuery,
  groupsQuerySchema,
  type GroupsResult,
  type GroupView,
} from '@taxi/shared';
import { z } from 'zod';
import { IdempotencyService, OptionalIdempotencyKey } from '../../common/idempotency.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { DriverTripsService } from './driver-trips.service.js';

const tripId = new ZodValidationPipe(z.uuid().toLowerCase());

@Controller('driver')
export class DriverTripsController {
  constructor(
    private readonly driverTrips: DriverTripsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get('groups')
  groups(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(groupsQuerySchema)) query: GroupsQuery,
  ): Promise<GroupsResult> {
    return this.driverTrips.groups(user.id, query);
  }

  @Get('groups/:id')
  group(@CurrentUser() user: AuthUser, @Param('id', tripId) id: string): Promise<GroupView> {
    return this.driverTrips.group(user.id, id);
  }

  @Post('groups/:id/accept')
  @HttpCode(200)
  accept(
    @CurrentUser() user: AuthUser,
    @Param('id', tripId) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(acceptGroupSchema)) body: AcceptGroup,
  ): Promise<DriverTrip> {
    const call = { key, actorId: user.id, operation: `POST /driver/groups/${id}/accept`, body };
    return this.idempotency.run(call, (tx) => this.driverTrips.accept(tx, user.id, id, body));
  }

  @Get('trips')
  list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(driverTripsQuerySchema)) query: DriverTripsQuery,
  ): Promise<DriverTripList> {
    return this.driverTrips.list(user.id, query);
  }

  @Get('trips/:id')
  one(@CurrentUser() user: AuthUser, @Param('id', tripId) id: string): Promise<DriverTrip> {
    return this.driverTrips.one(user.id, id);
  }
}
