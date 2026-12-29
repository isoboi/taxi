import { catalogSchema } from '@taxi/shared';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { DUSHANBE, KHUJAND } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { TokensService } from '../auth/tokens.service.js';

const HOUR = 3_600_000;
// места из начальных данных действуют с момента записи в базу, поэтому часы идут от настоящих
const now = new Date(Date.now() + HOUR);
const later = (hours: number) => new Date(now.getTime() + hours * HOUR);

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let access: string;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: false, now });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(now);
  const user = await prisma.user.create({ data: { name: 'Мадина', phone: '+992000000001' } });
  const session = await prisma.session.create({
    data: { userId: user.id, app: 'passenger', refreshHash: 'нет', expiresAt: later(24) },
  });
  access = await server.app
    .get(TokensService)
    .signAccess({ userId: user.id, sessionId: session.id }, 15);
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});

async function routes() {
  const response = await server.fetch('/v1/catalog/routes', {
    headers: { Authorization: `Bearer ${access}` },
  });
  expect(response.status).toBe(200);
  return catalogSchema.strict().parse(await response.json()).routes;
}

it('PRICE-1: маршруты в обе стороны с ценами и местами встречи', async () => {
  const [there, back] = await routes();
  expect(there).toMatchObject({
    from: { cityId: KHUJAND, city: { ru: 'Худжанд', tg: 'Хуҷанд' } },
    to: { cityId: DUSHANBE, place: { name: { ru: 'Автовокзал' }, arriveBeforeMin: 10 } },
    priceBack: 15000,
    priceFront: 17000,
  });
  expect(back).toMatchObject({ from: { cityId: DUSHANBE }, to: { cityId: KHUJAND } });
});

it('без входа маршруты не отдаём', async () => {
  expect((await server.fetch('/v1/catalog/routes')).status).toBe(401);
});

it('MEET-2: новое место показываем, когда оно начало действовать', async () => {
  const [old] = await prisma.meetingPlace.findMany({ where: { cityId: KHUJAND } });
  const place = { nameTg: 'Нав', lat: 40, lng: 69, cityId: KHUJAND };
  await prisma.meetingPlace.create({
    data: { ...place, nameRu: 'Новое', activeFrom: later(-0.5) },
  });
  await prisma.meetingPlace.create({ data: { ...place, nameRu: 'Будущее', activeFrom: later(1) } });
  expect((await routes())[0]?.from.place.name.ru).toBe('Новое');

  await prisma.meetingPlace.updateMany({
    where: { nameRu: 'Новое' },
    data: { activeTo: later(-0.1) },
  });
  expect((await routes())[0]?.from.place.id).toBe(old?.id);
});

it('закрытый маршрут, город и город без места встречи не предлагаем', async () => {
  const [there] = await routes();
  await prisma.route.update({ where: { id: there?.id ?? '' }, data: { isActive: false } });
  expect((await routes()).map(({ from }) => from.cityId)).toEqual([DUSHANBE]);
  await prisma.route.updateMany({ data: { isActive: true } });

  await prisma.city.update({ where: { id: KHUJAND }, data: { isActive: false } });
  expect(await routes()).toEqual([]);
  await prisma.city.updateMany({ data: { isActive: true } });

  await prisma.meetingPlace.updateMany({ where: { cityId: KHUJAND }, data: { activeTo: now } });
  expect(await routes()).toEqual([]);
});
