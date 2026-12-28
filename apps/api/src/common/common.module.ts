import { Global, Module } from '@nestjs/common';
import { Clock } from './clock.js';
import { ENV, parseEnv } from './env.js';
import { IdempotencyService } from './idempotency.js';
import { PrismaService } from './prisma.service.js';
import { RedisService } from './redis.service.js';

@Global()
@Module({
  providers: [
    { provide: ENV, useFactory: () => parseEnv(process.env) },
    Clock,
    PrismaService,
    RedisService,
    IdempotencyService,
  ],
  exports: [ENV, Clock, PrismaService, RedisService, IdempotencyService],
})
export class CommonModule {}
