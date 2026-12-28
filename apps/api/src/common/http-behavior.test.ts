import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { messages } from '@taxi/i18n';
import { apiErrorSchema, ERROR_CODES } from '@taxi/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { startApp } from '../../test/app.js';
import { createDatabase } from '../../test/database.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { Public } from '../modules/auth/auth.guard.js';
import { AppError } from './app-error.js';
import { Clock } from './clock.js';
import {
  IdempotencyService,
  OptionalIdempotencyKey,
  RequiredIdempotencyKey,
} from './idempotency.js';
import { ZodValidationPipe } from './zod-validation.pipe.js';

const actorId = '00000000-0000-7000-8000-000000000001';
const cityBody = z.object({ name: z.string().min(1), actor: z.uuid().default(actorId) });
type CityBody = z.infer<typeof cityBody>;

@Public()
@Controller('test')
class TestController {
  constructor(
    private readonly idempotency: IdempotencyService,
    private readonly clock: Clock,
  ) {}

  @Get('taken')
  taken(): never {
    throw new AppError('SEAT_TAKEN', { seats: [{ seatNo: 4, status: 'taken' }] });
  }

  @Get('crash/:phone')
  crash(@Param('phone') phone: string): never {
    throw new Error(`сломалось на ${phone}`);
  }

  @Post('city')
  city(
    @RequiredIdempotencyKey() key: string,
    @Body(new ZodValidationPipe(cityBody)) body: CityBody,
  ) {
    return this.create(key, body);
  }

  @Post('city-optional')
  cityOptional(
    @OptionalIdempotencyKey() key: string | undefined,
    @Body(new ZodValidationPipe(cityBody)) body: CityBody,
  ) {
    return this.create(key, body);
  }

  private create(key: string | undefined, body: CityBody) {
    const call = { key, actorId: body.actor, operation: 'POST /test/city', body };
    return this.idempotency.run(call, async (tx) => {
      const { id } = await tx.city.create({ data: { nameRu: body.name, nameTg: body.name } });
      if (body.name === 'ошибка') throw new AppError('TOO_EARLY');
      return { id, at: this.clock.now() };
    });
  }
}

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  server = await startApp({ DATABASE_URL: database.url }, { controllers: [TestController] });
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});

const apiAnswer = z.looseObject({
  details: z
    .object({ fields: z.array(z.object({ path: z.string(), code: z.string() })) })
    .optional(),
});
const post = async (body: unknown, key?: string, path = 'city') => {
  const response = await server.fetch(`/v1/test/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key && { 'Idempotency-Key': key }) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: response.status, body: apiAnswer.parse(await response.json()) };
};
const cities = (nameRu: string) => prisma.city.count({ where: { nameRu } });

describe('ошибки', () => {
  it('ожидаемый отказ: код, текст и подробности', async () => {
    const response = await server.fetch('/v1/test/taken');
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      code: 'SEAT_TAKEN',
      message: 'Это место только что заняли',
      details: { seats: [{ seatNo: 4, status: 'taken' }] },
    });
  });

  it('сбой: наружу ничего, в журнале причина без телефона', async () => {
    const response = await server.fetch('/v1/test/crash/992900001234');
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ code: 'INTERNAL', message: 'Попробуйте ещё раз' });
    const logs = server.logs.join('\n');
    expect(logs).toContain('сломалось на ***34');
    expect(logs).not.toContain('992900001234');
    expect(logs).toContain(response.headers.get('X-Request-Id'));
  });

  it('в журнале шаблон адреса, а не сам адрес', async () => {
    await server.fetch('/v1/test/crash/992900001234');
    await expect
      .poll(() => server.logs.some((line) => /GET \/v1\/test\/crash\/:phone 500 \d+ms/.test(line)))
      .toBe(true);
  });

  it('нет адреса, сломанный JSON и неверные поля дают ту же форму', async () => {
    const missing = await server.fetch('/v1/nothing');
    expect(missing.status).toBe(404);
    expect(apiErrorSchema.parse(await missing.json()).code).toBe('NOT_FOUND');

    const broken = await post('{"name":', randomUUID());
    expect(broken).toMatchObject({ status: 400, body: { code: 'VALIDATION' } });

    const invalid = await post({ name: 5 }, randomUUID());
    expect(invalid.status).toBe(400);
    expect(invalid.body.details).toEqual({ fields: [{ path: 'name', code: 'invalid_type' }] });
  });

  it('у каждого кода есть текст на двух языках', () => {
    for (const language of ['ru', 'tg'] as const)
      for (const code of ERROR_CODES) expect(messages[language].errors[code], code).toBeTruthy();
  });
});

describe('CORS', () => {
  it('разрешён только адрес админки', async () => {
    const response = await server.fetch('/v1/test/taken', {
      headers: { Origin: 'https://evil.example' },
    });
    expect(response.headers.get('access-control-allow-origin')).toBe('http://localhost:4200');
  });
});

describe('Idempotency-Key', () => {
  it('повтор возвращает прежний ответ и ничего не создаёт', async () => {
    const key = randomUUID();
    const first = await post({ name: 'повтор' }, key);
    server.clock.set(new Date('2026-12-28T06:00:00Z'));
    expect(first.status).toBe(201);
    expect(await post({ name: 'повтор' }, key)).toEqual(first);
    expect(await cities('повтор')).toBe(1);
  });

  it('20 одновременных запросов выполняются один раз', async () => {
    const key = randomUUID();
    const answers = await Promise.all(
      Array.from({ length: 20 }, () => post({ name: 'разом' }, key)),
    );
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect(answers[0]?.status).toBe(201);
    expect(await cities('разом')).toBe(1);
  });

  it('тот же ключ с другим телом или от другого человека не проходит', async () => {
    const key = randomUUID();
    await post({ name: 'первый' }, key);
    const mismatch = { status: 409, body: { code: 'IDEMPOTENCY_MISMATCH' } };
    expect(await post({ name: 'второй' }, key)).toMatchObject(mismatch);
    expect(await post({ name: 'первый', actor: randomUUID() }, key)).toMatchObject(mismatch);
  });

  it('после ошибки ничего не сохранилось и ключ свободен', async () => {
    const key = randomUUID();
    expect(await post({ name: 'ошибка' }, key)).toMatchObject({ body: { code: 'TOO_EARLY' } });
    expect(await cities('ошибка')).toBe(0);
    expect(await post({ name: 'снова' }, key)).toMatchObject({ status: 201 });
  });

  it('обязательный ключ: без него и с неверным отказ', async () => {
    for (const key of [undefined, 'не-uuid']) {
      const { status, body } = await post({ name: 'без ключа' }, key && 'not-a-uuid');
      expect(status).toBe(400);
      expect(body.details?.fields[0]?.path).toBe('Idempotency-Key');
    }
    expect(await cities('без ключа')).toBe(0);
  });

  it('необязательный ключ: без него действие выполняется каждый раз', async () => {
    await post({ name: 'дважды' }, undefined, 'city-optional');
    await post({ name: 'дважды' }, undefined, 'city-optional');
    expect(await cities('дважды')).toBe(2);
  });
});
