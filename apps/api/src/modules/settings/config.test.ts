import { appConfigSchema } from '@taxi/shared';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import type { PrismaClient } from '../../generated/prisma/client.js';

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
const MAP_STYLE_URL = 'https://map.example/style';

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: false, now: new Date(0) });
  server = await startApp({ DATABASE_URL: database.url, MAP_STYLE_URL });
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});

it('GET /v1/config отдаёт настройки экранов без входа и сразу видит изменения', async () => {
  const get = async () =>
    appConfigSchema.strict().parse(await (await server.fetch('/v1/config')).json());
  expect(await get()).toMatchObject({
    seatHoldSec: 180,
    dayStart: '04:00',
    dispatcherPhone: null,
    mapStyleUrl: MAP_STYLE_URL,
    emergencyNumbers: ['112', '102', '103'],
  });
  await prisma.setting.update({ where: { key: 'seat_hold_sec' }, data: { value: 240 } });
  expect((await get()).seatHoldSec).toBe(240);
});

it('старое приложение: UPDATE_REQUIRED везде, кроме настроек и SOS', async () => {
  const ask = async (path: string, headers: Record<string, string>, method = 'GET') => {
    const response = await server.fetch(`/v1${path}`, { method, headers });
    return { status: response.status, json: (await response.json()) as unknown };
  };
  const old = { 'X-App': 'driver', 'X-App-Version': '1.9.0' };
  // 401: версия подошла, дальше проверка входа. Сначала никого не отключаем, даже без версии
  expect((await ask('/catalog/routes', { 'X-App': 'driver' })).status).toBe(401);
  await prisma.setting.update({ where: { key: 'min_version_driver' }, data: { value: '1.10.0' } });
  expect(await ask('/catalog/routes', old)).toMatchObject({
    status: 426,
    json: { code: 'UPDATE_REQUIRED', details: { minVersion: '1.10.0' } },
  });
  expect((await ask('/auth/refresh', old, 'POST')).status).toBe(426);
  expect((await ask('/catalog/routes', { ...old, 'X-App-Version': '1.10.0' })).status).toBe(401);
  // у другого приложения своя версия, у сайта и админки её нет
  expect((await ask('/catalog/routes', { ...old, 'X-App': 'passenger' })).status).toBe(401);
  expect((await ask('/catalog/routes', {})).status).toBe(401);
  expect(await ask('/config', old)).toMatchObject({
    status: 200,
    json: { minVersionDriver: '1.10.0', minVersionPassenger: '0.0.0' },
  });
  // до проверки входа дошёл
  expect((await ask('/sos', old, 'POST')).status).toBe(401);
});

it('пропавшая настройка: ошибка с её именем в журнале, числа из кода не подставляются', async () => {
  await prisma.setting.delete({ where: { key: 'block_days' } });
  const response = await server.fetch('/v1/config');
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain('block_days');
  expect(server.logs.join('\n')).toContain('block_days');
});
