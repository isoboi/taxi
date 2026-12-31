import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import {
  type Complaint,
  complaintSchema,
  type ComplaintSent,
  type DriverReviews,
  driverReviewsSchema,
  type TripReview,
  tripReviewSchema,
} from '@taxi/shared';
import { z } from 'zod';
import { IdempotencyService, OptionalIdempotencyKey } from '../../common/idempotency.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { ComplaintsService } from './complaints.service.js';
import { ReviewsService } from './reviews.service.js';

const uuid = new ZodValidationPipe(z.uuid().toLowerCase());

@Controller()
export class ReviewsController {
  constructor(
    private readonly reviews: ReviewsService,
    private readonly complaints: ComplaintsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Post('trips/:id/reviews')
  @HttpCode(204)
  rateDriver(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(tripReviewSchema)) body: TripReview,
  ): Promise<void> {
    const call = { key, actorId: user.id, operation: `POST /trips/${id}/reviews`, body };
    return this.idempotency.run(call, (tx) => this.reviews.rateDriver(tx, user.id, id, body));
  }

  @Post('driver/trips/:id/reviews')
  @HttpCode(204)
  rateRiders(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(driverReviewsSchema)) body: DriverReviews,
  ): Promise<void> {
    const call = { key, actorId: user.id, operation: `POST /driver/trips/${id}/reviews`, body };
    return this.idempotency.run(call, (tx) => this.reviews.rateRiders(tx, user.id, id, body));
  }

  @Post('trips/:id/complaints')
  @HttpCode(200)
  complain(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(complaintSchema)) body: Complaint,
  ): Promise<ComplaintSent> {
    const call = { key, actorId: user.id, operation: `POST /trips/${id}/complaints`, body };
    return this.idempotency.run(call, (tx) => this.complaints.send(tx, user.id, id, body.text));
  }
}
