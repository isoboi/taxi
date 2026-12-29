import { randomUUID } from 'node:crypto';
import {
  addDays,
  apiErrorSchema,
  CAR_SEATS,
  nowResultSchema,
  searchResultSchema,
  tripFullDetailsSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { id, routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { call, createPeople, type Person } from '../../../test/people.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { TripStatus } from '../../generated/prisma/enums.js';

const TODAY = '2030-01-10';
const MORNING = new Date(`${TODAY}T06:00:00+05:00`);

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let me: Person;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: new Date() });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(MORNING);
  people = await createPeople(server, prisma, 40);
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});

let slot = 0;
let routeId = '';
let date = '';
const useDay = (day: string) => {
  date = day;
};
beforeEach(() => {
  routeId = routes[slot % 2]?.id ?? '';
  useDay(addDays(TODAY, 1 + (slot >> 1)));
  slot++;
  server.clock.set(MORNING);
  me = people.next();
});
const at = (time: string) => new Date(`${date}T${time}:00+05:00`);
const span = (start: string, end = start) => ({
  start: at(start).toISOString(),
  end: at(end).toISOString(),
});

interface Car {
  driver?: number;
  departs?: string;
  window?: [string, string];
  /** Занятые места. */
  taken?: number[];
  status?: TripStatus;
}
/** Поездка сразу в нужном виде: поиск только читает. */
async function car({ driver, departs, window, taken = [], status }: Car, who = id(7, 1)) {
  const [start, end] = (window ?? [departs ?? '08:00', departs ?? '12:00']).map(at);
  if (!start || !end) throw new Error('нет времени');
  const base = { routeId, serviceDate: new Date(date), windowStart: start, windowEnd: end };
  const trip = await prisma.trip.create({
    data: {
      ...base,
      fromPlaceId: id(2, 1),
      toPlaceId: id(2, 2),
      departsAt: departs ? at(departs) : null,
      status: status ?? (driver ? 'assigned' : 'gathering'),
      ...(driver && { driverId: id(8, driver), vehicleId: id(9, driver), commissionRate: 0 }),
    },
  });
  const request =
    taken.length > 0
      ? await prisma.request.create({
          data: {
            ...base,
            userId: who,
            tripId: trip.id,
            wantedAt: start,
            shift: 'exact',
            seatsCount: taken.length,
            seatWish: 'any',
            priceBack: 15000,
            priceFront: 17000,
            riderName: 'Секретное имя',
            riderPhone: '+992000001234',
          },
        })
      : null;
  await prisma.tripSeat.createMany({
    data: Array.from({ length: CAR_SEATS }, (_, i) => ({
      tripId: trip.id,
      seatNo: i + 1,
      price: i ? 15000 : 17000,
      ...(request && taken.includes(i + 1)
        ? { status: 'taken' as const, requestId: request.id }
        : {}),
    })),
  });
  return trip.id;
}

const get = (path: string, params: object, who = me) => {
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  return call(server, who, 'GET', `/trips/${path}?${query}`);
};
const now = async (seats = 1, who = me) => {
  const reply = await get('now', { routeId, seats }, who);
  expect(reply.status).toBe(200);
  return nowResultSchema.parse(reply.json);
};
const search = async (extra: object = {}, who = me) => {
  const params = { routeId, date, time: '09:00', shift: 'min60', seats: 1, ...extra };
  const reply = await get('search', params, who);
  expect(reply.status).toBe(200);
  return searchResultSchema.parse(reply.json).items;
};
const ids = (items: { id: string }[]) => items.map((item) => item.id);

describe('«Сейчас»', () => {
  it('TIME-8, TIME-15: машины с водителем до конца дня, ближайшие сверху', async () => {
    useDay(TODAY);
    const evening = await car({ driver: 1, departs: '19:30' });
    const soon = await car({ driver: 2, departs: '06:20', taken: [1] });
    await car({ driver: 3, departs: '06:00' });
    await car({ driver: 4, departs: '07:00', status: 'boarding' });
    await car({ driver: 5, departs: '07:00', taken: [1, 2, 3, 4] });
    await car({ window: ['07:00', '09:00'], taken: [2] });
    useDay(addDays(TODAY, 1));
    const tomorrow = await car({ driver: 6, departs: '06:00' });

    const result = await now();
    expect(ids(result.items)).toEqual([soon, evening]);
    expect(ids(result.items)).not.toContain(tomorrow);
    expect(result.now).toBe(MORNING.toISOString());
    expect(result.items[0]).toMatchObject({
      seats: [{ status: 'taken' }, { status: 'free', price: 15000 }, {}, {}],
      driver: { name: 'Далер Примеров', rating: null },
    });
    // четыре места: только пустая машина
    expect(ids((await now(4)).items)).toEqual([evening]);
  });

  it('REV-2: рейтинг виден, когда оценок хватает', async () => {
    useDay(TODAY);
    await car({ driver: 7, departs: '10:00' });
    const rate = (reviews: number) =>
      prisma.driver.update({ where: { id: id(8, 7) }, data: { rating: 4.9, reviews } });
    const rating = async () =>
      (await now()).items.find(({ departsAt }) => departsAt === at('10:00').toISOString())?.driver
        .rating;
    await rate(4);
    expect(await rating()).toBeNull();
    await rate(5);
    expect(await rating()).toBe(4.9);
  });
});

describe('поиск', () => {
  it('сначала машины с водителем, потом группы, где больше людей', async () => {
    const small = await car({ window: ['08:00', '10:00'], taken: [2] });
    const big = await car({ window: ['09:00', '11:00'], taken: [2, 3] });
    const later = await car({ driver: 1, departs: '10:00' });
    const near = await car({ driver: 2, departs: '09:15' });
    await car({ driver: 3, departs: '10:30' });
    await car({ window: ['10:30', '12:00'], taken: [2] });

    const items = await search();
    expect(ids(items)).toEqual([near, later, big, small]);
    // время уже вместе с этим пассажиром: у него 08:00–10:00
    expect(items[2]).toMatchObject({
      window: span('09:00', '10:00'),
      departsAt: null,
      driver: null,
      people: 2,
    });
    expect(items[0]).toMatchObject({ window: span('09:15'), departsAt: at('09:15').toISOString() });
  });

  it('TIME-16: «после 10:00» показывает только более поздние, ближайшие сверху', async () => {
    await car({ driver: 1, departs: '07:00' });
    await car({ driver: 2, departs: '09:00' });
    const evening = await car({ driver: 3, departs: '19:00' });
    const group = await car({ window: ['10:30', '12:00'], taken: [2] });
    expect(ids(await search({ outside: true }))).toEqual([group, evening]);
    expect(await search({ outside: true, shift: 'any' })).toEqual([]);
  });

  it('не показываем группу, которая не успеет выехать, и машину без нужных мест', async () => {
    useDay(TODAY);
    await prisma.trip.updateMany({ data: { status: 'cancelled' } });
    server.clock.set(at('09:40'));
    await car({ window: ['08:00', '10:00'], taken: [2] });
    const group = await car({ window: ['08:00', '10:30'], taken: [2, 3] });
    const [item, ...others] = await search({ time: '10:00' });
    expect(others).toEqual([]);
    expect(item).toMatchObject({ id: group, window: span('10:10', '10:30') });
    expect(await search({ time: '10:00', seats: 3 })).toEqual([]);
  });

  it('SEAT-2: выбранное другим не свободно, своё свободно, время вышло и снова свободно', async () => {
    const tripId = await car({ driver: 1, departs: '09:00', taken: [1, 2] });
    const other = people.next();
    const held = await call(server, other, 'POST', `/trips/${tripId}/hold`, { seats: [3, 4] });
    expect(held.status).toBe(200);
    expect(await search()).toEqual([]);
    expect(ids(await search({ seats: 2 }, other))).toEqual([tripId]);
    server.clock.set(new Date(MORNING.getTime() + 181_000));
    expect(ids(await search({ seats: 2 }))).toEqual([tripId]);
  });

  it('водитель не видит свою машину', async () => {
    await car({ driver: 1, departs: '09:00' });
    const owner = await people.signIn(id(6, 1), 'Фаррух', '+992000000001');
    expect(await search()).toHaveLength(1);
    expect(await search({}, owner)).toEqual([]);
  });

  it('A-17, SEAT-12: нет данных попутчиков, номера машины и телефона водителя', async () => {
    const rider = people.next();
    await car({ driver: 1, departs: '09:00', taken: [1] }, rider.id);
    const params = { routeId, date, time: '09:00', shift: 'min60', seats: 1 };
    const { text, status } = await get('search', params);
    expect(status).toBe(200);
    for (const secret of [
      'Секретное',
      '+992',
      rider.id,
      id(6, 1),
      id(8, 1),
      'TEST01',
      'wantedTime',
    ])
      expect(text).not.toContain(secret);
  });

  it('неверный запрос', async () => {
    const params = { routeId, date, time: '09:00', shift: 'min60', seats: 1 };
    for (const wrong of [
      { date: addDays(TODAY, -1) },
      { date: addDays(TODAY, 15) },
      { time: '03:00' },
      { seats: 5 },
      { shift: 'x' },
      { outside: 'да' },
    ])
      expect((await get('search', { ...params, ...wrong })).status).toBe(400);
    expect((await server.fetch(`/v1/trips/now?routeId=${routeId}&seats=1`)).status).toBe(401);
  });
});

it('SEAT-17: «Мест больше нет» и до трёх других машин, ближайшие по времени', async () => {
  const full = await car({ driver: 1, departs: '10:00', taken: [1, 2, 3, 4] });
  const far = await car({ driver: 2, departs: '18:00' });
  const before = await car({ driver: 3, departs: '09:30' });
  const group = await car({ window: ['11:00', '13:00'], taken: [2, 3, 4] });
  const near = await car({ driver: 4, departs: '10:15', taken: [1] });
  const refused = async (seats: number[]) => {
    const reply = await call(server, me, 'POST', `/trips/${full}/hold`, { seats });
    const { code, details } = apiErrorSchema.parse(reply.json);
    expect(code).toBe('TRIP_FULL');
    return ids(tripFullDetailsSchema.parse(details).alternatives);
  };
  expect(await refused([2])).toEqual([near, before, group]);
  // нужно два места: в группе только одно
  expect(await refused([2, 3])).toEqual([near, before, far]);
});

it('поиск до 500 мс, когда на день 300 поездок', async () => {
  const base = { routeId, serviceDate: new Date(date) };
  const trips = Array.from({ length: 300 }, (_, i) => {
    const windowStart = new Date(at('05:00').getTime() + (i % 14) * 3_600_000);
    const windowEnd = new Date(windowStart.getTime() + 3_600_000);
    return { ...base, id: randomUUID(), windowStart, windowEnd };
  });
  const requests = trips.map((trip) => ({
    ...base,
    id: randomUUID(),
    userId: id(7, 1),
    tripId: trip.id,
    wantedAt: trip.windowStart,
    windowStart: trip.windowStart,
    windowEnd: trip.windowEnd,
    shift: 'exact' as const,
    seatsCount: 1,
    seatWish: 'any' as const,
    priceBack: 15000,
    priceFront: 17000,
    riderName: 'Тест',
    riderPhone: '+992000001234',
  }));
  await prisma.trip.createMany({
    data: trips.map((trip) => ({ ...trip, fromPlaceId: id(2, 1), toPlaceId: id(2, 2) })),
  });
  await prisma.request.createMany({ data: requests });
  await prisma.tripSeat.createMany({
    data: requests.flatMap(({ tripId, id: requestId }) =>
      [1, 2, 3, 4].map((seatNo) => ({
        tripId,
        seatNo,
        price: 15000,
        ...(seatNo === 2 && { status: 'taken' as const, requestId }),
      })),
    ),
  });
  await search();
  const times = [];
  for (let i = 0; i < 20; i++) {
    const start = performance.now();
    expect((await search({ shift: 'any' })).length).toBe(300);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  console.log(`поиск: обычно ${times[10]?.toFixed(0)} мс, 95% до ${times[18]?.toFixed(0)} мс`);
  expect(times[18]).toBeLessThan(500);
});
