import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ShareLink } from '@taxi/shared';
import { AppError } from '../../common/app-error.js';
import { ENV, type Env } from '../../common/env.js';
import { lockTrip } from '../../common/locks.js';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { isWithoutDriver } from '../trips/statuses.js';
import { shareInclude, type ShareRow } from './share-page.js';
import { RIDING } from './tracking.service.js';

/** «Показать поездку близким», SAFE-2, SAFE-6. */
@Injectable()
export class ShareService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async create(tx: Prisma.TransactionClient, userId: string, tripId: string): Promise<ShareLink> {
    const where = { id: tripId, requests: { some: { userId, status: { in: [...RIDING] } } } };
    if (!(await tx.trip.findFirst({ where }))) throw new AppError('NOT_FOUND');
    // двое попутчиков нажали сразу: ссылка всё равно одна
    await lockTrip(tx, tripId);
    const { status } = await tx.trip.findUniqueOrThrow({ where: { id: tripId } });
    if (status === 'completed' || status === 'cancelled') throw new AppError('TRIP_CLOSED');
    if (isWithoutDriver(status)) throw new AppError('TRIP_CHANGED');
    const { token } =
      (await tx.shareLink.findFirst({ where: { tripId } })) ??
      // 128 бит: подобрать нельзя
      (await tx.shareLink.create({
        data: { tripId, token: randomBytes(16).toString('base64url') },
      }));
    const { language } = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    const url = new URL(`/s/${token}`, this.env.API_URL);
    if (language !== 'ru') url.searchParams.set('l', language);
    return { url: url.href };
  }

  async find(token: string): Promise<ShareRow | null> {
    const link = await this.prisma.shareLink.findUnique({
      where: { token },
      include: { trip: { include: shareInclude } },
    });
    return link?.trip ?? null;
  }
}
