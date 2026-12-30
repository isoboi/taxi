import { randomUUID } from 'node:crypto';
import {
  addDays,
  apiErrorSchema,
  blocksSchema,
  cancellationsSchema,
  cancelPreviewSchema,
  driverTripSchema,
  groupViewSchema,
  requestViewSchema,
  tripCancelSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { createDriver } from '../../../test/drivers.js';
import { call, createPeople, type Person, type Reply } from '../../../test/people.js';
import { askAdmin, signInStaff, type Worker } from '../../../test/staff.js';
import { SmsService } from '../../common/sms.service.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { NotificationSender } from '../notifications/sender.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { RideConfirmService } from './ride-confirm.service.js';

const TODAY = '2030-01-10';
const MINUTE = 60_000;
const NOON = new Date(`${TODAY}T12:00:00+05:00`);

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let confirms: RideConfirmService;
let questions: QuestionsService;
let dispatcher: Worker;
let admin: Worker;
let texts: { phone: string; text: string }[] = [];

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: NOON });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 160);
  dispatcher = await signInStaff(server, prisma, 'dispatcher');
  admin = await signInStaff(server, prisma, 'admin');
  confirms = server.app.get(RideConfirmService);
  questions = server.app.get(QuestionsService);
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
beforeEach(async () => {
  // чужие поездки дня не должны попасть в вопросы этого теста
  await prisma.question.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.trip.updateMany({ data: { departsAt: new Date('2029-01-01') } });
  routeId = routes[slot % 2]?.id ?? '';
  date = addDays(TODAY, 1 + (slot >> 1));
  slot++;
  server.clock.set(NOON);
  texts = [];
});

const at = (time: string, day = date) => new Date(`${day}T${time}:00+05:00`);
const code = ({ json }: { json: unknown }) => apiErrorSchema.parse(json).code;
const newDriver = () => createDriver(prisma, people.next(), NOON);
const ask = async (time = '14:00', extra: object = {}, who = people.next()) => {
  server.clock.set(new Date(server.clock.now().getTime() + 1000));
  const base = { routeId, date, shift: 'min60', seatsCount: 1, seatWish: 'any', isUrgent: false };
  const body = { ...base, time, ...extra };
  const reply = await call(server, who, 'POST', '/requests', body, randomUUID());
  expect(reply).toMatchObject({ status: 200 });
  return { who, id: requestViewSchema.parse(reply.json).id };
};
const requestOf = (id: string) =>
  prisma.request.findUniqueOrThrow({ where: { id }, include: { seats: true, trip: true } });
const tripOf = (id: string) => prisma.trip.findUniqueOrThrow({ where: { id } });

const acceptGroup = async (who: Person, id: string, isBlocked = false) => {
  // заблокированному группу не покажут, а взять он может попробовать
  const seen = isBlocked ? people.next() : who;
  if (isBlocked) await createDriver(prisma, seen, NOON);
  const { json } = await call(server, seen, 'GET', `/driver/groups/${id}`);
  const { version, departsAt } = groupViewSchema.parse(json);
  const body = { version, departsAt };
  return call(server, who, 'POST', `/driver/groups/${id}/accept`, body, randomUUID());
};
/** Четверо и водитель, выезд в 14:00. */
async function group(time = '14:00') {
  const riders = [await ask(time), await ask(time), await ask(time), await ask(time)] as const;
  const tripId = (await requestOf(riders[0].id)).tripId ?? '';
  const driver = await newDriver();
  expect(await acceptGroup(driver, tripId)).toMatchObject({ status: 200 });
  return { riders, driver, tripId };
}

const drain = async () => {
  while ((await server.app.get(NotificationSender).sendBatch()) > 0);
};
const textsTo = (who: Person) =>
  texts.filter(({ phone }) => phone === who.phone).map(({ text }) => text);
type Rider = Awaited<ReturnType<typeof ask>>;
const cancel = ({ who, id }: Rider, body?: object, key?: string) =>
  call(server, who, 'POST', `/requests/${id}/cancel`, body, key);
const preview = async ({ who, id }: Rider) =>
  cancelPreviewSchema.parse(
    (await call(server, who, 'GET', `/requests/${id}/cancel-preview`)).json,
  );
const tripPath = (id: string, action: string) => `/driver/trips/${id}/${action}`;
const drop = (who: Person, id: string, body: object = { reason: 'illness' }, key?: string) =>
  call(server, who, 'POST', tripPath(id, 'cancel'), body, key);
const dropped = (reply: Reply) => {
  expect(reply).toMatchObject({ status: 200 });
  return tripCancelSchema.parse(reply.json);
};
const addNoShows = async ({ who, id }: Rider, count: number, createdAt: Date) => {
  const tripId = (await requestOf(id)).tripId ?? '';
  await prisma.noShow.createMany({
    data: Array.from({ length: count }, () => ({
      userId: who.id,
      requestId: id,
      tripId,
      createdAt,
    })),
  });
};
const addCancels = (driverId: string, tripId: string, count: number) =>
  prisma.driverCancellation.createMany({
    data: Array.from({ length: count }, () => ({
      driverId,
      tripId,
      reason: 'illness' as const,
      createdAt: NOON,
    })),
  });
const days = (from: Date, count: number) => new Date(from.getTime() + count * 24 * 60 * MINUTE);

describe('отмена пассажиром', () => {
  it('CANC-1, CANC-4: больше чем за 2 часа бесплатно, позже неявка и только с согласия', async () => {
    const { riders, driver, tripId } = await group();
    const [early, late] = riders;
    server.clock.set(new Date(at('12:00').getTime() - 1));
    expect(await preview(early)).toEqual({ isFree: true, reason: 'early', noShowCount: 0 });
    expect((await cancel(early)).status).toBe(200);
    expect(await prisma.noShow.count({ where: { tripId } })).toBe(0);

    await prisma.request.update({ where: { id: late.id }, data: { confirmedAt: at('12:00') } });
    server.clock.set(at('12:30'));
    expect(await preview(late)).toEqual({ isFree: false, reason: 'late', noShowCount: 0 });
    // на экране было «бесплатно», а время уже вышло
    expect(code(await cancel(late))).toBe('TRIP_CHANGED');
    expect(await requestOf(late.id)).toMatchObject({ status: 'driver_found', seats: [{}] });
    const key = randomUUID();
    const accepted = { acceptNoShow: true };
    expect((await cancel(late, accepted, key)).status).toBe(200);
    expect((await cancel(late, accepted, key)).status).toBe(200);
    expect((await cancel(late, accepted)).status).toBe(200);
    expect(await prisma.noShow.findMany({ where: { tripId } })).toMatchObject([
      { userId: late.who.id, requestId: late.id, isLateCancel: true },
    ]);
    expect(await requestOf(late.id)).toMatchObject({ status: 'cancelled_by_passenger', seats: [] });
    expect(await tripOf(tripId)).toMatchObject({ status: 'assigned', driverId: driver.driverId });
    await drain();
    expect(textsTo(driver).at(-1)).toContain('Пассажир отказался');
  });

  it('CANC-2: пока идёт вопрос, бесплатно. Промолчал: уже неявка', async () => {
    const { riders } = await group();
    const [asked, unasked, silent] = riders;
    server.clock.set(at('12:00'));
    // worker ещё не спросил
    expect(await preview(unasked)).toMatchObject({ reason: 'question' });
    await confirms.askDue();
    server.clock.set(at('12:14'));
    expect(await preview(asked)).toMatchObject({ isFree: true, reason: 'question' });
    expect((await cancel(asked)).status).toBe(200);
    const question = { where: { requestId: asked.id } };
    expect(await prisma.question.findFirst(question)).toMatchObject({ status: 'closed' });
    server.clock.set(at('12:15'));
    expect(await preview(silent)).toMatchObject({ isFree: false, reason: 'late' });
  });

  it('CANC-17: водитель нашёлся поздно: 10 минут бесплатно', async () => {
    const riders = [await ask(), await ask(), await ask(), await ask()] as const;
    const [one, two] = riders;
    for (const { id } of riders)
      await prisma.request.update({ where: { id }, data: { confirmedAt: at('12:01') } });
    const tripId = (await requestOf(one.id)).tripId ?? '';
    server.clock.set(at('13:00'));
    // CANC-5
    expect(await preview(one)).toMatchObject({ isFree: true, reason: 'no_driver' });
    expect(await acceptGroup(await newDriver(), tripId)).toMatchObject({ status: 200 });
    server.clock.set(new Date(at('13:10').getTime() - 1));
    expect(await preview(one)).toMatchObject({ isFree: true, reason: 'driver_found' });
    expect((await cancel(one)).status).toBe(200);
    server.clock.set(at('13:10'));
    expect(await preview(two)).toMatchObject({ isFree: false, reason: 'late' });
  });

  it('CANC-3: срочная бесплатна первые минуты после занятия места', async () => {
    const { riders } = await group();
    const [one] = riders;
    const joined = (joinedAt: Date) =>
      prisma.request.update({
        where: { id: one.id },
        data: { isUrgent: true, confirmedAt: joinedAt, joinedAt },
      });
    server.clock.set(at('13:00'));
    await joined(new Date(at('12:50').getTime() + 1));
    expect(await preview(one)).toMatchObject({ isFree: true, reason: 'urgent' });
    await joined(at('12:50'));
    expect(await preview(one)).toMatchObject({ isFree: false, reason: 'late' });
  });

  it('A-10, CANC-6, CANC-18: третья неявка закрывает новые заявки, прежние остаются', async () => {
    const who = people.next();
    const other = { name: 'Мама', phone: '+992009990001' };
    const mine = await ask('14:00', { rider: other }, who);
    const { trip } = await requestOf(mine.id);
    for (let i = 0; i < 3; i++) await ask();
    const kept = await ask('19:00', {}, who);
    expect(await acceptGroup(await newDriver(), trip?.id ?? '')).toMatchObject({ status: 200 });
    await addNoShows(mine, 2, NOON);
    await prisma.request.update({ where: { id: mine.id }, data: { confirmedAt: at('12:00') } });
    server.clock.set(at('13:00'));
    expect(await preview(mine)).toEqual({ isFree: false, reason: 'late', noShowCount: 2 });
    expect((await cancel(mine, { acceptNoShow: true })).status).toBe(200);
    expect(await prisma.notification.count({ where: { type: 'passenger_restricted' } })).toBe(1);

    const body = { routeId, date, time: '20:00', shift: 'min60', seatsCount: 1, seatWish: 'any' };
    const send = (extra: object = {}) =>
      call(server, who, 'POST', '/requests', { ...body, isUrgent: false, ...extra }, randomUUID());
    const refused = await send();
    expect(apiErrorSchema.parse(refused.json)).toMatchObject({
      code: 'PASSENGER_RESTRICTED',
      details: { until: days(NOON, 30).toISOString() },
    });
    expect(code(await send({ rider: other }))).toBe('PASSENGER_RESTRICTED');
    const moved = { time: '17:00', shift: 'min60' };
    expect((await call(server, who, 'PATCH', `/requests/${kept.id}/time`, moved)).status).toBe(200);

    // CANC-14: диспетчер снял одну
    const last = await prisma.noShow.findFirstOrThrow({
      where: { requestId: mine.id, isLateCancel: true },
    });
    const remove = () =>
      askAdmin(server, dispatcher.cookie, 'POST', `/no-shows/${last.id}/remove`, {
        reason: 'ошибка водителя',
      });
    expect((await remove()).status).toBe(204);
    expect((await remove()).status).toBe(204);
    const logged = { where: { action: 'no_show.remove', entityId: last.id } };
    expect(await prisma.auditLog.findMany(logged)).toMatchObject([{ reason: 'ошибка водителя' }]);
    expect((await send()).status).toBe(200);
  });
});

describe('отмена водителем', () => {
  it('CANC-7, CANC-9: причина и счёт, места, время и цена у людей те же', async () => {
    const { riders, driver, tripId } = await group();
    const seats = () => prisma.tripSeat.findMany({ where: { tripId }, orderBy: { seatNo: 'asc' } });
    const before = await seats();
    const other = await newDriver();
    const look = (who: Person) => call(server, who, 'GET', tripPath(tripId, 'cancel-preview'));
    expect(code(await look(other))).toBe('NOT_FOUND');
    expect(code(await drop(other, tripId))).toBe('NOT_FOUND');
    expect(dropped(await look(driver))).toEqual({ number: 1, blockedUntil: null });
    expect((await drop(driver, tripId, { reason: 'no_answer' })).status).toBe(400);

    server.clock.set(at('12:00'));
    await confirms.askDue();
    await drain();
    texts = [];
    const reason = { reason: 'vehicle_problem', comment: 'Стартер' };
    const replies = await Promise.all([drop(driver, tripId, reason), drop(driver, tripId, reason)]);
    for (const reply of replies) expect(dropped(reply)).toEqual({ number: 1, blockedUntil: null });
    expect(await seats()).toEqual(before);
    expect(await tripOf(tripId)).toMatchObject({
      status: 'full',
      driverId: null,
      departsAt: at('14:00'),
    });
    expect(
      await prisma.driverCancellation.findMany({ where: { driverId: driver.driverId } }),
    ).toMatchObject([{ tripId, ...reason, isCounted: true }]);
    await drain();
    for (const { who } of riders)
      expect(textsTo(who)).toEqual([expect.stringMatching(/^Водитель отменил, ищем другого/)]);
    // вопрос водителю закрыт, пассажирам остался
    const open = await prisma.question.findMany({ where: { tripId, status: 'open' } });
    expect(open.map(({ requestId }) => requestId).sort()).toEqual(
      riders.map(({ id }) => id).sort(),
    );
    server.clock.set(at('12:15'));
    await questions.expireDue();
    expect(await prisma.driverCancellation.count({ where: { tripId } })).toBe(1);

    const { items } = cancellationsSchema.parse(
      (await call(server, driver, 'GET', '/driver/cancellations')).json,
    );
    expect(items).toMatchObject([reason]);
  });

  it('DRV-19: пассажиры ушли, пока водитель выбирал причину: не отмена', async () => {
    const who = await newDriver();
    const body = { routeId, date, time: '14:00', wait: 'none', ownSeats: [1] };
    const reply = await call(server, who, 'POST', '/driver/trips', body, randomUUID());
    expect(reply).toMatchObject({ status: 200 });
    const { id } = driverTripSchema.parse(reply.json);
    expect(dropped(await drop(who, id))).toEqual({ number: null, blockedUntil: null });
    expect(dropped(await drop(who, id))).toEqual({ number: null, blockedUntil: null });
    expect((await tripOf(id)).status).toBe('cancelled');
    expect(await prisma.driverCancellation.count({ where: { driverId: who.driverId } })).toBe(0);
  });

  it('время выезда прошло: отменить нельзя', async () => {
    const { driver, tripId } = await group();
    server.clock.set(at('14:00'));
    expect(code(await drop(driver, tripId))).toBe('TRIP_CLOSED');
  });

  it('A-9, CANC-8, CANC-10, CANC-11: третья блокирует, администратор снимает', async () => {
    const { driver, tripId } = await group();
    const { driverId } = driver;
    await addCancels(driverId, tripId, 2);
    const list = async () =>
      blocksSchema
        .parse((await askAdmin(server, dispatcher.cookie, 'GET', '/blocks')).json)
        .items.find((one) => one.driverId === driverId);
    expect(await list()).toMatchObject({ block: null, count: 2 });
    server.clock.set(at('11:00'));
    const until = days(at('11:00'), 30).toISOString();
    expect(dropped(await drop(driver, tripId))).toEqual({ number: 3, blockedUntil: until });
    await drain();
    expect(textsTo(driver).at(-1)).toMatch(/^Вы заблокированы до .+ Отмен за 30 дней: 3\. /);
    expect(code(await acceptGroup(driver, tripId, true))).toBe('DRIVER_BLOCKED');

    const listed = await list();
    expect(listed).toMatchObject({ block: { endsAt: until }, count: 3 });
    const blockId = listed?.block?.id ?? '';
    const lift = (worker: Worker, body: object = { reason: 'Машина сломалась' }) =>
      askAdmin(server, worker.cookie, 'POST', `/blocks/${blockId}/lift`, body);
    expect((await lift(dispatcher)).status).toBe(403);
    expect((await lift(admin, {})).status).toBe(400);
    server.clock.set(at('11:01'));
    expect((await lift(admin)).status).toBe(204);
    expect((await lift(admin)).status).toBe(204);
    expect(
      await prisma.auditLog.count({ where: { action: 'driver.unblock', entityId: driverId } }),
    ).toBe(1);
    expect(await list()).toBeUndefined();
    await drain();
    expect(textsTo(driver).at(-1)).toBe('Блокировка снята. Снова можно брать поездки');

    // счёт заново
    server.clock.set(at('11:02'));
    expect(await acceptGroup(driver, tripId)).toMatchObject({ status: 200 });
    expect(dropped(await drop(driver, tripId))).toEqual({ number: 1, blockedUntil: null });
  });

  it('CANC-8, CANC-10, CANC-16: молчание тоже блокирует, отказ во время блокировки продлевает', async () => {
    const { driver, tripId } = await group();
    const { driverId } = driver;
    await addCancels(driverId, tripId, 2);
    server.clock.set(at('12:00'));
    await confirms.askDue();
    server.clock.set(at('12:15'));
    await questions.expireDue();
    const blocks = () => prisma.driverBlock.findMany({ where: { driverId } });
    expect(await blocks()).toMatchObject([{ endsAt: days(at('12:15'), 30) }]);

    // взятая раньше поездка осталась за ним
    const riders = [await ask('18:00'), await ask('18:00'), await ask('18:00'), await ask('18:00')];
    const taken = (await requestOf(riders[0]?.id ?? '')).tripId ?? '';
    const vehicle = await prisma.vehicle.findFirstOrThrow({ where: { driverId } });
    await prisma.trip.update({
      where: { id: taken },
      data: {
        status: 'assigned',
        driverId,
        vehicleId: vehicle.id,
        assignedAt: NOON,
        commissionRate: 0,
      },
    });
    await prisma.request.updateMany({ where: { tripId: taken }, data: { status: 'driver_found' } });
    expect((await call(server, driver, 'GET', `/driver/trips/${taken}`)).status).toBe(200);
    server.clock.set(at('13:00'));
    const until = days(at('13:00'), 30);
    expect(dropped(await drop(driver, taken))).toEqual({
      number: 4,
      blockedUntil: until.toISOString(),
    });
    expect(await blocks()).toMatchObject([{ endsAt: until }]);
  });
});
