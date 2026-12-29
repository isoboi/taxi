import { randomUUID } from 'node:crypto';
import {
  addDays,
  apiErrorSchema,
  requestListSchema,
  type RequestView,
  requestViewSchema,
  serviceDay,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { id, routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { call, createPeople, type Person, type Reply } from '../../../test/people.js';
import type { PrismaClient } from '../../generated/prisma/client.js';

let today = '2030-01-10';
const noon = () => new Date(`${today}T12:00:00+05:00`);
const driver = { driverId: id(8, 1), vehicleId: id(9, 1), commissionRate: 0 };

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: new Date() });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(noon());
  people = await createPeople(server, prisma, 150);
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});

// каждому тесту свой маршрут и день: чужие заявки не подсядут
const SLOTS = 24;
let slot = 0;
let routeId = '';
let date = '';
beforeEach(() => {
  routeId = routes[slot % 2]?.id ?? '';
  slot++;
  // заявку берут не дальше чем на две недели: дни кончились, «сегодня» идёт вперёд
  if (slot % SLOTS === 0) today = addDays(today, SLOTS);
  date = addDays(today, 1 + ((slot % SLOTS) >> 1));
  server.clock.set(noon());
});
const at = (time: string, day = date) => new Date(`${day}T${time}:00+05:00`).toISOString();
/** Следующая заявка подана позже предыдущей. */
const tick = () => server.clock.set(new Date(server.clock.now().getTime() + 1000));

const post = (who: Person, extra: object = {}, key: string = randomUUID()) =>
  call(
    server,
    who,
    'POST',
    '/requests',
    {
      routeId,
      date,
      time: '09:00',
      shift: 'min60',
      seatsCount: 1,
      seatWish: 'any',
      isUrgent: false,
      ...extra,
    },
    key,
  );
const parse = (reply: Reply): RequestView => {
  expect(reply).toMatchObject({ status: 200 });
  return requestViewSchema.parse(reply.json);
};
const ask = async (extra: object = {}, who = people.next()) => {
  tick();
  return { who, ...parse(await post(who, extra)) };
};
type Asked = Awaited<ReturnType<typeof ask>>;
const look = async ({ who, id: requestId }: Asked) =>
  parse(await call(server, who, 'GET', `/requests/${requestId}`));
const change = (one: Asked, time: string, shift = 'min60') => {
  tick();
  return call(server, one.who, 'PATCH', `/requests/${one.id}/time`, { time, shift });
};
const code = ({ json }: Reply) => apiErrorSchema.parse(json).code;
/** Сел на место, выбранное на схеме. */
const choose = async (tripId: string, seats: number[], time = '09:00', who = people.next()) => {
  tick();
  const path = `/trips/${tripId}`;
  expect(await call(server, who, 'POST', `${path}/hold`, { seats })).toMatchObject({ status: 200 });
  const seenTime = { start: at('04:00'), end: at('20:00') };
  const search = { time, shift: 'min60' };
  const body = { seats, seenTime, search };
  const reply = await call(server, who, 'POST', `${path}/take`, body, randomUUID());
  expect(reply).toMatchObject({ status: 200 });
  const { requestId } = reply.json as { requestId: string };
  return { who, ...parse(await call(server, who, 'GET', `/requests/${requestId}`)) };
};
const openTrips = () =>
  prisma.trip.count({
    where: { routeId, serviceDate: new Date(date), status: { not: 'cancelled' } },
  });
/** Ни одно место не потеряно и не задвоено. */
const expectConsistent = async () => {
  const requests = await prisma.request.findMany({
    where: { routeId, serviceDate: new Date(date) },
    include: { seats: true, trip: true },
  });
  for (const { seats, seatsCount, tripId, trip } of requests) {
    expect(seats).toHaveLength(seatsCount);
    expect(seats.every((seat) => seat.tripId === tripId && seat.status === 'taken')).toBe(true);
    expect(trip?.status).not.toBe('cancelled');
  }
  return requests;
};

describe('сбор группы', () => {
  it('A-5, TIME-2: 09:00, 09:30, 10:00 и 11:00 со сдвигом 1 час, одна машина, выезд 10:00', async () => {
    const all = [];
    for (const time of ['09:00', '09:30', '10:00', '11:00']) all.push(await ask({ time }));
    const views = await Promise.all(all.map(look));
    expect(new Set(views.map(({ trip }) => trip?.id)).size).toBe(1);
    expect(views[0]).toMatchObject({
      status: 'grouped',
      wantedAt: at('09:00'),
      window: { start: at('08:00'), end: at('10:00') },
      isShownToDrivers: true,
      trip: { status: 'full', departsAt: at('10:00') },
    });
    expect(all[0]).toMatchObject({ status: 'searching', isShownToDrivers: false });
  });

  it('TIME-2: нет общего времени, разные машины', async () => {
    const [a, b] = [await ask({ time: '09:00' }), await ask({ time: '11:30' })];
    expect(a.trip?.id).not.toBe(b.trip?.id);
    expect(await openTrips()).toBe(2);
  });

  it('A-6, SEAT-9: место спереди у того, кто раньше подал заявку', async () => {
    const front = { seatWish: 'front' };
    const first = await ask(front);
    const second = await ask({ ...front, frontFallback: 'back' });
    const third = await ask({ ...front, frontFallback: 'wait_front' });
    expect(first).toMatchObject({ seats: [1], price: 17000 });
    expect(second.seats).not.toContain(1);
    expect(second).toMatchObject({ price: 15000, trip: { id: first.trip?.id } });
    // ждёт место спереди: другая машина
    expect(third.seats).toEqual([1]);
    expect(third.trip?.id).not.toBe(first.trip?.id);
  });

  it('SEAT-16: «Любое» пересаживаем вперёд, если иначе машина не соберётся', async () => {
    const any = await ask();
    expect(any).toMatchObject({ price: 15000 });
    for (let i = 0; i < 3; i++) await ask({ seatWish: 'back' });
    expect(await look(any)).toMatchObject({ seats: [1], price: 17000, trip: { status: 'full' } });
    expect(await openTrips()).toBe(1);
    await expectConsistent();
  });

  it('PRICE-3: ради двоих рядом никого вперёд не пересаживаем', async () => {
    const any = await ask();
    const other = await choose(any.trip?.id ?? '', [3]);
    const two = await ask({ seatsCount: 2 });
    expect(two.trip?.id).toBe(any.trip?.id);
    expect((await look(any)).seats).not.toContain(1);
    expect((await look(other)).seats).toEqual([3]);
  });

  it('SEAT-8: вся машина это отдельная поездка сразу на 620', async () => {
    await ask();
    const whole = await ask({ seatsCount: 4, seatWish: 'whole_car' });
    expect(whole).toMatchObject({
      seats: [1, 2, 3, 4],
      price: 62000,
      status: 'searching',
      isShownToDrivers: true,
      trip: { status: 'full', departsAt: at('09:00') },
    });
    expect(await openTrips()).toBe(2);
  });

  it('SEAT-2, SEAT-10: выбираемое сейчас и выбранное самим место не трогаем', async () => {
    const first = await ask({ seatWish: 'back' });
    const tripId = first.trip?.id ?? '';
    const chosen = await choose(tripId, [1]);
    const picking = people.next();
    await call(server, picking, 'POST', `/trips/${tripId}/hold`, { seats: [3] });
    const front = await ask({ seatWish: 'front' });
    expect(front.trip?.id).toBe(tripId);
    expect((await look(chosen)).seats).toEqual([1]);
    const status = (await look(first)).trip?.seats.map((seat) => seat.status).join(' ');
    expect(status).toBe('taken mine held taken');
  });

  it('DRV-5: в готовую группу с водителем сажаем, в машину, которую он собирает сам, нет', async () => {
    const first = await ask();
    const tripId = first.trip?.id ?? '';
    const taken = { ...driver, status: 'assigned', departsAt: at('09:30') } as const;
    await prisma.trip.update({ where: { id: tripId }, data: taken });
    const joined = await ask({ time: '10:00' });
    expect(joined).toMatchObject({ status: 'driver_found', trip: { id: tripId } });
    // сам водитель пассажиром к себе не попадёт
    const owner = await people.signIn(id(6, 1), 'Фаррух', '+992000000001');
    expect((await ask({}, owner)).trip?.id).not.toBe(tripId);
    await prisma.trip.update({ where: { id: tripId }, data: { isDriverCar: true } });
    expect((await ask({ time: '09:30' })).trip?.id).not.toBe(tripId);
  });

  it('CONF-5: заявка на близкое время уже подтверждена', async () => {
    date = today;
    server.clock.set(new Date(at('07:30')));
    const whole = { seatsCount: 4, seatWish: 'whole_car' };
    const soon = await ask({ time: '09:00', shift: 'exact', ...whole });
    const later = await ask({ time: '15:00', shift: 'exact', ...whole });
    const confirmed = async ({ id: requestId }: Asked) =>
      (await prisma.request.findUniqueOrThrow({ where: { id: requestId } })).confirmedAt !== null;
    expect([await confirmed(soon), await confirmed(later)]).toEqual([true, false]);
  });

  it('40 заявок сразу: никто не потерян, машины заполнены', async () => {
    const replies = await Promise.all(Array.from({ length: 40 }, () => post(people.next())));
    expect(replies.map(({ status }) => status)).toEqual(replies.map(() => 200));
    expect(await expectConsistent()).toHaveLength(40);
    expect(await openTrips()).toBe(10);
  });
});

describe('срочная заявка', () => {
  const urgent = { isUrgent: true, date: undefined, time: undefined, shift: undefined };
  const between = (start: string, end: string) => ({
    window: { start: at(start, today), end: at(end, today) },
  });
  const now = (time: string) => server.clock.set(new Date(at(time, today)));

  it('TIME-8: ищет выезд от 30 минут до 2 часов', async () => {
    now('13:59');
    server.clock.set(new Date(server.clock.now().getTime() + 59_000));
    const one = await ask(urgent);
    expect(one).toMatchObject({ isUrgent: true, ...between('14:30', '16:00') });
    // обычная заявка на сегодня с тем же временем: одна машина
    const other = await ask({ date: today, time: '15:00' });
    expect(other.trip?.id).toBe(one.trip?.id);
  });

  it('TIME-13: только с 04:00 до 20:00', async () => {
    now('18:59');
    server.clock.set(new Date(server.clock.now().getTime() + 59_000));
    expect(await ask(urgent)).toMatchObject(between('19:30', '20:00'));
    for (const time of ['19:31', '23:50', '01:00']) {
      now(time);
      expect(code(await post(people.next(), urgent))).toBe('TIME_PASSED');
    }
    now('02:59');
    server.clock.set(new Date(server.clock.now().getTime() + 59_000));
    expect(await ask(urgent)).toMatchObject(between('04:00', '05:00'));
  });
});

describe('объединение', () => {
  it('SEAT-14: выбор места мешает, отпустил, и группы объединились', async () => {
    const first = await ask({ seatsCount: 2, seatWish: 'back' });
    const picking = people.next();
    const path = `/trips/${first.trip?.id}/hold`;
    await call(server, picking, 'POST', path, { seats: [1, 4] });
    const second = await ask();
    expect(second.trip?.id).not.toBe(first.trip?.id);
    await call(server, picking, 'DELETE', path);
    // любое следующее событие дня проверяет объединение
    await ask({ time: '16:00' });
    expect((await look(second)).trip?.id).toBe(first.trip?.id);
    expect(await prisma.trip.findUnique({ where: { id: second.trip?.id } })).toMatchObject({
      status: 'cancelled',
    });
    const events = await prisma.tripEvent.findMany({ where: { type: 'merged' } });
    expect(events.map(({ tripId }) => tripId).sort()).toEqual(
      [first.trip?.id, second.trip?.id].sort(),
    );
    await expectConsistent();
  });

  it('MEET-2: у групп разные места встречи, не объединяем', async () => {
    const first = await ask({ seatsCount: 2, seatWish: 'back' });
    const picking = people.next();
    const path = `/trips/${first.trip?.id}/hold`;
    await call(server, picking, 'POST', path, { seats: [1, 4] });
    const second = await ask();
    const place = await prisma.meetingPlace.create({
      data: {
        cityId: id(1, 1),
        nameRu: 'Другое',
        nameTg: 'Дигар',
        lat: 40,
        lng: 69,
        activeFrom: new Date('2099-01-01'),
      },
    });
    await prisma.trip.update({ where: { id: second.trip?.id }, data: { fromPlaceId: place.id } });
    await call(server, picking, 'DELETE', path);
    await ask({ time: '16:00' });
    expect((await look(second)).trip?.id).toBe(second.trip?.id);
  });
});

describe('TIME-10: изменить время', () => {
  it('выходит из группы и находит другую, прежняя собирается дальше', async () => {
    const [a, b] = [await ask(), await ask()];
    const evening = await ask({ time: '16:00' });
    const moved = parse(await change(b, '16:30'));
    expect(moved).toMatchObject({ status: 'grouped', trip: { id: evening.trip?.id } });
    expect(await look(a)).toMatchObject({ status: 'searching', trip: { id: a.trip?.id } });
    await expectConsistent();
  });

  it('был один: прежняя поездка закрыта, создана новая', async () => {
    const one = await ask();
    const moved = parse(await change(one, '15:00', 'exact'));
    expect(moved).toMatchObject({
      window: { start: at('15:00'), end: at('15:00') },
      shift: 'exact',
      status: 'searching',
    });
    expect(await openTrips()).toBe(1);
  });

  it('SEAT-10: выбранное место стало пожеланием, цена прежняя', async () => {
    const first = await ask();
    const front = await choose(first.trip?.id ?? '', [1]);
    const back = await choose(first.trip?.id ?? '', [4]);
    await prisma.route.update({ where: { id: routeId }, data: { priceFront: 19000 } });
    try {
      expect(parse(await change(front, '15:00'))).toMatchObject({
        seats: [1],
        price: 17000,
        seatWish: 'front',
        frontFallback: 'wait_front',
      });
      expect(parse(await change(back, '15:00'))).toMatchObject({ seatWish: 'back', price: 15000 });
    } finally {
      await prisma.route.update({ where: { id: routeId }, data: { priceFront: 17000 } });
    }
  });

  it('SEAT-9: очередь на место спереди прежняя', async () => {
    const early = await ask({ seatWish: 'front' });
    const late = await ask({ seatWish: 'front', time: '15:00' });
    expect(late.seats).toEqual([1]);
    expect(parse(await change(early, '15:00')).seats).toEqual([1]);
    expect(await look(late)).toMatchObject({ trip: { id: late.trip?.id }, price: 15000 });
  });

  it('TIME-11: ушёл из полной, время у остальных прежнее', async () => {
    const group = [];
    for (let i = 0; i < 4; i++) group.push(await ask());
    const [a, b] = group;
    if (!a || !b) throw new Error('нет группы');
    await change(b, '16:00');
    expect(await look(a)).toMatchObject({
      trip: { status: 'gathering', departsAt: at('09:00') },
      isShownToDrivers: true,
    });
  });

  it('TIME-14: из чужой пары четвёртого не забираем', async () => {
    const group = [];
    for (let i = 0; i < 4; i++) group.push(await ask());
    // пара подходит по времени, но вдвоём в одно место не поместится
    const pair = [await ask(), await ask()];
    expect(pair[0]?.trip?.id).toBe(pair[1]?.trip?.id);
    const [, leaving] = group;
    if (!leaving) throw new Error('нет группы');
    await change(leaving, '17:00');
    const views = await Promise.all(pair.map(look));
    expect(views.map(({ trip }) => trip?.id)).toEqual(pair.map(({ trip }) => trip?.id));
  });

  it('водитель уже есть, чужая заявка, прошедшее время: отказ, ничего не меняется', async () => {
    const one = await ask();
    const stranger = { ...one, who: people.next() };
    expect(code(await change(stranger, '15:00'))).toBe('NOT_FOUND');
    expect(code(await change(one, '03:00'))).toBe('VALIDATION');
    const tripId = one.trip?.id ?? '';
    await prisma.request.update({ where: { id: one.id }, data: { status: 'driver_found' } });
    expect(code(await change(one, '15:00'))).toBe('TRIP_CHANGED');
    await prisma.request.update({ where: { id: one.id }, data: { status: 'searching' } });
    server.clock.set(new Date(at('14:00')));
    expect(code(await change(one, '13:00', 'exact'))).toBe('TIME_PASSED');
    expect((await look(one)).trip).toMatchObject({ id: tripId, version: 1 });
  });
});

describe('CANC-5: отмена, пока водителя нет', () => {
  const cancel = (one: Asked, key?: string) => {
    tick();
    return call(server, one.who, 'POST', `/requests/${one.id}/cancel`, undefined, key);
  };
  const seatsOf = async (tripId = '') =>
    (await prisma.tripSeat.findMany({ where: { tripId }, orderBy: { seatNo: 'asc' } })).map(
      ({ status }) => status,
    );

  it('место свободно, группа собирается дальше, заявка ушла в прошлые', async () => {
    const [a, b] = [await ask(), await ask()];
    expect(parse(await cancel(b))).toMatchObject({
      status: 'cancelled_by_passenger',
      seats: [],
      price: null,
    });
    expect(await look(a)).toMatchObject({ status: 'searching', trip: { status: 'gathering' } });
    expect((await seatsOf(a.trip?.id)).filter((status) => status === 'taken')).toHaveLength(1);
    const past = await call(server, b.who, 'GET', '/requests?scope=past');
    expect(requestListSchema.parse(past.json).items.map(({ id }) => id)).toEqual([b.id]);
    // место в поиске сразу видит следующий
    expect((await ask()).trip?.id).toBe(a.trip?.id);
  });

  it('был один: поездка закрыта, одно событие. Повтор отмены ничего не меняет', async () => {
    const one = await ask();
    const tripId = one.trip?.id ?? '';
    const key = randomUUID();
    const first = parse(await cancel(one, key));
    expect(parse(await cancel(one, key))).toEqual(first);
    expect(parse(await cancel(one)).status).toBe('cancelled_by_passenger');
    const trip = await prisma.trip.findUniqueOrThrow({
      where: { id: tripId },
      include: { events: true },
    });
    expect(trip).toMatchObject({ status: 'cancelled', version: 2 });
    expect(trip.events.filter(({ type }) => type === 'left')).toHaveLength(1);
    expect(await seatsOf(tripId)).toEqual(['free', 'free', 'free', 'free']);
    // TIME-9: время снова свободно
    parse(await post(one.who));
  });

  it('TIME-11: ушёл из полной, время у остальных прежнее', async () => {
    const group = [];
    for (let i = 0; i < 4; i++) group.push(await ask());
    const [a, b] = group;
    if (!a || !b) throw new Error('нет группы');
    parse(await cancel(b));
    expect((await look(a)).trip).toMatchObject({ status: 'gathering', departsAt: at('09:00') });
  });

  it('CANC-12: замену ищем сразу', async () => {
    const group = [];
    for (let i = 0; i < 4; i++) group.push(await ask());
    const waiting = await ask();
    expect(waiting.trip?.id).not.toBe(group[0]?.trip?.id);
    const [, leaving] = group;
    if (!leaving) throw new Error('нет группы');
    parse(await cancel(leaving));
    expect((await look(waiting)).trip).toMatchObject({ id: group[0]?.trip?.id, status: 'full' });
  });

  it('водитель уже есть или заявка чужая: отказ, ничего не меняется', async () => {
    const one = await ask();
    expect(code(await cancel({ ...one, who: people.next() }))).toBe('NOT_FOUND');
    await prisma.request.update({ where: { id: one.id }, data: { status: 'driver_found' } });
    expect(code(await cancel(one))).toBe('TRIP_CHANGED');
    await prisma.request.update({ where: { id: one.id }, data: { status: 'searching' } });
    expect((await look(one)).seats).toEqual(one.seats);
  });
});

describe('границы и личные данные', () => {
  it('неверные заявки', async () => {
    const who = people.next();
    const today = serviceDay(noon());
    const wrong = [
      { date: addDays(today, -1) },
      { date: addDays(today, 15) },
      { date: '2030-02-30' },
      { time: '03:30' },
      { seatsCount: 5 },
      { seatsCount: 4 },
      { seatWish: 'whole_car' },
      { rider: { name: 'Гулнора', phone: '900' } },
    ];
    for (const extra of wrong) expect(code(await post(who, extra))).toBe('VALIDATION');
    expect(code(await post(who, { date: today, time: '10:00' }))).toBe('TIME_PASSED');
    expect(code(await post(who, { routeId: randomUUID() }))).toBe('NOT_FOUND');
    expect(await prisma.request.count({ where: { userId: who.id } })).toBe(0);
  });

  it('TIME-9: пересекается со своей. Повтор с тем же ключом не создаёт вторую', async () => {
    const [who, key] = [people.next(), randomUUID()];
    const [first, second] = await Promise.all([post(who, {}, key), post(who, {}, key)]);
    expect(parse(second)).toEqual(parse(first));
    expect(code(await post(who, { time: '10:00' }))).toBe('TIME_CONFLICT');
    const rider = { name: 'Гулнора', phone: '+992000009990' };
    expect(parse(await post(who, { rider }))).toMatchObject({ rider });
    expect(await prisma.notification.count({ where: { phone: rider.phone } })).toBe(1);
  });

  it('A-17, SEAT-12: в заявке нет данных попутчиков, чужую не открыть', async () => {
    const rider = { name: 'Нилуфар', phone: '+992000009991' };
    const [a, b] = [await ask({ rider }), await ask()];
    const { text } = await call(server, b.who, 'GET', `/requests/${b.id}`);
    for (const secret of [a.id, a.who.id, a.who.name, a.who.phone, rider.name, rider.phone])
      expect(text).not.toContain(secret);
    expect(code(await call(server, b.who, 'GET', `/requests/${a.id}`))).toBe('NOT_FOUND');
  });

  it('«Мои поездки»: впереди и прошлые, порциями', async () => {
    const who = people.next();
    const mine = [];
    for (const time of ['06:00', '12:00', '18:00']) mine.push(await ask({ time }, who));
    const list = async (query: string) =>
      requestListSchema.parse((await call(server, who, 'GET', `/requests?${query}`)).json);
    const first = await list('scope=active&limit=2');
    const rest = await list(`scope=active&limit=2&cursor=${first.nextCursor}`);
    expect([...first.items, ...rest.items].map((one) => one.id)).toEqual(mine.map((one) => one.id));
    expect(rest.nextCursor).toBeNull();
    expect((await list('scope=past')).items).toEqual([]);
    expect(code(await call(server, who, 'GET', '/requests'))).toBe('VALIDATION');
  });
});
