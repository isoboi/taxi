import { randomUUID } from 'node:crypto';
import {
  addDays,
  apiErrorSchema,
  type DriverTrip,
  driverTripSchema,
  requestViewSchema,
  type WaitingRider,
  waitingRidersSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { createDriver } from '../../../test/drivers.js';
import { call, createPeople, type Person, type Reply } from '../../../test/people.js';
import type { PrismaClient } from '../../generated/prisma/client.js';

const TODAY = '2030-01-10';
const NOON = new Date(`${TODAY}T12:00:00+05:00`);

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: NOON });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 120);
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});

// каждому тесту свой маршрут и день: чужие заявки не подсядут
let slot = 0;
let routeId = '';
let date = '';
beforeEach(() => {
  routeId = routes[slot % 2]?.id ?? '';
  date = addDays(TODAY, 1 + (slot >> 1));
  slot++;
  server.clock.set(NOON);
});
const at = (time: string) => new Date(`${date}T${time}:00+05:00`).toISOString();
const code = ({ json }: Reply) => apiErrorSchema.parse(json).code;
const newDriver = () => createDriver(prisma, people.next(), NOON);

const ask = async (time: string, extra: object = {}, who = people.next()) => {
  server.clock.set(new Date(server.clock.now().getTime() + 1000));
  const base = { routeId, date, shift: 'min60', seatsCount: 1, seatWish: 'any', isUrgent: false };
  const body = { ...base, time, ...extra };
  const reply = await call(server, who, 'POST', '/requests', body, randomUUID());
  expect(reply).toMatchObject({ status: 200 });
  const { trip, ...rest } = requestViewSchema.parse(reply.json);
  return { who, tripId: trip?.id ?? '', ...rest };
};
const mine = async ({ who, id }: { who: Person; id: string }) =>
  requestViewSchema.parse((await call(server, who, 'GET', `/requests/${id}`)).json);

const riders = async (who: Person, path = `/driver/requests?routeId=${routeId}&date=${date}`) => {
  const reply = await call(server, who, 'GET', path);
  expect(reply).toMatchObject({ status: 200 });
  return waitingRidersSchema.parse(reply.json).items;
};
const offers = (who: Person, tripId: string) => riders(who, `/driver/trips/${tripId}/offers`);
const ids = (items: WaitingRider[]) => items.map(({ requestId }) => requestId);
const seen = async (who: Person, requestId: string): Promise<WaitingRider> => {
  const item = (await riders(who)).find((one) => one.requestId === requestId);
  if (!item) throw new Error('заявки нет в списке');
  return item;
};
const send = (who: Person, { requestId, tripId, departsAt, price }: WaitingRider, key?: string) =>
  call(
    server,
    who,
    'POST',
    `/driver/requests/${requestId}/accept`,
    { tripId, departsAt, price },
    key,
  );
const accept = async (who: Person, requestId: string): Promise<DriverTrip> => {
  const reply = await send(who, await seen(who, requestId));
  expect(reply).toMatchObject({ status: 200 });
  return driverTripSchema.parse(reply.json);
};
const setTime = (who: Person, tripId: string, departsAt: string) =>
  call(server, who, 'PATCH', `/driver/trips/${tripId}/time`, { departsAt });

describe('список заявок', () => {
  it('DRV-3, DRV-4: по одному и по двое, с третьим человеком заявки уходят в группы', async () => {
    const who = await newDriver();
    const alone = await ask('06:00', { shift: 'exact', seatsCount: 2, seatWish: 'back' });
    const first = await ask('12:00');
    const second = await ask('12:00', { seatWish: 'front' });
    const items = await riders(who);
    expect(ids(items)).toEqual([alone.id, first.id, second.id]);
    expect(items[0]).toMatchObject({
      seats: [2, 3],
      wish: 'back',
      wantedTime: '06:00',
      window: { start: at('06:00'), end: at('06:00') },
      departsAt: at('06:00'),
      price: 30000,
      money: { driver: 30000 },
      tripId: null,
      freeFrom: null,
      isUrgent: false,
    });
    expect(items[2]).toMatchObject({ seats: [1], price: 17000 });
    await ask('12:00');
    expect(ids(await riders(who))).toEqual([alone.id]);
  });

  it('DRV-10, DRV-15: без имён и телефонов, своей заявки водитель не видит', async () => {
    const who = await newDriver();
    const rider = await ask('08:00');
    const own = await ask('16:00', {}, who);
    const path = `/driver/requests?routeId=${routeId}&date=${date}`;
    const reply = await call(server, who, 'GET', path);
    expect(ids(waitingRidersSchema.parse(reply.json).items)).toEqual([rider.id]);
    for (const secret of [rider.who.name, rider.who.phone, rider.who.id])
      expect(reply.text).not.toContain(secret);
    const body = { tripId: null, departsAt: at('16:00'), price: 15000 };
    const bad = await call(server, who, 'POST', `/driver/requests/${own.id}/accept`, body);
    expect(code(bad)).toBe('FORBIDDEN');
    expect(code(await call(server, people.next(), 'GET', path))).toBe('DRIVER_NOT_APPROVED');
  });
});

describe('«Взять»', () => {
  it('DRV-6, MEET-2: из двоих берёт одного, второй ищет дальше', async () => {
    const who = await newDriver();
    const taken = await ask('09:00');
    const left = await ask('09:30');
    expect(left.tripId).toBe(taken.tripId);
    // место встречи поменяли уже после того, как люди его узнали
    const old = await prisma.trip.findUniqueOrThrow({
      where: { id: taken.tripId },
      include: { fromPlace: true },
    });
    const { cityId, nameTg, lat, lng } = old.fromPlace;
    const place = await prisma.meetingPlace.create({
      data: { cityId, nameTg, lat, lng, nameRu: 'Новое место', activeFrom: NOON },
    });
    const trip = await accept(who, taken.id);
    await prisma.meetingPlace.delete({ where: { id: place.id } });

    expect(trip).toMatchObject({
      status: 'assigned',
      isDriverCar: true,
      departsAt: at('09:00'),
      people: 1,
    });
    expect(trip.riders).toEqual([
      expect.objectContaining({
        requestId: taken.id,
        name: taken.who.name,
        phone: taken.who.phone,
      }),
    ]);
    const car = await prisma.trip.findUniqueOrThrow({ where: { id: trip.id } });
    expect(car.fromPlaceId).toBe(old.fromPlaceId);
    expect((await mine(taken)).status).toBe('driver_found');
    const rest = await mine(left);
    expect(rest.status).toBe('searching');
    expect(rest.trip?.id).toBe(taken.tripId);
    const sent = await prisma.notification.findMany({
      where: { type: 'driver_found', params: { path: ['tripId'], equals: trip.id } },
    });
    expect(sent.map(({ channel }) => channel).sort()).toEqual(['push', 'sms']);
  });

  it('SEAT-1: кто выбирает место рядом с одиноким пассажиром, его не теряет', async () => {
    const who = await newDriver();
    const rider = await ask('09:00');
    const other = people.next();
    const path = `/trips/${rider.tripId}/hold`;
    const held = await call(server, other, 'POST', path, { seats: [1] });
    expect(held).toMatchObject({ status: 200 });
    expect((await accept(who, rider.id)).id).toBe(rider.tripId);
    const seat = await prisma.tripSeat.findFirstOrThrow({
      where: { tripId: rider.tripId, seatNo: 1 },
    });
    expect(seat.heldById).toBe(other.id);
  });

  it('DRV-8: пять водителей берут одного пассажира одновременно, получает один', async () => {
    const rider = await ask('09:00');
    const drivers = [];
    for (let i = 0; i < 5; i++) drivers.push(await newDriver());
    const view = await seen(drivers[0] as Person, rider.id);
    const replies = await Promise.all(drivers.map((who) => send(who, view)));
    expect(replies.map(({ status }) => status).sort()).toEqual([200, 409, 409, 409, 409]);
    const codes = replies.filter(({ status }) => status === 409).map(code);
    expect(new Set(codes)).toEqual(new Set(['REQUEST_TAKEN']));
  });

  it('DRV-6: двое водителей делят пару одновременно, каждый получает своего', async () => {
    const [one, two] = [await ask('09:00'), await ask('09:00')];
    const [a, b] = [await newDriver(), await newDriver()];
    const views = [await seen(a, one.id), await seen(b, two.id)] as const;
    const replies = await Promise.all([send(a, views[0]), send(b, views[1])]);
    expect(replies.map(({ status }) => status)).toEqual([200, 200]);
    expect((await mine(one)).trip?.id).not.toBe((await mine(two)).trip?.id);
  });

  it('с двух телефонов сразу: одна машина, второе нажатие просит посмотреть ещё раз', async () => {
    const who = await newDriver();
    const [one, two] = [await ask('09:00'), await ask('09:00')];
    const views = [await seen(who, one.id), await seen(who, two.id)];
    const replies = await Promise.all(views.map((view) => send(who, view)));
    expect(replies.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(replies.filter(({ status }) => status === 409).map(code)).toEqual(['TRIP_CHANGED']);
    expect(await prisma.trip.count({ where: { driverId: who.driverId } })).toBe(1);
  });

  it('DRV-3: следующий садится в ту же машину, время не сдвигается', async () => {
    const who = await newDriver();
    const first = await ask('09:00', { seatWish: 'front' });
    const car = await accept(who, first.id);
    const fits = await ask('10:00');
    const late = await ask('11:00', { shift: 'exact' });
    const front = await ask('09:00', {
      shift: 'exact',
      seatWish: 'front',
      frontFallback: 'wait_front',
    });
    const items = await riders(who);
    const of = (id: string) => items.find(({ requestId }) => requestId === id);
    expect(of(fits.id)).toMatchObject({ tripId: car.id, departsAt: at('09:00'), freeFrom: null });
    // не подходит время или место спереди занято: на это время нужна другая машина, а её нет
    expect(of(late.id)).toMatchObject({ tripId: null });
    expect(of(late.id)?.freeFrom).not.toBeNull();
    expect(of(front.id)?.freeFrom).not.toBeNull();
    expect(code(await send(who, of(late.id) as WaitingRider))).toBe('TIME_CONFLICT');

    const trip = await accept(who, fits.id);
    expect(trip).toMatchObject({ id: car.id, people: 2, departsAt: at('09:00') });
    expect(trip.money.passengers).toBe(32000);
  });

  it('DRV-14: пассажир сменил время или отменил, пока водитель смотрел', async () => {
    const who = await newDriver();
    const rider = await ask('09:00');
    const view = await seen(who, rider.id);
    const body = { time: '12:00', shift: 'min60' };
    await call(server, rider.who, 'PATCH', `/requests/${rider.id}/time`, body);
    expect(code(await send(who, view))).toBe('TRIP_CHANGED');
    const fresh = await seen(who, rider.id);
    expect(fresh.departsAt).toBe(at('12:00'));
    await call(server, rider.who, 'POST', `/requests/${rider.id}/cancel`);
    expect(code(await send(who, fresh))).toBe('REQUEST_TAKEN');
  });

  it('ответ потерялся: повтор возвращает ту же машину', async () => {
    const who = await newDriver();
    const rider = await ask('09:00');
    const view = await seen(who, rider.id);
    const key = randomUUID();
    const first = await send(who, view, key);
    expect(first.status).toBe(200);
    expect((await send(who, view, key)).json).toEqual(first.json);
    expect((await send(who, view)).json).toEqual(first.json);
  });

  it('CONF-5: выезд скоро, взятие сразу и подтверждение', async () => {
    const who = await newDriver();
    const rider = await ask('09:00', { shift: 'exact' });
    server.clock.set(new Date(at('08:00')));
    expect(await seen(who, rider.id)).toMatchObject({ isUrgent: true });
    expect(await accept(who, rider.id)).toMatchObject({ status: 'confirmed', timeRange: null });
  });
});

describe('«Нашли ещё»', () => {
  it('DRV-5: ждущих предлагаем, а не сажаем. Из поиска садятся сами', async () => {
    const who = await newDriver();
    const car = await accept(who, (await ask('09:00')).id);
    const waiting = await ask('09:00');
    expect(waiting.tripId).not.toBe(car.id);
    expect(await offers(who, car.id)).toMatchObject([
      { requestId: waiting.id, tripId: car.id, money: { driver: 15000 } },
    ]);

    const other = people.next();
    await call(server, other, 'POST', `/trips/${car.id}/hold`, { seats: [1] });
    const seenTime = { start: at('09:00'), end: at('09:00') };
    const body = { seats: [1], seenTime };
    const path = `/trips/${car.id}/take`;
    const taken = await call(server, other, 'POST', path, body, randomUUID());
    expect(taken).toMatchObject({ status: 200 });
    const { people: count } = driverTripSchema.parse(
      (await call(server, who, 'GET', `/driver/trips/${car.id}`)).json,
    );
    expect(count).toBe(2);
  });

  it('DRV-5: пропущенного второй раз не предлагаем, но взять из заявок можно', async () => {
    const who = await newDriver();
    const car = await accept(who, (await ask('09:00')).id);
    const [one, two] = [await ask('09:00'), await ask('09:00')];
    expect(ids(await offers(who, car.id)).sort()).toEqual([one.id, two.id].sort());
    const path = `/driver/trips/${car.id}/offers/${one.id}/skip`;
    for (let i = 0; i < 2; i++) {
      const reply = await call(server, who, 'POST', path);
      expect(ids(waitingRidersSchema.parse(reply.json).items)).toEqual([two.id]);
    }
    expect((await accept(who, one.id)).id).toBe(car.id);
    const stranger = await newDriver();
    expect(code(await call(server, stranger, 'POST', path))).toBe('NOT_FOUND');
    expect(code(await call(server, stranger, 'GET', `/driver/trips/${car.id}/offers`))).toBe(
      'NOT_FOUND',
    );
  });
});

describe('время «Моей машины»', () => {
  it('DRV-11, TIME-4: в пределах, удобных всем взятым, пассажирам сообщаем', async () => {
    const who = await newDriver();
    const first = await ask('09:00');
    await accept(who, first.id);
    const car = await accept(who, (await ask('09:30')).id);
    expect(car.timeRange).toEqual({ start: at('08:30'), end: at('10:00'), stepMin: 5 });
    for (const time of ['08:25', '10:05'])
      expect(code(await setTime(who, car.id, at(time)))).toBe('TRIP_CHANGED');
    expect(code(await setTime(who, car.id, at('09:03')))).toBe('VALIDATION');
    const reply = await setTime(who, car.id, at('10:00'));
    expect(driverTripSchema.parse(reply.json).departsAt).toBe(at('10:00'));
    expect((await mine(first)).trip?.departsAt).toBe(at('10:00'));
    const sent = { type: 'time_changed', params: { path: ['tripId'], equals: car.id } };
    expect(await prisma.notification.count({ where: sent })).toBe(2);
    // то же время ещё раз: ничего не меняем и не пишем
    expect((await setTime(who, car.id, at('10:00'))).status).toBe(200);
    expect(await prisma.notification.count({ where: sent })).toBe(2);
    expect(code(await setTime(await newDriver(), car.id, at('09:00')))).toBe('NOT_FOUND');
  });

  it('DRV-11: и до старого, и до нового выезда не меньше confirm_before_min', async () => {
    const who = await newDriver();
    const car = await accept(who, (await ask('09:00')).id);
    const range = async () =>
      driverTripSchema.parse((await call(server, who, 'GET', `/driver/trips/${car.id}`)).json)
        .timeRange;
    server.clock.set(new Date(at('06:31')));
    expect(await range()).toMatchObject({ start: at('08:35'), end: at('10:00') });
    server.clock.set(new Date(at('07:01')));
    expect(await range()).toBeNull();
    expect(code(await setTime(who, car.id, at('10:00')))).toBe('TRIP_CHANGED');
  });

  it('DRV-9: новое время не мешает другой поездке', async () => {
    const who = await newDriver();
    const evening = await accept(who, (await ask('19:00', { shift: 'exact' })).id);
    const { durationMin } = await prisma.route.findUniqueOrThrow({ where: { id: routeId } });
    // вечерняя начинается сразу после отдыха: сдвигать утреннюю некуда
    const morning = new Date(new Date(evening.departsAt).getTime() - (durationMin + 480) * 60_000);
    const time = new Date(morning.getTime() + 5 * 3600_000).toISOString().slice(11, 16);
    const car = await accept(who, (await ask(time)).id);
    const later = new Date(morning.getTime() + 30 * 60_000).toISOString();
    expect(code(await setTime(who, car.id, later))).toBe('TIME_CONFLICT');
  });

  it('DRV-13: все ушли, машина ждёт новых в любое рабочее время', async () => {
    const who = await newDriver();
    const rider = await ask('09:00', { shift: 'exact' });
    const car = await accept(who, rider.id);
    expect(car.timeRange).toMatchObject({ start: at('09:00'), end: at('09:00') });
    // отмену с водителем добавит T-404
    await prisma.tripSeat.updateMany({
      where: { requestId: rider.id },
      data: { status: 'free', requestId: null, isLocked: false },
    });
    await prisma.request.update({
      where: { id: rider.id },
      data: { status: 'cancelled_by_passenger' },
    });
    const reply = await setTime(who, car.id, at('15:00'));
    expect(driverTripSchema.parse(reply.json)).toMatchObject({
      people: 0,
      departsAt: at('15:00'),
      timeRange: { start: at('04:00'), end: at('20:00') },
    });
    const next = await ask('15:00');
    expect(ids(await offers(who, car.id))).toEqual([next.id]);
  });
});

describe('свои пассажиры', () => {
  const post = (who: Person, extra: object = {}, key?: string) =>
    call(
      server,
      who,
      'POST',
      '/driver/trips',
      { routeId, date, time: '09:00', wait: 'none', ownSeats: [1, 2], ...extra },
      key,
    );
  const own = async (who: Person, extra: object = {}) => {
    const reply = await post(who, extra);
    expect(reply).toMatchObject({ status: 200 });
    return driverTripSchema.parse(reply.json);
  };
  const withdraw = (who: Person, tripId: string) =>
    call(server, who, 'POST', `/driver/trips/${tripId}/withdraw`);
  const sit = async (tripId: string, seat: number, time = '09:00') => {
    const who = people.next();
    await call(server, who, 'POST', `/trips/${tripId}/hold`, { seats: [seat] });
    const body = { seats: [seat], seenTime: { start: at(time), end: at(time) } };
    return call(server, who, 'POST', `/trips/${tripId}/take`, body, randomUUID());
  };

  it('DRV-7, COM-4: машина сразу с водителем, свои места заняты и в деньги не входят', async () => {
    const who = await newDriver();
    const car = await own(who);
    expect(car).toMatchObject({
      status: 'assigned',
      isDriverCar: true,
      departsAt: at('09:00'),
      people: 0,
      ownSeats: [1, 2],
      riders: [],
      money: { passengers: 0, driver: 0 },
      timeRange: { start: at('09:00'), end: at('09:00') },
    });
    const query = `routeId=${routeId}&date=${date}&time=09:00&shift=exact&seats=1`;
    const found = await call(server, people.next(), 'GET', `/trips/search?${query}`);
    expect(found).toMatchObject({ status: 200 });
    expect(found.text).toContain(car.id);

    expect(code(await sit(car.id, 2))).toBe('SEAT_TAKEN');
    expect((await sit(car.id, 3)).status).toBe(200);
    const after = await call(server, who, 'GET', `/driver/trips/${car.id}`);
    expect(driverTripSchema.parse(after.json)).toMatchObject({
      people: 1,
      ownSeats: [1, 2],
      money: { passengers: 15000 },
    });
  });

  it('DRV-7: от одного до трёх своих мест, круглое рабочее время, не раньше min_lead_min', async () => {
    const who = await newDriver();
    for (const bad of [
      { ownSeats: [] },
      { ownSeats: [1, 2, 3, 4] },
      { ownSeats: [2, 2] },
      { time: '09:03' },
      { time: '03:00' },
      { time: '21:00' },
    ])
      expect(code(await post(who, bad))).toBe('VALIDATION');
    server.clock.set(new Date(at('08:31')));
    expect(code(await post(who))).toBe('TIME_PASSED');
    server.clock.set(new Date(at('08:30')));
    // CONF-5
    expect((await own(who)).status).toBe('confirmed');
  });

  it('DRV-1, DRV-9: нужен допуск и свободное время, два нажатия дают одну машину', async () => {
    expect(code(await post(people.next()))).toBe('DRIVER_NOT_APPROVED');
    const who = await newDriver();
    const replies = await Promise.all([post(who), post(who)]);
    expect(replies.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(replies.filter(({ status }) => status === 409).map(code)).toEqual(['TIME_CONFLICT']);
    const other = await newDriver();
    const key = randomUUID();
    expect((await post(other, {}, key)).json).toEqual((await post(other, {}, key)).json);
  });

  it('DRV-18: ждёт 30 минут, выезд сдвигается ради нового пассажира и об этом видно заранее', async () => {
    const who = await newDriver();
    const car = await own(who, { wait: 'min30', ownSeats: [1] });
    const early = await ask('09:00', { shift: 'min30' });
    const later = await ask('09:30', { shift: 'exact' });
    const tooLate = await ask('10:00', { shift: 'exact' });
    await accept(who, early.id);
    const list = await offers(who, car.id);
    expect(ids(list)).toEqual([later.id]);
    expect(list[0]).toMatchObject({ tripId: car.id, departsAt: at('09:30') });
    expect(ids(list)).not.toContain(tooLate.id);
    // со старым временем не берём
    const old = { ...(list[0] as WaitingRider), departsAt: at('09:00') };
    expect(code(await send(who, old))).toBe('TRIP_CHANGED');
    expect(await accept(who, later.id)).toMatchObject({ departsAt: at('09:30'), people: 2 });
    const sent = await prisma.notification.findMany({
      where: { type: 'time_changed', params: { path: ['tripId'], equals: car.id } },
    });
    expect(sent.map(({ userId }) => userId)).toEqual([early.who.id]);
  });

  it('DRV-18: взятому новое время не подходит, значит не сдвигаем', async () => {
    const who = await newDriver();
    const car = await own(who, { wait: 'min60', ownSeats: [1] });
    await accept(who, (await ask('09:00', { shift: 'exact' })).id);
    await ask('09:30', { shift: 'exact' });
    expect(await offers(who, car.id)).toEqual([]);
  });

  it('DRV-12: «пока не наберу» до day_end, вручную в тех же пределах', async () => {
    const who = await newDriver();
    const car = await own(who, { wait: 'until_full' });
    expect(car.timeRange).toMatchObject({ start: at('09:00'), end: at('20:00') });
    expect(code(await setTime(who, car.id, at('08:55')))).toBe('TRIP_CHANGED');
    expect((await setTime(who, car.id, at('12:00'))).status).toBe(200);
  });

  it('DRV-18: со своими людьми время меняется и за час, с пассажиром сервиса уже нет', async () => {
    const who = await newDriver();
    server.clock.set(new Date(at('08:00')));
    const car = await own(who, { wait: 'min60' });
    expect(car).toMatchObject({ status: 'confirmed', timeRange: { end: at('10:00') } });
    expect((await setTime(who, car.id, at('09:30'))).status).toBe(200);
    expect((await sit(car.id, 3, '09:30')).status).toBe(200);
    expect(code(await setTime(who, car.id, at('09:45')))).toBe('TRIP_CHANGED');
  });

  it('DRV-19: пустую машину можно снять, время снова свободно. С пассажиром нельзя', async () => {
    const who = await newDriver();
    const first = await own(who);
    expect(code(await withdraw(await newDriver(), first.id))).toBe('NOT_FOUND');
    for (let i = 0; i < 2; i++) expect((await withdraw(who, first.id)).status).toBe(204);
    expect(await prisma.driverCancellation.count({ where: { driverId: who.driverId } })).toBe(0);
    const second = await own(who);
    expect((await sit(second.id, 3)).status).toBe(200);
    expect(code(await withdraw(who, second.id))).toBe('TRIP_CHANGED');
  });

  it('DRV-19: водитель снимает машину, пока пассажир садится: выходит что-то одно', async () => {
    const who = await newDriver();
    const car = await own(who);
    const [gone, seated] = await Promise.all([withdraw(who, car.id), sit(car.id, 3)]);
    expect([gone.status === 204, seated.status === 200].filter(Boolean)).toHaveLength(1);
  });
});
