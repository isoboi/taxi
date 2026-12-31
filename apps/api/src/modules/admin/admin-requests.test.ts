import { randomUUID } from 'node:crypto';
import {
  apiErrorSchema,
  holdResultSchema,
  requestViewSchema,
  staffRequestResultSchema,
  staffSearchResultSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { id, routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp, testEnv } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { call, createPeople } from '../../../test/people.js';
import { type AdminReply, askAdmin, signInStaff, type Worker } from '../../../test/staff.js';
import { lockDay } from '../../common/locks.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { TripsService } from '../trips/trips.service.js';

const NOW = new Date('2030-01-10T12:00:00+05:00');
const routeId = routes[0]?.id ?? '';

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let zarina: Worker;
let farruh: Worker;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: NOW });
  // каждому тесту свой день, двух недель не хватает
  await prisma.setting.update({ where: { key: 'booking_days_ahead' }, data: { value: 30 } });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(NOW);
  people = await createPeople(server, prisma, 40);
  zarina = await signInStaff(server, prisma, 'dispatcher');
  farruh = await signInStaff(server, prisma, 'admin');
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});

// у каждого теста свой день: поездки соседних тестов не мешают
let day = 10;
let date = '';
const at = (time: string) => new Date(`${date}T${time}:00+05:00`);
const span = (start: string, end = start) => ({
  start: at(start).toISOString(),
  end: at(end).toISOString(),
});
beforeEach(() => {
  server.clock.set(NOW);
  date = `2030-01-${++day}`;
});

let phones = 0;
const stranger = (name = 'Бобо Карим') => ({
  name,
  phone: `+99291${String(++phones).padStart(7, '0')}`,
});
const send = (who: Worker, method: string, path: string, body?: object, key?: string) =>
  askAdmin(server, who.cookie, method, path, body, {
    Origin: testEnv.ADMIN_URL,
    ...(key && { 'Idempotency-Key': key }),
  });
const ok = ({ status, json }: AdminReply): unknown => {
  expect({ status, json }).toMatchObject({ status: 200 });
  return json;
};
const code = ({ json }: { json: unknown }) => apiErrorSchema.parse(json).code;

async function newTrip(extra: { start?: string; end?: string; departs?: string } = {}) {
  const { start = '08:00', end = '12:00', departs } = extra;
  const trip = await prisma.$transaction(async (tx) => {
    await lockDay(tx, routeId, date);
    return server.app
      .get(TripsService)
      .create(
        tx,
        { routeId, day: date, windowStart: at(start), windowEnd: at(end), isDriverCar: !!departs },
        { type: 'created', actor: 'system' },
      );
  });
  if (departs)
    await prisma.trip.update({
      where: { id: trip.id },
      data: {
        driverId: id(8, 1),
        vehicleId: id(9, 1),
        commissionRate: 0,
        status: 'assigned',
        departsAt: at(departs),
      },
    });
  return trip.id;
}
const search = async (who: Worker, extra: object = {}) =>
  staffSearchResultSchema.parse(
    ok(
      await send(who, 'POST', '/requests/search', {
        routeId,
        date,
        time: '10:00',
        shift: 'min60',
        seats: 1,
        ...extra,
      }),
    ),
  );
const hold = (who: Worker, tripId: string, seats: number[]) =>
  send(who, 'POST', `/trips/${tripId}/hold`, { seats });
const book = (who: Worker, tripId: string, seats: number[], extra: object = {}, key?: string) =>
  send(
    who,
    'POST',
    '/requests',
    {
      car: 'trip',
      tripId,
      seats,
      search: { time: '10:00', shift: 'min60' },
      seenTime: span('08:00', '12:00'),
      rider: stranger(),
      ...extra,
    },
    key ?? randomUUID(),
  );
const newCar = (who: Worker, extra: object = {}) =>
  send(
    who,
    'POST',
    '/requests',
    {
      car: 'new',
      routeId,
      date,
      time: '10:00',
      shift: 'min60',
      seatsCount: 1,
      seatWish: 'any',
      rider: stranger(),
      ...extra,
    },
    randomUUID(),
  );
const booked = (reply: AdminReply) => staffRequestResultSchema.parse(ok(reply));
const request = (requestId: string) =>
  prisma.request.findUniqueOrThrow({ where: { id: requestId }, include: { seats: true } });
const sms = (requestId: string) =>
  prisma.notification.findMany({
    where: { channel: 'sms', params: { path: ['requestId'], equals: requestId } },
    orderBy: { type: 'asc' },
  });
/** Пассажир из приложения выбирает место в той же машине. */
const pick = async (tripId: string, seats: number[], who = people.next()) => ({
  who,
  reply: await call(server, who, 'POST', `/trips/${tripId}/hold`, { seats }),
});
const restrict = async (userId: string, requestId: string, tripId: string) => {
  const limit = await prisma.setting.findUniqueOrThrow({ where: { key: 'noshow_limit' } });
  await prisma.noShow.createMany({
    data: Array.from({ length: Number(limit.value) }, () => ({
      userId,
      requestId,
      tripId,
      isLateCancel: true,
      createdAt: NOW,
    })),
  });
};

describe('запись в выбранную машину', () => {
  it('CALL-1: человек без аккаунта: место за ним, SMS уходит, в журнале нет имени и телефона', async () => {
    const tripId = await newTrip();
    const rider = stranger('Бобо Карим');
    ok(await hold(zarina, tripId, [2]));
    const result = booked(await book(zarina, tripId, [2], { rider }));
    expect(result).toMatchObject({ tripId, seats: [2], price: 15000, people: 1 });

    expect(await request(result.requestId)).toMatchObject({
      userId: null,
      createdByStaffId: zarina.id,
      riderName: rider.name,
      riderPhone: rider.phone,
      isForOther: false,
      seats: [{ seatNo: 2, status: 'taken', isLocked: true, heldByStaffId: null }],
    });
    expect(await sms(result.requestId)).toMatchObject([
      { type: 'rider_booked', phone: rider.phone, language: 'ru', userId: null },
    ]);
    const audit = await prisma.auditLog.findMany({ where: { entityId: result.requestId } });
    expect(audit).toMatchObject([{ action: 'request.create', staffId: zarina.id }]);
    expect(JSON.stringify(audit[0]?.after)).not.toMatch(/Карим|\+992/);
    const events = await prisma.tripEvent.findMany({ where: { tripId, type: 'joined' } });
    expect(events).toMatchObject([{ actor: `staff:${zarina.id}` }]);
  });

  it('CALL-1: у телефона есть аккаунт: заявка в приложении и SMS на его языке', async () => {
    const tripId = await newTrip();
    const who = people.next();
    await prisma.user.update({ where: { id: who.id }, data: { language: 'tg' } });
    ok(await hold(zarina, tripId, [3]));
    const rider = { name: 'Как назвался', phone: who.phone };
    const { requestId } = booked(await book(zarina, tripId, [3], { rider }));
    const mine = await call(server, who, 'GET', `/requests/${requestId}`);
    expect(requestViewSchema.parse(mine.json)).toMatchObject({ seats: [3], rider: null });
    expect(await sms(requestId)).toMatchObject([{ type: 'rider_booked', language: 'tg' }]);
  });

  it('машина с водителем: приходят и запись, и машина', async () => {
    const tripId = await newTrip({ departs: '10:00' });
    ok(await hold(zarina, tripId, [1]));
    const seenTime = span('10:00');
    const result = booked(await book(zarina, tripId, [1], { seenTime }));
    expect(result).toMatchObject({ price: 17000, departsAt: at('10:00').toISOString() });
    expect((await sms(result.requestId)).map(({ type }) => type)).toEqual([
      'driver_found',
      'rider_booked',
    ]);
  });

  it('повторное нажатие: та же заявка, второй SMS нет', async () => {
    const tripId = await newTrip();
    ok(await hold(zarina, tripId, [2]));
    const [key, rider] = [randomUUID(), stranger()];
    const first = booked(await book(zarina, tripId, [2], { rider }, key));
    expect(booked(await book(zarina, tripId, [2], { rider }, key))).toEqual(first);
    expect(await prisma.request.count({ where: { tripId } })).toBe(1);
    expect(await sms(first.requestId)).toHaveLength(1);
  });

  it('водителя не записать пассажиром в его же машину', async () => {
    const tripId = await newTrip({ departs: '10:00' });
    const driver = await prisma.driver.findUniqueOrThrow({
      where: { id: id(8, 1) },
      include: { user: true },
    });
    ok(await hold(zarina, tripId, [2]));
    const rider = { name: 'Водитель', phone: driver.user.phone };
    expect(code(await book(zarina, tripId, [2], { rider, seenTime: span('10:00') }))).toBe(
      'FORBIDDEN',
    );
  });
});

describe('кто первый, того и место', () => {
  it('SEAT-4: два диспетчера и пассажир сразу, место у одного', async () => {
    for (let round = 0; round < 5; round++) {
      const tripId = await newTrip();
      const [a, b, c] = await Promise.all([
        hold(zarina, tripId, [2]),
        hold(farruh, tripId, [2]),
        pick(tripId, [2]),
      ]);
      const statuses = [a.status, b.status, c.reply.status].sort();
      expect(statuses).toEqual([200, 409, 409]);
      const [seat] = await prisma.tripSeat.findMany({ where: { tripId, status: 'held' } });
      expect(Number(!!seat?.heldById) + Number(!!seat?.heldByStaffId)).toBe(1);
      await send(zarina, 'DELETE', `/trips/${tripId}/hold`);
      await send(farruh, 'DELETE', `/trips/${tripId}/hold`);
    }
  });

  it('SEAT-2: место диспетчера видно пассажиру как «выбирают», отпустил: свободно', async () => {
    const tripId = await newTrip();
    const held = holdResultSchema.parse(ok(await hold(zarina, tripId, [2, 3])));
    expect(held.seats.filter(({ status }) => status === 'mine')).toHaveLength(2);
    const { who, reply } = await pick(tripId, [2]);
    expect(code(reply)).toBe('SEAT_TAKEN');
    expect(code(await book(farruh, tripId, [2]))).toBe('SEAT_TAKEN');
    expect((await send(zarina, 'DELETE', `/trips/${tripId}/hold`)).status).toBe(204);
    expect((await pick(tripId, [2], who)).reply.status).toBe(200);
    // чужое удержание диспетчер не снимет
    await send(zarina, 'DELETE', `/trips/${tripId}/hold`);
    expect(await prisma.tripSeat.count({ where: { tripId, heldById: who.id } })).toBe(1);
  });

  it('SEAT-14: новый выбор в другой машине отпускает прежний', async () => {
    const [one, two] = [await newTrip(), await newTrip()];
    ok(await hold(zarina, one, [2]));
    ok(await hold(zarina, two, [3]));
    expect(await prisma.tripSeat.findMany({ where: { heldByStaffId: zarina.id } })).toMatchObject([
      { tripId: two, seatNo: 3 },
    ]);
  });

  it('время удержания вышло: HOLD_EXPIRED, заявки нет', async () => {
    const tripId = await newTrip();
    const { expiresAt } = holdResultSchema.parse(ok(await hold(zarina, tripId, [2])));
    server.clock.set(new Date(new Date(expiresAt).getTime() + 1000));
    expect(code(await book(zarina, tripId, [2]))).toBe('HOLD_EXPIRED');
    expect(await prisma.request.count({ where: { tripId } })).toBe(0);
  });
});

describe('ограничения', () => {
  it('CALL-2: неявки диспетчеру не мешают, но он о них знает', async () => {
    const who = people.next();
    const rider = { name: who.name, phone: who.phone };
    const past = booked(await newCar(zarina, { rider }));
    await restrict(who.id, past.requestId, past.tripId);
    const { passenger } = await search(zarina, { phone: who.phone });
    expect(passenger).toMatchObject({ name: who.name });
    expect(passenger?.restrictedUntil).toBe(
      new Date(NOW.getTime() + 30 * 24 * 3_600_000).toISOString(),
    );

    date = `2030-01-${++day}`;
    const tripId = await newTrip();
    const inApp = await call(server, who, 'POST', `/trips/${tripId}/hold`, { seats: [1] });
    expect(inApp.status).toBe(200);
    const body = { seats: [1], seenTime: span('08:00', '12:00') };
    const reply = await call(server, who, 'POST', `/trips/${tripId}/take`, body, randomUUID());
    expect(code(reply)).toBe('PASSENGER_RESTRICTED');
    ok(await hold(zarina, tripId, [2]));
    booked(await book(zarina, tripId, [2], { rider }));
  });

  it('CALL-3: две поездки на одно время нельзя и без аккаунта', async () => {
    const rider = stranger();
    booked(await newCar(zarina, { rider }));
    expect(code(await newCar(zarina, { rider, time: '10:30' }))).toBe('TIME_CONFLICT');
    booked(await newCar(zarina, { rider, time: '18:00' }));
    booked(await newCar(zarina, { rider, time: '14:00' }));
    expect(code(await newCar(zarina, { rider, time: '06:00' }))).toBe('TOO_MANY_REQUESTS_ACTIVE');
  });

  it('CALL-3: два диспетчера сразу записывают один телефон: заявка одна', async () => {
    const rider = stranger();
    const replies = await Promise.all([
      newCar(zarina, { rider }),
      newCar(farruh, { rider, routeId: routes[1]?.id }),
    ]);
    expect(replies.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(await prisma.request.count({ where: { riderPhone: rider.phone } })).toBe(1);
  });
});

describe('поиск и новая машина', () => {
  it('имена видны сотруднику, пассажиру нет, более поздние отдельно', async () => {
    const tripId = await newTrip();
    ok(await hold(zarina, tripId, [2, 3]));
    booked(await book(zarina, tripId, [2, 3], { rider: stranger('Мадина Каримова') }));
    const evening = await newTrip({ start: '17:00', end: '18:00' });
    const found = await search(zarina);
    expect(found.items).toMatchObject([
      { id: tripId, people: 2, riders: [{ name: 'Мадина Каримова', seats: [2, 3] }] },
    ]);
    expect(found.later.map(({ id }) => id)).toEqual([evening]);
    expect(found.passenger).toBeNull();
    expect((await search(zarina, { seats: 3 })).items).toEqual([]);

    const params = new URLSearchParams({
      routeId,
      date,
      time: '10:00',
      shift: 'min60',
      seats: '1',
    });
    const app = await call(server, people.next(), 'GET', `/trips/search?${params}`);
    expect(app.status).toBe(200);
    expect(app.text).toContain(tripId);
    expect(app.text).not.toContain('Мадина');
  });

  it('SEAT-8: «Новая машина» садит в подходящую группу, а нет её: создаёт', async () => {
    const first = booked(await newCar(zarina));
    expect(first).toMatchObject({ people: 1, status: 'searching', departsAt: null });
    const second = booked(await newCar(farruh, { time: '10:30' }));
    expect(second).toMatchObject({ tripId: first.tripId, people: 2, status: 'grouped' });
    expect(await sms(second.requestId)).toMatchObject([{ type: 'rider_booked' }]);
    const whole = booked(await newCar(zarina, { seatsCount: 4, seatWish: 'whole_car' }));
    expect(whole).toMatchObject({ seats: [1, 2, 3, 4], price: 62000, people: 4 });
  });

  it('неверные данные: чужой телефон, прошедший день, четыре места без «вся машина»', async () => {
    expect((await newCar(zarina, { rider: { name: 'А', phone: '900000000' } })).status).toBe(400);
    expect((await newCar(zarina, { date: '2030-01-09' })).status).toBe(400);
    expect((await newCar(zarina, { seatsCount: 4 })).status).toBe(400);
    expect((await newCar(zarina, { routeId: randomUUID() })).status).toBe(404);
    expect((await hold(zarina, randomUUID(), [1])).status).toBe(404);
  });
});
