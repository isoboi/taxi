import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Prisma, PrismaClient } from '../src/generated/prisma/client.js';
import { createDatabase } from '../test/database.js';
import { DUSHANBE, id, KHUJAND, meetingPlaces, routes } from './seed-data.js';
import { seed } from './seed-run.js';

const now = new Date('2026-12-28T00:00:00Z');
const later = new Date('2026-12-28T01:00:00Z');
const routeId = routes[0]?.id ?? '';
const [from, to] = meetingPlaces.map((place) => place.id);
const userId = id(7, 1);
const staffId = id(4, 1);
const driverId = id(8, 1);
const vehicleId = id(9, 1);

let prisma: PrismaClient;
let tripId: string;
let requestId: string;

beforeAll(async () => {
  let url: string;
  ({ prisma, url } = await createDatabase());
  expect(url).toContain('/test_');
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now });
});
afterAll(() => prisma.$disconnect());

const trip = (extra: Partial<Prisma.TripUncheckedCreateInput> = {}) =>
  prisma.trip.create({
    data: {
      routeId,
      serviceDate: now,
      windowStart: now,
      windowEnd: later,
      fromPlaceId: from ?? '',
      toPlaceId: to ?? '',
      ...extra,
    },
  });

const request = (extra: Partial<Prisma.RequestUncheckedCreateInput> = {}) =>
  prisma.request.create({
    data: {
      userId,
      routeId,
      serviceDate: now,
      wantedAt: now,
      shift: 'exact',
      windowStart: now,
      windowEnd: later,
      seatsCount: 1,
      seatWish: 'any',
      priceBack: 15000,
      priceFront: 17000,
      riderName: 'Тест',
      riderPhone: '+992000000101',
      ...extra,
    },
  });

const seat = (extra: Partial<Prisma.TripSeatUncheckedCreateInput>) =>
  prisma.tripSeat.create({ data: { tripId, seatNo: 1, price: 15000, ...extra } });

beforeEach(async () => {
  tripId = (await trip()).id;
  requestId = (await request({ tripId })).id;
});

describe('TripSeat', () => {
  it.each([0, 5])('seat_no_range: места %i нет', async (seatNo) => {
    await expect(seat({ seatNo })).rejects.toThrow('seat_no_range');
  });

  it('одно место в поездке одно', async () => {
    await seat({});
    await expect(seat({})).rejects.toMatchObject({ code: 'P2002' });
  });

  it('seat_state: правильные состояния проходят', async () => {
    await seat({ seatNo: 1 });
    await seat({ seatNo: 2, status: 'held', heldById: userId, holdExpiresAt: later });
    await seat({ seatNo: 3, status: 'taken', requestId });
    await seat({ seatNo: 4, status: 'own' });
    expect(await prisma.tripSeat.count({ where: { tripId } })).toBe(4);
  });

  it('seat_state: держать место может и диспетчер', async () => {
    await seat({ status: 'held', heldByStaffId: staffId, holdExpiresAt: later });
  });

  it.each<[string, () => Partial<Prisma.TripSeatUncheckedCreateInput>]>([
    ['свободное с заявкой', () => ({ requestId })],
    ['свободное с удержанием', () => ({ heldById: userId, holdExpiresAt: later })],
    ['удержание без срока', () => ({ status: 'held', heldById: userId })],
    ['удержание без человека', () => ({ status: 'held', holdExpiresAt: later })],
    [
      'удержание сразу двумя',
      () => ({ status: 'held', heldById: userId, heldByStaffId: staffId, holdExpiresAt: later }),
    ],
    ['занятое без заявки', () => ({ status: 'taken' })],
    [
      'занятое с удержанием',
      () => ({ status: 'taken', requestId, heldById: userId, holdExpiresAt: later }),
    ],
    ['своё с заявкой', () => ({ status: 'own', requestId })],
  ])('seat_state: нельзя %s', async (_, extra) => {
    await expect(seat(extra())).rejects.toThrow('seat_state');
  });
});

describe('Trip', () => {
  it('trip_window: конец не раньше начала', async () => {
    await expect(trip({ windowStart: later, windowEnd: now })).rejects.toThrow('trip_window');
  });

  const full = { driverId, vehicleId, departsAt: later, commissionRate: 0 };

  it.each(['gathering', 'full', 'cancelled'] as const)(
    'trip_driver: %s можно без водителя',
    async (status) => {
      await trip({ status });
    },
  );

  it.each(['assigned', 'confirmed', 'boarding', 'in_progress', 'completed'] as const)(
    'trip_driver: %s только с водителем',
    async (status) => {
      await trip({ status, ...full });
      await expect(trip({ status })).rejects.toThrow('trip_driver');
    },
  );

  it.each(['driverId', 'vehicleId', 'departsAt', 'commissionRate'] as const)(
    'trip_driver: взятая поездка без %s невозможна',
    async (field) => {
      await expect(trip({ status: 'assigned', ...full, [field]: null })).rejects.toThrow(
        'trip_driver',
      );
    },
  );
});

describe('Request', () => {
  it('request_window: конец не раньше начала', async () => {
    await expect(request({ windowStart: later, windowEnd: now })).rejects.toThrow('request_window');
  });

  it.each([0, 5])('request_seats: %i мест заказать нельзя', async (seatsCount) => {
    await expect(request({ seatsCount })).rejects.toThrow('request_seats');
  });

  it('request_author: нужен пассажир или диспетчер', async () => {
    await request({ userId: null, createdByStaffId: staffId });
    await expect(request({ userId: null })).rejects.toThrow('request_author');
  });
});

it.each([0, 6])('review_stars: оценки %i нет', async (stars) => {
  await expect(
    prisma.review.create({ data: { tripId, authorId: userId, targetId: id(6, 1), stars } }),
  ).rejects.toThrow('review_stars');
});

it.each([-1, 10001])('commission_rate: ставки %i нет', async (rate) => {
  await expect(
    prisma.commissionRule.create({
      data: { scope: 'general', rate, startsAt: now, createdById: staffId },
    }),
  ).rejects.toThrow('commission_rate');
});

describe('question_one_open', () => {
  const ask = (extra: Partial<Prisma.QuestionUncheckedCreateInput> = {}) =>
    prisma.question.create({
      data: { type: 'ride_confirm', tripId, requestId, expiresAt: later, ...extra },
    });
  const duplicate = { code: 'P2002' };

  it('второй открытый вопрос того же вида по заявке нельзя', async () => {
    await ask();
    await expect(ask()).rejects.toMatchObject(duplicate);
  });

  it('водителю без заявки тоже один', async () => {
    await ask({ requestId: null, userId });
    await expect(ask({ requestId: null, userId })).rejects.toMatchObject(duplicate);
  });

  it('другой вид, другой человек или закрытый вопрос не мешают', async () => {
    await ask({ status: 'answered' });
    await ask();
    await ask({ type: 'surcharge' });
    await ask({ requestId: null, userId });
  });
});

describe('LedgerEntry только дополняется', () => {
  const entry = () =>
    prisma.ledgerEntry.create({
      data: { driverId, type: 'topup', amount: 1000, idempotencyKey: randomUUID() },
    });

  it('изменить нельзя', async () => {
    const { id: entryId } = await entry();
    await expect(
      prisma.ledgerEntry.update({ where: { id: entryId }, data: { amount: 1 } }),
    ).rejects.toThrow('append-only');
  });

  it('удалить нельзя', async () => {
    const { id: entryId } = await entry();
    await expect(prisma.ledgerEntry.delete({ where: { id: entryId } })).rejects.toThrow(
      'append-only',
    );
  });

  it('второй раз с тем же ключом не записать', async () => {
    const { idempotencyKey } = await entry();
    await expect(
      prisma.ledgerEntry.create({
        data: { driverId, type: 'topup', amount: 1000, idempotencyKey },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });
});

it('маршрут между двумя городами в одну сторону один', async () => {
  const copy = {
    fromCityId: KHUJAND,
    toCityId: DUSHANBE,
    priceBack: 1,
    priceFront: 1,
    surcharge: 0,
  };
  await expect(
    prisma.route.create({ data: { ...copy, distanceKm: 1, durationMin: 1 } }),
  ).rejects.toMatchObject({ code: 'P2002' });
});
