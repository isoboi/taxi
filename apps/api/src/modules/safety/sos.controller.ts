import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { type Sos, sosSchema, type SosSent } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { alertDuty } from '../../common/error-reports.js';
import { IdempotencyService, OptionalIdempotencyKey } from '../../common/idempotency.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { AnyVersion } from '../settings/version.guard.js';
import { SosService } from './sos.service.js';

/** Помощь зовут и из старого приложения. */
@AnyVersion()
@Controller('sos')
export class SosController {
  constructor(
    private readonly sos: SosService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Post()
  @HttpCode(200)
  async send(
    @CurrentUser() user: AuthUser,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(sosSchema)) body: Sos,
  ): Promise<SosSent> {
    const call = { key, actorId: user.id, operation: 'POST /sos', body };
    try {
      return await this.idempotency.run(call, (tx) => this.sos.send(tx, user.id, body));
    } catch (error) {
      // SAFE-8: диспетчер об этом не узнает, зовём дежурного сразу
      if (!(error instanceof AppError)) alertDuty('sos', 'SOS не сохранился');
      throw error;
    }
  }
}
