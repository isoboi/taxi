import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { ENV, type Env } from './env.js';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(@Inject(ENV) env: Env) {
    super({
      adapter: new PrismaPg({
        connectionString: env.DATABASE_URL,
        // сюда входит и ожидание свободного подключения, поэтому как maxWait ниже
        connectionTimeoutMillis: 12_000,
      }),
      // запросы за одним местом встают в очередь: по умолчанию хвост отвалился бы через 2 секунды.
      // Приложение ждёт ответа 15 секунд, поэтому ждём чуть меньше
      transactionOptions: { maxWait: 12_000, timeout: 10_000 },
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
