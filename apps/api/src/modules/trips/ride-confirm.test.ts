import { randomUUID } from 'node:crypto';
import {
  addDays,
  apiErrorSchema,
  attentionSchema,
  buttonPushDataSchema,
  type DriverTrip,
  driverTripSchema,
  groupViewSchema,
  requestViewSchema,
  type StaffRole,
  waitingRidersSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes, settings as seeded } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { createDriver } from '../../../test/drivers.js';
import { call, createPeople, type Person, type Reply } from '../../../test/people.js';
import { askAdmin, signInStaff, type Worker } from '../../../test/staff.js';
import { SmsService } from '../../common/sms.service.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { PushService } from '../notifications/push.service.js';
import { NotificationSender } from '../notifications/sender.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { askAt } from './minutes.js';
import { RideConfirmService } from './ride-confirm.service.js';

const TODAY = '2030-01-10';
const NOON = new Date(`${TODAY}T12:00:00+05:00`);

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let confirms: RideConfirmService;
let questions: QuestionsService;
let dispatcher: Worker;
let texts: { phone: string; text: string }[] = [];

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: NOON });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 120);
  dispatcher = await signInStaff(server, prisma, 'dispatcher' satisfies StaffRole);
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

const acceptGroup = async (who: Person, id: string) => {
  const { json } = await call(server, who, 'GET', `/driver/groups/${id}`);
  const { version, departsAt } = groupViewSchema.parse(json);
  return call(
    server,
    who,
    'POST',
    `/driver/groups/${id}/accept`,
    { version, departsAt },
    randomUUID(),
  );
};
/** Четверо и водитель, выезд в 14:00. */
async function group(time = '14:00') {
  const riders = [await ask(time), await ask(time), await ask(time), await ask(time)] as const;
  const tripId = (await requestOf(riders[0].id)).tripId ?? '';
  const driver = await newDriver();
  expect(await acceptGroup(driver, tripId)).toMatchObject({ status: 200 });
  return { riders, driver, tripId };
}
const ownCar = async (time: string, who: Awaited<ReturnType<typeof newDriver>>) => {
  const rider = await ask(time);
  const path = `/driver/requests?routeId=${routeId}&date=${date}`;
  const { items } = waitingRidersSchema.parse((await call(server, who, 'GET', path)).json);
  const item = items.find(({ requestId }) => requestId === rider.id);
  if (!item) throw new Error('заявки нет');
  const { tripId, departsAt, price } = item;
  const reply = await call(server, who, 'POST', `/driver/requests/${rider.id}/accept`, {
    tripId,
    departsAt,
    price,
  });
  const car: DriverTrip = driverTripSchema.parse(reply.json);
  return { rider, car };
};
const asked = () => prisma.question.findMany({ orderBy: { id: 'asc' } });
const questionOf = async (requestId: string | null) => {
  const found = (await asked()).find((one) => one.requestId === requestId);
  if (!found) throw new Error('вопроса нет');
  return found;
};
const answer = (who: Person, id: string, text: string): Promise<Reply> =>
  call(server, who, 'POST', `/questions/${id}/answer`, { answer: text });
const staffAnswer = (id: string, text: string) =>
  askAdmin(server, dispatcher.cookie, 'POST', `/questions/${id}/answer`, { answer: text });
const attention = async () =>
  attentionSchema
    .parse((await askAdmin(server, dispatcher.cookie, 'GET', '/attention')).json)
    .items.flatMap((one) => (one.type === 'passenger_silent' ? [one] : []));
const drain = async () => {
  while ((await server.app.get(NotificationSender).sendBatch()) > 0);
};
const notices = async (type: string, channel?: 'push' | 'sms') =>
  prisma.notification.findMany({ where: { type, ...(channel && { channel }) } });

describe('кнопка в уведомлении', () => {
  /** Как телефон: без входа, только с тем, что пришло в уведомлении. */
  const tap = (id: string, body: object) =>
    server.fetch(`/v1/questions/${id}/answer-by-key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const pushed = async () => {
    const { riders } = await group();
    const { who, id: requestId } = riders[0];
    const pushToken = `ExponentPushToken[${randomUUID()}]`;
    const device = { pushToken, platform: 'android', pushEnabled: true };
    expect(await call(server, who, 'PUT', '/me/device', device)).toMatchObject({ status: 204 });
    const send = vi.spyOn(server.app.get(PushService), 'send');
    server.clock.set(at('12:00'));
    await confirms.askDue();
    await drain();
    const push = send.mock.calls.flat(2).find(({ to, data }) => to === pushToken && data.key);
    send.mockRestore();
    if (!push) throw new Error('уведомления нет');
    return { push, data: buttonPushDataSchema.parse(push.data), requestId, who };
  };

  it('CONF-1: отвечаем ключом вопроса, вход уже закрыт', async () => {
    const { push, data, requestId, who } = await pushed();
    expect(push).toMatchObject({ categoryId: 'ride_confirm', channelId: 'important' });
    expect(data).toMatchObject({ type: 'ride_confirm', requestId, language: 'ru' });
    expect(push.body).toContain(`Приходите к ${data.arrive}`);
    await prisma.session.updateMany({ where: { userId: who.id }, data: { revokedAt: NOON } });

    const { questionId: id, key } = data;
    const first = await tap(id, { key, answer: 'yes' });
    expect([first.status, await first.json()]).toEqual([200, { id, answer: 'yes' }]);
    expect((await requestOf(requestId)).confirmedAt).toEqual(at('12:00'));
    // нажал ещё раз или телефон повторил запрос: главный первый ответ
    server.clock.set(at('12:30'));
    const again = await tap(id, { key, answer: 'no' });
    expect([again.status, await again.json()]).toEqual([200, { id, answer: 'yes' }]);
  });

  it('CONF-1, CANC-20: водитель подтверждает кнопкой, а отказаться ею не может', async () => {
    const { driver, tripId } = await group();
    const pushToken = `ExponentPushToken[${randomUUID()}]`;
    const device = { pushToken, platform: 'android', pushEnabled: true };
    // вошёл в приложение водителя: туда и шлём
    await prisma.session.updateMany({ where: { userId: driver.id }, data: { app: 'driver' } });
    expect(await call(server, driver, 'PUT', '/me/device', device)).toMatchObject({ status: 204 });
    const send = vi.spyOn(server.app.get(PushService), 'send');
    server.clock.set(at('12:00'));
    await confirms.askDue();
    await drain();
    const push = send.mock.calls.flat(2).find(({ to }) => to === pushToken);
    send.mockRestore();
    expect(push).toMatchObject({ categoryId: 'driver_confirm', channelId: 'important' });
    const data = buttonPushDataSchema.parse(push?.data);
    expect(data).toMatchObject({ type: 'driver_confirm', tripId, language: 'ru' });

    const { questionId, key } = data;
    expect((await tap(questionId, { key, answer: 'no' })).status).toBe(400);
    expect((await tap(questionId, { key, answer: 'yes' })).status).toBe(200);
    expect(await prisma.trip.findUniqueOrThrow({ where: { id: tripId } })).toMatchObject({
      status: 'confirmed',
      driverConfirmedAt: at('12:00'),
    });
  });

  it('ключ не подходит к чужому вопросу и после срока', async () => {
    const { data } = await pushed();
    const { questionId: id, key } = data;
    const other = (await asked()).find((one) => one.id !== id)?.id ?? '';
    const refused = await Promise.all([
      tap(other, { key, answer: 'yes' }),
      tap(id, { key: `${key}x`, answer: 'yes' }),
      tap(id, { key: 'я'.repeat(43), answer: 'yes' }),
      tap(id, { answer: 'yes' }),
      tap(id, { key, answer: 'поеду' }),
    ]);
    expect(refused.map(({ status }) => status)).toEqual([403, 403, 403, 400, 400]);
    server.clock.set(at('12:15'));
    const late = await tap(id, { key, answer: 'yes' });
    expect(code({ json: await late.json() })).toBe('QUESTION_CLOSED');
  });
});

describe('когда спрашиваем', () => {
  it('CONF-1: ровно за 2 часа, водителя и каждого, один раз', async () => {
    const { riders, driver, tripId } = await group();
    server.clock.set(new Date(at('12:00').getTime() - 1));
    await confirms.askDue();
    expect(await asked()).toEqual([]);
    server.clock.set(at('12:00'));
    await Promise.all([confirms.askDue(), confirms.askDue()]);
    await confirms.askDue();
    const all = await asked();
    expect(all.map(({ userId }) => userId).sort()).toEqual(
      [driver.id, ...riders.map(({ who }) => who.id)].sort(),
    );
    for (const one of all) expect(one).toMatchObject({ tripId, expiresAt: at('12:15') });
    expect(await notices('ride_confirm')).toHaveLength(4);
    expect(await notices('driver_confirm')).toHaveLength(1);
  });

  it('CONF-6: водителя нет, пассажиров всё равно спрашиваем', async () => {
    for (let i = 0; i < 4; i++) await ask();
    server.clock.set(at('12:00'));
    await confirms.askDue();
    expect(await asked()).toHaveLength(4);
  });

  it('точного времени нет: не спрашиваем', async () => {
    await ask();
    server.clock.set(at('12:30'));
    await confirms.askDue();
    expect(await asked()).toEqual([]);
  });

  it('CONF-9: ранний выезд, вопрос накануне в 21:00', () => {
    const evening = at('21:00', TODAY);
    const settings = seeded as Parameters<typeof askAt>[1];
    const day = addDays(TODAY, 1);
    expect(askAt(at('04:00', day), settings)).toEqual(evening);
    expect(askAt(at('08:59', day), settings)).toEqual(evening);
    expect(askAt(at('09:00', day), settings)).toEqual(at('07:00', day));
    expect(askAt(at('20:00', day), settings)).toEqual(at('18:00', day));
  });

  it('CONF-9, CONF-5: сел после вечернего вопроса, значит подтвердил. Ночью не будим', async () => {
    const early = { shift: 'exact' };
    const first = await ask('05:00', early);
    for (let i = 0; i < 2; i++) await ask('05:00', early);
    server.clock.set(at('23:00', addDays(date, -1)));
    const last = await ask('05:00', early);
    // время появилось только сейчас: трое ещё не подтвердили, но уже ночь
    expect((await requestOf(last.id)).confirmedAt).not.toBeNull();
    expect((await requestOf(first.id)).trip?.departsAt).toEqual(at('05:00'));
    await confirms.askDue();
    expect(await asked()).toEqual([]);
    server.clock.set(at('03:00'));
    await confirms.askDue();
    expect(await asked()).toHaveLength(3);
  });

  it('CONF-5: подтвердил и сдвинул машину позже: о новом времени спрашиваем', async () => {
    const who = await newDriver();
    const { car, rider } = await ownCar('14:00', who);
    await prisma.trip.update({
      where: { id: car.id },
      data: { status: 'confirmed', driverConfirmedAt: at('10:00') },
    });
    await prisma.request.update({
      where: { id: rider.id },
      data: { status: 'confirmed', confirmedAt: at('10:00') },
    });
    server.clock.set(at('12:00'));
    await confirms.askDue();
    expect((await asked()).map(({ userId }) => userId)).toEqual([who.id]);
    // SHORT-6: в машине один пассажир, поэтому вопрос другой
    expect((await answer(who, (await questionOf(null)).id, 'go')).status).toBe(200);
    await confirms.askDue();
    expect(await asked()).toHaveLength(1);
  });
});

describe('ответы', () => {
  it('A-7: «Да» водителя и пассажира', async () => {
    const { riders, driver, tripId } = await group();
    server.clock.set(at('12:00'));
    await confirms.askDue();
    const [rider] = riders;
    expect((await answer(rider.who, (await questionOf(rider.id)).id, 'yes')).status).toBe(200);
    expect((await requestOf(rider.id)).status).toBe('confirmed');
    const mine = await questionOf(null);
    expect((await answer(driver, mine.id, 'no')).status).toBe(400);
    expect((await answer(driver, mine.id, 'yes')).status).toBe(200);
    expect(await tripOf(tripId)).toMatchObject({
      status: 'confirmed',
      driverConfirmedAt: at('12:00'),
    });
  });

  it('CONF-6: ответ без водителя не мешает ему взять группу', async () => {
    const riders = [await ask(), await ask(), await ask(), await ask()] as const;
    server.clock.set(at('12:00'));
    await confirms.askDue();
    const { trip } = await requestOf(riders[0].id);
    for (const { who, id } of riders) await answer(who, (await questionOf(id)).id, 'yes');
    expect((await tripOf(trip?.id ?? '')).version).toBe(trip?.version);
    server.clock.set(at('12:01'));
    expect(await acceptGroup(await newDriver(), trip?.id ?? '')).toMatchObject({ status: 200 });
    // CONF-8
    for (const { id } of riders) expect((await requestOf(id)).status).toBe('confirmed');
    await confirms.askDue();
    expect(await asked()).toHaveLength(4);
  });

  it('CANC-2, CANC-12: «Нет» пассажира: место свободно, водителю сообщили', async () => {
    const { riders, driver, tripId } = await group();
    server.clock.set(at('12:00'));
    await confirms.askDue();
    const [rider] = riders;
    expect((await answer(rider.who, (await questionOf(rider.id)).id, 'no')).status).toBe(200);
    expect(await requestOf(rider.id)).toMatchObject({
      status: 'cancelled_by_passenger',
      seats: [],
    });
    expect(await prisma.noShow.count()).toBe(0);
    expect(await tripOf(tripId)).toMatchObject({ status: 'assigned', driverId: driver.driverId });
    await drain();
    expect(texts.filter(({ phone }) => phone === driver.phone).map(({ text }) => text)).toEqual([
      'Пассажир отказался. Место освободилось, ищем замену. Выезд сегодня в 14:00',
    ]);
  });

  it('все отказались: поездка закрыта, молчание водителя не отмена', async () => {
    const { riders, driver, tripId } = await group();
    server.clock.set(at('12:00'));
    await confirms.askDue();
    for (const { who, id } of riders) await answer(who, (await questionOf(id)).id, 'no');
    expect((await tripOf(tripId)).status).toBe('cancelled');
    const reply = await answer(driver, (await questionOf(null)).id, 'yes');
    expect(code(reply)).toBe('QUESTION_CLOSED');
    server.clock.set(at('12:15'));
    await questions.expireDue();
    expect(await prisma.driverCancellation.count({ where: { driverId: driver.driverId } })).toBe(0);
    await drain();
    expect(texts.at(-1)?.text).toContain('Пассажиров не осталось');
  });
});

describe('молчание', () => {
  it('CONF-2: повтор через 5 минут, SMS через 10 только тем, кто молчит', async () => {
    const { riders, driver } = await group();
    server.clock.set(at('12:00'));
    await confirms.askDue();
    await drain();
    // приложения ни у кого нет, но о вопросе SMS раньше времени не шлём
    expect(texts.filter(({ text }) => text.startsWith('Вы едете'))).toEqual([]);
    const [ready, ...silent] = riders;
    await answer(ready.who, (await questionOf(ready.id)).id, 'yes');
    server.clock.set(at('12:05'));
    await questions.remindDue();
    expect(await notices('ride_confirm', 'push')).toHaveLength(4 + 3);
    server.clock.set(at('12:10'));
    texts = [];
    await questions.remindDue();
    await drain();
    expect(texts.map(({ phone }) => phone).sort()).toEqual(
      [driver.phone, ...silent.map(({ who }) => who.phone)].sort(),
    );
    const mine = texts.find(({ phone }) => phone === driver.phone);
    expect(mine?.text).toMatch(
      /^Вы едете сегодня в 14:00, .+ до 12:15, иначе посчитаем отменой\.$/,
    );
  });

  it('A-8, CONF-3, CANC-7: водитель молчит: ищем другого, места, время и цена те же', async () => {
    const { riders, driver, tripId } = await group();
    const seats = () =>
      prisma.tripSeat.findMany({
        where: { tripId },
        orderBy: { seatNo: 'asc' },
        select: { seatNo: true, requestId: true, price: true, status: true },
      });
    const before = await seats();
    server.clock.set(at('12:00'));
    await confirms.askDue();
    await answer(riders[0].who, (await questionOf(riders[0].id)).id, 'yes');
    await drain();
    texts = [];
    server.clock.set(at('12:15'));
    await Promise.all([questions.expireDue(), questions.expireDue()]);
    expect(await tripOf(tripId)).toMatchObject({
      status: 'full',
      driverId: null,
      departsAt: at('14:00'),
    });
    expect(await seats()).toEqual(before);
    const cancellations = { where: { driverId: driver.driverId } };
    expect(await prisma.driverCancellation.findMany(cancellations)).toMatchObject([
      { tripId, reason: 'no_answer', isCounted: true },
    ]);
    await drain();
    expect(texts.find(({ phone }) => phone === driver.phone)?.text).toBe(
      'Поездка отменена. Вы не ответили. Отмен за 30 дней: 1',
    );
    for (const { who } of riders)
      expect(texts.filter(({ phone }) => phone === who.phone)).toMatchObject([
        { text: expect.stringMatching(/^Водитель отменил, ищем другого/) as string },
      ]);

    // проснулся: группа свободна, взять можно, отмена остаётся
    server.clock.set(at('12:20'));
    expect(await acceptGroup(driver, tripId)).toMatchObject({ status: 200 });
    expect((await tripOf(tripId)).status).toBe('confirmed');
    await confirms.askDue();
    expect((await asked()).filter(({ requestId }) => !requestId)).toHaveLength(1);
    expect(await prisma.driverCancellation.count(cancellations)).toBe(1);
  });

  it('CONF-4, CONF-7: пассажир молчит: место за ним, звонит диспетчер', async () => {
    const { riders, tripId } = await group();
    server.clock.set(at('12:00'));
    await confirms.askDue();
    expect(await attention()).toEqual([]);
    server.clock.set(at('12:15'));
    await questions.expireDue();
    const list = await attention();
    expect(list.map(({ requestId }) => requestId).sort()).toEqual(
      riders.map(({ id }) => id).sort(),
    );
    const [a, b, c] = riders;
    expect(list.find(({ requestId }) => requestId === a.id)).toMatchObject({
      tripId,
      riderName: a.who.name,
      riderPhone: a.who.phone,
      bookedBy: null,
      hasDriver: false,
    });
    expect(code(await answer(a.who, (await questionOf(a.id)).id, 'yes'))).toBe('QUESTION_CLOSED');

    expect((await staffAnswer((await questionOf(a.id)).id, 'yes')).status).toBe(200);
    expect((await requestOf(a.id)).confirmedAt).toEqual(at('12:15'));
    expect((await staffAnswer((await questionOf(b.id)).id, 'keep')).status).toBe(200);
    expect(await requestOf(b.id)).toMatchObject({ confirmedAt: null, seats: [{}] });
    await drain();
    texts = [];
    expect((await staffAnswer((await questionOf(c.id)).id, 'no')).status).toBe(200);
    expect(await requestOf(c.id)).toMatchObject({ status: 'cancelled_by_service', seats: [] });
    expect(await prisma.noShow.count()).toBe(0);
    await drain();
    expect(texts).toMatchObject([{ phone: c.who.phone }]);
    expect(texts[0]?.text).toMatch(/^Заявка отменена\. Вы не подтвердили/);
    expect(await attention()).toHaveLength(1);
    // «не дозвонились» потом можно заменить ответом, а готовый ответ уже нет
    expect((await staffAnswer((await questionOf(b.id)).id, 'yes')).json).toMatchObject({
      answer: 'yes',
    });
    expect((await staffAnswer((await questionOf(b.id)).id, 'no')).json).toMatchObject({
      answer: 'yes',
    });
    expect(await prisma.auditLog.count({ where: { action: 'question.answer' } })).toBe(5);
  });

  it('машина водителя: свои люди уезжают с ним, пассажир ищет дальше', async () => {
    const who = await newDriver();
    const { car, rider } = await ownCar('14:00', who);
    await prisma.tripSeat.updateMany({
      where: { tripId: car.id, status: 'free', seatNo: 4 },
      data: { status: 'own' },
    });
    server.clock.set(at('12:00'));
    await confirms.askDue();
    server.clock.set(at('12:15'));
    await questions.expireDue();
    expect(await tripOf(car.id)).toMatchObject({ status: 'gathering', isDriverCar: false });
    expect(await prisma.tripSeat.count({ where: { tripId: car.id, status: 'own' } })).toBe(0);
    expect((await requestOf(rider.id)).status).toBe('searching');
  });
});
