import { Global, Module } from '@nestjs/common';
import { AnswerKeyService } from './answer-key.service.js';
import { AuditService } from './audit.service.js';
import { Clock } from './clock.js';
import { DutyService } from './duty.service.js';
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
    AnswerKeyService,
    SmsService,
    DutyService,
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
    AnswerKeyService,
    SmsService,
    DutyService,
  ],
})
export class CommonModule {}
