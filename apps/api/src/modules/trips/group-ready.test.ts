import { randomUUID } from 'node:crypto';
import { addDays, groupNoticesSchema, groupViewSchema, requestViewSchema } from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { createDriver, type DriverExtra } from '../../../test/drivers.js';
import { call, createPeople, type Person } from '../../../test/people.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { PushMessage } from '../notifications/expo-push.js';
import { PushService } from '../notifications/push.service.js';
import { NotificationSender } from '../notifications/sender.service.js';
import { GroupReadyService } from './group-ready.service.js';

const TODAY = '2030-01-10';
const NOON = new Date(`${TODAY}T12:00:00+05:00`);

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let pushes: PushMessage[] = [];

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: false, now: NOON });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 80);
  vi.spyOn(server.app.get(PushService), 'send').mockImplementation((messages) => {
    pushes.push(...messages);
    return Promise.resolve(messages.map(() => ({ ok: true as const, id: randomUUID() })));
  });
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});

const routeId = routes[0]?.id ?? '';
let date = '';
let days = 0;
/** Каждому тесту свой день и свои водители: прежние группы уходят в прошлое не сами. */
beforeEach(async () => {
  await prisma.notification.deleteMany();
  await prisma.device.deleteMany();
  await prisma.trip.updateMany({
    where: { status: { in: ['gathering', 'full'] } },
    data: { status: 'cancelled' },
  });
  date = addDays(TODAY, 1 + days++);
  server.clock.set(NOON);
  pushes = [];
});

const at = (time: string) => new Date(`${date}T${time}:00+05:00`);
const ask = async (time: string, who = people.next(), seatWish = 'back') => {
  // порядок заявок зависит от времени
  server.clock.set(new Date(server.clock.now().getTime() + 1000));
  const body = {
    ...{ routeId, date, time, shift: 'min60' },
    ...{ seatsCount: 1, seatWish, isUrgent: false },
  };
  const reply = await call(server, who, 'POST', '/requests', body, randomUUID());
  expect(reply).toMatchObject({ status: 200 });
  const { id } = requestViewSchema.parse(reply.json);
  return (await prisma.request.findUniqueOrThrow({ where: { id } })).tripId ?? '';
};
const three = async (time = '10:00') => {
  await ask(time);
  await ask(time);
  return ask(time);
};
const withPhone = async (who: Person, pushEnabled = true) => {
  const session = { userId: who.id, app: 'driver', refreshHash: randomUUID() };
  await prisma.device.create({
    data: {
      app: 'driver',
      pushToken: `ExponentPushToken[${randomUUID()}]`,
      pushEnabled,
      platform: 'android',
      user: { connect: { id: who.id } },
      session: { create: { ...session, expiresAt: new Date('2031-01-01') } },
    },
  });
};
const newDriver = async (...extra: DriverExtra) => {
  const driver = await createDriver(prisma, people.next(), NOON, ...extra);
  await withPhone(driver);
  return driver;
};
const check = () => server.app.get(GroupReadyService).check();
const drain = async () => {
  while ((await server.app.get(NotificationSender).sendBatch()) > 0);
};
const told = async (who: Person) =>
  (await prisma.notification.findMany({ where: { userId: who.id, type: 'group_ready' } })).map(
    ({ params }) => (params as { tripId: string }).tripId,
  );

describe('DRV-18: «Группа собрана»', () => {
  it('пишем с трёх человек и один раз, даже когда группа стала полной', async () => {
    const driver = await newDriver();
    await ask('10:00');
    await ask('10:00');
    await check();
    expect(await told(driver)).toEqual([]);

    const tripId = await ask('10:00');
    await check();
    expect(await told(driver)).toEqual([tripId]);
    // точного времени ещё нет, а в сообщении оно то же, что на экране
    expect((await prisma.trip.findUniqueOrThrow({ where: { id: tripId } })).departsAt).toBeNull();
    await drain();
    expect(pushes).toMatchObject([
      {
        title: 'Группа собрана',
        channelId: 'groups',
        sound: 'default',
        data: { type: 'group_ready', tripId },
      },
    ]);
    const { json } = await call(server, driver, 'GET', `/driver/groups/${tripId}`);
    const { departsAt, people: count, money } = groupViewSchema.parse(json);
    expect(departsAt).toBe(at('10:00').toISOString());
    expect(pushes[0]?.body).toMatch(/^Худжанд — Душанбе\. Выезд .*в 10:00\. /);
    expect(pushes[0]?.body).toContain(`Пассажиров: ${count}, ${money.passengers / 100} сомони`);

    expect(await ask('10:00', people.next(), 'any')).toBe(tripId);
    await check();
    expect(await told(driver)).toEqual([tripId]);
  });

  it('только тем, кто может взять: допуск, документы, время, не свой, телефон', async () => {
    const free = await newDriver();
    const others = [
      await newDriver({}, { status: 'pending' }),
      // документ действует сегодня, но не в день поездки
      await newDriver({ expiresAt: new Date(TODAY) }),
    ];
    const blocked = await newDriver();
    await prisma.driverBlock.create({
      data: {
        driverId: blocked.driverId,
        reason: 'отмены',
        startsAt: NOON,
        endsAt: new Date('2030-03-01'),
      },
    });
    const silent = await createDriver(prisma, people.next(), NOON);
    await withPhone(silent, false);
    // DRV-15: сам едет пассажиром
    const rider = await newDriver();
    await ask('10:00', rider);
    await ask('10:00');
    const tripId = await ask('10:00');
    // DRV-9: рядом другая поездка
    const busy = await newDriver();
    const { id: vehicleId } = await prisma.vehicle.findFirstOrThrow({
      where: { driverId: busy.driverId },
    });
    const trip = await prisma.trip.findUniqueOrThrow({ where: { id: tripId } });
    await prisma.trip.create({
      data: {
        ...trip,
        id: randomUUID(),
        driverId: busy.driverId,
        vehicleId,
        commissionRate: 0,
        assignedAt: NOON,
        status: 'assigned',
        departsAt: at('12:00'),
      },
    });

    await check();
    expect(await told(free)).toEqual([tripId]);
    for (const one of [...others, blocked, silent, rider, busy])
      expect(await told(one)).toEqual([]);
  });

  it('маршрут выключили: не пишем. Включили: пишем', async () => {
    const driver = await newDriver();
    const other = routes[1]?.id ?? '';
    const path = `/driver/group-notices/${routeId}`;
    const set = async (isOn: boolean) =>
      groupNoticesSchema.parse((await call(server, driver, 'PUT', path, { isOn })).json);
    // сначала включены все
    expect((await call(server, driver, 'GET', '/driver/group-notices')).json).toEqual({
      mutedRouteIds: [],
    });
    expect(await set(false)).toEqual({ mutedRouteIds: [routeId] });
    expect(await set(false)).toEqual({ mutedRouteIds: [routeId] });
    const tripId = await three();
    await check();
    expect(await told(driver)).toEqual([]);

    await call(server, driver, 'PUT', `/driver/group-notices/${other}`, { isOn: false });
    expect(await set(true)).toEqual({ mutedRouteIds: [other] });
    await check();
    expect(await told(driver)).toEqual([tripId]);

    const unknown = `/driver/group-notices/${randomUUID()}`;
    expect((await call(server, driver, 'PUT', unknown, { isOn: false })).status).toBe(404);
    const noOne = people.next();
    expect((await call(server, noOne, 'PUT', path, { isOn: false })).status).toBe(403);
  });

  it('не больше group_ready_per_day в день, ближайшие важнее, завтра снова можно', async () => {
    const driver = await newDriver();
    await prisma.setting.update({ where: { key: 'group_ready_per_day' }, data: { value: 1 } });
    try {
      const late = await three('17:00');
      const early = await three('08:00');
      expect(late).not.toBe(early);
      await check();
      await check();
      expect(await told(driver)).toEqual([early]);
      server.clock.set(new Date(`${addDays(TODAY, 1)}T00:01:00+05:00`));
      await check();
      expect((await told(driver)).sort()).toEqual([early, late].sort());
    } finally {
      await prisma.setting.update({ where: { key: 'group_ready_per_day' }, data: { value: 6 } });
    }
  });

  it('кто отказался от этой группы, тому не пишем, остальным пишем', async () => {
    const [quitter, other] = [await newDriver(), await newDriver()];
    const tripId = await three();
    await prisma.driverCancellation.create({
      data: { driverId: quitter.driverId, tripId, reason: 'illness', createdAt: NOON },
    });
    await check();
    expect(await told(quitter)).toEqual([]);
    expect(await told(other)).toEqual([tripId]);
  });

  it('группу взяли до отправки: не отправляем. Ночью приходит без звука', async () => {
    const driver = await newDriver();
    await three();
    server.clock.set(new Date(`${TODAY}T23:00:00+05:00`));
    await check();
    await drain();
    expect(pushes).toMatchObject([{ channelId: 'quiet', sound: null }]);

    const second = await newDriver();
    pushes = [];
    await check();
    const [tripId = ''] = await told(second);
    await prisma.trip.update({ where: { id: tripId }, data: { status: 'cancelled' } });
    await drain();
    expect(pushes).toEqual([]);
    expect(await told(driver)).toHaveLength(1);
  });
});
