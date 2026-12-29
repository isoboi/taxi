import { Injectable } from '@nestjs/common';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import { type AccessClaims, TokensService } from './tokens.service.js';

/** Одна проверка входа для запросов и для WebSocket. */
@Injectable()
export class SessionsService {
  constructor(
    private readonly tokens: TokensService,
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  async check(token: string): Promise<AccessClaims | null> {
    const claims = await this.tokens.verifyAccess(token);
    if (!claims) return null;
    // сверяемся с базой, чтобы выход и удаление аккаунта действовали сразу
    const session = await this.prisma.session.findFirst({
      where: {
        id: claims.sessionId,
        userId: claims.userId,
        revokedAt: null,
        expiresAt: { gt: this.clock.now() },
        user: { deletedAt: null },
      },
      select: { id: true },
    });
    return session && claims;
  }
}
