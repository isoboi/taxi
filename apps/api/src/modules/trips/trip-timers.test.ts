import { randomUUID } from 'node:crypto';
import { requestViewSchema } from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { call, createPeople, type Person } from '../../../test/people.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { MatchingService } from './matching.service.js';
import { TripTimersService } from './trip-timers.service.js';

const NOON = new Date('2030-01-10T12:00:00+05:00');
const routeId = routes[0]?.id ?? '';
const HOLD_MS = 180_000;

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let timers: TripTimersService;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: NOON });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 30);
  timers = server.app.get(TripTimersService);
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});
let day = 11;
let date = '';
beforeEach(() => {
  server.clock.set(NOON);
  date = `2030-01-${day++}`;
});

const tick = (ms: number) => server.clock.set(new Date(server.clock.now().getTime() + ms));
const ask = async (time = '10:00', shift = 'min60') => {
  const who = people.next();
  const base = { routeId, date, shift, seatsCount: 1, seatWish: 'any', isUrgent: false };
  const reply = await call(server, who, 'POST', '/requests', { ...base, time }, randomUUID());
  expect(reply).toMatchObject({ status: 200 });
  return { who, ...requestViewSchema.parse(reply.json) };
};
const hold = async (who: Person, tripId = '', seats = [1]) =>
  expect(await call(server, who, 'POST', `/trips/${tripId}/hold`, { seats })).toMatchObject({
    status: 200,
  });
const tripOf = async (id: string) =>
  (await prisma.request.findUniqueOrThrow({ where: { id } })).tripId;
const heldIn = (tripId = '') => prisma.tripSeat.count({ where: { tripId, status: 'held' } });

it('SEAT-2: место свободно сразу после срока, продлённое не трогаем', async () => {
  const [a, b] = [await ask('06:00', 'exact'), await ask('18:00', 'exact')];
  const [one, two] = [people.next(), people.next()];
  await hold(one, a.trip?.id);
  await hold(two, b.trip?.id);
  tick(HOLD_MS);
  await timers.releaseHolds();
  expect(await heldIn(a.trip?.id)).toBe(1);
  await hold(two, b.trip?.id);
  tick(1);
  await Promise.all([timers.releaseHolds(), timers.releaseHolds()]);
  expect([await heldIn(a.trip?.id), await heldIn(b.trip?.id)]).toEqual([0, 1]);
  // занятое пассажиром место остаётся за ним
  expect(await prisma.tripSeat.count({ where: { requestId: a.id, status: 'taken' } })).toBe(1);
});

/** Две группы, которые не объединились сразу: в первой кто-то выбирал все свободные места. */
async function apart() {
  const first = await ask();
  await hold(people.next(), first.trip?.id, [1, 3, 4]);
  const second = await ask();
  expect(second.trip?.id).not.toBe(first.trip?.id);
  return [first, second] as const;
}

it('TIME-14: выбор брошен, группы объединяются сами', async () => {
  const [first, second] = await apart();
  await timers.mergeAll();
  // пока выбирает, схему у него на глазах не меняем
  expect(await tripOf(second.id)).not.toBe(await tripOf(first.id));
  tick(HOLD_MS + 1);
  await timers.releaseHolds();
  expect(await tripOf(second.id)).toBe(await tripOf(first.id));
});

it('TIME-14: раз в минуту находим пропущенное, а без пары никого не блокируем', async () => {
  const [first, second] = await apart();
  await prisma.tripSeat.updateMany({
    where: { status: 'held' },
    data: { status: 'free', heldById: null, holdExpiresAt: null },
  });
  await Promise.all([timers.mergeAll(), timers.mergeAll()]);
  expect(await tripOf(second.id)).toBe(await tripOf(first.id));
  expect(
    await prisma.trip.count({ where: { serviceDate: new Date(date), status: 'cancelled' } }),
  ).toBe(1);

  const lock = vi.spyOn(server.app.get(MatchingService), 'lock');
  try {
    await timers.mergeAll();
    expect(lock).not.toHaveBeenCalled();
  } finally {
    lock.mockRestore();
  }
});
