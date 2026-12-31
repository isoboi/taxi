import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  type AcceptGroup,
  acceptGroupSchema,
  type AcceptRequest,
  acceptRequestSchema,
  type Board,
  boardSchema,
  type Cancellations,
  type CancelTrip,
  cancelTripSchema,
  type ChangeDeparture,
  changeDepartureSchema,
  type CompleteTrip,
  completeTripSchema,
  type CreateCar,
  createCarSchema,
  type DriverTrip,
  type DriverTripList,
  type DriverTripsQuery,
  driverTripsQuerySchema,
  type ExtraPassenger,
  extraPassengerSchema,
  type GroupsQuery,
  groupsQuerySchema,
  type GroupsResult,
  type GroupView,
  type NoShowMark,
  noShowSchema,
  type Pressed,
  pressedSchema,
  type TripCancel,
  type WaitingRiders,
} from '@taxi/shared';
import { z } from 'zod';
import {
  IdempotencyService,
  OptionalIdempotencyKey,
  RequiredIdempotencyKey,
} from '../../common/idempotency.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { DriverBlocksService } from '../drivers/driver-blocks.service.js';
import { BoardingService } from './boarding.service.js';
import { DriverCancelService } from './driver-cancel.service.js';
import { DriverCarService } from './driver-car.service.js';
import { DriverTripsService } from './driver-trips.service.js';

const uuid = new ZodValidationPipe(z.uuid().toLowerCase());

@Controller('driver')
export class DriverTripsController {
  constructor(
    private readonly driverTrips: DriverTripsService,
    private readonly driverCar: DriverCarService,
    private readonly driverCancel: DriverCancelService,
    private readonly boarding: BoardingService,
    private readonly blocks: DriverBlocksService,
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
  group(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string): Promise<GroupView> {
    return this.driverTrips.group(user.id, id);
  }

  @Post('groups/:id/accept')
  @HttpCode(200)
  accept(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(acceptGroupSchema)) body: AcceptGroup,
  ): Promise<DriverTrip> {
    const call = { key, actorId: user.id, operation: `POST /driver/groups/${id}/accept`, body };
    return this.idempotency.run(call, (tx) => this.driverTrips.accept(tx, user.id, id, body));
  }

  @Get('requests')
  requests(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(groupsQuerySchema)) query: GroupsQuery,
  ): Promise<WaitingRiders> {
    return this.driverCar.requests(user.id, query);
  }

  @Post('requests/:id/accept')
  @HttpCode(200)
  acceptRequest(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(acceptRequestSchema)) body: AcceptRequest,
  ): Promise<DriverTrip> {
    const call = { key, actorId: user.id, operation: `POST /driver/requests/${id}/accept`, body };
    return this.idempotency.run(call, (tx) => this.driverCar.accept(tx, user.id, id, body));
  }

  @Post('trips')
  @HttpCode(200)
  create(
    @CurrentUser() user: AuthUser,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(createCarSchema)) body: CreateCar,
  ): Promise<DriverTrip> {
    const call = { key, actorId: user.id, operation: 'POST /driver/trips', body };
    return this.idempotency.run(call, (tx) => this.driverCar.create(tx, user.id, body));
  }

  @Post('trips/:id/withdraw')
  @HttpCode(204)
  withdraw(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
  ): Promise<void> {
    const operation = `POST /driver/trips/${id}/withdraw`;
    const call = { key, actorId: user.id, operation, body: null };
    return this.idempotency.run(call, (tx) => this.driverCar.withdraw(tx, user.id, id));
  }

  @Get('trips/:id/cancel-preview')
  cancelPreview(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string): Promise<TripCancel> {
    return this.driverCancel.preview(user.id, id);
  }

  @Post('trips/:id/cancel')
  @HttpCode(200)
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(cancelTripSchema)) body: CancelTrip,
  ): Promise<TripCancel> {
    const call = { key, actorId: user.id, operation: `POST /driver/trips/${id}/cancel`, body };
    return this.idempotency.run(call, (tx) => this.driverCancel.cancel(tx, user.id, id, body));
  }

  @Get('cancellations')
  cancellations(@CurrentUser() user: AuthUser): Promise<Cancellations> {
    return this.blocks.history(user.id);
  }

  @Get('trips/:id/offers')
  offers(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string): Promise<WaitingRiders> {
    return this.driverCar.offers(user.id, id);
  }

  @Post('trips/:id/offers/:requestId/skip')
  @HttpCode(200)
  skip(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Param('requestId', uuid) requestId: string,
  ): Promise<WaitingRiders> {
    return this.driverCar.skip(user.id, id, requestId);
  }

  @Patch('trips/:id/time')
  changeTime(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(changeDepartureSchema)) body: ChangeDeparture,
  ): Promise<DriverTrip> {
    const call = { key, actorId: user.id, operation: `PATCH /driver/trips/${id}/time`, body };
    const to = new Date(body.departsAt);
    return this.idempotency.run(call, (tx) => this.driverCar.changeTime(tx, user.id, id, to));
  }

  @Post('trips/:id/arrived')
  @HttpCode(200)
  arrive(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @RequiredIdempotencyKey() key: string,
    @Body(new ZodValidationPipe(pressedSchema)) body: Pressed,
  ): Promise<DriverTrip> {
    const call = { key, actorId: user.id, operation: `POST /driver/trips/${id}/arrived`, body };
    return this.idempotency.run(call, (tx) => this.boarding.arrive(tx, user.id, id, body));
  }

  @Post('trips/:id/board')
  @HttpCode(200)
  board(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @RequiredIdempotencyKey() key: string,
    @Body(new ZodValidationPipe(boardSchema)) body: Board,
  ): Promise<DriverTrip> {
    const call = { key, actorId: user.id, operation: `POST /driver/trips/${id}/board`, body };
    return this.idempotency.run(call, (tx) => this.boarding.board(tx, user.id, id, body));
  }

  @Post('trips/:id/no-show')
  @HttpCode(200)
  noShow(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @RequiredIdempotencyKey() key: string,
    @Body(new ZodValidationPipe(noShowSchema)) body: NoShowMark,
  ): Promise<DriverTrip> {
    const call = { key, actorId: user.id, operation: `POST /driver/trips/${id}/no-show`, body };
    return this.idempotency.run(call, (tx) => this.boarding.noShow(tx, user.id, id, body));
  }

  @Post('trips/:id/extra-passenger')
  @HttpCode(200)
  addPassenger(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @RequiredIdempotencyKey() key: string,
    @Body(new ZodValidationPipe(extraPassengerSchema)) body: ExtraPassenger,
  ): Promise<DriverTrip> {
    const call = {
      key,
      actorId: user.id,
      operation: `POST /driver/trips/${id}/extra-passenger`,
      body,
    };
    return this.idempotency.run(call, (tx) => this.boarding.addPassenger(tx, user.id, id, body));
  }

  @Post('trips/:id/start')
  @HttpCode(200)
  start(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @RequiredIdempotencyKey() key: string,
    @Body(new ZodValidationPipe(pressedSchema)) body: Pressed,
  ): Promise<DriverTrip> {
    const call = { key, actorId: user.id, operation: `POST /driver/trips/${id}/start`, body };
    return this.idempotency.run(call, (tx) => this.boarding.start(tx, user.id, id, body));
  }

  @Post('trips/:id/complete')
  @HttpCode(200)
  complete(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @RequiredIdempotencyKey() key: string,
    @Body(new ZodValidationPipe(completeTripSchema)) body: CompleteTrip,
  ): Promise<DriverTrip> {
    const call = { key, actorId: user.id, operation: `POST /driver/trips/${id}/complete`, body };
    return this.idempotency.run(call, (tx) => this.boarding.complete(tx, user.id, id, body));
  }

  @Get('trips')
  list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(driverTripsQuerySchema)) query: DriverTripsQuery,
  ): Promise<DriverTripList> {
    return this.driverTrips.list(user.id, query);
  }

  @Get('trips/:id')
  one(@CurrentUser() user: AuthUser, @Param('id', uuid) id: string): Promise<DriverTrip> {
    return this.driverTrips.one(user.id, id);
  }
}
