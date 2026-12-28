import { Injectable } from '@nestjs/common';
import { type Settings, settingsSchema } from '@taxi/shared';
import { PrismaService } from '../../common/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';

@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Все настройки. Без кеша: изменение в админке сразу видят и api, и worker.
   * Внутри транзакции передавай её, чтобы не занимать второе соединение.
   */
  async load(tx: Prisma.TransactionClient = this.prisma): Promise<Settings> {
    const rows = await tx.setting.findMany({ select: { key: true, value: true } });
    const result = settingsSchema.safeParse(
      Object.fromEntries(rows.map(({ key, value }) => [key, value])),
    );
    if (result.success) return result.data;
    // значений по умолчанию в коде нет: иначе правило незаметно разошлось бы с docs/02
    const keys = [...new Set(result.error.issues.map((issue) => issue.path[0]))].join(', ');
    throw new Error(`Нет или неверные настройки: ${keys}. Начальные вносит pnpm db:seed`);
  }
}
