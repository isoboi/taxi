import { randomUUID } from 'node:crypto';
import { addDays, apiErrorSchema, driverTripSchema, requestViewSchema } from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { createDriver } from '../../../test/drivers.js';
import { call, createPeople, type Person, type Reply } from '../../../test/people.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { NoticeComposer } from '../notifications/composer.service.js';

const TODAY = '2030-01-10';
const NOON = new Date(`${TODAY}T12:00:00+05:00`);
const MINUTE = 60_000;

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: NOON });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 150);
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});

// каждому тесту свой маршрут и день: чужие заявки не подсядут
let slot = 0;
let routeId = '';
let date = '';
let departsAt = NOON;
beforeEach(() => {
  routeId = routes[slot % 2]?.id ?? '';
  date = addDays(TODAY, 1 + (slot >> 1));
  departsAt = new Date(`${date}T09:00:00+05:00`);
  slot++;
  server.clock.set(NOON);
});
/** Время на телефоне: сколько минут после выезда. */
const min = (minutes: number) => new Date(departsAt.getTime() + minutes * MINUTE);
const code = ({ json }: Reply) => apiErrorSchema.parse(json).code;

const ask = async (extra: object = {}) => {
  const who = people.next();
  const body = {
    routeId,
    date,
    time: '09:00',
    shift: 'exact',
    seatsCount: 1,
    seatWish: 'any',
    isUrgent: false,
    ...extra,
  };
  const reply = await call(server, who, 'POST', '/requests', body, randomUUID());
  expect(reply).toMatchObject({ status: 200 });
  return { who, requestId: requestViewSchema.parse(reply.json).id };
};
type Rider = Awaited<ReturnType<typeof ask>>;

const act = async (who: Person, tripId: string, name: string, body: object, key?: string) =>
  call(server, who, 'POST', `/driver/trips/${tripId}/${name}`, body, key ?? randomUUID());

/** Взятая поездка. На часах сервера время выезда плюс minutes. */
async function taken(asks: object[], { isArrived = true, minutes = 0 } = {}) {
  const riders: Rider[] = [];
  for (const extra of asks) riders.push(await ask(extra));
  const driver = await createDriver(prisma, people.next(), NOON);
  const { tripId } = await prisma.request.findUniqueOrThrow({
    where: { id: riders[0]?.requestId ?? '' },
  });
  if (!tripId) throw new Error('нет поездки');
  const view = await call(server, driver, 'GET', `/driver/groups/${tripId}`);
  const { version, departsAt: at } = view.json as { version: number; departsAt: string };
  const accepted = await call(
    server,
    driver,
    'POST',
    `/driver/groups/${tripId}/accept`,
    { version, departsAt: at },
    randomUUID(),
  );
  expect(accepted).toMatchObject({ status: 200 });
  await prisma.trip.update({ where: { id: tripId }, data: { status: 'confirmed' } });
  server.clock.set(min(minutes));
  const send = (name: string, body: object, key?: string) => act(driver, tripId, name, body, key);
  if (isArrived) expect(await send('arrived', { at: min(-5) })).toMatchObject({ status: 200 });
  const of = (index: number) => {
    const rider = riders[index];
    if (!rider) throw new Error('нет такого');
    return rider;
  };
  return {
    tripId,
    driver,
    riders,
    send,
    of,
    board: (index: number, seats = 1, at = min(0)) =>
      send('board', { requestId: of(index).requestId, seats, at }),
    miss: (index: number, at = min(10)) => send('no-show', { requestId: of(index).requestId, at }),
    trip: () =>
      prisma.trip.findUniqueOrThrow({
        where: { id: tripId },
        include: { seats: { orderBy: { seatNo: 'asc' } }, requests: true, noShows: true },
      }),
  };
}
const ONES = [{}, {}, {}];
const viewOf = ({ json }: Reply) => driverTripSchema.parse(json);

describe('подъехал', () => {
  it('BOARD-1: посадка открывается за arriveBeforeMin, пассажирам приходит сообщение', async () => {
    const { tripId, driver, send } = await taken(ONES, { isArrived: false, minutes: -30 });
    const early = await send('arrived', { at: min(-30) });
    expect(code(early)).toBe('TOO_EARLY');
    expect(early.json).toMatchObject({ details: { minutes: expect.any(Number) as number } });

    server.clock.set(min(-5));
    expect(viewOf(await send('arrived', { at: min(-5) })).status).toBe('boarding');
    // второе нажатие ничего не меняет
    expect(viewOf(await send('arrived', { at: min(-4) })).status).toBe('boarding');
    const notices = await prisma.notification.findMany({
      where: { type: 'driver_arrived', params: { path: ['tripId'], equals: tripId } },
    });
    expect(notices).toHaveLength(3);
    const composer = server.app.get(NoticeComposer);
    const [notice] = notices;
    if (!notice) throw new Error('нет сообщения');
    expect(await composer.compose(notice)).toMatchObject({
      title: `${driver.name} подъехал`,
      body: expect.stringContaining('Toyota Camry, белый') as string,
    });
    await prisma.trip.update({ where: { id: tripId }, data: { status: 'in_progress' } });
    expect(await composer.compose(notice)).toBe('посадка закончилась');
  });

  it('чужая поездка: NOT_FOUND, без ключа запрос не принимаем', async () => {
    const { tripId, driver } = await taken(ONES, { isArrived: false });
    const other = await createDriver(prisma, people.next(), NOON);
    const body = { at: min(0) };
    expect(code(await act(other, tripId, 'arrived', body))).toBe('NOT_FOUND');
    expect(code(await act(people.next(), tripId, 'start', body))).toBe('NOT_FOUND');
    const path = `/driver/trips/${tripId}/arrived`;
    expect(code(await call(server, driver, 'POST', path, body))).toBe('VALIDATION');
  });
});

describe('кто в машине', () => {
  it('BOARD-2: отметили каждого, поехали и завершили с оплатой', async () => {
    const { board, send, of, trip, driver } = await taken(ONES);
    expect(code(await send('start', { at: min(1) }))).toBe('TRIP_CHANGED');
    await board(0);
    await board(1);
    expect(code(await send('start', { at: min(1) }))).toBe('TRIP_CHANGED');
    await board(2);
    server.clock.set(min(400));
    expect(viewOf(await send('start', { at: min(3) })).status).toBe('in_progress');
    const payments = [
      { requestId: of(0).requestId, method: 'cash' },
      { requestId: of(1).requestId, method: 'qr' },
      { requestId: of(2).requestId, method: 'cash' },
    ];
    expect(viewOf(await send('complete', { at: min(390), payments })).status).toBe('completed');

    const done = await trip();
    expect(done).toMatchObject({ startedAt: min(3), completedAt: min(390) });
    expect(done.requests.every(({ status }) => status === 'completed')).toBe(true);
    expect(done.seats.filter(({ paidBy }) => paidBy === 'qr')).toHaveLength(1);
    expect(done.seats.filter(({ paidBy }) => paidBy === 'cash')).toHaveLength(2);
    expect(done.seats.filter(({ boardedAt }) => boardedAt)).toHaveLength(3);
    const { driverId } = driver;
    expect(await prisma.driver.findUnique({ where: { id: driverId } })).toMatchObject({
      tripsDone: 1,
    });
    // без сети время телефона и время получения разные, храним оба
    const events = await prisma.tripEvent.findMany({ where: { tripId: done.id, type: 'boarded' } });
    expect(events[0]).toMatchObject({ createdAt: min(0), data: { at: min(0).toISOString() } });
  });

  it('BOARD-3, BOARD-8: «Не пришёл» через board_wait_min, он не платит', async () => {
    const { board, miss, send, trip } = await taken(ONES, { minutes: 30 });
    const before = viewOf(await board(0)).money.passengers;
    const early = await miss(1, min(6));
    expect(code(early)).toBe('TOO_EARLY');
    expect(early.json).toMatchObject({ details: { minutes: 4 } });
    const view = viewOf(await miss(1));
    expect(view).toMatchObject({ people: 2, status: 'boarding' });
    expect(view.money.passengers).toBeLessThan(before);
    // повторное нажатие второй неявки не создаёт
    await miss(1);
    await board(2);
    expect(viewOf(await send('start', { at: min(12) })).status).toBe('in_progress');
    expect((await trip()).noShows).toMatchObject([{ isLateCancel: false }]);
  });

  it('BOARD-3: водитель ошибся, человек успел: неявка снимается', async () => {
    const { board, miss, trip } = await taken(ONES, { minutes: 15 });
    await miss(0);
    expect(viewOf(await board(0, 1, min(12))).people).toBe(3);
    expect((await trip()).noShows[0]?.removedAt).not.toBeNull();
  });

  it('BOARD-6: заказал два, пришёл один: платит за одно, второе свободно', async () => {
    const { board, trip, of } = await taken([{ seatsCount: 2 }, {}]);
    const before = await trip();
    const own = before.seats.filter(({ requestId }) => requestId === of(0).requestId);
    expect(own).toHaveLength(2);
    const view = viewOf(await board(0, 1));
    const after = view.riders.find(({ requestId }) => requestId === of(0).requestId);
    expect(after).toMatchObject({ price: Math.min(...own.map(({ price }) => price)) });
    expect(after?.seats).toHaveLength(1);
    expect((await trip()).seats.filter(({ status }) => status === 'free')).toHaveLength(2);
    expect(code(await board(1, 2))).toBe('TRIP_CHANGED');
  });

  it('BOARD-6: куплена вся машина: лишних мест нет, сколько бы ни пришло', async () => {
    const { board } = await taken([{ seatsCount: 4, seatWish: 'whole_car' }]);
    expect(viewOf(await board(0, 2)).people).toBe(4);
  });

  it('BOARD-5: второй человек на свободное место по обычной цене', async () => {
    const { board, send, of, trip } = await taken(ONES);
    const seats = (await trip()).seats;
    const free = seats.find(({ status }) => status === 'free');
    const busy = seats.find(({ requestId }) => requestId === of(1).requestId);
    if (!free || !busy) throw new Error('нет мест');
    const { requestId } = of(0);
    const add = (seatNo: number) => send('extra-passenger', { requestId, seatNo, at: min(1) });
    expect(code(await add(free.seatNo))).toBe('TRIP_CHANGED');
    const before = viewOf(await board(0)).money.passengers;
    expect(code(await add(busy.seatNo))).toBe('SEAT_TAKEN');
    const view = viewOf(await add(free.seatNo));
    expect(view).toMatchObject({ people: 4 });
    expect(view.money.passengers).toBe(before + free.price);
    expect(viewOf(await add(free.seatNo)).people).toBe(4);
  });

  it('BOARD-5, SHORT-4: сел четвёртый: доплаты за пустое место больше нет', async () => {
    const { tripId, board, send, of, trip } = await taken(ONES);
    await prisma.trip.update({ where: { id: tripId }, data: { surcharge: 5000 } });
    await board(0);
    const free = (await trip()).seats.find(({ status }) => status === 'free');
    const { requestId } = of(0);
    await send('extra-passenger', { requestId, seatNo: free?.seatNo, at: min(1) });
    expect((await trip()).surcharge).toBe(0);
  });

  it('BOARD-5: место того, кто не пришёл, тоже свободно', async () => {
    const { board, miss, send, of, trip } = await taken(ONES, { minutes: 15 });
    await board(0);
    await miss(1);
    const seat = (await trip()).seats.find(({ requestId }) => requestId === of(1).requestId);
    const { requestId } = of(0);
    const added = await send('extra-passenger', { requestId, seatNo: seat?.seatNo, at: min(11) });
    expect(viewOf(added).people).toBe(3);
    // его место занято, вернуть его в машину уже некуда
    expect(code(await board(1))).toBe('TRIP_CHANGED');
  });

  it('BOARD-10: не пришёл никто: поездка закрыта, водителю это не отмена', async () => {
    const { miss, trip, tripId, send } = await taken(ONES, { minutes: 15 });
    await miss(0);
    await miss(1);
    expect(viewOf(await miss(2)).status).toBe('cancelled');
    expect((await trip()).noShows).toHaveLength(3);
    expect(await prisma.driverCancellation.count({ where: { tripId } })).toBe(0);
    expect(code(await send('start', { at: min(12) }))).toBe('TRIP_CLOSED');
  });

  it('BOARD-10: со своими людьми водитель выезжает и без пассажиров', async () => {
    const { miss, trip, tripId, send } = await taken(ONES, { minutes: 15 });
    const free = (await trip()).seats.find(({ status }) => status === 'free');
    await prisma.tripSeat.update({ where: { id: free?.id ?? '' }, data: { status: 'own' } });
    await prisma.trip.update({ where: { id: tripId }, data: { isDriverCar: true } });
    for (const index of [0, 1, 2]) await miss(index);
    expect(viewOf(await send('start', { at: min(12) })).status).toBe('in_progress');
    const done = await send('complete', { at: min(14), payments: [] });
    expect(viewOf(done).status).toBe('completed');
  });

  it('отменил заявку, пока водитель был без сети: «Не пришёл» не ошибка', async () => {
    const { miss, trip, of } = await taken(ONES, { minutes: -1 });
    const { who, requestId } = of(0);
    await prisma.request.update({ where: { id: requestId }, data: { confirmedAt: NOON } });
    const path = `/requests/${requestId}/cancel`;
    const reply = await call(server, who, 'POST', path, { acceptNoShow: true }, randomUUID());
    expect(reply).toMatchObject({ status: 200 });
    server.clock.set(min(15));
    expect(await miss(0)).toMatchObject({ status: 200 });
    // поздняя отмена уже посчитана, второй раз не считаем
    expect((await trip()).noShows).toMatchObject([{ isLateCancel: true }]);
  });

  it('все отменили после «Я подъехал»: «Моя машина» закрыта, ждать некого', async () => {
    const { trip, tripId, riders } = await taken(ONES, { minutes: -1 });
    await prisma.trip.update({ where: { id: tripId }, data: { isDriverCar: true } });
    for (const { who, requestId } of riders)
      await call(
        server,
        who,
        'POST',
        `/requests/${requestId}/cancel`,
        { acceptNoShow: true },
        randomUUID(),
      );
    expect((await trip()).status).toBe('cancelled');
  });
});

describe('без сети', () => {
  it('A-15, BOARD-7: всё пришло разом и с повторами, но сделано один раз', async () => {
    const { of, send, trip, driver } = await taken(ONES, { isArrived: false, minutes: 420 });
    const queue: [string, object][] = [
      ['arrived', { at: min(-8) }],
      ['board', { requestId: of(0).requestId, seats: 1, at: min(-3) }],
      ['board', { requestId: of(1).requestId, seats: 1, at: min(-2) }],
      ['no-show', { requestId: of(2).requestId, at: min(11) }],
      ['start', { at: min(12) }],
      ['complete', { at: min(380), payments: [{ requestId: of(0).requestId, method: 'qr' }] }],
    ];
    const keyed = queue.map(([name, body]) => ({ name, body, key: randomUUID() }));
    for (const { name, body, key } of keyed) {
      const first = await send(name, body, key);
      expect(first).toMatchObject({ status: 200 });
      // ответ потерялся: тот же ключ возвращает прежний ответ
      expect((await send(name, body, key)).json).toEqual(first.json);
    }
    for (const { name, body } of keyed)
      expect((await send(name, body)).status, name).toBeLessThan(500);

    const done = await trip();
    expect(done).toMatchObject({ status: 'completed', startedAt: min(12), completedAt: min(380) });
    expect(done.noShows).toHaveLength(1);
    const row = await prisma.driver.findUnique({ where: { id: driver.driverId } });
    expect(row?.tripsDone).toBe(1);
    expect(await prisma.tripEvent.count({ where: { tripId: done.id, type: 'completed' } })).toBe(1);
  });

  it('BOARD-9: часы телефона спешат: берём время сервера', async () => {
    const { board, miss, send, trip } = await taken(ONES, { minutes: 5 });
    expect(code(await miss(0, min(60)))).toBe('TOO_EARLY');
    for (const index of [0, 1, 2]) await board(index);
    await send('start', { at: min(90) });
    expect((await trip()).startedAt).toEqual(min(5));
    // часы перевели назад уже в дороге
    server.clock.set(min(300));
    await send('complete', { at: min(-60), payments: [] });
    expect((await trip()).completedAt).toEqual(min(5));
  });
});
