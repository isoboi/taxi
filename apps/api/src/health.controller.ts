import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { Public } from './modules/auth/auth.guard.js';
import { PrismaService } from './common/prisma.service.js';
import { RedisService } from './common/redis.service.js';

@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  @Get()
  async check(): Promise<{ status: 'ok' }> {
    const [database, redis] = await Promise.allSettled([
      this.prisma.$queryRaw`SELECT 1`,
      this.redis.client.ping(),
    ]);
    const down = [
      ...(database.status === 'rejected' ? ['база'] : []),
      ...(redis.status === 'rejected' ? ['Redis'] : []),
    ];
    // что именно упало, видно только в журнале: ErrorFilter наружу это не отдаёт
    if (down.length) throw new ServiceUnavailableException(`Не отвечает: ${down.join(', ')}`);
    return { status: 'ok' };
  }
}
