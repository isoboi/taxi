import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Controller, Get, Logger, Param } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { startApp } from '../../test/app.js';
import { createDatabase } from '../../test/database.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { Public } from '../modules/auth/auth.guard.js';
import { AppError } from './app-error.js';
import { eachSafely } from './each.js';
import { reportError, startErrorReports, stopErrorReports } from './error-reports.js';

@Public()
@Controller('test')
class TestController {
  constructor() {}

  @Get('crash/:phone')
  crash(@Param('phone') phone: string): never {
    throw new Error(`отчёт на ${phone}`);
  }

  @Get('taken')
  taken(): never {
    throw new AppError('SEAT_TAKEN');
  }
}

// вместо Sentry свой сервер: видно ровно то, что ушло бы наружу
const received: string[] = [];
const sentry = createServer((request, response) => {
  let body = '';
  request.on('data', (part: Buffer) => (body += part.toString()));
  request.on('end', () => {
    received.push(body);
    response.end('{}');
  });
});
let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;

beforeAll(async () => {
  await new Promise<void>((resolve) => sentry.listen(0, '127.0.0.1', resolve));
  const { port } = sentry.address() as AddressInfo;
  reportError(new Error('до включения'));
  startErrorReports(`http://key@127.0.0.1:${port}/1`, 'api');
  const database = await createDatabase();
  prisma = database.prisma;
  server = await startApp({ DATABASE_URL: database.url }, { controllers: [TestController] });
});
afterAll(async () => {
  await stopErrorReports();
  sentry.close();
  await server.app.close();
  await prisma.$disconnect();
});
beforeEach(() => void received.splice(0));

const oneReport = async () => {
  await expect.poll(() => received.length).toBe(1);
  return received[0] ?? '';
};

it('сбой запроса уходит с номером и шаблоном адреса, без телефона и заголовков', async () => {
  const response = await server.fetch('/v1/test/crash/992900001234?name=Alisher', {
    headers: { Cookie: 'taxi_staff=secret-cookie', Authorization: 'Bearer secret-token' },
  });
  const report = await oneReport();
  expect(report).toContain('отчёт на ***34');
  expect(report).toContain('/v1/test/crash/:phone');
  expect(report).toContain(response.headers.get('X-Request-Id'));
  expect(report).toContain('"app":"api"');
  expect(report).toContain('error-reports.test');
  for (const secret of ['992900001234', 'Alisher', 'secret-', '127.0.0.1', 'до включения'])
    expect(report.replace(/^.*\n/, '')).not.toContain(secret);
});

it('ожидаемый отказ не ошибка, а одинаковая ошибка не уходит много раз', async () => {
  await server.fetch('/v1/test/taken');
  for (let i = 0; i < 5; i++) reportError(new Error('Redis не отвечает'));
  expect(await oneReport()).toContain('Redis не отвечает');
  reportError(new Error('последняя'));
  await expect.poll(() => received.length).toBe(2);
  expect(received[1]).toContain('последняя');
});

it('сломанная запись в работе worker тоже видна', async () => {
  await eachSafely(new Logger('Timers'), [{ id: '1' }], () =>
    Promise.reject(new TypeError('пусто')),
  );
  const report = await oneReport();
  expect(report).toContain('TypeError');
  expect(report).toContain('пусто');
});

it('ошибка базы уходит без данных запроса', async () => {
  const wrong = { nameRu: 'Алишер', nameTg: 5 } as unknown as { nameRu: string; nameTg: string };
  const error: unknown = await prisma.city.create({ data: wrong }).catch((e: unknown) => e);
  expect(String(error)).toContain('Алишер');
  reportError(error);
  const report = await oneReport();
  expect(report).toContain('PrismaClientValidationError');
  expect(report).not.toContain('Алишер');
});
