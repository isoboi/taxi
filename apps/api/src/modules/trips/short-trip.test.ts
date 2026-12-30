import { randomUUID } from 'node:crypto';
import {
  addDays,
  apiErrorSchema,
  type DriverTrip,
  driverTripSchema,
  groupViewSchema,
  questionListSchema,
  questionViewSchema,
  requestViewSchema,
  waitingRidersSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { createDriver } from '../../../test/drivers.js';
import { call, createPeople, type Person, type Reply } from '../../../test/people.js';
import { SmsService } from '../../common/sms.service.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { NotificationSender } from '../notifications/sender.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { RideConfirmService } from './ride-confirm.service.js';

const TODAY = '2030-01-10';
const NOON = new Date(`${TODAY}T12:00:00+05:00`);

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let confirms: RideConfirmService;
let questions: QuestionsService;
let texts: { phone: string; text: string }[] = [];

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: NOON });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 120);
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
/** Трое и водитель, выезд в 14:00, сейчас 12:00: вопросы заданы. */
async function three(time = '14:00', extra: object = {}) {
  const riders = [await ask(time, extra), await ask(time, extra), await ask(time, extra)] as const;
  const tripId = (await requestOf(riders[0].id)).tripId ?? '';
  const driver = await newDriver();
  expect(await acceptGroup(driver, tripId)).toMatchObject({ status: 200 });
  server.clock.set(at('12:00'));
  await confirms.askDue();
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
const open = (type: string) =>
  prisma.question.findMany({
    where: { type: type as never, status: 'open' },
    orderBy: { id: 'asc' },
  });
const openOne = async (type: string, requestId: string | null = null) => {
  const found = (await open(type)).find((one) => one.requestId === requestId);
  if (!found) throw new Error(`вопроса ${type} нет`);
  return found;
};
const answer = (who: Person, id: string, text: string): Promise<Reply> =>
  call(server, who, 'POST', `/questions/${id}/answer`, { answer: text });
const decide = async (who: Person, text: string) =>
  expect(await answer(who, (await openOne('short_trip')).id, text)).toMatchObject({ status: 200 });
const say = async ({ who, id }: { who: Person; id: string }, type: string, text: string) =>
  expect(await answer(who, (await openOne(type, id)).id, text)).toMatchObject({ status: 200 });
const agree = (who: Person, id: string, yes = true) =>
  call(server, who, 'POST', `/requests/${id}/agree-short`, { agree: yes }, randomUUID());
const viewOf = async (who: Person, id: string) =>
  requestViewSchema.parse((await call(server, who, 'GET', `/requests/${id}`)).json);
const see = async (who: Person, id: string) =>
  questionViewSchema.parse((await call(server, who, 'GET', `/questions/${id}`)).json);
const drain = async () => {
  while ((await server.app.get(NotificationSender).sendBatch()) > 0);
};
const textsTo = ({ phone }: Person) =>
  texts.filter((one) => one.phone === phone).map(({ text }) => text);
const surchargeOf = async () =>
  (await prisma.route.findUniqueOrThrow({ where: { id: routeId } })).surcharge;

describe('SHORT-1: вопрос водителю', () => {
  it('за 2 часа вместо «Вы едете?», видит сумму и сумму с доплатой', async () => {
    const { driver, riders, tripId } = await three();
    expect((await open('ride_confirm')).map(({ requestId }) => requestId).sort()).toEqual(
      riders.map(({ id }) => id).sort(),
    );
    const { id } = await openOne('short_trip');
    const { items } = questionListSchema.parse(
      (await call(server, driver, 'GET', '/questions')).json,
    );
    expect(items.map((one) => one.id)).toEqual([id]);
    const view = await see(driver, id);
    const seats = await prisma.tripSeat.findMany({ where: { tripId, status: 'taken' } });
    const price = seats.reduce((sum, one) => sum + (one.price ?? 0), 0);
    expect(view).toMatchObject({
      status: 'open',
      options: ['go', 'surcharge', 'wait_30', 'wait_60', 'refuse'],
      price,
      surchargePrice: price + 3 * (await surchargeOf()),
      others: [],
    });
    expect((await call(server, people.next(), 'GET', `/questions/${id}`)).status).toBe(404);
  });

  it('«Еду»: подтверждён по обычной цене, больше не спрашиваем', async () => {
    const { driver, tripId } = await three();
    await decide(driver, 'go');
    await confirms.askDue();
    expect(await tripOf(tripId)).toMatchObject({ status: 'confirmed', surcharge: 0 });
    expect(await open('short_trip')).toEqual([]);
  });

  it('CANC-13: отказ не отмена, группа ищет другого', async () => {
    const { driver, tripId, riders } = await three();
    await decide(driver, 'refuse');
    expect(await tripOf(tripId)).toMatchObject({
      driverId: null,
      status: 'gathering',
      departsAt: at('14:00'),
    });
    const rows = await prisma.driverCancellation.findMany({
      where: { driverId: driver.driverId },
    });
    expect(rows.map(({ isCounted }) => isCounted)).toEqual([false]);
    for (const { id } of riders) expect((await requestOf(id)).tripId).toBe(tripId);
  });

  it('CANC-13: пока вопрос открыт, обычная отмена тоже не в счёт', async () => {
    const { driver, tripId } = await three();
    const path = `/driver/trips/${tripId}`;
    const free = { number: null, blockedUntil: null };
    const cancel = () =>
      call(server, driver, 'POST', `${path}/cancel`, { reason: 'illness' }, randomUUID());
    expect((await call(server, driver, 'GET', `${path}/cancel-preview`)).json).toEqual(free);
    expect(await cancel()).toMatchObject({ status: 200, json: free });
    expect((await tripOf(tripId)).driverId).toBeNull();
    expect(await open('short_trip')).toEqual([]);
    const where = { driverId: driver.driverId };
    expect(await prisma.driverCancellation.findMany({ where })).toMatchObject([
      { isCounted: false, reason: 'illness' },
    ]);
  });

  it.each([
    ['попросил доплату и не дождался', '12:01', 'surcharge'],
    ['срок ответа вышел', '12:15', null],
  ])('CANC-13: %s: обычная отмена', async (_, time, text) => {
    const { driver, tripId } = await three();
    if (text) await decide(driver, text);
    server.clock.set(at(time));
    const path = `/driver/trips/${tripId}`;
    const counted = { number: 1, blockedUntil: null };
    expect((await call(server, driver, 'GET', `${path}/cancel-preview`)).json).toEqual(counted);
    const body = { reason: 'illness' };
    const reply = await call(server, driver, 'POST', `${path}/cancel`, body, randomUUID());
    expect(reply).toMatchObject({ status: 200, json: counted });
  });

  it('CONF-3: молчит 15 минут: отмена засчитана, SMS через 10 минут', async () => {
    const { driver, tripId } = await three();
    server.clock.set(at('12:10'));
    await questions.remindDue();
    await drain();
    expect(textsTo(driver).some((text) => text.startsWith('Машина неполная'))).toBe(true);
    server.clock.set(at('12:15'));
    await questions.expireDue();
    expect((await tripOf(tripId)).driverId).toBeNull();
    const rows = await prisma.driverCancellation.findMany({
      where: { driverId: driver.driverId },
    });
    expect(rows).toMatchObject([{ isCounted: true, reason: 'no_answer' }]);
  });

  it('SHORT-6: своя машина с одним пассажиром: без доплаты', async () => {
    const driver = await newDriver();
    await ownCar('14:00', driver);
    server.clock.set(at('12:00'));
    await confirms.askDue();
    const { id } = await openOne('short_trip');
    const view = await see(driver, id);
    expect(view.options).not.toContain('surcharge');
    expect(view.surchargePrice).toBeNull();
    expect((await answer(driver, id, 'surcharge')).status).toBe(400);
  });

  it('SHORT-4: нашёлся четвёртый: вопрос закрыт, водителя спрашиваем обычным', async () => {
    const { driver, tripId } = await three();
    const { id } = await openOne('short_trip');
    const last = await ask('14:00');
    expect((await requestOf(last.id)).tripId).toBe(tripId);
    expect(code(await answer(driver, id, 'go'))).toBe('QUESTION_CLOSED');
    await confirms.askDue();
    expect((await openOne('ride_confirm')).userId).toBe(driver.id);
  });
});

describe('SHORT-2, SHORT-3: доплата', () => {
  it('согласны все трое: сумма закреплена, водитель подтверждён, четвёртого не берём', async () => {
    const { driver, riders, tripId } = await three();
    const surcharge = await surchargeOf();
    const before = (await viewOf(riders[0].who, riders[0].id)).price ?? 0;
    await decide(driver, 'surcharge');
    await confirms.askDue();
    expect(await open('short_trip')).toEqual([]);
    const mine = await openOne('surcharge', riders[1].id);
    await say(riders[0], 'surcharge', 'yes');
    expect((await tripOf(tripId)).surcharge).toBe(0);
    const view = await see(riders[1].who, mine.id);
    expect(view.surchargePrice).toBe(view.price + surcharge);
    expect(view.others.map(({ hasAgreed }) => hasAgreed).sort()).toEqual([null, true].sort());
    // о попутчиках только места
    expect(JSON.stringify(view)).not.toContain(riders[0].id);
    await say(riders[1], 'surcharge', 'yes');
    await say(riders[2], 'surcharge', 'yes');
    expect(await tripOf(tripId)).toMatchObject({ status: 'confirmed', surcharge });
    expect((await viewOf(riders[0].who, riders[0].id)).price).toBe(before + surcharge);
    expect(await open('ride_confirm')).toEqual([]);
    const car = driverTripSchema.parse(
      (await call(server, driver, 'GET', `/driver/trips/${tripId}`)).json,
    );
    expect(JSON.stringify(car)).toContain(String(before + surcharge));
    await drain();
    expect(textsTo(driver).some((text) => text.startsWith('Пассажиры согласны'))).toBe(true);
    const last = await ask('14:00');
    expect((await requestOf(last.id)).tripId).not.toBe(tripId);
  });

  it.each(['no', 'молчание'])(
    'один ответил «%s»: место за ним, водителя спрашиваем без доплаты',
    async (reply) => {
      const { driver, riders, tripId } = await three();
      await decide(driver, 'surcharge');
      await say(riders[0], 'surcharge', 'yes');
      if (reply === 'no') await say(riders[1], 'surcharge', 'no');
      else {
        server.clock.set(at('12:15'));
        await questions.expireDue();
      }
      expect(await open('surcharge')).toEqual([]);
      for (const { id } of riders)
        expect(await requestOf(id)).toMatchObject({ tripId, agreedSurcharge: null });
      expect(await tripOf(tripId)).toMatchObject({ surcharge: 0, driverId: driver.driverId });
      await confirms.askDue();
      expect((await see(driver, (await openOne('short_trip')).id)).options).toEqual([
        'go',
        'wait_30',
        'wait_60',
        'refuse',
      ]);
      await decide(driver, 'go');
      expect(await tripOf(tripId)).toMatchObject({ status: 'confirmed', surcharge: 0 });
    },
  );

  it('SHORT-4: четвёртый сел, пока спрашивали: цена обычная, вопросы закрыты', async () => {
    const { driver, riders, tripId } = await three();
    await decide(driver, 'surcharge');
    await say(riders[0], 'surcharge', 'yes');
    await ask('14:00');
    expect(await open('surcharge')).toEqual([]);
    expect((await tripOf(tripId)).surcharge).toBe(0);
    expect((await requestOf(riders[0].id)).agreedSurcharge).toBeNull();
  });

  it('пока ждём ответа, отменить можно бесплатно', async () => {
    const { driver, riders } = await three();
    await decide(driver, 'surcharge');
    const { who, id } = riders[0];
    expect((await call(server, who, 'POST', `/requests/${id}/cancel`)).status).toBe(200);
    expect(await prisma.noShow.count({ where: { requestId: id } })).toBe(0);
    // остались двое: доплаты для них нет
    expect(await open('surcharge')).toEqual([]);
  });
});

describe('ожидание', () => {
  it('выезд позже: кому подходит, тому сообщили, остальных спросили', async () => {
    const { driver, riders, tripId } = await three('14:00', { shift: 'min30' });
    await decide(driver, 'wait_60');
    expect(await tripOf(tripId)).toMatchObject({ status: 'confirmed', departsAt: at('15:00') });
    expect(await open('wait_longer')).toHaveLength(3);
    await say(riders[0], 'wait_longer', 'yes');
    await say(riders[1], 'wait_longer', 'no');
    server.clock.set(at('12:15'));
    await questions.expireDue();
    expect((await requestOf(riders[0].id)).tripId).toBe(tripId);
    for (const { id } of [riders[1], riders[2]]) {
      const { tripId: other, status } = await requestOf(id);
      expect(other).not.toBe(tripId);
      expect(['searching', 'grouped']).toContain(status);
    }
    expect(await prisma.noShow.count({ where: { requestId: riders[1].id } })).toBe(0);
  });

  it('новое время всем подходит: не спрашиваем, за 2 часа обычный вопрос', async () => {
    const { driver, tripId } = await three();
    await decide(driver, 'wait_30');
    expect(await open('wait_longer')).toEqual([]);
    expect((await tripOf(tripId)).departsAt).toEqual(at('14:30'));
    await confirms.askDue();
    expect(await open('ride_confirm')).toEqual([]);
    server.clock.set(at('12:30'));
    await confirms.askDue();
    // ждать можно один раз: дальше едут по обычной цене
    expect(await open('short_trip')).toEqual([]);
    expect((await openOne('ride_confirm')).userId).toBe(driver.id);
  });

  it('DRV-9: следующая поездка близко: ждать не предлагаем', async () => {
    const riders = [await ask(), await ask(), await ask()] as const;
    const driver = await newDriver();
    const tripId = (await requestOf(riders[0].id)).tripId ?? '';
    await acceptGroup(driver, tripId);
    const { route, ...trip } = await prisma.trip.findUniqueOrThrow({
      where: { id: tripId },
      include: { route: true },
    });
    const rest = (await prisma.setting.findUniqueOrThrow({ where: { key: 'driver_rest_hours' } }))
      .value as number;
    const next = at('14:00').getTime() + (route.durationMin + rest * 60 + 10) * 60_000;
    const { fromPlaceId, toPlaceId, vehicleId, serviceDate, windowStart, windowEnd } = trip;
    await prisma.trip.create({
      data: {
        routeId: trip.routeId,
        fromPlaceId,
        toPlaceId,
        vehicleId,
        serviceDate,
        windowStart,
        windowEnd,
        driverId: driver.driverId,
        status: 'assigned',
        assignedAt: NOON,
        commissionRate: 0,
        departsAt: new Date(next),
      },
    });
    server.clock.set(at('12:00'));
    await confirms.askDue();
    const { options } = await see(driver, (await openOne('short_trip')).id);
    expect(options).toEqual(['go', 'surcharge', 'refuse']);
  });
});

describe('SHORT-5: «Выехать втроём»', () => {
  it('согласны все: водитель видит доплату, четвёртого не ищем, передумать можно', async () => {
    const riders = [await ask(), await ask(), await ask()] as const;
    const surcharge = await surchargeOf();
    const { tripId } = await requestOf(riders[0].id);
    const before = await viewOf(riders[0].who, riders[0].id);
    expect(before.short).toEqual({
      price: (before.price ?? 0) + surcharge,
      hasAgreed: false,
      agreedSeats: 0,
    });
    for (const { who, id } of riders) expect((await agree(who, id)).status).toBe(200);
    expect(await viewOf(riders[0].who, riders[0].id)).toMatchObject({
      price: (before.price ?? 0) + surcharge,
      short: { hasAgreed: true, agreedSeats: 3 },
    });
    const last = await ask();
    expect((await requestOf(last.id)).tripId).not.toBe(tripId);
    // чужую заявку согласовать нельзя
    expect((await agree(last.who, riders[0].id)).status).toBe(404);
    expect((await agree(riders[0].who, riders[0].id, false)).status).toBe(200);
    // передумал: четвёртый, который ждал, сразу садится
    expect((await requestOf(last.id)).tripId).toBe((await requestOf(riders[0].id)).tripId);
    expect(await viewOf(riders[0].who, riders[0].id)).toMatchObject({
      price: before.price,
      short: null,
    });
  });

  it('водитель взял согласных: за 2 часа обычный вопрос, доплата остаётся', async () => {
    const riders = [await ask(), await ask(), await ask()] as const;
    for (const { who, id } of riders) await agree(who, id);
    const driver = await newDriver();
    const tripId = (await requestOf(riders[0].id)).tripId ?? '';
    expect(await acceptGroup(driver, tripId)).toMatchObject({ status: 200 });
    expect(code(await agree(riders[0].who, riders[0].id, false))).toBe('TRIP_CHANGED');
    server.clock.set(at('12:00'));
    await confirms.askDue();
    expect(await open('short_trip')).toEqual([]);
    expect((await openOne('ride_confirm')).userId).toBe(driver.id);
    expect((await tripOf(tripId)).surcharge).toBe(await surchargeOf());
    // один отказался: для двоих доплаты нет
    await say(riders[0], 'ride_confirm', 'no');
    expect((await tripOf(tripId)).surcharge).toBe(0);
  });
});
