import { randomUUID } from 'node:crypto';
import {
  apiErrorSchema,
  attentionSchema,
  attentionTakenSchema,
  requestViewSchema,
  summarySchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { createDriver, type DriverExtra } from '../../../test/drivers.js';
import { call, createPeople } from '../../../test/people.js';
import { type AdminReply, askAdmin, signInStaff, type Worker } from '../../../test/staff.js';
import type { PrismaClient } from '../../generated/prisma/client.js';

const TODAY = '2030-01-10';
const NOON = new Date(`${TODAY}T12:00:00+05:00`);
const routeId = routes[0]?.id ?? '';
const at = (time: string, day = TODAY) => new Date(`${day}T${time}:00+05:00`);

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
  await prisma.$executeRaw`TRUNCATE "Trip", "Driver", "AttentionOwner" CASCADE`;
});

/** Заявка из приложения. Одинаковое время попадает в одну группу. */
async function ride(time: string, extra: { date?: string; seatsCount?: number } = {}) {
  const body = {
    routeId,
    date: TODAY,
    time,
    shift: 'exact',
    seatsCount: 1,
    seatWish: 'any',
    isUrgent: false,
    ...extra,
  };
  const reply = await call(server, people.next(), 'POST', '/requests', body, randomUUID());
  const { id } = requestViewSchema.parse(reply.json);
  return (await prisma.request.findUniqueOrThrow({ where: { id } })).tripId ?? '';
}
const newDriver = (...extra: DriverExtra) => createDriver(prisma, people.next(), NOON, ...extra);
async function assign(tripId: string, driverId: string, departsAt: Date) {
  const vehicle = await prisma.vehicle.findFirstOrThrow({ where: { driverId } });
  const data = { driverId, vehicleId: vehicle.id, departsAt, commissionRate: 0 };
  await prisma.trip.update({ where: { id: tripId }, data: { ...data, status: 'assigned' } });
}
const ask = (who: Worker, method: string, path: string) =>
  askAdmin(server, who.cookie, method, path);
const list = async () => attentionSchema.parse((await ask(zarina, 'GET', '/attention')).json).items;
const summary = async () => summarySchema.parse((await ask(zarina, 'GET', '/summary')).json).days;
const path = (tripId: string) => `/attention/no_driver/${tripId}/take`;
const taken = ({ status, json }: AdminReply) => {
  expect(status).toBe(200);
  return attentionTakenSchema.parse(json).assignee?.id;
};
const audit = () =>
  prisma.auditLog.findMany({ where: { entity: 'Attention' }, orderBy: { createdAt: 'asc' } });

describe('сводка', () => {
  it('ATT-3: сегодня и завтра: поездки, один, группы, свободные водители', async () => {
    const tomorrow = '2030-01-11';
    const [busy] = await Promise.all([newDriver(), newDriver()]);
    // не свободны: не одобрен, заблокирован, лицензия действует только сегодня
    await newDriver({}, { status: 'pending' });
    await newDriver(
      {},
      { blocks: { create: { reason: 'тест', startsAt: NOON, endsAt: at('12:00', '2030-02-01') } } },
    );
    await newDriver({ expiresAt: new Date(TODAY) });

    await assign(await ride('16:00'), busy.driverId, at('16:00'));
    await ride('18:00');
    await ride('20:00');
    await ride('20:00');
    await ride('18:00', { date: tomorrow, seatsCount: 2 });
    await prisma.trip.update({
      where: { id: await ride('14:30') },
      data: { status: 'cancelled' },
    });
    expect(await summary()).toEqual([
      { date: TODAY, trips: 1, alone: 1, groups: 1, freeDrivers: 2 },
      { date: tomorrow, trips: 0, alone: 0, groups: 1, freeDrivers: 2 },
    ]);
  });
});

describe('у водителя с поездкой истёк документ', () => {
  it('DOC-1: виден, пока новый документ не одобрили. Последний день срока ещё действует', async () => {
    const [ok, late] = [
      await newDriver({ expiresAt: new Date(TODAY) }),
      await newDriver({ expiresAt: new Date('2030-01-09') }),
    ];
    await assign(await ride('16:00'), ok.driverId, at('16:00'));
    const tripId = await ride('20:00');
    await assign(tripId, late.driverId, at('20:00'));
    expect(await list()).toMatchObject([
      { type: 'driver_document', id: tripId, people: 1, driver: { phone: late.phone } },
    ]);
    // какой документ и до какого числа, диспетчеру не показываем
    expect(JSON.stringify(await list())).not.toMatch(/license|2030-01-09/);

    await prisma.driverDocument.create({
      data: {
        driverId: late.driverId,
        type: 'taxi_license',
        fileKey: 'нет',
        status: 'approved',
        expiresAt: new Date('2031-01-01'),
      },
    });
    expect(await list()).toEqual([]);
  });

  it('снимок ждёт проверки или пассажиров нет: это не наш случай', async () => {
    const driver = await newDriver({ status: 'pending' });
    await assign(await ride('16:00'), driver.driverId, at('16:00'));
    const empty = await newDriver({ expiresAt: new Date('2030-01-09') });
    const tripId = await ride('20:00');
    await assign(tripId, empty.driverId, at('20:00'));
    await prisma.tripSeat.updateMany({
      where: { tripId },
      data: { status: 'free', requestId: null },
    });
    expect(await list()).toEqual([]);
  });
});

describe('ATT-2: ответственный', () => {
  it('двое нажали сразу: случай у одного, второй видит у кого', async () => {
    for (let round = 0; round < 5; round++) {
      const before = (await audit()).length;
      server.clock.set(NOON);
      const tripId = await ride('16:00', { seatsCount: 3 });
      server.clock.set(at('14:30'));
      const replies = await Promise.all([
        ask(zarina, 'POST', path(tripId)),
        ask(farruh, 'POST', path(tripId)),
      ]);
      const [a, b] = replies.map(taken);
      expect(a).toBe(b);
      expect([zarina.id, farruh.id]).toContain(a);
      expect((await list()).find(({ id }) => id === tripId)?.assignee?.id).toBe(a);
      expect((await audit()).length - before).toBe(1);
    }
  });

  it('отпустить может ответственный или главный администратор', async () => {
    const tripId = await ride('16:00');
    server.clock.set(at('14:30'));
    expect(taken(await ask(zarina, 'POST', path(tripId)))).toBe(zarina.id);
    const refused = await ask(farruh, 'DELETE', path(tripId));
    expect(apiErrorSchema.parse(refused.json).code).toBe('FORBIDDEN');
    expect((await ask(zarina, 'DELETE', path(tripId))).status).toBe(204);
    // повторное нажатие
    expect((await ask(zarina, 'DELETE', path(tripId))).status).toBe(204);
    expect(taken(await ask(farruh, 'POST', path(tripId)))).toBe(farruh.id);
    expect((await ask(admin, 'DELETE', path(tripId))).status).toBe(204);
    expect((await list())[0]?.assignee).toBeNull();
    expect((await audit()).slice(-4).map(({ action }) => action)).toEqual([
      'attention.take',
      'attention.release',
      'attention.take',
      'attention.release',
    ]);
  });

  it('случая уже нет или он другой: взять нечего', async () => {
    const tripId = await ride('16:00');
    expect((await ask(zarina, 'POST', path(tripId))).status).toBe(404);
    server.clock.set(at('14:30'));
    const other = `/attention/driver_document/${tripId}/take`;
    expect((await ask(zarina, 'POST', other)).status).toBe(404);
    expect((await ask(zarina, 'POST', `/attention/sos/${tripId}/take`)).status).toBe(404);
    expect((await ask(zarina, 'POST', `/attention/other/${tripId}/take`)).status).toBe(400);
  });
});
