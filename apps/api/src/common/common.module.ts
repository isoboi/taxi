import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service.js';
import { Clock } from './clock.js';
import { ENV, parseEnv } from './env.js';
import { IdempotencyService } from './idempotency.js';
import { IpLimitService } from './ip-limit.service.js';
import { LiveService } from './live.service.js';
import { PrismaService } from './prisma.service.js';
import { RedisService } from './redis.service.js';
import { SmsService } from './sms.service.js';

@Global()
@Module({
  providers: [
    { provide: ENV, useFactory: () => parseEnv(process.env) },
    Clock,
    PrismaService,
    RedisService,
    IdempotencyService,
    IpLimitService,
    LiveService,
    AuditService,
    SmsService,
  ],
  exports: [
    ENV,
    Clock,
    PrismaService,
    RedisService,
    IdempotencyService,
    IpLimitService,
    LiveService,
    AuditService,
    SmsService,
  ],
})
export class CommonModule {}
