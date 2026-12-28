import { Body, Controller, Get, Patch } from '@nestjs/common';
import { type Profile, type UpdateProfile, updateProfileSchema } from '@taxi/shared';
import { IdempotencyService, OptionalIdempotencyKey } from '../../common/idempotency.js';
import { PrismaService } from '../../common/prisma.service.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { toProfile } from './profile.js';

@Controller('me')
export class MeController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  async get(@CurrentUser() { id }: AuthUser): Promise<Profile> {
    return toProfile(await this.prisma.user.findUniqueOrThrow({ where: { id } }));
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
