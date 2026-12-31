import { Body, Controller, Delete, Get, HttpCode, Patch, Put } from '@nestjs/common';
import {
  type DeviceInput,
  deviceSchema,
  type Profile,
  type UpdateProfile,
  updateProfileSchema,
} from '@taxi/shared';
import { IdempotencyService, OptionalIdempotencyKey } from '../../common/idempotency.js';
import { PrismaService } from '../../common/prisma.service.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { AccountsService } from './accounts.service.js';
import { toProfile } from './profile.js';

@Controller('me')
export class MeController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotency: IdempotencyService,
    private readonly accounts: AccountsService,
  ) {}

  @Get()
  async get(@CurrentUser() { id }: AuthUser): Promise<Profile> {
    return toProfile(await this.prisma.user.findUniqueOrThrow({ where: { id } }));
  }

  /**
   * REG-5. Без Idempotency-Key: ответ потерялся, и повтор получит UNAUTHORIZED, то есть аккаунта
   * уже нет.
   */
  @Delete()
  @HttpCode(204)
  remove(@CurrentUser() { id }: AuthUser): Promise<void> {
    return this.accounts.remove(id);
  }

  /** Куда слать push. Один вход это один телефон, приложение известно из входа. */
  @Put('device')
  @HttpCode(204)
  async device(
    @CurrentUser() { id: userId, sessionId }: AuthUser,
    @Body(new ZodValidationPipe(deviceSchema)) { pushToken, platform, pushEnabled }: DeviceInput,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { app } = await tx.session.findUniqueOrThrow({ where: { id: sessionId } });
      // адрес остаётся у телефона, когда в него входит другой человек
      await tx.device.deleteMany({
        where: { OR: [{ sessionId }, ...(pushToken ? [{ pushToken }] : [])] },
      });
      if (pushToken)
        await tx.device.create({
          data: { userId, sessionId, app, platform, pushToken, pushEnabled },
        });
    });
  }

  @Patch()
  update(
    @CurrentUser() { id }: AuthUser,
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(updateProfileSchema)) body: UpdateProfile,
  ): Promise<Profile> {
    const call = { key, actorId: id, operation: 'PATCH /me', body };
    return this.idempotency.run(call, async (tx) =>
      toProfile(await tx.user.update({ where: { id }, data: body })),
    );
  }
}
