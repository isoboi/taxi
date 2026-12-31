import { randomUUID } from 'node:crypto';
import {
  apiErrorSchema,
  attentionSchema,
  attentionTakenSchema,
  requestViewSchema,
  sosEntrySchema,
  sosPageSchema,
  sosSentSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { createDriver } from '../../../test/drivers.js';
import { call, createPeople, type Person } from '../../../test/people.js';
import { askAdmin, signInStaff, type Worker } from '../../../test/staff.js';
import { DutyService } from '../../common/duty.service.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { SosService } from './sos.service.js';

const alerts = vi.hoisted((): string[] => []);
vi.mock('../../common/error-reports.js', () => ({
  alertDuty: (alert: string, text: string) => void alerts.push(`${alert}: ${text}`),
  reportError: () => undefined,
}));

const NOON = new Date('2030-01-10T12:00:00+05:00');
const PLACE = { lat: 39.5, lng: 69 };
const after = (sec: number) => new Date(NOON.getTime() + sec * 1000);

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let zarina: Worker;
let farruh: Worker;
let admin: Worker;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: false, now: NOON });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 40);
  zarina = await signInStaff(server, prisma, 'dispatcher');
  farruh = await signInStaff(server, prisma, 'dispatcher');
  admin = await signInStaff(server, prisma, 'admin');
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});
beforeEach(async () => {
  server.clock.set(NOON);
  await prisma.$executeRaw`TRUNCATE "SosEvent", "Trip", "Driver" CASCADE`;
  alerts.length = 0;
});

const press = async (who: Person, body: object = {}) => {
  const reply = await call(server, who, 'POST', '/sos', body);
  expect(reply.status).toBe(200);
  return sosSentSchema.parse(reply.json).id;
};
const ask = (who: Worker, method: string, path: string, body?: object) =>
  askAdmin(server, who.cookie, method, path, body);
const attention = async () =>
  attentionSchema.parse((await ask(zarina, 'GET', '/attention')).json).items;
const page = async (query = '') =>
  sosPageSchema.parse((await ask(zarina, 'GET', `/sos${query}`)).json);

/** Пассажир и водитель в пути. */
async function ride() {
  const rider = people.next();
  const body = {
    routeId: routes[0]?.id ?? '',
    date: '2030-01-10',
    time: '16:00',
    shift: 'exact',
    seatsCount: 1,
    seatWish: 'any',
    isUrgent: false,
  };
  const reply = await call(server, rider, 'POST', '/requests', body, randomUUID());
  const { id } = requestViewSchema.parse(reply.json);
  const tripId = (await prisma.request.findUniqueOrThrow({ where: { id } })).tripId ?? '';
  const driver = await createDriver(prisma, people.next(), NOON);
  const vehicle = await prisma.vehicle.findFirstOrThrow({ where: { driverId: driver.driverId } });
  await prisma.trip.update({
    where: { id: tripId },
    data: {
      status: 'in_progress',
      driverId: driver.driverId,
      vehicleId: vehicle.id,
      departsAt: NOON,
      commissionRate: 0,
    },
  });
  await prisma.request.update({ where: { id }, data: { status: 'onboard' } });
  return { rider, driver, tripId, requestId: id, plate: vehicle.plate };
}

it('SAFE-1: у диспетчера сразу место, машина и телефоны, выше всех остальных случаев', async () => {
  const { rider, driver, tripId, plate } = await ride();
  // не завершена вовремя: этот случай старше, но SOS важнее
  server.clock.set(after(24 * 3600));
  const id = await press(rider, { tripId, ...PLACE });
  const [first, second] = await attention();
  expect(second?.type).toBe('trip_not_completed');
  expect(first).toMatchObject({
    type: 'sos',
    id,
    assignee: null,
    tripId,
    plate,
    position: PLACE,
    createdAt: after(24 * 3600).toISOString(),
    from: { city: { ru: 'Худжанд' } },
    person: { name: rider.name, phone: rider.phone, isDriver: false },
    driver: { name: driver.name, phone: driver.phone },
  });
  await press(driver, { tripId });
  expect(await attention()).toContainEqual(
    expect.objectContaining({ type: 'sos', person: expect.objectContaining({ isDriver: true }) }),
  );
});

it('SAFE-7: принимаем без поездки, без места и с непонятными данными', async () => {
  const { tripId, rider, requestId } = await ride();
  await press(people.next());
  await press(people.next(), { tripId: 'нет', lat: 500, lng: 'x' });
  await press(people.next(), { tripId: randomUUID(), ...PLACE });
  // чужая поездка: сигнал берём, а к ней не привязываем
  await press(people.next(), { tripId });
  await prisma.request.update({
    where: { id: requestId },
    data: { status: 'cancelled_by_passenger' },
  });
  await press(rider, { tripId });
  const { items } = await page();
  expect(items).toHaveLength(5);
  for (const one of items) expect(one).toMatchObject({ tripId: null, driver: null, plate: null });
  expect(items.map(({ position }) => position)).toEqual([null, null, PLACE, null, null]);
});

it('SAFE-7: нажали ещё раз: случай один, место новое, старое без нового не стираем', async () => {
  const { rider, tripId } = await ride();
  const ids = await Promise.all([1, 2, 3].map(() => press(rider, { tripId, ...PLACE })));
  expect(new Set(ids).size).toBe(1);
  await press(rider, { lat: 39.4, lng: 69.1 });
  await press(rider);
  const { items } = await page();
  expect(items).toMatchObject([{ id: ids[0], tripId, position: { lat: 39.4, lng: 69.1 } }]);

  await ask(zarina, 'PATCH', `/sos/${ids[0]}`, { resolution: 'Дозвонились, всё в порядке' });
  expect(await press(rider)).not.toBe(ids[0]);
});

it('ATT-2: взять, отпустить и решить', async () => {
  const id = await press(people.next(), PLACE);
  const path = `/attention/sos/${id}/take`;
  const replies = await Promise.all([ask(zarina, 'POST', path), ask(farruh, 'POST', path)]);
  const [a, b] = replies.map(({ json }) => attentionTakenSchema.parse(json).assignee?.id);
  expect(a).toBe(b);
  const [owner, other] = a === zarina.id ? [zarina, farruh] : [farruh, zarina];
  expect((await attention())[0]?.assignee?.id).toBe(owner.id);
  expect((await page('?status=in_work')).items).toHaveLength(1);
  const refused = await ask(other, 'DELETE', path);
  expect(apiErrorSchema.parse(refused.json).code).toBe('FORBIDDEN');
  expect((await ask(admin, 'DELETE', path)).status).toBe(204);
  expect((await attention())[0]?.assignee).toBeNull();

  expect((await ask(other, 'PATCH', `/sos/${id}`, { resolution: '  ' })).status).toBe(400);
  const solve = async (who: Worker, resolution: string) =>
    sosEntrySchema.parse((await ask(who, 'PATCH', `/sos/${id}`, { resolution })).json);
  const done = { status: 'resolved', resolution: 'Вызвали 103', assignee: { id: other.id } };
  expect(await solve(other, 'Вызвали 103')).toMatchObject(done);
  // решение первого не меняется
  expect(await solve(owner, 'Другое')).toMatchObject(done);
  expect(await attention()).toEqual([]);
  expect((await ask(zarina, 'POST', path)).status).toBe(404);
  const log = await prisma.auditLog.findMany({
    where: { entityId: { contains: id } },
    orderBy: { id: 'asc' },
  });
  expect(log.map(({ action }) => action)).toEqual([
    'attention.take',
    'attention.release',
    'sos.resolve',
  ]);
  expect(log.at(-1)?.reason).toBe('Вызвали 103');
});

it('список: порции, новые сверху, модератор только смотрит', async () => {
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) ids.unshift(await press(people.next()));
  const first = await page('?limit=2');
  expect(first.items.map(({ id }) => id)).toEqual(ids.slice(0, 2));
  const next = await page(`?limit=2&cursor=${first.nextCursor}`);
  expect(next).toMatchObject({ items: [{ id: ids[2] }], nextCursor: null });
  const moderator = await signInStaff(server, prisma, 'moderator');
  expect((await ask(moderator, 'GET', '/sos')).status).toBe(200);
  expect((await ask(moderator, 'PATCH', `/sos/${ids[0]}`, { resolution: 'x' })).status).toBe(403);
  expect((await ask(zarina, 'PATCH', `/sos/${randomUUID()}`, { resolution: 'x' })).status).toBe(
    404,
  );
});

it('SAFE-8: две минуты никто не взял или не сохранился: зовём дежурного', async () => {
  const duty = server.app.get(DutyService);
  const check = async () => {
    alerts.length = 0;
    await duty.check();
    return alerts.filter((one) => one.startsWith('sos'));
  };
  const id = await press(people.next());
  server.clock.set(after(119));
  expect(await check()).toEqual([]);
  server.clock.set(after(120));
  expect(await check()).toEqual(['sos: SOS никто не взял в работу']);
  await ask(zarina, 'POST', `/attention/sos/${id}/take`);
  expect(await check()).toEqual([]);

  alerts.length = 0;
  const broken = vi
    .spyOn(server.app.get(SosService), 'send')
    .mockRejectedValueOnce(new Error('база не отвечает'));
  expect((await call(server, people.next(), 'POST', '/sos', PLACE)).status).toBe(500);
  expect(alerts).toEqual(['sos: SOS не сохранился']);
  broken.mockRestore();
  // место человека в журнал не попадает
  expect(server.logs.join()).not.toContain('39.5');
});
