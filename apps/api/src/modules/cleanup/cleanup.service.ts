import { Injectable } from '@nestjs/common';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** То, что больше не нужно, но говорит о людях: коды входа, повторы с телефонами, путь машин. */
@Injectable()
export class CleanupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
  ) {}

  async run(): Promise<void> {
    const { cleanup_after_days, track_keep_days } = await this.settings.load();
    const before = (days: number) => ({
      lt: new Date(this.clock.now().getTime() - days * DAY_MS),
    });
    const createdAt = before(cleanup_after_days);
    await this.prisma.otpCode.deleteMany({ where: { createdAt } });
    await this.prisma.idempotencyKey.deleteMany({ where: { createdAt } });
    await this.prisma.tripLocation.deleteMany({ where: { recordedAt: before(track_keep_days) } });
    await this.prisma.shareLink.deleteMany({ where: { createdAt: before(track_keep_days) } });
  }
}
