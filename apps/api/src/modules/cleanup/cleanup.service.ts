import { Injectable } from '@nestjs/common';
import { Clock } from '../../common/clock.js';
import { PrismaService } from '../../common/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Служебные записи: через день они уже ни на что не влияют, а телефоны в них лежат. */
@Injectable()
export class CleanupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
  ) {}

  async run(): Promise<void> {
    const { cleanup_after_days } = await this.settings.load();
    const createdAt = { lt: new Date(this.clock.now().getTime() - cleanup_after_days * DAY_MS) };
    await this.prisma.otpCode.deleteMany({ where: { createdAt } });
    await this.prisma.idempotencyKey.deleteMany({ where: { createdAt } });
  }
}
