import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import { ENV, type Env } from './env.js';

@Injectable()
export class RedisService implements OnModuleDestroy {
  readonly client: Redis;
  private readonly logger = new Logger(RedisService.name);
  private failing = false;

  constructor(@Inject(ENV) env: Env) {
    this.client = new Redis(env.REDIS_URL, {
      lazyConnect: true,
      connectTimeout: 3000,
      commandTimeout: 3000,
      maxRetriesPerRequest: 1,
    });
    // без обработчика ioredis печатает каждую попытку. Пишем только начало сбоя и конец
    this.client.on('error', (error: Error) => {
      if (!this.failing) this.logger.error(`Redis не отвечает: ${error.message}`);
      this.failing = true;
    });
    this.client.on('ready', () => {
      if (this.failing) this.logger.log('Redis снова отвечает');
      this.failing = false;
    });
  }

  onModuleDestroy(): void {
    this.client.disconnect();
  }
}
