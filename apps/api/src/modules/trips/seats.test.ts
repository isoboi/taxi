import { randomUUID } from 'node:crypto';
import {
  apiErrorSchema,
  type HoldResult,
  holdResultSchema,
  type TakeResult,
  takeResultSchema,
  type TripView,
  tripViewSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { id, routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { TokensService } from '../auth/tokens.service.js';
import { lockDay } from './locks.js';
import { TripsService } from './trips.service.js';

const DAY = '2030-01-15';
const at = (time: string) => new Date(`${DAY}T${time}:00+05:00`);
const seconds = (from: Date, count: number) => new Date(from.getTime() + count * 1000);
const routeId = routes[0]?.id ?? '';
const driver = { driverId: id(8, 1), vehicleId: id(9, 1), commissionRate: 0 };
const span = (start: string, end = start) => ({
  start: at(start).toISOString(),
  end: at(end).toISOString(),
});

interface Person {
  id: string;
  name: string;
  phone: string;
  access: string;
}

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let crowd: Person[];
let next = 0;

const signIn = async (userId: string, name: string, phone: string): Promise<Person> => {
  const session = await prisma.session.create({
    data: {
      userId,
      app: 'passenger',
      refreshHash: randomUUID(),
      expiresAt: new Date('2031-01-01'),
    },
  });
  const access = await server.app
    .get(TokensService)
    .signAccess({ userId, sessionId: session.id }, 60 * 24);
  return { id: userId, name, phone, access };
};

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: new Date() });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(at('05:00'));
  const people = Array.from({ length: 200 }, (_, i) => ({
    id: randomUUID(),
    name: `Человек${i}`,
    phone: `+99200${String(5000 + i).padStart(7, '0')}`,
  }));
  await prisma.user.createMany({ data: people });
  crowd = await Promise.all(people.map((one) => signIn(one.id, one.name, one.phone)));
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});
beforeEach(() => server.clock.set(at('05:00')));

/** Каждый раз новый человек, чтобы лимиты прошлых тестов не мешали. */
const person = (): Person => {
  const one = crowd[next++];
  if (!one) throw new Error('люди кончились');
  return one;
};

async function newTrip(extra: { start?: string; end?: string; departs?: string } = {}) {
  const { start = '08:00', end = '12:00', departs } = extra;
  const trips = server.app.get(TripsService);
  const trip = await prisma.$transaction(async (tx) => {
    await lockDay(tx, routeId, DAY);
    return trips.create(
      tx,
      { routeId, day: DAY, windowStart: at(start), windowEnd: at(end), isDriverCar: !!departs },
      { type: 'created', actor: 'system' },
    );
  });
  // водитель выложил свою машину
  if (departs)
    await prisma.trip.update({
      where: { id: trip.id },
      data: { ...driver, status: 'assigned', departsAt: at(departs) },
    });
  return trip.id;
}

async function call(who: Person, method: string, path: string, body?: object, key?: string) {
  const response = await server.fetch(`/v1/trips/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${who.access}`,
      'Content-Type': 'application/json',
      ...(key && { 'Idempotency-Key': key }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, text, json: text ? (JSON.parse(text) as unknown) : null };
}
type Reply = Awaited<ReturnType<typeof call>>;

const ok = <T>(reply: Reply, parse: (value: unknown) => T): T => {
  expect(reply.text).toBeTruthy();
  expect(reply).toMatchObject({ status: 200 });
  return parse(reply.json);
};
const code = ({ json }: Reply) => apiErrorSchema.parse(json).code;

const hold = (who: Person, tripId: string, seats: number[], key?: string) =>
  call(who, 'POST', `${tripId}/hold`, { seats }, key);
const take = (
  who: Person,
  tripId: string,
  seats: number[],
  extra = {},
  key: string = randomUUID(),
) =>
  call(
    who,
    'POST',
    `${tripId}/take`,
    {
      seats,
      seenTime: span('08:00', '12:00'),
      search: { time: '10:00', shift: 'min60' },
      ...extra,
    },
    key,
  );
const held = async (who: Person, tripId: string, seats: number[]): Promise<HoldResult> =>
  ok(await hold(who, tripId, seats), (json) => holdResultSchema.parse(json));
const taken = async (...args: Parameters<typeof take>): Promise<TakeResult> =>
  ok(await take(...args), (json) => takeResultSchema.parse(json));
const sit = async (who: Person, tripId: string, seats: number[], extra = {}) => {
  await held(who, tripId, seats);
  return taken(who, tripId, seats, extra);
};
const view = async (who: Person, tripId: string): Promise<TripView> =>
  ok(await call(who, 'GET', tripId), (json) => tripViewSchema.parse(json));
const looks = (trip: Pick<TripView, 'seats'>) => trip.seats.map(({ status }) => status).join(' ');

describe('удержание', () => {
  it('SEAT-2, SEAT-3: просмотр не держит, нажатие держит, другим видно «выбирают»', async () => {
    const [a, b, tripId] = [person(), person(), await newTrip()];
    expect(looks(await view(a, tripId))).toBe('free free free free');
    const result = await held(a, tripId, [4]);
    expect(result.expiresAt).toBe(seconds(at('05:00'), 180).toISOString());
    expect(looks(result)).toBe('free free free mine');
    expect(await view(a, tripId)).toMatchObject({ holdExpiresAt: result.expiresAt });
    const other = await view(b, tripId);
    expect(looks(other)).toBe('free free free held');
    expect(other.holdExpiresAt).toBeNull();
  });

  it('A-1, SEAT-4, SEAT-5: 100 человек на одно место, получил ровно один', async () => {
    const tripId = await newTrip();
    const people = Array.from({ length: 100 }, person);
    const replies = await Promise.all(people.map((who) => hold(who, tripId, [4])));
    expect(replies.filter(({ status }) => status === 200)).toHaveLength(1);
    const refused = replies.filter(({ status }) => status !== 200);
    expect(new Set(refused.map(code))).toEqual(new Set(['SEAT_TAKEN']));
    expect(refused[0]?.json).toMatchObject({
      details: { seats: [{ status: 'free' }, {}, {}, { seatNo: 4, status: 'held' }] },
    });
    const winner = await prisma.tripSeat.findMany({ where: { tripId, status: 'held' } });
    expect(winner.map(({ heldById }) => heldById)).toEqual([
      people[replies.findIndex(({ status }) => status === 200)]?.id,
    ]);
  });

  it('A-2, SEAT-6: встречные запросы на два места, оба или ни одного', async () => {
    const tripId = await newTrip();
    const pairs = [
      [2, 3],
      [3, 2],
      [3, 4],
      [4, 3],
    ];
    const replies = await Promise.all(
      Array.from({ length: 12 }, (_, i) => hold(person(), tripId, pairs[i % 4] ?? [])),
    );
    expect(replies.filter(({ status }) => status === 200)).toHaveLength(1);
    const seats = await prisma.tripSeat.findMany({ where: { tripId, status: 'held' } });
    expect(seats).toHaveLength(2);
    expect(new Set(seats.map(({ heldById }) => heldById)).size).toBe(1);
  });

  it('A-3: через seat_hold_sec место свободно, прежний человек его уже не займёт', async () => {
    const [a, b, tripId] = [person(), person(), await newTrip()];
    await held(a, tripId, [4]);
    server.clock.set(seconds(at('05:00'), 179));
    expect(code(await hold(b, tripId, [4]))).toBe('SEAT_TAKEN');
    server.clock.set(seconds(at('05:00'), 181));
    expect(looks(await view(b, tripId))).toBe('free free free free');
    expect(code(await take(a, tripId, [4]))).toBe('HOLD_EXPIRED');
    await held(b, tripId, [4]);
    expect(code(await take(a, tripId, [4]))).toBe('SEAT_TAKEN');
  });

  it('отказ не отбирает прежний выбор', async () => {
    const [a, b, tripId] = [person(), person(), await newTrip()];
    await held(a, tripId, [1]);
    await held(b, tripId, [2]);
    expect(code(await hold(b, tripId, [1, 2]))).toBe('SEAT_TAKEN');
    expect(looks(await view(b, tripId))).toBe('held mine free free');
  });

  it('SEAT-14: новый выбор отпускает место в другой машине', async () => {
    const [a, first, second] = [person(), await newTrip(), await newTrip()];
    await held(a, first, [1, 2]);
    await held(a, second, [3]);
    expect(looks(await view(a, first))).toBe('free free free free');
    expect(looks(await view(a, second))).toBe('free free mine free');
  });

  it('SEAT-14: один человек сразу в пяти машинах, держит одну', async () => {
    const who = person();
    const tripIds = await Promise.all(Array.from({ length: 5 }, () => newTrip()));
    const replies = await Promise.all(tripIds.map((tripId) => hold(who, tripId, [1])));
    expect(replies.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200]);
    expect(await prisma.tripSeat.count({ where: { heldById: who.id } })).toBe(1);
  });

  it('отпустил: место свободно, чужое не тронуто, повтор не ошибка', async () => {
    const [a, b, tripId] = [person(), person(), await newTrip()];
    await held(a, tripId, [1]);
    await held(b, tripId, [2]);
    for (let i = 0; i < 2; i++)
      expect((await call(a, 'DELETE', `${tripId}/hold`)).status).toBe(204);
    expect(looks(await view(a, tripId))).toBe('free held free free');
  });

  it('неверные места и чужой адрес', async () => {
    const [a, tripId] = [person(), await newTrip()];
    for (const seats of [[], [5], [2, 2], ['1']])
      expect(code(await hold(a, tripId, seats as number[]))).toBe('VALIDATION');
    expect(code(await hold(a, randomUUID(), [1]))).toBe('NOT_FOUND');
    expect(code(await hold(a, 'нет', [1]))).toBe('VALIDATION');
    expect((await server.fetch(`/v1/trips/${tripId}`)).status).toBe(401);
    // id заглавными буквами это та же поездка
    await held(a, tripId.toUpperCase(), [1]);
  });
});

describe('закрепление', () => {
  it('SEAT-7, SEAT-10: два места не рядом можно, выбор закреплён, сумма верная', async () => {
    const [a, tripId] = [person(), await newTrip()];
    await held(a, tripId, [1, 3]);
    const result = await taken(a, tripId, [1, 3]);
    expect(result).toMatchObject({ status: 'searching', price: 32000 });
    expect(looks(result.trip)).toBe('mine free mine free');
    expect(result.trip).toMatchObject({ holdExpiresAt: null, version: 1 });
    const request = await prisma.request.findUniqueOrThrow({
      where: { id: result.requestId },
      include: { seats: true },
    });
    expect(request).toMatchObject({
      riderName: a.name,
      riderPhone: a.phone,
      isForOther: false,
      seatsCount: 2,
      wantedAt: at('10:00'),
      windowStart: at('09:00'),
      windowEnd: at('11:00'),
      confirmedAt: null,
      isUrgent: false,
    });
    expect(request.seats.every(({ isLocked }) => isLocked)).toBe(true);
  });

  it('без выбора занять нельзя, лишнее удержанное место отпускаем', async () => {
    const [a, tripId] = [person(), await newTrip()];
    expect(code(await take(a, tripId, [1]))).toBe('HOLD_EXPIRED');
    await held(a, tripId, [1, 2]);
    expect(code(await take(a, tripId, [1, 3]))).toBe('HOLD_EXPIRED');
    expect(looks((await taken(a, tripId, [1])).trip)).toBe('mine free free free');
  });

  it('повтор с тем же ключом: тот же ответ, вторая заявка не создана', async () => {
    const [a, tripId, key] = [person(), await newTrip(), randomUUID()];
    await held(a, tripId, [2]);
    const [first, second] = await Promise.all([
      taken(a, tripId, [2], {}, key),
      taken(a, tripId, [2], {}, key),
    ]);
    expect(second).toEqual(first);
    expect(await prisma.request.count({ where: { userId: a.id } })).toBe(1);
    const noKey = await call(a, 'POST', `${tripId}/take`, { seats: [2] });
    expect(code(noKey)).toBe('VALIDATION');
  });

  it('четверо занимают места сразу: машина полная, время назначено, пятому TRIP_FULL', async () => {
    const tripId = await newTrip();
    const people = [person(), person(), person(), person()];
    await Promise.all(people.map((who, i) => sit(who, tripId, [i + 1])));
    const late = person();
    expect(await view(late, tripId)).toMatchObject({
      status: 'full',
      departsAt: at('10:00').toISOString(),
      arriveBy: at('09:50').toISOString(),
      version: 4,
    });
    const refused = await hold(late, tripId, [1]);
    expect(code(refused)).toBe('TRIP_FULL');
  });

  it('A-17, SEAT-12: в ответах нет имён, телефонов и id попутчиков', async () => {
    const [a, b, c, tripId] = [person(), person(), person(), await newTrip()];
    const rider = { name: 'Гулнора', phone: '+992000009999' };
    await sit(a, tripId, [1], { rider });
    await held(b, tripId, [2]);
    const replies = [
      await call(c, 'GET', tripId),
      await hold(c, tripId, [1]),
      await hold(c, tripId, [3]),
      await take(c, tripId, [3]),
    ];
    expect(replies.map(({ status }) => status)).toEqual([200, 409, 200, 200]);
    for (const { text } of replies)
      for (const secret of [a.id, a.name, a.phone, b.id, b.name, b.phone, ...Object.values(rider)])
        expect(text).not.toContain(secret);
    expect((await view(c, tripId)).seats[0]).toEqual({
      seatNo: 1,
      status: 'taken',
      price: 17000,
      wantedTime: '10:00',
    });
  });

  it('SEAT-11: заказ другому, ему записана SMS', async () => {
    const [a, tripId] = [person(), await newTrip()];
    const rider = { name: ' Гулнора ', phone: '+992000009998' };
    await held(a, tripId, [2]);
    expect(code(await take(a, tripId, [2], { rider: { name: 'Гулнора' } }))).toBe('VALIDATION');
    const { requestId } = await taken(a, tripId, [2], { rider });
    expect(await prisma.request.findUnique({ where: { id: requestId } })).toMatchObject({
      userId: a.id,
      isForOther: true,
      riderName: 'Гулнора',
      riderPhone: rider.phone,
    });
    expect(await prisma.notification.findMany({ where: { phone: rider.phone } })).toMatchObject([
      { type: 'rider_booked', channel: 'sms', status: 'pending', params: { requestId } },
    ]);
  });

  it('PRICE-7: цена та, что была при выборе места', async () => {
    const [a, b, tripId] = [person(), person(), await newTrip()];
    await held(a, tripId, [2]);
    const setPrice = (priceBack: number) =>
      prisma.route.update({ where: { id: routeId }, data: { priceBack } });
    await setPrice(16000);
    try {
      expect((await view(b, tripId)).seats.map(({ price }) => price)).toEqual([
        17000, 15000, 16000, 16000,
      ]);
      // добавил второе место: у первого цена прежняя
      expect((await held(a, tripId, [2, 3])).seats[1]?.price).toBe(15000);
      await held(a, tripId, [2]);
      const { requestId, price } = await taken(a, tripId, [2]);
      expect(price).toBe(15000);
      const request = await prisma.request.findUniqueOrThrow({ where: { id: requestId } });
      expect(request.priceBack).toBe(15000);
    } finally {
      await setPrice(15000);
    }
  });
});

describe('время', () => {
  it('TIME-6: сам выбрал машину не в своё время, значит согласен', async () => {
    const [a, tripId] = [person(), await newTrip({ departs: '14:00' })];
    const extra = { seenTime: span('14:00') };
    const { requestId, status, trip } = await sit(a, tripId, [2], extra);
    expect(status).toBe('driver_found');
    expect(trip.departsAt).toBe(at('14:00').toISOString());
    expect(trip.driver).toMatchObject({ rating: null });
    expect(await prisma.request.findUnique({ where: { id: requestId } })).toMatchObject({
      wantedAt: at('10:00'),
      windowStart: at('14:00'),
      windowEnd: at('14:00'),
    });
  });

  it('TIME-12: время изменилось и не подходит, спрашиваем ещё раз, место держится', async () => {
    const [a, b, tripId] = [person(), person(), await newTrip()];
    const search = { time: '08:00', shift: 'exact' };
    await held(a, tripId, [2]);
    await sit(b, tripId, [1], { search: { time: '11:00', shift: 'min30' } });
    const refused = await take(a, tripId, [2], { search, seenTime: span('08:00', '10:00') });
    expect(code(refused)).toBe('TRIP_TIME_CHANGED');
    expect(refused.json).toMatchObject({
      details: { window: span('10:30', '11:30'), departsAt: null },
    });
    expect(looks(await view(a, tripId))).toBe('taken mine free free');
    // увидел новое время и согласился
    const { trip } = await taken(a, tripId, [2], { search, seenTime: span('10:30', '11:30') });
    expect(trip.window).toEqual(span('10:30', '11:30'));
  });

  it('TIME-4: время изменилось, но подходит, не спрашиваем', async () => {
    const [a, b, tripId] = [person(), person(), await newTrip()];
    await held(a, tripId, [2]);
    await sit(b, tripId, [1], { search: { time: '10:30', shift: 'min30' } });
    expect((await taken(a, tripId, [2])).trip.window).toEqual(span('10:00', '11:00'));
  });

  it('CONF-5: до выезда мало времени, занял место и значит подтвердил', async () => {
    const tripId = await newTrip({ departs: '09:00' });
    server.clock.set(at('07:30'));
    const { requestId, status } = await sit(person(), tripId, [2], {
      search: undefined,
      seenTime: span('09:00'),
    });
    expect(status).toBe('confirmed');
    expect(await prisma.request.findUnique({ where: { id: requestId } })).toMatchObject({
      isUrgent: true,
      confirmedAt: at('07:30'),
      wantedAt: at('09:00'),
    });
  });

  it('CONF-5: последнее место назначило близкое время', async () => {
    const tripId = await newTrip({ start: '06:00', end: '06:40' });
    const { requestId } = await sit(person(), tripId, [1, 2, 3, 4], {
      search: { time: '06:30', shift: 'min30' },
    });
    expect(await prisma.request.findUnique({ where: { id: requestId } })).toMatchObject({
      confirmedAt: at('05:00'),
    });
  });

  it('SEAT-15: посадка открыта, время вышло или группа уже не успеет: сесть нельзя', async () => {
    const who = person();
    const boarding = await newTrip({ departs: '09:00' });
    await held(who, boarding, [1]);
    await prisma.trip.update({ where: { id: boarding }, data: { status: 'boarding' } });
    expect(code(await take(who, boarding, [1]))).toBe('TRIP_CLOSED');
    expect(code(await call(person(), 'GET', boarding))).toBe('NOT_FOUND');

    const [gone, late] = [await newTrip({ departs: '09:00' }), await newTrip({ end: '09:20' })];
    server.clock.set(at('09:00'));
    for (const tripId of [gone, late])
      expect(code(await hold(who, tripId, [1]))).toBe('TRIP_CLOSED');
  });

  it('водитель не садится пассажиром в свою машину', async () => {
    const owner = await signIn(id(6, 1), 'Фаррух', '+992000000001');
    expect(code(await hold(owner, await newTrip({ departs: '09:00' }), [1]))).toBe('FORBIDDEN');
  });

  it('TIME-9: свои заявки не пересекаются, другому можно, всего не больше трёх', async () => {
    const [a, tripId] = [person(), await newTrip()];
    await sit(a, tripId, [1]);
    await held(a, tripId, [2]);
    const refused = await take(a, tripId, [2]);
    expect(code(refused)).toBe('TIME_CONFLICT');
    expect(refused.json).toMatchObject({ details: { busy: span('09:00', '11:00') } });
    await taken(a, tripId, [2], { rider: { name: 'Гулнора', phone: '+992000009997' } });
    await sit(a, await newTrip({ start: '13:00', end: '15:00' }), [1], {
      search: { time: '14:00', shift: 'exact' },
    });
    await held(a, tripId, [3]);
    expect(code(await take(a, tripId, [3]))).toBe('TOO_MANY_REQUESTS_ACTIVE');
  });

  it('TIME-9: две заявки сразу в разных машинах, проходит одна', async () => {
    const [a, first, second] = [person(), await newTrip(), await newTrip()];
    await held(a, first, [1]);
    // второе удержание вручную: обычно SEAT-14 этого не допускает
    await prisma.tripSeat.update({
      where: { tripId_seatNo: { tripId: second, seatNo: 1 } },
      data: { status: 'held', heldById: a.id, holdExpiresAt: at('06:00') },
    });
    const replies = await Promise.all([take(a, first, [1]), take(a, second, [1])]);
    expect(replies.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(await prisma.request.count({ where: { userId: a.id } })).toBe(1);
  });
});
