import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apiErrorSchema, foundUserSchema, requestViewSchema } from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { createDriver } from '../../../test/drivers.js';
import { call, createPeople, type Person } from '../../../test/people.js';
import { askAdmin, signInStaff, type Worker } from '../../../test/staff.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { FileStorage } from '../files/file-storage.js';

const NOON = new Date('2030-01-10T12:00:00+05:00');

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let zarina: Worker;
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'taxi-accounts-'));
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: false, now: NOON });
  server = await startApp({ DATABASE_URL: database.url, FILES_DIR: dir });
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 40);
  zarina = await signInStaff(server, prisma, 'dispatcher');
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
  await rm(dir, { recursive: true });
});
beforeEach(() => server.clock.set(NOON));

const remove = (who: Person) => call(server, who, 'DELETE', '/me');
/** Почему не удалили. */
const refusal = async (who: Person) => {
  const reply = await remove(who);
  expect(reply.status).toBe(409);
  const { code, details } = apiErrorSchema.parse(reply.json);
  expect(code).toBe('ACCOUNT_IN_USE');
  return details?.reason;
};
const ask = async (who: Person, extra: object = {}) => {
  const body = {
    ...{ routeId: routes[0]?.id, date: '2030-01-12', time: '10:00', shift: 'any' },
    ...{ seatsCount: 1, seatWish: 'any', isUrgent: false },
    ...extra,
  };
  const reply = await call(server, who, 'POST', '/requests', body, randomUUID());
  expect(reply).toMatchObject({ status: 200 });
  const { id } = requestViewSchema.parse(reply.json);
  const { tripId } = await prisma.request.findUniqueOrThrow({ where: { id } });
  return { id, tripId: tripId ?? '' };
};
const finish = async ({ id, tripId }: { id: string; tripId: string }) => {
  await prisma.request.update({ where: { id }, data: { status: 'completed' } });
  await prisma.trip.update({ where: { id: tripId }, data: { status: 'cancelled' } });
};
/** В каких таблицах всей базы ещё есть этот текст. */
const whereIs = async (text: string) => {
  const tables = await prisma.$queryRaw<{ name: string }[]>`
    SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`;
  const found = [];
  for (const { name } of tables) {
    const [row] = await prisma.$queryRawUnsafe<{ count: number }[]>(
      `SELECT count(*)::int AS count FROM "${name}" t WHERE strpos(t::text, $1) > 0`,
      text,
    );
    if (row && row.count > 0) found.push(name);
  }
  return found.sort();
};

describe('REG-5: удаление аккаунта', () => {
  it('имени и телефона нет нигде в базе, поездка осталась, войти нельзя', async () => {
    const who = people.next();
    await prisma.user.update({ where: { id: who.id }, data: { name: 'Гулнора-Т' } });
    const own = await ask(who);
    await finish(own);
    const rider = { name: 'Ситора-Т', phone: '+992918000111' };
    const other = await ask(who, { rider });
    await finish(other);
    await prisma.otpCode.create({
      data: { phone: who.phone, codeHash: 'х', channel: 'sms', expiresAt: NOON },
    });
    const token = `ExponentPushToken[${randomUUID()}]`;
    const device = { pushToken: token, platform: 'android', pushEnabled: true };
    expect((await call(server, who, 'PUT', '/me/device', device)).status).toBe(204);
    const place = { status: 'resolved' as const, lat: 40.123456, lng: 69.654321 };
    await prisma.sosEvent.create({ data: { userId: who.id, ...place } });
    const target = people.next();
    await prisma.review.create({
      data: {
        ...{ tripId: own.tripId, authorId: who.id, targetId: target.id },
        ...{ stars: 2, tags: ['late'], comment: 'Это Гулнора-Т' },
      },
    });
    const secrets = ['Гулнора-Т', who.phone, rider.name, rider.phone, token, '40.123456'];
    for (const secret of secrets) expect(await whereIs(secret), secret).not.toEqual([]);

    expect((await remove(who)).status).toBe(204);
    for (const secret of secrets) expect(await whereIs(secret), secret).toEqual([]);
    expect(await prisma.request.count({ where: { userId: who.id } })).toBe(2);
    expect(await prisma.review.findFirst({ where: { authorId: who.id } })).toMatchObject({
      ...{ stars: 2, tags: ['late'], comment: null },
    });
    expect(await prisma.notification.count({ where: { userId: who.id, status: 'pending' } })).toBe(
      0,
    );
    // вход закрыт сразу, повтор ничего не ломает
    expect((await call(server, who, 'GET', '/me')).status).toBe(401);
    expect((await remove(who)).status).toBe(401);

    // тот же номер: новый человек
    const again = await prisma.user.create({ data: { phone: who.phone, name: 'Снова' } });
    expect(again.id).not.toBe(who.id);
  });

  it('его записал другой: из этой заявки имя и телефон тоже стираются', async () => {
    const [who, friend] = [people.next(), people.next()];
    const booked = await ask(friend, { rider: { name: 'Парвиз-Т', phone: who.phone } });
    // едет он, хотя заказывал не он
    expect(await refusal(who)).toBe('trip');
    await finish(booked);
    expect((await remove(who)).status).toBe(204);
    expect(await whereIs('Парвиз-Т')).toEqual(['IdempotencyKey']);
    // ответ хранится у заказавшего и уходит вместе с cleanup_after_days
    expect(await prisma.user.findUnique({ where: { id: friend.id } })).toMatchObject({
      name: friend.name,
    });
  });

  it('водитель: документы, файлы, номер машины. Журнал денег цел', async () => {
    const who = await createDriver(prisma, people.next(), NOON);
    const { driverId } = who;
    const storage = server.app.get(FileStorage);
    const [fileKey, qrFileKey] = [
      await storage.save(Buffer.from('паспорт')),
      await storage.save(Buffer.from('qr')),
    ];
    await prisma.driver.update({ where: { id: driverId }, data: { qrFileKey } });
    await prisma.driverDocument.updateMany({
      where: { driverId, type: 'passport' },
      data: { fileKey, number: 'A7654321' },
    });
    const vehicle = await prisma.vehicle.findFirstOrThrow({ where: { driverId } });
    for (const amount of [500, -500])
      await prisma.ledgerEntry.create({
        data: { driverId, type: 'correction', amount, idempotencyKey: randomUUID() },
      });
    expect(await readdir(dir)).toHaveLength(2);

    expect((await remove(who)).status).toBe(204);
    expect(await readdir(dir)).toEqual([]);
    for (const secret of ['A7654321', vehicle.plate, who.phone])
      expect(await whereIs(secret), secret).toEqual([]);
    expect(await prisma.driverDocument.count({ where: { driverId } })).toBe(0);
    expect(await prisma.driver.findUnique({ where: { id: driverId } })).toMatchObject({
      ...{ status: 'draft', qrFileKey: null },
    });
    expect(await prisma.vehicle.findUnique({ where: { id: vehicle.id } })).toMatchObject({
      ...{ model: 'Toyota Camry', isActive: false },
    });
    expect(await prisma.ledgerEntry.count({ where: { driverId } })).toBe(2);
    // номер машины свободен
    const next = await createDriver(prisma, people.next(), NOON);
    await prisma.vehicle.updateMany({
      where: { driverId: next.driverId },
      data: { plate: vehicle.plate },
    });
  });

  it('закрыто: поездка, SOS, долг и деньги на балансе. Ничего не стёрто', async () => {
    const who = await createDriver(prisma, people.next(), NOON);
    const { driverId } = who;
    const own = await ask(who);
    expect(await refusal(who)).toBe('trip');
    // BOARD-4: «Не пришёл», а машина ещё в пути
    await prisma.request.update({ where: { id: own.id }, data: { status: 'no_show' } });
    expect(await refusal(who)).toBe('trip');
    await finish(own);

    const { id: vehicleId } = await prisma.vehicle.findFirstOrThrow({ where: { driverId } });
    const taken = { driverId, vehicleId, departsAt: NOON, commissionRate: 0 };
    const { id: _, ...trip } = await prisma.trip.findUniqueOrThrow({ where: { id: own.tripId } });
    void _;
    const { id } = await prisma.trip.create({ data: { ...trip, ...taken, status: 'assigned' } });
    expect(await refusal(who)).toBe('trip');
    await prisma.trip.update({ where: { id }, data: { status: 'completed' } });

    const sos = await prisma.sosEvent.create({ data: { userId: who.id } });
    expect(await refusal(who)).toBe('sos');
    await prisma.sosEvent.update({ where: { id: sos.id }, data: { status: 'resolved' } });

    const add = (amount: number) =>
      prisma.ledgerEntry.create({
        data: { driverId, type: 'correction', amount, idempotencyKey: randomUUID() },
      });
    await add(-100);
    expect(await refusal(who)).toBe('debt');
    await add(300);
    expect(await refusal(who)).toBe('balance');
    expect(await prisma.user.findUnique({ where: { id: who.id } })).toMatchObject({
      ...{ name: who.name, phone: who.phone, deletedAt: null },
    });
    await add(-200);
    expect((await remove(who)).status).toBe(204);
  });

  it('заявку и удаление отправили одновременно: имя после удаления не вернулось', async () => {
    for (let i = 0; i < 5; i++) {
      const who = people.next();
      const body = {
        ...{ routeId: routes[1]?.id, date: '2030-01-13', time: '10:00', shift: 'any' },
        ...{ seatsCount: 1, seatWish: 'any', isUrgent: false },
      };
      const [created, removed] = await Promise.all([
        call(server, who, 'POST', '/requests', body, randomUUID()),
        remove(who),
      ]);
      // выиграл кто-то один
      expect([created.status === 200, removed.status === 204].filter(Boolean)).toHaveLength(1);
      if (removed.status === 204) expect(await whereIs(who.phone)).toEqual([]);
    }
  });
});

describe('REG-5: удаляет диспетчер', () => {
  const search = async (phone: string) =>
    foundUserSchema.parse(
      (await askAdmin(server, zarina.cookie, 'POST', '/users/search', { phone })).json,
    ).user;
  const erase = (id: string, body: object = { reason: 'Просил по телефону' }) =>
    askAdmin(server, zarina.cookie, 'DELETE', `/users/${id}`, body);

  it('находит по телефону, видит, что мешает, удаляет один раз с записью в журнал', async () => {
    const who = people.next();
    expect(await search('+992900000000')).toBeNull();
    const own = await ask(who);
    expect(await search(who.phone)).toMatchObject({
      ...{ id: who.id, name: who.name, isDriver: false, keepReason: 'trip' },
    });
    expect((await erase(who.id)).status).toBe(409);
    await finish(own);
    expect(await search(who.phone)).toMatchObject({ keepReason: null });
    expect((await erase(who.id, {})).status).toBe(400);
    expect((await erase(who.id)).status).toBe(204);
    expect((await erase(who.id)).status).toBe(204);
    expect(await search(who.phone)).toBeNull();
    const log = await prisma.auditLog.findMany({ where: { entityId: who.id } });
    expect(log).toMatchObject([
      { action: 'user.delete', staffId: zarina.id, reason: 'Просил по телефону' },
    ]);
    expect((await erase(randomUUID())).status).toBe(404);
  });
});
