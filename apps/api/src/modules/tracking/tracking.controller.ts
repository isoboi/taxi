import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  type Locations,
  locationsSchema,
  type ShareLink,
  type Track,
  type TrackQuery,
  trackQuerySchema,
} from '@taxi/shared';
import { z } from 'zod';
import { IdempotencyService, OptionalIdempotencyKey } from '../../common/idempotency.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { ShareService } from './share.service.js';
import { TrackingService } from './tracking.service.js';

const uuid = new ZodValidationPipe(z.uuid().toLowerCase());

@Controller()
export class TrackingController {
  constructor(
    private readonly tracking: TrackingService,
    private readonly share: ShareService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Post('driver/trips/:id/locations')
  @HttpCode(204)
  save(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(locationsSchema)) body: Locations,
  ): Promise<void> {
    const operation = `POST /driver/trips/${id}/locations`;
    const call = { key, actorId: user.id, operation, body };
    return this.idempotency.run(call, (tx) => this.tracking.save(tx, user.id, id, body));
  }

  @Get('trips/:id/track')
  track(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Query(new ZodValidationPipe(trackQuerySchema)) { line }: TrackQuery,
  ): Promise<Track> {
    return this.tracking.track(user.id, id, line);
  }

  @Post('trips/:id/share')
  @HttpCode(200)
  createLink(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
  ): Promise<ShareLink> {
    const call = { key, actorId: user.id, operation: `POST /trips/${id}/share`, body: null };
    return this.idempotency.run(call, (tx) => this.share.create(tx, user.id, id));
  }
}
