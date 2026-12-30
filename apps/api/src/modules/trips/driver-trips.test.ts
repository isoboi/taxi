import { randomUUID } from 'node:crypto';
import {
  addDays,
  apiErrorSchema,
  DOCUMENT_TYPES,
  type DriverTrip,
  driverTripListSchema,
  driverTripSchema,
  groupsResultSchema,
  type GroupView,
  groupViewSchema,
  requestViewSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { id, routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { call, createPeople, type Person, type Reply } from '../../../test/people.js';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { commissionRate } from './commission.js';

const TODAY = '2030-01-10';
const NOON = new Date(`${TODAY}T12:00:00+05:00`);
const HOUR = 60 * 60_000;

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: NOON });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 180);
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});

// каждому тесту свой маршрут и день: чужие заявки не подсядут
let slot = 0;
let routeId = '';
let date = '';
beforeEach(() => {
  routeId = routes[slot % 2]?.id ?? '';
  date = addDays(TODAY, 1 + (slot >> 1));
  slot++;
  server.clock.set(NOON);
});
const at = (time: string, day = date) => new Date(`${day}T${time}:00+05:00`).toISOString();

const code = ({ json }: Reply) => apiErrorSchema.parse(json).code;
const ask = async (extra: object = {}, who = people.next()) => {
  server.clock.set(new Date(server.clock.now().getTime() + 1000));
  const body = {
    routeId,
    date,
    time: '09:00',
    shift: 'min60',
    seatsCount: 1,
    seatWish: 'any',
    isUrgent: false,
    ...extra,
  };
  const reply = await call(server, who, 'POST', '/requests', body, randomUUID());
  expect(reply).toMatchObject({ status: 200 });
  const { trip, ...rest } = requestViewSchema.parse(reply.json);
  return { who, tripId: trip?.id ?? '', ...rest };
};
/** Группа из одиночек. Ответ: номер поездки. */
const group = async (count = 3, extra: object = {}) => {
  let tripId = '';
  for (let i = 0; i < count; i++) ({ tripId } = await ask(extra));
  return tripId;
};

let plates = 1000;
const newDriver = async (
  documents: Partial<Prisma.DriverDocumentCreateManyDriverInput> = {},
  driver: Partial<Prisma.DriverUncheckedCreateInput> = {},
) => {
  const who = people.next();
  const row = await prisma.driver.create({
    data: {
      userId: who.id,
      status: 'approved',
      approvedAt: NOON,
      ...driver,
      vehicles: { create: { plate: `${plates++}DT01`, model: 'Toyota Camry', color: 'белый' } },
      documents: {
        create: DOCUMENT_TYPES.map((type) => ({
          type,
          fileKey: 'нет',
          status: 'approved' as const,
          ...(type === 'taxi_license' && documents),
        })),
      },
    },
  });
  return { ...who, driverId: row.id };
};

const list = async (who: Person) => {
  const reply = await call(server, who, 'GET', `/driver/groups?routeId=${routeId}&date=${date}`);
  expect(reply).toMatchObject({ status: 200 });
  return groupsResultSchema.parse(reply.json).items;
};
const look = async (who: Person, tripId: string): Promise<GroupView> => {
  const reply = await call(server, who, 'GET', `/driver/groups/${tripId}`);
  expect(reply).toMatchObject({ status: 200 });
  return groupViewSchema.parse(reply.json);
};
const send = (who: Person, { id: tripId, version, departsAt }: GroupView, key?: string) =>
  call(server, who, 'POST', `/driver/groups/${tripId}/accept`, { version, departsAt }, key);
const accept = async (who: Person, tripId: string): Promise<DriverTrip> => {
  const reply = await send(who, await look(who, tripId));
  expect(reply).toMatchObject({ status: 200 });
  return driverTripSchema.parse(reply.json);
};

describe('список групп', () => {
  it('DRV-2, DRV-4: от трёх мест и вся машина на одного, по времени', async () => {
    const who = await newDriver();
    await group(2, { time: '06:00', shift: 'exact' });
    const three = await group(3, { time: '12:00', shift: 'exact' });
    const whole = await group(1, {
      time: '08:00',
      shift: 'exact',
      seatsCount: 4,
      seatWish: 'whole_car',
    });
    const items = await list(who);
    expect(items.map((one) => one.id)).toEqual([whole, three]);
    expect(items[0]).toMatchObject({
      people: 4,
      isFull: true,
      isUrgent: false,
      departsAt: at('08:00'),
      money: { passengers: 62000, commission: 0, driver: 62000 },
      freeFrom: null,
    });
    expect(items[1]).toMatchObject({ people: 3, isFull: false, money: { passengers: 45000 } });
  });

  it('DRV-10: до взятия нет ни имён, ни телефонов, ни номеров заявок', async () => {
    const who = await newDriver();
    const rider = people.next();
    await prisma.user.update({
      where: { id: rider.id },
      data: { passengerRating: 4.8, passengerReviews: 50 },
    });
    const first = await ask({}, rider);
    await group(2);
    const reply = await call(server, who, 'GET', `/driver/groups/${first.tripId}`);
    for (const secret of [rider.name, rider.phone, rider.id, first.id])
      expect(reply.text).not.toContain(secret);
    const view = groupViewSchema.parse(reply.json);
    expect(view.riders).toHaveLength(3);
    expect(view.riders[0]).toMatchObject({ rating: 4.8, wantedTime: '09:00', price: 15000 });
    // REV-2: у остальных оценок ещё нет
    expect(view.riders[1]?.rating).toBeNull();
  });

  it('DRV-15: свою группу, где он пассажир, водитель не видит и взять не может', async () => {
    const who = await newDriver();
    const tripId = await group(2);
    const other = await newDriver();
    const view = async () => look(other, tripId);
    await ask({}, who);
    expect(await list(who)).toEqual([]);
    expect(await list(other)).toHaveLength(1);
    expect(code(await call(server, who, 'GET', `/driver/groups/${tripId}`))).toBe('FORBIDDEN');
    expect(code(await send(who, await view()))).toBe('FORBIDDEN');
  });
});

describe('допуск', () => {
  it('A-14, DRV-1, DOC-1, CANC-10: без допуска ни списка, ни взятия', async () => {
    const tripId = await group();
    const view = await look(await newDriver(), tripId);
    const blocked = await newDriver();
    await prisma.driverBlock.create({
      data: {
        driverId: blocked.driverId,
        reason: 'x',
        startsAt: NOON,
        endsAt: new Date(NOON.getTime() + 24 * HOUR),
      },
    });
    const cases = [
      [people.next(), 'DRIVER_NOT_APPROVED'],
      [await newDriver({}, { status: 'pending' }), 'DRIVER_NOT_APPROVED'],
      [await newDriver({ expiresAt: new Date(addDays(TODAY, -1)) }), 'DOCUMENT_EXPIRED'],
      [blocked, 'DRIVER_BLOCKED'],
    ] as const;
    for (const [who, expected] of cases) {
      const path = `/driver/groups?routeId=${routeId}&date=${date}`;
      expect(code(await call(server, who, 'GET', path))).toBe(expected);
      expect(code(await send(who, view))).toBe(expected);
    }
    expect((await prisma.trip.findUniqueOrThrow({ where: { id: tripId } })).driverId).toBeNull();
  });

  it('DOC-7: документ должен действовать в день поездки, последний день считается', async () => {
    const tripId = await group();
    const short = await newDriver({ expiresAt: new Date(addDays(date, -1)) });
    const view = await look(await newDriver(), tripId);
    expect(code(await send(short, view))).toBe('DOCUMENT_EXPIRED');
    const enough = await newDriver({ expiresAt: new Date(date) });
    expect((await send(enough, view)).status).toBe(200);
  });
});

describe('взятие', () => {
  it('DRV-10, TIME-3, COM-3: время и ставка закреплены, имена и телефоны открыты', async () => {
    const who = await newDriver();
    const rider = await ask();
    const tripId = await group(2);
    await prisma.commissionRule.create({
      data: {
        scope: 'driver',
        driverId: who.driverId,
        rate: 800,
        startsAt: NOON,
        createdById: randomUUID(),
      },
    });
    const trip = await accept(who, tripId);
    expect(trip).toMatchObject({
      status: 'assigned',
      departsAt: at('09:00'),
      money: { passengers: 45000, commissionRate: 800, commission: 3600, driver: 41400 },
    });
    expect(trip.riders).toContainEqual(
      expect.objectContaining({
        requestId: rider.id,
        name: rider.who.name,
        phone: rider.who.phone,
        status: 'driver_found',
      }),
    );
    const seen = await call(server, rider.who, 'GET', `/requests/${rider.id}`);
    expect(requestViewSchema.parse(seen.json)).toMatchObject({ status: 'driver_found' });

    // ставка изменилась: взятая поездка прежняя
    await prisma.commissionRule.updateMany({
      where: { driverId: who.driverId },
      data: { rate: 1000 },
    });
    const again = await call(server, who, 'GET', `/driver/trips/${tripId}`);
    expect(driverTripSchema.parse(again.json).money.commissionRate).toBe(800);
    const stranger = await newDriver();
    expect(code(await call(server, stranger, 'GET', `/driver/trips/${tripId}`))).toBe('NOT_FOUND');
  });

  it('A-4, DRV-8: пять водителей берут одну группу одновременно, получает один', async () => {
    const tripId = await group();
    const drivers = [];
    for (let i = 0; i < 5; i++) drivers.push(await newDriver());
    const view = await look(drivers[0] as Person, tripId);
    const replies = await Promise.all(drivers.map((who) => send(who, view)));
    expect(replies.map(({ status }) => status).sort()).toEqual([200, 409, 409, 409, 409]);
    const codes = replies.filter(({ status }) => status === 409).map(code);
    expect(new Set(codes)).toEqual(new Set(['GROUP_TAKEN']));
    expect(await list(drivers[0] as Person)).toEqual([]);
  });

  it('DRV-9: один водитель с двух телефонов на две группы: одна поездка', async () => {
    const who = await newDriver();
    const first = await group(3, { time: '08:00', shift: 'exact' });
    const second = await group(3, { time: '12:00', shift: 'exact' });
    const views = [await look(who, first), await look(who, second)];
    const replies = await Promise.all(views.map((view) => send(who, view)));
    expect(replies.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(replies.filter(({ status }) => status === 409).map(code)).toEqual(['TIME_CONFLICT']);
    expect(await prisma.trip.count({ where: { driverId: who.driverId } })).toBe(1);
  });

  it('DRV-9: занятое время видно в списке, проверяем и до, и после поездки', async () => {
    const who = await newDriver();
    const { durationMin } = await prisma.route.findUniqueOrThrow({ where: { id: routeId } });
    const evening = await group(3, { time: '16:00', shift: 'exact' });
    const morning = await group(3, { time: '06:00', shift: 'exact' });
    await accept(who, evening);
    // утренняя раньше взятой, но вернуться и отдохнуть до неё не успеть
    const [item] = await list(who);
    const free = new Date(new Date(at('16:00')).getTime() + durationMin * 60_000 + 8 * HOUR);
    expect(item).toMatchObject({ id: morning, freeFrom: free.toISOString() });
    const reply = await send(who, await look(who, morning));
    expect(code(reply)).toBe('TIME_CONFLICT');
    expect(apiErrorSchema.parse(reply.json).details).toEqual({ freeFrom: free.toISOString() });
  });

  it('DRV-14: состав или время изменились, пока смотрел: не берём молча', async () => {
    const who = await newDriver();
    const tripId = await group();
    const view = await look(who, tripId);
    expect(code(await send(who, { ...view, departsAt: at('09:30') }))).toBe('TRIP_CHANGED');
    await ask();
    expect(code(await send(who, view))).toBe('TRIP_CHANGED');
    expect((await accept(who, tripId)).people).toBe(4);
  });

  it('ответ потерялся: повтор возвращает ту же поездку', async () => {
    const who = await newDriver();
    const view = await look(who, await group());
    const key = randomUUID();
    const first = await send(who, view, key);
    expect(first.status).toBe(200);
    expect((await send(who, view, key)).json).toEqual(first.json);
    expect((await send(who, view)).status).toBe(200);
    const events = await prisma.tripEvent.count({
      where: { tripId: view.id, type: 'driver_took' },
    });
    expect(events).toBe(1);
  });

  it('CONF-5: срочная поездка сразу подтверждена водителем', async () => {
    const who = await newDriver();
    const tripId = await group(3, { shift: 'exact' });
    server.clock.set(new Date(at('08:00')));
    expect((await list(who))[0]).toMatchObject({ isUrgent: true });
    expect((await accept(who, tripId)).status).toBe('confirmed');
    const trip = await prisma.trip.findUniqueOrThrow({ where: { id: tripId } });
    expect(trip.driverConfirmedAt).toEqual(new Date(at('08:00')));
  });

  it('время вышло или людей стало меньше: взять нельзя', async () => {
    const who = await newDriver();
    const view = await look(who, await group(3, { shift: 'exact' }));
    server.clock.set(new Date(at('09:00')));
    expect(await list(who)).toEqual([]);
    expect(code(await send(who, view))).toBe('TRIP_CLOSED');
  });

  it('DRV-2: свободное место после взятия занимает тот, кто ждал', async () => {
    const who = await newDriver();
    const tripId = await group();
    const place = await prisma.trip.findUniqueOrThrow({ where: { id: tripId } });
    await accept(who, tripId);
    const late = await ask();
    expect(late.tripId).toBe(place.id);
    expect(late.status).toBe('driver_found');
  });

  it('SEAT-11: push тому, кто заказал, SMS тому, кто поедет', async () => {
    const who = await newDriver();
    const booked = await ask({ rider: { name: 'Мадина', phone: '+992009999999' } });
    const own = await ask();
    const tripId = await group(1);
    await accept(who, tripId);
    const rows = await prisma.notification.findMany({
      where: { type: 'driver_found', params: { path: ['tripId'], equals: tripId } },
    });
    expect(rows).toHaveLength(6);
    const of = (requestId: string) =>
      rows
        .filter(({ params }) => (params as { requestId: string }).requestId === requestId)
        .map(({ channel, userId, phone }) => [channel, userId ?? phone])
        .sort();
    expect(of(booked.id)).toEqual([
      ['push', booked.who.id],
      ['sms', '+992009999999'],
    ]);
    expect(of(own.id)).toEqual([
      ['push', own.who.id],
      ['sms', own.who.phone],
    ]);
  });
});

it('мои поездки: активные и прошлые по страницам, чужих нет', async () => {
  const who = await newDriver();
  const first = await group(3, { time: '06:00', shift: 'exact' });
  await accept(who, first);
  const page = async (query: string) =>
    driverTripListSchema.parse((await call(server, who, 'GET', `/driver/trips?${query}`)).json);
  expect((await page('scope=active')).items.map((one) => one.id)).toEqual([first]);
  expect((await page('scope=past')).items).toEqual([]);
  await prisma.trip.update({ where: { id: first }, data: { status: 'completed' } });
  expect((await page('scope=past&limit=1')).items).toHaveLength(1);
  const other = await newDriver();
  const reply = await call(server, other, 'GET', `/driver/trips?scope=past&cursor=${first}`);
  expect(code(reply)).toBe('NOT_FOUND');
});

it('COM-2: ставка водителя важнее новых, новые важнее маршрута, маршрут важнее общей', async () => {
  const { driverId } = await newDriver();
  const driver = { id: driverId, approvedAt: NOON };
  const later = (days: number) => new Date(NOON.getTime() + days * 24 * HOUR);
  const route = routes[0]?.id ?? '';
  await prisma
    .$transaction(async (tx) => {
      const rate = (now = later(1)) => commissionRate(tx, driver, route, now);
      const add = (extra: Omit<Prisma.CommissionRuleCreateManyInput, 'createdById'>) =>
        tx.commissionRule.create({ data: { ...extra, createdById: randomUUID() } });
      expect(await rate()).toBe(0);
      await add({ scope: 'route', routeId: route, rate: 300, startsAt: NOON });
      expect(await rate()).toBe(300);
      await add({ scope: 'new_drivers', newDriverDays: 30, rate: 100, startsAt: NOON });
      expect(await rate()).toBe(100);
      // уже не новый
      expect(await rate(later(30))).toBe(300);
      await add({ scope: 'driver', driverId, rate: 500, startsAt: later(5) });
      // ещё не началась
      expect(await rate()).toBe(100);
      expect(await rate(later(5))).toBe(500);
      await add({ scope: 'driver', driverId: id(8, 1), rate: 900, startsAt: later(6) });
      expect(await rate(later(7))).toBe(500);
      throw new Error('откат');
    })
    .catch((error: Error) => expect(error.message).toBe('откат'));
});
