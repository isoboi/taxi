import { createHash } from 'node:crypto';
import { createParamDecorator, type ExecutionContext, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Prisma } from '../generated/prisma/client.js';
import { AppError } from './app-error.js';
import { Clock } from './clock.js';
import type { HttpRequest } from './http.js';
import { PrismaService } from './prisma.service.js';

const keySchema = z.uuid();

function readKey(context: ExecutionContext): string | undefined {
  const value = context.switchToHttp().getRequest<HttpRequest>().headers['idempotency-key'];
  if (value === undefined) return undefined;
  const result = keySchema.safeParse(value);
  if (!result.success) throw invalidKey();
  return result.data.toLowerCase();
}

const invalidKey = () =>
  new AppError('VALIDATION', { fields: [{ path: 'Idempotency-Key', code: 'invalid_format' }] });

/** Ключ обязателен: место, взятие поездки, посадка, выезд, завершение, пополнение. */
export const RequiredIdempotencyKey = createParamDecorator(
  (_: unknown, context: ExecutionContext): string => {
    const key = readKey(context);
    if (!key) throw invalidKey();
    return key;
  },
);

/** Для остальных методов, которые что-то меняют. */
export const OptionalIdempotencyKey = createParamDecorator(
  (_: unknown, context: ExecutionContext) => readKey(context),
);

export interface IdempotentCall {
  key: string | undefined;
  actorId: string;
  /** Метод и адрес с id: один ключ нельзя использовать для двух разных действий. */
  operation: string;
  body: unknown;
}

@Injectable()
export class IdempotencyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  /**
   * Выполняет действие один раз на ключ. Ключ пишется в той же транзакции: либо сохранились
   * и действие, и ответ, либо ничего. После ошибки тот же ключ можно прислать снова.
   *
   * Одновременный запрос с тем же ключом ждёт на INSERT, пока первый не закончит.
   */
  async run<Result>(
    call: IdempotentCall,
    action: (tx: Prisma.TransactionClient) => Promise<Result>,
  ): Promise<Result> {
    const { key, actorId } = call;
    if (!key) return this.prisma.$transaction(action);

    const requestHash = createHash('sha256')
      .update(canonical([call.operation, call.body ?? null]))
      .digest('hex');

    return this.prisma.$transaction(async (tx) => {
      // createMany со skipDuplicates это ON CONFLICT DO NOTHING
      const { count } = await tx.idempotencyKey.createMany({
        data: [
          {
            key,
            actorId,
            requestHash,
            statusCode: 200,
            response: Prisma.JsonNull,
            createdAt: this.clock.now(),
          },
        ],
        skipDuplicates: true,
      });
      if (count === 0) {
        const saved = await tx.idempotencyKey.findUniqueOrThrow({ where: { key } });
        if (saved.actorId !== actorId || saved.requestHash !== requestHash)
          throw new AppError('IDEMPOTENCY_MISMATCH');
        return saved.response as Result;
      }
      // через JSON, чтобы первый ответ и повтор не отличались, например датами
      const response = JSON.parse(JSON.stringify((await action(tx)) ?? null)) as Result;
      await tx.idempotencyKey.update({
        where: { key },
        data: { response: (response ?? Prisma.JsonNull) as Prisma.InputJsonValue },
      });
      return response;
    });
  }
}

/** JSON с постоянным порядком полей: порядок в теле запроса ничего не значит. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  );
}
