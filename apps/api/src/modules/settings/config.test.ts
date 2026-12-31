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

it('пропавшая настройка: ошибка с её именем в журнале, числа из кода не подставляются', async () => {
  await prisma.setting.delete({ where: { key: 'block_days' } });
  const response = await server.fetch('/v1/config');
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain('block_days');
  expect(server.logs.join('\n')).toContain('block_days');
});
