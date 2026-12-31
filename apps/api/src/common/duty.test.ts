import { Controller, Get } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { seed } from '../../prisma/seed-run.js';
import { startApp } from '../../test/app.js';
import { createDatabase } from '../../test/database.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { Public } from '../modules/auth/auth.guard.js';
import { DutyService } from './duty.service.js';
import type { Env } from './env.js';
import { SmsService } from './sms.service.js';

const alerts = vi.hoisted((): string[] => []);
vi.mock('./error-reports.js', () => ({
  alertDuty: (alert: string) => void alerts.push(alert),
  reportError: (error: unknown) => void alerts.push(String(error)),
}));

@Public()
@Controller('test')
class TestController {
  @Get('ok')
  ok() {
    return {};
  }

  @Get('crash')
  crash(): never {
    throw new Error('сбой');
  }
}

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let duty: DutyService;
const free = { share: 0.5 };

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: false, now: new Date() });
  server = await startApp({ DATABASE_URL: database.url }, { controllers: [TestController] });
  duty = server.app.get(DutyService);
  vi.spyOn(duty as unknown as { freeDisk(): Promise<number> }, 'freeDisk').mockImplementation(() =>
    Promise.resolve(free.share),
  );
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});
beforeEach(async () => {
  // прошлые минуты уходят из окна
  for (let i = 0; i < 5; i++) await duty.check();
  alerts.length = 0;
});

const ago = (sec: number) => new Date(server.clock.now().getTime() - sec * 1000);
const checked = async () => {
  alerts.length = 0;
  await duty.check();
  return [...alerts];
};

it('очередь: ждёт больше 2 минут, а отложенное и отправленное не мешает', async () => {
  const base = { type: 'trip_soon', channel: 'push' as const };
  await prisma.notification.createMany({
    data: [
      { ...base, dedupeKey: 'later', nextAttemptAt: ago(-3600), createdAt: ago(3600) },
      { ...base, dedupeKey: 'sent', status: 'sent', nextAttemptAt: ago(600) },
      { ...base, dedupeKey: 'fresh', nextAttemptAt: ago(110) },
    ],
  });
  expect(await checked()).toEqual([]);
  await prisma.notification.create({
    data: { ...base, dedupeKey: 'stuck', nextAttemptAt: ago(130) },
  });
  expect(await checked()).toEqual(['queue']);
  await prisma.notification.deleteMany();
});

it('ошибки: больше 2% запросов за 5 минут, настоящие запросы считаются', async () => {
  const count = (total: number, failed: number) => {
    for (let i = 0; i < total; i++) duty.countRequest(i < failed ? 500 : 409);
  };
  count(10, 10);
  expect(await checked()).toEqual([]); // запросов мало
  for (let i = 0; i < 5; i++) await duty.check();
  count(98, 0);
  await duty.check();
  await server.fetch('/v1/test/ok');
  await server.fetch('/v1/test/crash');
  await server.fetch('/v1/test/crash');
  await vi.waitFor(() => expect(server.logs.filter((l) => / 500 \d+ms/.test(l))).toHaveLength(2));
  expect(await checked()).toEqual([]); // 2 из 101 это меньше 2%
  duty.countRequest(500);
  expect(await checked()).toEqual(['errors']);
});

it('ошибки: старше 5 минут не считаются', async () => {
  for (let i = 0; i < 60; i++) duty.countRequest(500);
  for (let i = 0; i < 5; i++) expect(await checked()).toEqual(['errors']);
  expect(await checked()).toEqual([]);
});

it('место на диске', async () => {
  free.share = 0.09;
  expect(await checked()).toEqual(['disk']);
  free.share = 0.5;
});

it('SMS: три отказа подряд, удачная отправка обнуляет счёт', async () => {
  const env = { SMS_PROVIDER: 'osonsms', SMS_API_URL: 'https://sms.example' } as Env;
  const sms = new SmsService(env);
  let isUp = false;
  vi.stubGlobal('fetch', () =>
    Promise.resolve(
      isUp
        ? new Response('{"status":"ok"}', { status: 201 })
        : new Response('{"error":{"code":105,"msg":"no"}}', { status: 422 }),
    ),
  );
  const send = () => sms.send('+992900000001', 'текст', 'id').catch(() => undefined);
  try {
    await send();
    await send();
    isUp = true;
    await send();
    isUp = false;
    await send();
    await send();
    expect(alerts).toEqual([]);
    await send();
    expect(alerts).toEqual(['sms']);
  } finally {
    vi.unstubAllGlobals();
  }
});
