import { randomUUID } from 'node:crypto';
import {
  addDays,
  adminTripSchema,
  adminTripsPageSchema,
  apiErrorSchema,
  groupViewSchema,
  requestViewSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { createDriver, type DriverExtra } from '../../../test/drivers.js';
import { call, createPeople, type Person } from '../../../test/people.js';
import { askAdmin, signInStaff, type Worker } from '../../../test/staff.js';
import { SmsService } from '../../common/sms.service.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { NotificationSender } from '../notifications/sender.service.js';
import { RideConfirmService } from './ride-confirm.service.js';

const TODAY = '2030-01-10';
const NOON = new Date(`${TODAY}T12:00:00+05:00`);

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let zarina: Worker;
let texts: { phone: string; text: string }[] = [];

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: false, now: NOON });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 100);
  zarina = await signInStaff(server, prisma, 'dispatcher');
  vi.spyOn(server.app.get(SmsService), 'send').mockImplementation((phone, text) => {
    texts.push({ phone, text });
    return Promise.resolve();
  });
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});

let slot = 0;
let routeId = '';
let date = '';
/** Каждому тесту свой день: чужие заявки не подсядут. */
beforeEach(async () => {
  await prisma.notification.deleteMany();
  await prisma.question.deleteMany();
  routeId = routes[slot % 2]?.id ?? '';
  date = addDays(TODAY, 1 + (slot >> 1));
  slot++;
  server.clock.set(NOON);
  texts = [];
});

const at = (time: string) => new Date(`${date}T${time}:00+05:00`);
const code = ({ json }: { json: unknown }) => apiErrorSchema.parse(json).code;
const newDriver = (...extra: DriverExtra) => createDriver(prisma, people.next(), NOON, ...extra);
type Driver = Awaited<ReturnType<typeof newDriver>>;
const ask = async (time = '14:00', who = people.next()) => {
  // порядок заявок зависит от времени
  server.clock.set(new Date(server.clock.now().getTime() + 1000));
  const body = {
    ...{ routeId, date, time, shift: 'min60' },
    ...{ seatsCount: 1, seatWish: 'any', isUrgent: false },
  };
  const reply = await call(server, who, 'POST', '/requests', body, randomUUID());
  expect(reply).toMatchObject({ status: 200 });
  return { who, id: requestViewSchema.parse(reply.json).id };
};
const requestOf = (id: string) =>
  prisma.request.findUniqueOrThrow({ where: { id }, include: { seats: true } });
const tripIdOf = async (id: string) => (await requestOf(id)).tripId ?? '';
const tripOf = (id: string) => prisma.trip.findUniqueOrThrow({ where: { id } });
const staff = (method: string, path: string, body?: object) =>
  askAdmin(server, zarina.cookie, method, path, body);
const assign = (tripId: string, { driverId }: Driver, current: Driver | null = null) =>
  staff('POST', `/trips/${tripId}/assign-driver`, {
    driverId,
    currentDriverId: current?.driverId ?? null,
  });
const card = async (id: string) => adminTripSchema.parse((await staff('GET', `/trips/${id}`)).json);
const search = async (body: object) =>
  adminTripsPageSchema.parse((await staff('POST', '/trips/search', body)).json).items;

/** Четверо и водитель, который взял группу сам. Выезд в 14:00. */
async function group() {
  const riders = [await ask(), await ask(), await ask(), await ask()] as const;
  const tripId = await tripIdOf(riders[0].id);
  const driver = await newDriver();
  const { json } = await call(server, driver, 'GET', `/driver/groups/${tripId}`);
  const { version, departsAt } = groupViewSchema.parse(json);
  const path = `/driver/groups/${tripId}/accept`;
  const reply = await call(server, driver, 'POST', path, { version, departsAt }, randomUUID());
  expect(reply.status).toBe(200);
  return { riders, driver, tripId };
}
const drain = async () => {
  while ((await server.app.get(NotificationSender).sendBatch()) > 0);
};
const textsTo = (who: Person) =>
  texts.filter(({ phone }) => phone === who.phone).map(({ text }) => text);

describe('NODRV-6: назначить водителя', () => {
  it('даже одному пассажиру: время, машина, сообщения обоим. Повтор ничего не меняет', async () => {
    const rider = await ask();
    const tripId = await tripIdOf(rider.id);
    const { plannedAt, canAssign, departsAt } = await card(tripId);
    expect({ canAssign, departsAt }).toEqual({ canAssign: true, departsAt: null });
    const driver = await newDriver();
    expect((await assign(tripId, driver)).status).toBe(204);
    expect((await assign(tripId, driver)).status).toBe(204);

    const trip = await tripOf(tripId);
    expect(trip).toMatchObject({
      status: 'assigned',
      driverId: driver.driverId,
      isDriverCar: false,
      commissionRate: 0,
    });
    expect(trip.vehicleId).not.toBeNull();
    expect(trip.departsAt?.toISOString()).toBe(plannedAt);
    expect((await requestOf(rider.id)).status).toBe('driver_found');
    await drain();
    expect(textsTo(driver)).toHaveLength(1);
    expect(textsTo(driver)[0]).toContain('Вам назначили поездку');
    expect(textsTo(rider.who)).toHaveLength(1);
    expect(textsTo(rider.who)[0]).toContain(driver.phone);
    const log = await prisma.auditLog.findMany({ where: { entityId: tripId } });
    expect(log).toMatchObject([{ action: 'trip.assign', staffId: zarina.id }]);
  });

  it('скоро выезд: водитель согласился по телефону, второй раз не спрашиваем (CONF-5)', async () => {
    const rider = await ask();
    const tripId = await tripIdOf(rider.id);
    server.clock.set(at('12:30'));
    const driver = await newDriver();
    expect((await assign(tripId, driver)).status).toBe(204);
    expect(await tripOf(tripId)).toMatchObject({ status: 'confirmed' });
  });

  it('проверки те же, что при взятии самим водителем', async () => {
    const rider = await ask();
    const tripId = await tripIdOf(rider.id);
    const refuse = async (driver: Driver) => {
      const reply = await assign(tripId, driver);
      expect(reply.status).toBeGreaterThanOrEqual(400);
      return code(reply);
    };
    expect(await refuse(await newDriver({}, { status: 'pending' }))).toBe('DRIVER_NOT_APPROVED');
    const expired = await newDriver({ expiresAt: new Date(TODAY) });
    expect(await refuse(expired)).toBe('DOCUMENT_EXPIRED');
    const blocked = await newDriver();
    await prisma.driverBlock.create({
      data: {
        driverId: blocked.driverId,
        reason: 'отмены',
        startsAt: NOON,
        endsAt: new Date('2030-03-01'),
      },
    });
    expect(await refuse(blocked)).toBe('DRIVER_BLOCKED');
    // DRV-15: сам записан в эту поездку
    const self = await createDriver(prisma, rider.who, NOON);
    expect(await refuse(self)).toBe('FORBIDDEN');
    expect((await assign(tripId, { ...self, driverId: randomUUID() })).status).toBe(404);

    // DRV-9: рядом другая поездка
    const busy = await newDriver();
    expect((await assign(tripId, busy)).status).toBe(204);
    const other = await tripIdOf((await ask('17:00')).id);
    expect(other).not.toBe(tripId);
    expect(code(await assign(other, busy))).toBe('TIME_CONFLICT');
    server.clock.set(at('20:00'));
    expect(code(await assign(other, await newDriver()))).toBe('TRIP_CLOSED');
  });

  it('пока диспетчер звонил, группу взял другой: молча его не снимаем', async () => {
    const { tripId, driver } = await group();
    expect(code(await assign(tripId, await newDriver()))).toBe('TRIP_CHANGED');
    expect((await tripOf(tripId)).driverId).toBe(driver.driverId);
  });

  it('замена: прежнему сказали и не посчитали отмену, пассажиры знают нового', async () => {
    const { tripId, driver, riders } = await group();
    server.clock.set(new Date(at('14:00').getTime() - 119 * 60_000));
    await server.app.get(RideConfirmService).askDue();
    const mine = { tripId, userId: driver.id };
    expect(await prisma.question.count({ where: { ...mine, status: 'open' } })).toBe(1);
    await prisma.notification.deleteMany();

    const next = await newDriver();
    expect((await assign(tripId, next, driver)).status).toBe(204);
    expect(await tripOf(tripId)).toMatchObject({ driverId: next.driverId, departsAt: at('14:00') });
    expect(await prisma.question.count({ where: { ...mine, status: 'open' } })).toBe(0);
    expect(await prisma.driverCancellation.count({ where: { tripId } })).toBe(0);
    await drain();
    expect(textsTo(driver).join()).toContain('Поездку передали другому водителю');
    expect(textsTo(next).join()).toContain('Вам назначили поездку');
    for (const { who } of riders) {
      expect(textsTo(who).join()).toContain(next.phone);
      expect(textsTo(who).join()).not.toContain('отменил');
    }
    const { events } = await card(tripId);
    expect(events.find(({ type }) => type === 'driver_replaced')?.driverName).toBe(driver.name);
    expect(events.find(({ type }) => type === 'driver_assigned')?.driverName).toBe(next.name);
    // прежнему поездка больше не видна
    expect((await call(server, driver, 'GET', `/driver/trips/${tripId}`)).status).toBe(404);
  });
});

describe('CANC-22: освободить место и отменить поездку', () => {
  it('освободили место: бесплатно, SMS с диспетчером, остальные едут', async () => {
    const { tripId, driver, riders } = await group();
    await drain();
    texts = [];
    const [gone, ...others] = riders;
    const path = `/requests/${gone.id}/release`;
    expect((await staff('POST', path, { reason: '' })).status).toBe(400);
    expect((await staff('POST', path, { reason: 'Попросил по телефону' })).status).toBe(204);
    expect((await staff('POST', path, { reason: 'Попросил по телефону' })).status).toBe(204);
    expect(await requestOf(gone.id)).toMatchObject({ status: 'cancelled_by_service', seats: [] });
    for (const { id } of others) expect((await requestOf(id)).status).toBe('driver_found');
    expect((await tripOf(tripId)).driverId).toBe(driver.driverId);
    expect(await prisma.noShow.count({ where: { tripId } })).toBe(0);
    await drain();
    expect(textsTo(gone.who)).toHaveLength(1);
    expect(textsTo(gone.who)[0]).toContain('Поездку отменил диспетчер');
    const { events, riders: shown } = await card(tripId);
    expect(events.at(-1)).toMatchObject({
      type: 'left',
      actor: { kind: 'staff', name: 'Сотрудник dispatcher' },
      requestId: gone.id,
      reason: 'Попросил по телефону',
    });
    expect(shown.find(({ requestId }) => requestId === gone.id)?.canRelease).toBe(false);
  });

  it('отменили поездку: места свободны, водителю не в счёт, он снова свободен', async () => {
    const { tripId, driver, riders } = await group();
    await drain();
    texts = [];
    const cancel = () => staff('POST', `/trips/${tripId}/cancel`, { reason: 'Перевал закрыт' });
    expect((await cancel()).status).toBe(204);
    expect((await cancel()).status).toBe(204);
    expect((await tripOf(tripId)).status).toBe('cancelled');
    for (const { id } of riders)
      expect(await requestOf(id)).toMatchObject({ status: 'cancelled_by_service', seats: [] });
    expect(await prisma.driverCancellation.count({ where: { tripId } })).toBe(0);
    await drain();
    for (const { who } of riders) expect(textsTo(who)).toHaveLength(1);
    expect(textsTo(driver)).toHaveLength(1);
    expect(textsTo(driver)[0]).toContain('Диспетчер отменил поездку');

    const next = await tripIdOf((await ask()).id);
    expect((await assign(next, driver)).status).toBe(204);
  });

  it('уже едут: ни отменить, ни освободить, ни заменить', async () => {
    const { tripId, driver, riders } = await group();
    await prisma.trip.update({ where: { id: tripId }, data: { status: 'in_progress' } });
    const reason = { reason: 'поздно' };
    expect(code(await staff('POST', `/trips/${tripId}/cancel`, reason))).toBe('TRIP_CLOSED');
    const release = await staff('POST', `/requests/${riders[0].id}/release`, reason);
    expect(code(release)).toBe('TRIP_CLOSED');
    expect(code(await assign(tripId, await newDriver(), driver))).toBe('TRIP_CLOSED');
    expect(await card(tripId)).toMatchObject({ canAssign: false, canCancel: false });
  });
});

describe('поиск и карточка', () => {
  it('находит по телефону, номеру машины, дню, маршруту и статусу', async () => {
    const { tripId, driver, riders } = await group();
    const plate = (await card(tripId)).plate ?? '';
    const local = riders[0].who.phone.slice(4);
    for (const text of [riders[0].who.phone, local, driver.phone, plate, plate.toLowerCase()])
      expect(
        (await search({ search: text })).map(({ id }) => id),
        text,
      ).toContain(tripId);
    expect(await search({ date, routeId, status: 'assigned' })).toMatchObject([
      { id: tripId, people: 4, date, driver: { id: driver.driverId }, plate },
    ]);
    expect(await search({ date, routeId, status: 'completed' })).toEqual([]);
    // непонятный текст не показывает все поездки подряд
    expect(await search({ search: '?' })).toEqual([]);
  });

  it('страницы: каждая поездка один раз, поздний выезд сверху', async () => {
    const [late, early] = [await ask('18:00'), await ask('08:00')];
    const ids = [await tripIdOf(late.id), await tripIdOf(early.id)];
    const page = async (cursor?: string) =>
      adminTripsPageSchema.parse(
        (await staff('POST', '/trips/search', { date, routeId, limit: 1, cursor })).json,
      );
    const first = await page();
    const second = await page(first.nextCursor ?? '');
    expect([...first.items, ...second.items].map(({ id }) => id)).toEqual(ids);
    expect(second.nextCursor).toBeNull();
  });

  it('карточка: история с именами, вопросы, уведомления, неявка с номером', async () => {
    const { tripId, driver, riders } = await group();
    await drain();
    const [rider] = riders;
    await prisma.noShow.create({
      data: { userId: rider.who.id, requestId: rider.id, tripId, createdAt: NOON },
    });
    server.clock.set(new Date(at('14:00').getTime() - 119 * 60_000));
    await server.app.get(RideConfirmService).askDue();

    const one = await card(tripId);
    expect(one.riders).toHaveLength(4);
    expect(one.riders[0]).toMatchObject({
      requestId: rider.id,
      phone: rider.who.phone,
      hasAccount: true,
      bookedBy: null,
      canRelease: true,
      noShows: [{ isLateCancel: false, removedAt: null }],
    });
    expect(one.riders.flatMap(({ seats }) => seats).sort()).toEqual([1, 2, 3, 4]);
    expect(one.events[0]?.type).toBe('created');
    expect(one.events.find(({ type }) => type === 'driver_took')?.actor).toEqual({
      kind: 'driver',
      name: driver.name,
    });
    expect(one.questions.filter(({ requestId }) => requestId === null)).toHaveLength(1);
    expect(one.questions.every(({ status }) => status === 'open')).toBe(true);
    const found = one.notifications.filter(({ type }) => type === 'driver_found');
    expect(found.some(({ channel, status }) => channel === 'sms' && status !== 'pending')).toBe(
      true,
    );

    const id = one.riders[0]?.noShows[0]?.id ?? '';
    const removed = await staff('POST', `/no-shows/${id}/remove`, { reason: 'Ошибся водитель' });
    expect(removed.status).toBe(204);
    expect((await card(tripId)).riders[0]?.noShows[0]).toMatchObject({
      removeReason: 'Ошибся водитель',
    });
  });
});
