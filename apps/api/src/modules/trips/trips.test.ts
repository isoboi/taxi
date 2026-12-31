import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { id, routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { TestClock } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { LiveService } from '../../common/live.service.js';
import type { PrismaService } from '../../common/prisma.service.js';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { RequestStatus, TripStatus } from '../../generated/prisma/enums.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { lockDay, lockDriver, lockSeats, lockTrip } from '../../common/locks.js';
import { canMoveRequest, canMoveTrip } from './statuses.js';
import { type TripEventInput, TripsService } from './trips.service.js';

type Tx = Prisma.TransactionClient;

const DAY = '2030-01-15';
const at = (time: string) => new Date(`${DAY}T${time}:00+05:00`);
const routeId = routes[0]?.id ?? '';
const driver = {
  driverId: id(8, 1),
  vehicleId: id(9, 1),
  commissionRate: 0,
};
const event = (type: string): TripEventInput => ({ type, actor: 'system' });

const clock = new TestClock();
let prisma: PrismaClient;
let trips: TripsService;

beforeAll(async () => {
  ({ prisma } = await createDatabase());
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: new Date() });
  const db = prisma as PrismaService;
  const settings = new SettingsService(db);
  const live = new LiveService(db);
  const questions = new QuestionsService(db, clock, settings, live);
  trips = new TripsService(clock, settings, live, new NotificationsService(clock), questions);
});
afterAll(() => prisma.$disconnect());
beforeEach(() => clock.set(at('06:00')));

const newTrip = (extra = {}) =>
  prisma.$transaction(async (tx) => {
    await lockDay(tx, routeId, DAY);
    const window = { windowStart: at('04:00'), windowEnd: at('20:00') };
    return trips.create(tx, { routeId, day: DAY, ...window, ...extra }, event('created'));
  });

let people = 0;
/** Человек садится на свободные места: так же будет делать T-203. */
async function sit(tx: Tx, tripId: string, seats: number[], from = '08:00', to = '10:00') {
  const wantedAt = new Date((at(from).getTime() + at(to).getTime()) / 2);
  const request = await tx.request.create({
    data: {
      userId: id(7, (people++ % 20) + 1),
      routeId,
      serviceDate: new Date(DAY),
      wantedAt,
      shift: 'min60',
      windowStart: at(from),
      windowEnd: at(to),
      seatsCount: seats.length,
      seatWish: 'any',
      priceBack: 15000,
      priceFront: 17000,
      riderName: 'Тест',
      riderPhone: '+992000000101',
      tripId,
    },
  });
  await tx.tripSeat.updateMany({
    where: { tripId, seatNo: { in: seats }, status: 'free' },
    data: { status: 'taken', requestId: request.id },
  });
  return request.id;
}
const join = (tripId: string, seats: number[], from?: string, to?: string) =>
  prisma.$transaction(async (tx) => {
    await trips.lock(tx, tripId);
    const requestId = await sit(tx, tripId, seats, from, to);
    await trips.settle(tx, tripId, event('joined'));
    return requestId;
  });
const leave = (tripId: string, requestId: string) =>
  prisma.$transaction(async (tx) => {
    await trips.lock(tx, tripId);
    await tx.tripSeat.updateMany({
      where: { requestId },
      data: { status: 'free', requestId: null },
    });
    await trips.change(tx, {
      tripId,
      requests: [{ id: requestId, to: 'cancelled_by_passenger' }],
      event: event('cancelled'),
    });
    return trips.settle(tx, tripId, event('left'));
  });
const take = (tripId: string, departsAt = at('09:00'), to: TripStatus = 'assigned') =>
  prisma.$transaction(async (tx) => {
    await trips.lock(tx, tripId, driver);
    const set = { ...driver, departsAt, assignedAt: clock.now() };
    await trips.change(tx, { tripId, to, set, event: event('driver_took') });
    return trips.settle(tx, tripId, event('settled'));
  });
const release = (tripId: string) =>
  prisma.$transaction(async (tx) => {
    await trips.lock(tx, tripId, driver);
    return trips.settle(tx, tripId, event('driver_left'), { releaseDriver: true });
  });

const load = (tripId: string) =>
  prisma.trip.findUniqueOrThrow({
    where: { id: tripId },
    include: {
      seats: { orderBy: { seatNo: 'asc' } },
      requests: { orderBy: { id: 'asc' } },
      events: { orderBy: { id: 'asc' } },
    },
  });
const statuses = async (tripId: string) => {
  const trip = await load(tripId);
  return [trip.status, ...trip.requests.map(({ status }) => status)];
};

describe('новая поездка', () => {
  it('SEAT-1, PRICE-1: четыре свободных места с ценами маршрута и местами встречи', async () => {
    const trip = await load((await newTrip()).id);
    expect(trip.seats.map(({ seatNo, status, price }) => [seatNo, status, price])).toEqual([
      [1, 'free', 17000],
      [2, 'free', 15000],
      [3, 'free', 15000],
      [4, 'free', 15000],
    ]);
    expect(trip).toMatchObject({ status: 'gathering', fromPlaceId: id(2, 1), toPlaceId: id(2, 2) });
    expect(trip.events.map(({ type }) => type)).toEqual(['created']);
  });

  it('MEET-2: новое место встречи только у новых поездок', async () => {
    const old = await newTrip();
    const place = await prisma.meetingPlace.create({
      data: {
        cityId: routes[0]?.fromCityId ?? '',
        nameRu: 'Новое',
        nameTg: 'Нав',
        lat: 40,
        lng: 69,
        activeFrom: at('05:00'),
      },
    });
    expect((await newTrip()).fromPlaceId).toBe(place.id);
    expect((await load(old.id)).fromPlaceId).toBe(id(2, 1));
  });

  it('закрытый маршрут: поездку не создаём', async () => {
    await prisma.route.update({ where: { id: routeId }, data: { isActive: false } });
    await expect(newTrip()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await prisma.route.update({ where: { id: routeId }, data: { isActive: true } });
  });
});

describe('состав', () => {
  it('TIME-2, TIME-3: от первого до полной машины', async () => {
    const { id: tripId } = await newTrip();
    await join(tripId, [2], '08:00', '10:00');
    expect(await statuses(tripId)).toEqual(['gathering', 'searching']);

    await join(tripId, [1], '08:30', '10:30');
    expect(await statuses(tripId)).toEqual(['gathering', 'grouped', 'grouped']);
    expect(await load(tripId)).toMatchObject({
      windowStart: at('08:30'),
      windowEnd: at('10:00'),
      departsAt: null,
    });

    await join(tripId, [3, 4], '09:00', '11:00');
    expect(await load(tripId)).toMatchObject({
      status: 'full',
      windowStart: at('09:00'),
      windowEnd: at('10:00'),
      departsAt: at('09:30'),
      version: 3,
    });
  });

  it('ушёл один: общее время снова шире, последний ушёл: группа закрыта', async () => {
    const { id: tripId } = await newTrip();
    const first = await join(tripId, [2], '08:00', '10:00');
    const second = await join(tripId, [3], '09:00', '11:00');
    await leave(tripId, second);
    expect(await statuses(tripId)).toEqual(['gathering', 'searching', 'cancelled_by_passenger']);
    expect(await load(tripId)).toMatchObject({ windowStart: at('08:00'), windowEnd: at('10:00') });
    await leave(tripId, first);
    const trip = await load(tripId);
    expect(trip.status).toBe('cancelled');
    expect(trip.requests[0]?.cancelledAt).toEqual(clock.now());
  });

  it('TIME-11: из полной машины ушёл один, точное время остаётся', async () => {
    const { id: tripId } = await newTrip();
    const first = await join(tripId, [2, 3], '08:00', '10:00');
    await join(tripId, [1, 4], '08:00', '10:00');
    const { departsAt } = await load(tripId);
    expect(departsAt).toEqual(at('09:00'));
    await leave(tripId, first);
    expect(await load(tripId)).toMatchObject({ status: 'gathering', departsAt });
    // подсел человек с другим временем (TIME-6): выезд не переносим
    await join(tripId, [2, 3], '07:00', '08:30');
    expect(await load(tripId)).toMatchObject({ status: 'full', departsAt });
  });

  it('min_lead_min: времени уже не назначить, полной машину не называем', async () => {
    const { id: tripId } = await newTrip();
    clock.set(at('09:45'));
    await join(tripId, [1, 2, 3, 4], '08:00', '10:00');
    expect(await load(tripId)).toMatchObject({ status: 'gathering', departsAt: null });
  });

  it('люди без общего времени: ничего не сохраняется', async () => {
    const { id: tripId } = await newTrip();
    await join(tripId, [2], '08:00', '10:00');
    await expect(join(tripId, [3], '11:00', '12:00')).rejects.toThrow('общего времени');
    const trip = await load(tripId);
    expect(trip).toMatchObject({ version: 1, status: 'gathering' });
    expect(trip.requests).toHaveLength(1);
    expect(trip.seats[2]?.status).toBe('free');
  });
});

describe('водитель', () => {
  it('взял и отменил: CANC-7 время то же, данные водителя очищены', async () => {
    const { id: tripId } = await newTrip();
    await join(tripId, [1, 2]);
    await join(tripId, [3]);
    await take(tripId);
    expect(await statuses(tripId)).toEqual(['assigned', 'driver_found', 'driver_found']);
    await release(tripId);
    expect(await statuses(tripId)).toEqual(['gathering', 'grouped', 'grouped']);
    expect(await load(tripId)).toMatchObject({
      departsAt: at('09:00'),
      driverId: null,
      vehicleId: null,
      commissionRate: null,
      assignedAt: null,
      driverConfirmedAt: null,
    });
  });

  it('CONF-8: «Да, еду» действует и с новым водителем', async () => {
    const { id: tripId } = await newTrip();
    const requestId = await join(tripId, [1, 2, 3, 4]);
    await take(tripId);
    await prisma.$transaction(async (tx) => {
      await trips.lock(tx, tripId);
      await tx.request.update({ where: { id: requestId }, data: { confirmedAt: clock.now() } });
      await trips.settle(tx, tripId, event('confirmed'));
    });
    expect(await statuses(tripId)).toEqual(['assigned', 'confirmed']);
    await release(tripId);
    expect(await statuses(tripId)).toEqual(['full', 'searching']);
    await take(tripId);
    expect(await statuses(tripId)).toEqual(['assigned', 'confirmed']);
  });

  it('DRV-13: из машины водителя ушли все, она ждёт новых. Ушёл водитель: закрыта', async () => {
    const { id: tripId } = await newTrip({ isDriverCar: true });
    await take(tripId);
    expect(await statuses(tripId)).toEqual(['assigned']);
    const requestId = await join(tripId, [2]);
    await leave(tripId, requestId);
    expect(await statuses(tripId)).toEqual(['assigned', 'cancelled_by_passenger']);
    await release(tripId);
    expect((await load(tripId)).status).toBe('cancelled');
  });

  it('люди водителя занимают места, а без него места свободны', async () => {
    const { id: tripId } = await newTrip({ isDriverCar: true });
    await prisma.tripSeat.updateMany({
      where: { tripId, seatNo: { in: [1, 2, 3] } },
      data: { status: 'own' },
    });
    await take(tripId);
    await join(tripId, [4]);
    await release(tripId);
    const trip = await load(tripId);
    expect(trip).toMatchObject({ status: 'gathering', isDriverCar: false });
    expect(trip.seats.map(({ status }) => status)).toEqual(['free', 'free', 'free', 'taken']);
  });
});

describe('переходы', () => {
  const arrows = <Status extends string>(
    all: Record<string, Status>,
    can: (from: Status, to: Status) => boolean,
  ) =>
    Object.values(all).map((from) =>
      `${from} → ${Object.values(all)
        .filter((to) => can(from, to))
        .join(', ')}`.trim(),
    );

  it('поездка: только то, что записано в docs/04', () => {
    expect(arrows(TripStatus, canMoveTrip)).toEqual([
      'gathering → full, assigned, cancelled',
      'full → gathering, assigned, cancelled',
      'assigned → gathering, full, confirmed, completed, cancelled',
      'confirmed → gathering, full, boarding, completed, cancelled',
      'boarding → in_progress, completed, cancelled',
      'in_progress → completed',
      'completed →',
      'cancelled →',
    ]);
  });

  it('заявка: BOARD-4 возвращает «не пришёл» в «едет», остальные конечные', () => {
    const list = arrows(RequestStatus, canMoveRequest);
    expect(list).toContain('no_show → onboard, completed');
    for (const end of ['completed', 'cancelled_by_passenger', 'cancelled_by_service'])
      expect(list).toContain(`${end} →`);
  });

  it('неразрешённый переход: отказ, ни версии, ни события', async () => {
    const { id: tripId } = await newTrip();
    const requestId = await join(tripId, [2]);
    const change = (extra: object) =>
      prisma.$transaction(async (tx) => {
        await lockTrip(tx, tripId);
        await trips.change(tx, { tripId, event: event('x'), ...extra });
      });
    const refused = { code: 'TRIP_CHANGED' };
    await expect(change({ to: 'in_progress' })).rejects.toMatchObject(refused);
    await expect(change({ requests: [{ id: requestId, to: 'completed' }] })).rejects.toMatchObject(
      refused,
    );
    // заявка из другой поездки
    const other = await join((await newTrip()).id, [2]);
    await expect(
      change({ requests: [{ id: other, to: 'cancelled_by_service' }] }),
    ).rejects.toMatchObject(refused);
    const trip = await load(tripId);
    expect(trip.version).toBe(1);
    expect(trip.events).toHaveLength(2);
  });

  it('событие хранит, кто и что изменил', async () => {
    const { id: tripId } = await newTrip();
    const requestId = await join(tripId, [1, 2, 3, 4]);
    expect((await load(tripId)).events[1]).toMatchObject({
      type: 'joined',
      actor: 'system',
      createdAt: clock.now(),
      data: { moved: { trip: ['gathering', 'full'] } },
    });
    await take(tripId);
    expect((await load(tripId)).events.at(-1)?.data).toEqual({
      moved: { [requestId]: ['searching', 'driver_found'] },
    });
  });
});

describe('блокировки', () => {
  it('порядок: день, водитель, поездка, места', async () => {
    const [a, b] = [await newTrip(), await newTrip()].map((trip) => trip.id).sort();
    if (!a || !b) throw new Error('нет поездок');
    const run = (action: (tx: Tx) => Promise<unknown>) => prisma.$transaction(action);
    const wrong = 'Порядок блокировок';
    await expect(
      run(async (tx) => (await lockTrip(tx, a), lockDay(tx, routeId, DAY))),
    ).rejects.toThrow(wrong);
    await expect(
      run(async (tx) => (await lockTrip(tx, a), lockDriver(tx, driver.driverId))),
    ).rejects.toThrow(wrong);
    await expect(run(async (tx) => (await lockSeats(tx, [a]), lockTrip(tx, a)))).rejects.toThrow(
      wrong,
    );
    await expect(run(async (tx) => (await lockTrip(tx, b), lockTrip(tx, a)))).rejects.toThrow(
      wrong,
    );
    await run(async (tx) => {
      await trips.lock(tx, a, driver);
      // уже взятая блокировка не мешает
      await lockTrip(tx, a);
    });
  });

  it('без блокировки менять нельзя', async () => {
    const { id: tripId } = await newTrip();
    await expect(prisma.$transaction((tx) => trips.settle(tx, tripId, event('x')))).rejects.toThrow(
      'Сначала lock',
    );
    await expect(
      prisma.$transaction((tx) => trips.change(tx, { tripId, to: 'full', event: event('x') })),
    ).rejects.toThrow('Сначала lockTrip');
  });

  it('четверо садятся одновременно: никто не потерялся, версия выросла на 4', async () => {
    const { id: tripId } = await newTrip();
    await Promise.all([1, 2, 3, 4].map((seat) => join(tripId, [seat])));
    const trip = await load(tripId);
    expect(trip).toMatchObject({ status: 'full', version: 4, departsAt: at('09:00') });
    expect(trip.requests.every(({ status }) => status === 'grouped')).toBe(true);
    expect(trip.events).toHaveLength(5);
  });

  it('водитель берёт, пока пассажир уходит: взаимной блокировки нет', async () => {
    const { id: tripId } = await newTrip();
    const requestId = await join(tripId, [1]);
    await join(tripId, [2]);
    await Promise.all([take(tripId), leave(tripId, requestId)]);
    expect(await statuses(tripId)).toEqual(['assigned', 'cancelled_by_passenger', 'driver_found']);
  });
});
