import { randomUUID } from 'node:crypto';
import {
  addDays,
  adminDriversPageSchema,
  apiErrorSchema,
  complaintEntrySchema,
  complaintPageSchema,
  complaintSentSchema,
  driverTripSchema,
  requestViewSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { createDriver } from '../../../test/drivers.js';
import { call, createPeople, type Person, type Reply } from '../../../test/people.js';
import { askAdmin, signInStaff, type Worker } from '../../../test/staff.js';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';

const TODAY = '2030-01-10';
const NOON = new Date(`${TODAY}T12:00:00+05:00`);
const HOUR = 3600_000;

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let zarina: Worker;
let farruh: Worker;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: false, now: NOON });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 90);
  zarina = await signInStaff(server, prisma, 'dispatcher');
  farruh = await signInStaff(server, prisma, 'dispatcher');
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});

let day = 0;
let end = NOON;
beforeEach(() => {
  server.clock.set(NOON);
  end = new Date(`${addDays(TODAY, (++day % 13) + 1)}T15:00:00+05:00`);
});
const afterEnd = (hours: number) => server.clock.set(new Date(end.getTime() + hours * HOUR));
const code = ({ json }: Reply) => apiErrorSchema.parse(json).code;

/** Завершённая поездка на трёх пассажиров, час назад. */
async function ride(data: Prisma.TripUncheckedUpdateInput = {}, driver?: Person) {
  server.clock.set(NOON);
  const riders: { who: Person; id: string }[] = [];
  for (let i = 0; i < 3; i++) {
    const who = people.next();
    const body = {
      routeId: routes[0]?.id ?? '',
      date: addDays(TODAY, (day % 13) + 1),
      time: '09:00',
      shift: 'exact',
      seatsCount: 1,
      seatWish: 'any',
      isUrgent: false,
    };
    const reply = await call(server, who, 'POST', '/requests', body, randomUUID());
    riders.push({ who, id: requestViewSchema.parse(reply.json).id });
  }
  const [first, second, third] = riders;
  if (!first || !second || !third) throw new Error('нет людей');
  const { tripId } = await prisma.request.findUniqueOrThrow({ where: { id: first.id } });
  if (!tripId) throw new Error('нет поездки');
  const who = driver ?? (await createDriver(prisma, people.next(), NOON));
  const row = await prisma.driver.findUniqueOrThrow({
    where: { userId: who.id },
    include: { vehicles: true },
  });
  await prisma.trip.update({
    where: { id: tripId },
    data: {
      driverId: row.id,
      vehicleId: row.vehicles[0]?.id ?? '',
      departsAt: new Date(end.getTime() - 6 * HOUR),
      commissionRate: 0,
      status: 'completed',
      completedAt: end,
      ...data,
    },
  });
  await prisma.request.updateMany({ where: { tripId }, data: { status: 'completed' } });
  afterEnd(1);
  const rate = (person: Person, stars: number, extra: object = {}) =>
    call(server, person, 'POST', `/trips/${tripId}/reviews`, { stars, ...extra });
  const rateRiders = (body: object, person: Person = who) =>
    call(server, person, 'POST', `/driver/trips/${tripId}/reviews`, body);
  return {
    tripId,
    driver: who,
    driverId: row.id,
    first,
    second,
    third,
    rate,
    rateRiders,
    canReview: async (one: { who: Person; id: string }) =>
      requestViewSchema.parse((await call(server, one.who, 'GET', `/requests/${one.id}`)).json)
        .canReview,
    driverSees: async () =>
      driverTripSchema
        .parse((await call(server, who, 'GET', `/driver/trips/${tripId}`)).json)
        .riders.flatMap(({ requestId, canReview }) => (canReview ? [requestId] : []))
        .sort(),
    driverRow: () => prisma.driver.findUniqueOrThrow({ where: { id: row.id } }),
  };
}
const user = (who: Person) => prisma.user.findUniqueOrThrow({ where: { id: who.id } });
const status = (id: string, value: 'no_show' | 'cancelled_by_passenger' | 'onboard') =>
  prisma.request.update({ where: { id }, data: { status: value } });

describe('пассажир оценивает водителя', () => {
  it('REV-1, REV-5: рейтинг сразу средний, вторая оценка первую не меняет', async () => {
    const { rate, first, second, driverRow, canReview, tripId } = await ride();
    expect(await canReview(first)).toBe(true);
    const extra = { tags: ['polite', 'polite', 'on_time'], comment: '  Спасибо ' };
    expect((await rate(first.who, 5, extra)).status).toBe(204);
    expect(await canReview(first)).toBe(false);
    expect((await rate(first.who, 1)).status).toBe(204);
    expect((await rate(second.who, 4)).status).toBe(204);
    const row = await driverRow();
    expect([row.rating?.toNumber(), row.reviews]).toEqual([4.5, 2]);
    expect(
      await prisma.review.findFirst({ where: { tripId, authorId: first.who.id } }),
    ).toMatchObject({ stars: 5, tags: ['polite', 'on_time'], comment: 'Спасибо' });
  });

  it('трое оценили сразу: ни одна оценка не потерялась', async () => {
    const { rate, first, second, third, driverRow } = await ride();
    const replies = await Promise.all([
      rate(first.who, 5),
      rate(second.who, 4),
      rate(third.who, 4),
      rate(third.who, 4),
    ]);
    expect(replies.map((one) => one.status)).toEqual([204, 204, 204, 204]);
    const row = await driverRow();
    expect([row.rating?.toNumber(), row.reviews]).toEqual([4.33, 3]);
  });

  it('REV-1: 7 дней после завершения, раньше и позже нельзя', async () => {
    const { rate, first, second, tripId, canReview } = await ride();
    afterEnd(7 * 24 - 0.01);
    expect((await rate(first.who, 5)).status).toBe(204);
    expect(await canReview(second)).toBe(true);
    afterEnd(7 * 24);
    expect(await canReview(second)).toBe(false);
    expect(code(await rate(second.who, 5))).toBe('TRIP_CLOSED');
    const moving = { status: 'in_progress', completedAt: null } as const;
    await prisma.trip.update({ where: { id: tripId }, data: moving });
    expect(code(await rate(second.who, 5))).toBe('TRIP_CHANGED');
    for (const stars of [0, 6, 4.5]) expect((await rate(second.who, stars)).status).toBe(400);
    expect((await rate(second.who, 5, { tags: ['плохая'] })).status).toBe(400);
  });

  it('REV-5: не пришедший, отменивший, чужой и сам водитель не оценивают', async () => {
    const { rate, first, second, driver, canReview } = await ride();
    await status(first.id, 'no_show');
    await status(second.id, 'cancelled_by_passenger');
    expect(await canReview(first)).toBe(false);
    for (const who of [first.who, second.who, driver, people.next()])
      expect(code(await rate(who, 1))).toBe('NOT_FOUND');
  });
});

describe('водитель оценивает пассажиров', () => {
  it('REV-4: «Всё хорошо» ставит всем 5, не пришедшему ничего', async () => {
    const { rateRiders, driverSees, first, second, third } = await ride();
    await status(third.id, 'no_show');
    expect(await driverSees()).toEqual([first.id, second.id].sort());
    expect((await rateRiders({ allGood: true })).status).toBe(204);
    expect((await rateRiders({ allGood: true })).status).toBe(204);
    expect(await driverSees()).toEqual([]);
    for (const { who } of [first, second]) {
      const row = await user(who);
      expect([row.passengerRating?.toNumber(), row.passengerReviews]).toEqual([5, 1]);
    }
    expect((await user(third.who)).passengerReviews).toBe(0);
  });

  it('REV-4: «Была проблема»: у каждого своя оценка, рейтинги водителя и пассажира раздельно', async () => {
    const one = await ride();
    const { first, second, third } = one;
    // пассажир сам водитель, и как водителя его уже оценили
    const asDriver = await createDriver(prisma, first.who, NOON);
    await prisma.driver.update({
      where: { id: asDriver.driverId },
      data: { rating: 4.9, reviews: 9 },
    });
    const riders = [
      { requestId: first.id, stars: 2, comment: 'Опоздал' },
      { requestId: second.id, stars: 4 },
    ];
    const foreign = { requestId: randomUUID(), stars: 1 };
    expect(code(await one.rateRiders({ riders: [...riders, foreign] }))).toBe('NOT_FOUND');
    expect((await user(first.who)).passengerReviews).toBe(0);
    expect((await one.rateRiders({ riders })).status).toBe(204);
    expect((await user(first.who)).passengerRating?.toNumber()).toBe(2);
    expect((await user(third.who)).passengerRating).toBeNull();
    const row = await prisma.driver.findUniqueOrThrow({ where: { id: asDriver.driverId } });
    expect([row.rating?.toNumber(), row.reviews]).toEqual([4.9, 9]);
    expect(code(await one.rateRiders({ allGood: true }, first.who))).toBe('NOT_FOUND');
    expect((await one.rateRiders({})).status).toBe(400);
  });

  it('REV-5: записанного по звонку без аккаунта оценить нельзя, остальных можно', async () => {
    const { rateRiders, driverSees, first, second, third } = await ride();
    await prisma.request.update({
      where: { id: first.id },
      data: { userId: null, createdByStaffId: zarina.id },
    });
    expect(await driverSees()).toEqual([second.id, third.id].sort());
    const riders = [{ requestId: first.id, stars: 5 }];
    expect(code(await rateRiders({ riders }))).toBe('NOT_FOUND');
    expect((await rateRiders({ allGood: true })).status).toBe(204);
    expect((await user(second.who)).passengerReviews).toBe(1);
  });
});

it('REV-3: низкий рейтинг виден модератору, но не по одной-двум оценкам', async () => {
  const low = await ride();
  const few = await ride();
  const good = await ride();
  const set = (id: string, rating: number, reviews: number) =>
    prisma.driver.update({ where: { id }, data: { rating, reviews } });
  await set(low.driverId, 4.29, 5);
  await set(few.driverId, 1, 4);
  await set(good.driverId, 4.3, 50);
  const moderator = await signInStaff(server, prisma, 'moderator');
  const reply = await askAdmin(server, moderator.cookie, 'GET', '/drivers?status=low_rating');
  const { items } = adminDriversPageSchema.parse(reply.json);
  expect(items.map(({ id }) => id)).toEqual([low.driverId]);
  // автоматической блокировки нет
  expect(items[0]).toMatchObject({ status: 'approved', blockedUntil: null, closedBy: null });
});

describe('REV-6: жалобы', () => {
  const complain = (who: Person, tripId: string, text = 'Курил в машине') =>
    call(server, who, 'POST', `/trips/${tripId}/complaints`, { text });
  const ask = (who: Worker, method: string, path: string, body?: object) =>
    askAdmin(server, who.cookie, method, path, body);

  it('от водителя и пассажира, во время поездки и 7 дней после', async () => {
    const { tripId, first, second, third, driver } = await ride();
    await status(second.id, 'no_show');
    await status(third.id, 'cancelled_by_passenger');
    for (const who of [first.who, second.who, driver])
      expect((await complain(who, tripId)).status).toBe(200);
    for (const who of [third.who, people.next()])
      expect(code(await complain(who, tripId))).toBe('NOT_FOUND');
    expect((await complain(first.who, tripId, '  ')).status).toBe(400);
    afterEnd(7 * 24);
    expect(code(await complain(first.who, tripId))).toBe('TRIP_CLOSED');
    const at = (data: Prisma.TripUncheckedUpdateInput) =>
      prisma.trip.update({ where: { id: tripId }, data });
    await at({ status: 'confirmed', completedAt: null });
    expect((await complain(first.who, tripId, 'Не отвечает')).status).toBe(200);
    // отменена: 7 дней от времени выезда
    await at({ status: 'cancelled' });
    expect(code(await complain(first.who, tripId, 'Ещё'))).toBe('TRIP_CLOSED');
    await at({ status: 'gathering', driverId: null, vehicleId: null, commissionRate: null });
    expect(code(await complain(first.who, tripId, 'Ещё'))).toBe('TRIP_CHANGED');
  });

  it('взять, отпустить, решить с текстом. Повтор того же текста жалобу не задваивает', async () => {
    const { tripId, first, driver } = await ride();
    await prisma.complaint.deleteMany();
    const sent = await Promise.all([1, 2].map(() => complain(first.who, tripId)));
    const [id, again] = sent.map(({ json }) => complaintSentSchema.parse(json).id);
    expect(again).toBe(id);
    const path = `/complaints/${id}`;
    const change = async (who: Worker, body: object) =>
      complaintEntrySchema.parse((await ask(who, 'PATCH', path, body)).json);
    expect(await change(zarina, { status: 'in_work' })).toMatchObject({
      status: 'in_work',
      assignee: { id: zarina.id },
      text: 'Курил в машине',
      person: { name: first.who.name, phone: first.who.phone, isDriver: false },
      driver: { name: driver.name },
    });
    // взял первый, второй видит кто
    expect((await change(farruh, { status: 'in_work' })).assignee?.id).toBe(zarina.id);
    expect((await ask(farruh, 'PATCH', path, { status: 'open' })).status).toBe(403);
    expect((await change(zarina, { status: 'open' })).assignee).toBeNull();
    expect((await ask(farruh, 'PATCH', path, { status: 'resolved' })).status).toBe(400);
    const done = { status: 'resolved', resolution: 'Поговорили с водителем' };
    expect(await change(farruh, done)).toMatchObject({ ...done, assignee: { id: farruh.id } });
    expect(await change(zarina, { ...done, resolution: 'Другое' })).toMatchObject(done);
    expect((await ask(zarina, 'PATCH', path, { status: 'in_work' })).status).toBe(404);
    expect((await ask(zarina, 'PATCH', `/complaints/${randomUUID()}`, done)).status).toBe(404);

    const list = async (query: string) =>
      complaintPageSchema.parse((await ask(zarina, 'GET', `/complaints${query}`)).json).items;
    expect(await list('?status=open')).toEqual([]);
    expect(await list('?status=resolved')).toHaveLength(1);
    const log = await prisma.auditLog.findMany({
      where: { entity: 'Complaint', entityId: id ?? '' },
      orderBy: { id: 'asc' },
    });
    expect(log.map(({ action }) => action)).toEqual([
      'complaint.take',
      'complaint.release',
      'complaint.resolve',
    ]);
  });
});
