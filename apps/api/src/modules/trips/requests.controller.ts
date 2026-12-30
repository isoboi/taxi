import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  type AgreeShort,
  agreeShortSchema,
  type CancelPreview,
  type CancelRequest,
  cancelRequestSchema,
  type ChangeTime,
  changeTimeSchema,
  type CreateRequest,
  createRequestSchema,
  type RequestList,
  type RequestsQuery,
  requestsQuerySchema,
  type RequestView,
} from '@taxi/shared';
import { z } from 'zod';
import {
  IdempotencyService,
  OptionalIdempotencyKey,
  RequiredIdempotencyKey,
} from '../../common/idempotency.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { RequestsService } from './requests.service.js';

const requestId = new ZodValidationPipe(z.uuid().toLowerCase());

@Controller('requests')
export class RequestsController {
  constructor(
    private readonly requests: RequestsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Post()
  @HttpCode(200)
  create(
    @CurrentUser() user: AuthUser,
    @RequiredIdempotencyKey() key: string,
    @Body(new ZodValidationPipe(createRequestSchema)) body: CreateRequest,
  ): Promise<RequestView> {
    const call = { key, actorId: user.id, operation: 'POST /requests', body };
    return this.idempotency.run(call, (tx) => this.requests.create(tx, user.id, body));
  }

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(requestsQuerySchema)) query: RequestsQuery,
  ): Promise<RequestList> {
    return this.requests.list(user.id, query);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id', requestId) id: string): Promise<RequestView> {
    return this.requests.get(id, user.id);
  }

  @Patch(':id/time')
  changeTime(
    @CurrentUser() user: AuthUser,
    @Param('id', requestId) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(changeTimeSchema)) body: ChangeTime,
  ): Promise<RequestView> {
    const call = { key, actorId: user.id, operation: `PATCH /requests/${id}/time`, body };
    return this.idempotency.run(call, (tx) => this.requests.changeTime(tx, id, user.id, body));
  }

  @Post(':id/agree-short')
  @HttpCode(200)
  agreeShort(
    @CurrentUser() user: AuthUser,
    @Param('id', requestId) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(agreeShortSchema)) body: AgreeShort,
  ): Promise<RequestView> {
    const call = { key, actorId: user.id, operation: `POST /requests/${id}/agree-short`, body };
    return this.idempotency.run(call, (tx) =>
      this.requests.agreeShort(tx, id, user.id, body.agree),
    );
  }

  @Get(':id/cancel-preview')
  cancelPreview(
    @CurrentUser() user: AuthUser,
    @Param('id', requestId) id: string,
  ): Promise<CancelPreview> {
    return this.requests.cancelPreview(id, user.id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', requestId) id: string,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(cancelRequestSchema)) body: CancelRequest,
  ): Promise<RequestView> {
    const call = { key, actorId: user.id, operation: `POST /requests/${id}/cancel`, body };
    return this.idempotency.run(call, (tx) => this.requests.cancel(tx, id, user.id, body));
  }
}
