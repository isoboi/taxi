import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  type HoldResult,
  type HoldSeats,
  holdSeatsSchema,
  type NowQuery,
  nowQuerySchema,
  type NowResult,
  type SearchQuery,
  searchQuerySchema,
  type SearchResult,
  type TakeResult,
  type TakeSeats,
  takeSeatsSchema,
  type TripView,
} from '@taxi/shared';
import { z } from 'zod';
import {
  IdempotencyService,
  OptionalIdempotencyKey,
  RequiredIdempotencyKey,
} from '../../common/idempotency.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { SearchService } from './search.service.js';
import { SeatsService } from './seats.service.js';

// строчными буквами: по id сортируем блокировки, а база отдаёт его строчными
const tripId = new ZodValidationPipe(z.uuid().toLowerCase());

@Controller('trips')
export class TripsController {
  constructor(
    private readonly seats: SeatsService,
    private readonly search: SearchService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get('search')
  find(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(searchQuerySchema)) query: SearchQuery,
  ): Promise<SearchResult> {
    return this.search.search(user.id, query);
  }

  @Get('now')
  now(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(nowQuerySchema)) { routeId, seats }: NowQuery,
  ): Promise<NowResult> {
    return this.search.now(user.id, routeId, seats);
  }

  @Get(':id')
  view(@CurrentUser() user: AuthUser, @Param('id', tripId) id: string): Promise<TripView> {
    return this.seats.view(id, user.id);
  }

  @Post(':id/hold')
  @HttpCode(200)
  hold(
    @CurrentUser() user: AuthUser,
    @Param('id', tripId) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(holdSeatsSchema)) body: HoldSeats,
  ): Promise<HoldResult> {
    const call = { key, actorId: user.id, operation: `POST /trips/${id}/hold`, body };
    return this.idempotency.run(call, (tx) => this.seats.hold(tx, id, user.id, body.seats));
  }

  @Delete(':id/hold')
  @HttpCode(204)
  async release(
    @CurrentUser() user: AuthUser,
    @Param('id', tripId) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
  ): Promise<void> {
    const call = { key, actorId: user.id, operation: `DELETE /trips/${id}/hold`, body: null };
    await this.idempotency.run(call, (tx) => this.seats.release(tx, id, user.id));
  }

  @Post(':id/take')
  @HttpCode(200)
  take(
    @CurrentUser() user: AuthUser,
    @Param('id', tripId) id: string,
    @RequiredIdempotencyKey() key: string,
    @Body(new ZodValidationPipe(takeSeatsSchema)) body: TakeSeats,
  ): Promise<TakeResult> {
    const call = { key, actorId: user.id, operation: `POST /trips/${id}/take`, body };
    return this.idempotency.run(call, (tx) => this.seats.take(tx, id, user.id, body));
  }
}
