import { randomUUID } from 'node:crypto';
import { addDays, apiErrorSchema, requestViewSchema, trackSchema } from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { createDriver } from '../../../test/drivers.js';
import { call, createPeople, type Person, type Reply } from '../../../test/people.js';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';

const TODAY = '2030-01-10';
const NOON = new Date(`${TODAY}T12:00:00+05:00`);
const MINUTE = 60_000;
const routeId = routes[0]?.id ?? '';
/** Прямо на юг: (40, 69) → (39, 69) → (38, 69). */
const LINE = '_ocsF_qcdL~hbE?~hbE?';

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let road = 0;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: false, now: NOON });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 40);
  road = (await prisma.route.findUniqueOrThrow({ where: { id: routeId } })).durationMin;
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});

let slot = 0;
let departsAt = NOON;
beforeEach(async () => {
  departsAt = new Date(`${addDays(TODAY, ++slot)}T09:00:00+05:00`);
  server.clock.set(NOON);
  await prisma.route.update({ where: { id: routeId }, data: { polyline: LINE } });
});
const min = (minutes: number) => new Date(departsAt.getTime() + minutes * MINUTE);
const code = ({ json }: Reply) => apiErrorSchema.parse(json).code;

/** Машина с двумя пассажирами. На часах сервера столько минут после выезда. */
async function ride(data: Prisma.TripUncheckedUpdateInput, minutes: number) {
  const riders: { who: Person; requestId: string }[] = [];
  for (let i = 0; i < 2; i++) {
    const who = people.next();
    const body = {
      routeId,
      date: addDays(TODAY, slot),
      time: '09:00',
      shift: 'exact',
      seatsCount: 1,
      seatWish: 'any',
      isUrgent: false,
    };
    const reply = await call(server, who, 'POST', '/requests', body, randomUUID());
    riders.push({ who, requestId: requestViewSchema.parse(reply.json).id });
  }
  const [first, second] = riders;
  if (!first || !second) throw new Error('нет людей');
  const request = await prisma.request.findUniqueOrThrow({ where: { id: first.requestId } });
  const tripId = request.tripId ?? '';
  const driver = await createDriver(prisma, people.next(), NOON);
  const { driverId } = driver;
  const vehicle = await prisma.vehicle.findFirstOrThrow({ where: { driverId } });
  await prisma.trip.update({
    where: { id: tripId },
    data: { driverId, vehicleId: vehicle.id, departsAt, commissionRate: 0, ...data },
  });
  await prisma.request.updateMany({ where: { tripId }, data: { status: 'onboard' } });
  server.clock.set(min(minutes));
  const send = (points: [number, number, number][], who: Person = driver) =>
    call(server, who, 'POST', `/driver/trips/${tripId}/locations`, {
      points: points.map(([lat, lng, at]) => ({ lat, lng, at: min(at) })),
    });
  const look = (who = first.who, query = '') =>
    call(server, who, 'GET', `/trips/${tripId}/track${query}`);
  return {
    tripId,
    driver,
    first,
    second,
    plate: vehicle.plate,
    send,
    look,
    track: async (query = '') => trackSchema.parse((await look(first.who, query)).json),
    saved: async () =>
      (
        await prisma.tripLocation.findMany({ where: { tripId }, orderBy: { recordedAt: 'asc' } })
      ).map(({ recordedAt }) => (recordedAt.getTime() - departsAt.getTime()) / MINUTE),
  };
}
const moving = () => ({ status: 'in_progress' as const, startedAt: min(0) });

it('SAFE-4: храним только путь от «Едем» до «Завершить», повтор не задваивает', async () => {
  const { send, saved, tripId } = await ride(moving(), 60);
  const batch: [number, number, number][] = [
    [40, 69, -5],
    [40, 69, 0],
    [39.9, 69, 30],
  ];
  expect((await send(batch)).status).toBe(204);
  expect((await send(batch)).status).toBe(204);
  expect(await saved()).toEqual([0, 30]);
  // BOARD-9: часы телефона спешат
  await send([[39.8, 69, 500]]);
  expect(await saved()).toEqual([0, 30, 60]);

  // сети не было, путь дошёл уже после завершения
  await prisma.trip.update({
    where: { id: tripId },
    data: { status: 'completed', completedAt: min(300) },
  });
  server.clock.set(min(400));
  expect(
    (
      await send([
        [38, 69, 290],
        [38, 69, 301],
      ])
    ).status,
  ).toBe(204);
  expect(await saved()).toEqual([0, 30, 60, 290]);
});

it('точки принимаем только от водителя этой поездки и только после «Едем»', async () => {
  const { send, tripId, first, saved } = await ride({ status: 'boarding' }, 1);
  expect(code(await send([[40, 69, 0]]))).toBe('TRIP_CHANGED');
  expect(code(await send([[40, 69, 0]], first.who))).toBe('NOT_FOUND');
  expect(code(await send([]))).toBe('VALIDATION');
  expect(code(await send([[91, 69, 0]]))).toBe('VALIDATION');
  await prisma.trip.update({ where: { id: tripId }, data: { status: 'cancelled' } });
  expect(code(await send([[40, 69, 0]]))).toBe('TRIP_CLOSED');
  expect(await saved()).toEqual([]);
});

it('прибытие: по пройденной части линии от последней точки', async () => {
  const { send, track } = await ride(moving(), 60);
  // точек ещё нет: по времени выезда
  expect(await track()).toMatchObject({
    position: null,
    arrivesAt: min(road).toISOString(),
    polyline: null,
  });
  await send([
    [39.5, 69, 40],
    [39.9, 69, 10],
  ]);
  const { position, arrivesAt } = await track();
  expect(position).toEqual({ lat: 39.5, lng: 69, at: min(40).toISOString() });
  expect(new Date(arrivesAt ?? 0).getTime()).toBeCloseTo(min(40 + road * 0.75).getTime(), -3);
  expect((await track('?line=true')).polyline).toBe(LINE);

  // линии нет: место показываем, время по выезду
  await prisma.route.update({ where: { id: routeId }, data: { polyline: null } });
  expect(await track()).toMatchObject({ position, arrivesAt: min(road).toISOString() });
  // опаздывают: прибытие не бывает в прошлом
  server.clock.set(min(road + 20));
  expect((await track()).arrivesAt).toBe(min(road + 20).toISOString());
});

it('до выезда места машины нет, после завершения тоже', async () => {
  const { track, tripId } = await ride({ status: 'confirmed' }, -10);
  expect(await track()).toMatchObject({ position: null, arrivesAt: min(road).toISOString() });
  await prisma.tripLocation.create({ data: { tripId, lat: 38, lng: 69, recordedAt: min(290) } });
  await prisma.trip.update({
    where: { id: tripId },
    data: { status: 'completed', completedAt: min(300) },
  });
  expect(await track()).toMatchObject({ position: null, arrivesAt: null });
});

it('чужой, отменивший и не пришедший машину не видят', async () => {
  const { look, first, second } = await ride(moving(), 10);
  expect((await look(second.who)).status).toBe(200);
  expect(code(await look(people.next()))).toBe('NOT_FOUND');
  for (const status of ['no_show', 'cancelled_by_passenger'] as const) {
    await prisma.request.update({ where: { id: first.requestId }, data: { status } });
    expect(code(await look())).toBe('NOT_FOUND');
  }
});

it('SAFE-3: номер машины и телефон водителя в заявке, пока не вышел срок', async () => {
  const { tripId, first, driver, plate } = await ride({ status: 'confirmed' }, -10);
  const car = async () => {
    const reply = await call(server, first.who, 'GET', `/requests/${first.requestId}`);
    return requestViewSchema.parse(reply.json).car;
  };
  expect(await car()).toEqual({ plate, phone: driver.phone });
  const data = { status: 'completed' as const, completedAt: min(300) };
  await prisma.trip.update({ where: { id: tripId }, data });
  server.clock.set(min(300 + 24 * 60 - 1));
  expect(await car()).toEqual({ plate, phone: driver.phone });
  server.clock.set(min(300 + 24 * 60));
  expect(await car()).toEqual({ plate, phone: null });

  // не пришёл: он может искать машину. Отменил: телефон больше не его дело
  await prisma.request.update({ where: { id: first.requestId }, data: { status: 'no_show' } });
  expect(await car()).not.toBeNull();
  const cancelled = { status: 'cancelled_by_passenger' as const };
  await prisma.request.update({ where: { id: first.requestId }, data: cancelled });
  expect(await car()).toBeNull();
});
