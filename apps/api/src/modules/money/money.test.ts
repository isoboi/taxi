import { randomUUID } from 'node:crypto';
import {
  addDays,
  apiErrorSchema,
  commissionRuleSchema,
  commissionRulesSchema,
  driverBalanceSchema,
  driverTripSchema,
  groupViewSchema,
  ledgerEntrySchema,
  ledgerPageSchema,
  requestViewSchema,
} from '@taxi/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { createDriver, type DriverExtra } from '../../../test/drivers.js';
import { call, createPeople, type Person } from '../../../test/people.js';
import { askAdmin, signInStaff, type Worker } from '../../../test/staff.js';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { NoticeComposer } from '../notifications/composer.service.js';
import { BoardingService } from '../trips/boarding.service.js';
import { CommissionRulesService } from './commission-rules.service.js';

const TODAY = '2030-01-10';
const NOON = new Date(`${TODAY}T12:00:00+05:00`);
const [there = '', back = ''] = routes.map(({ id }) => id);

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let boss: Worker;
let zarina: Worker;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: false, now: NOON });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 80);
  boss = await signInStaff(server, prisma, 'admin');
  zarina = await signInStaff(server, prisma, 'dispatcher');
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});

// каждому тесту свой день: чужие заявки не подсядут
let date = '';
let days = 0;
beforeEach(() => {
  date = addDays(TODAY, 1 + days++);
  server.clock.set(NOON);
});
// ставки и водители прошлого теста не мешают следующему
afterEach(async () => {
  vi.restoreAllMocks();
  await prisma.commissionRule.deleteMany({ where: { OR: [{ rate: { gt: 0 } }, OTHER] } });
  await prisma.driver.updateMany({ data: { status: 'rejected' } });
});
const OTHER: Prisma.CommissionRuleWhereInput = { startsAt: { gt: NOON } };

const at = (time: string) => new Date(`${date}T${time}:00+05:00`).toISOString();
const code = ({ json }: { json: unknown }) => apiErrorSchema.parse(json).code;
const newDriver = (...extra: DriverExtra) => createDriver(prisma, people.next(), NOON, ...extra);
type Driver = Awaited<ReturnType<typeof newDriver>>;
const setRate = (rate: number, extra: Partial<Prisma.CommissionRuleUncheckedCreateInput> = {}) =>
  prisma.commissionRule.create({
    data: {
      ...{ scope: 'general', rate, createdById: boss.id, startsAt: NOON },
      // позже той, что записал seed
      createdAt: new Date(NOON.getTime() + 1000),
      ...extra,
    },
  });
const topUp = (driverId: string, amount: number) =>
  prisma.ledgerEntry.create({
    data: { driverId, type: 'topup', amount, idempotencyKey: randomUUID() },
  });
const ledger = (driverId: string) =>
  prisma.ledgerEntry.findMany({ where: { driverId, type: 'commission' } });
const balance = async (who: Person, query = '') =>
  driverBalanceSchema.parse((await call(server, who, 'GET', `/driver/balance${query}`)).json);
const post = (who: Person, path: string, body: object) =>
  call(server, who, 'POST', path, body, randomUUID());

const ask = async (time = '09:00', routeId = there) => {
  const body = {
    ...{ routeId, date, time, shift: 'exact' },
    ...{ seatsCount: 1, seatWish: 'any', isUrgent: false },
  };
  const reply = await post(people.next(), '/requests', body);
  expect(reply).toMatchObject({ status: 200 });
  const { id } = requestViewSchema.parse(reply.json);
  const { tripId } = await prisma.request.findUniqueOrThrow({ where: { id } });
  return { requestId: id, tripId: tripId ?? '' };
};
const group = async (count: number, time?: string, routeId?: string) => {
  const riders = [];
  for (let i = 0; i < count; i++) riders.push(await ask(time, routeId));
  return { riders, tripId: riders[0]?.tripId ?? '' };
};
const look = async (who: Person, tripId: string) =>
  groupViewSchema.parse((await call(server, who, 'GET', `/driver/groups/${tripId}`)).json);
const take = async (who: Person, tripId: string) => {
  const { version, departsAt } = await look(who, tripId);
  return post(who, `/driver/groups/${tripId}/accept`, { version, departsAt });
};
/** Посадка и дорога. missed: этот не пришёл. Дальше остаётся завершить. */
const drive = async (
  who: Driver,
  { riders, tripId }: Awaited<ReturnType<typeof group>>,
  missed?: number,
) => {
  await prisma.trip.update({ where: { id: tripId }, data: { status: 'confirmed' } });
  server.clock.set(new Date(at('09:20')));
  const act = (name: string, body: object) => post(who, `/driver/trips/${tripId}/${name}`, body);
  expect((await act('arrived', { at: at('08:55') })).status).toBe(200);
  for (const [index, { requestId }] of riders.entries()) {
    const reply =
      index === missed
        ? await act('no-show', { requestId, at: at('09:15') })
        : await act('board', { requestId, seats: 1, at: at('09:00') });
    expect(reply.status).toBe(200);
  }
  expect((await act('start', { at: at('09:16') })).status).toBe(200);
  server.clock.set(new Date(at('15:00')));
  return () => act('complete', { at: at('15:00'), payments: [] });
};

describe('списание', () => {
  it('A-12, COM-5, COM-8: 620 сомони и 8%: 49,60 и 570,40, списано один раз', async () => {
    await setRate(800);
    const who = await newDriver();
    await topUp(who.driverId, 10_000);
    const full = await group(4);
    expect((await take(who, full.tripId)).status).toBe(200);
    const complete = await drive(who, full);
    expect(await ledger(who.driverId)).toEqual([]);
    const [first] = await Promise.all([complete(), complete()]);
    expect(driverTripSchema.parse(first.json).money).toEqual({
      ...{ passengers: 62_000, commissionRate: 800, commission: 4960, driver: 57_040 },
    });
    await complete();
    server.clock.set(new Date(at('23:00')));
    await server.app.get(BoardingService).completeForgotten();
    expect(await ledger(who.driverId)).toMatchObject([{ amount: -4960, tripId: full.tripId }]);

    const view = await balance(who);
    expect(view).toMatchObject({
      ...{ enabled: true, balance: 5040, nextCursor: null },
      items: [
        { type: 'commission', amount: -4960, tripId: full.tripId },
        { type: 'topup', amount: 10_000 },
      ],
    });
  });

  it('COM-4: с доплатой за пустое место, без неявки и без своих пассажиров', async () => {
    await setRate(1000);
    const who = await newDriver();
    await topUp(who.driverId, 100_000);
    const three = await group(3);
    expect((await take(who, three.tripId)).status).toBe(200);
    await prisma.trip.update({ where: { id: three.tripId }, data: { surcharge: 5000 } });
    const complete = await drive(who, three, 0);
    const { money } = driverTripSchema.parse((await complete()).json);
    const seats = await prisma.tripSeat.findMany({
      where: { tripId: three.tripId, request: { status: 'completed' } },
    });
    expect(seats).toHaveLength(2);
    const paid = seats.reduce((sum, { price }) => sum + price + 5000, 0);
    expect(money).toMatchObject({ passengers: paid, commission: paid / 10 });
    expect(await ledger(who.driverId)).toMatchObject([{ amount: -paid / 10 }]);

    // DRV-7: только свои люди
    date = addDays(date, 1);
    const own = { routeId: there, date, time: '20:00', wait: 'none', ownSeats: [1, 2] };
    const reply = await post(who, '/driver/trips', own);
    expect(reply).toMatchObject({ status: 200 });
    expect(driverTripSchema.parse(reply.json).money).toMatchObject({ commission: 0 });
  });

  it('забыл завершить: worker списывает то же самое', async () => {
    await setRate(800);
    const who = await newDriver();
    await topUp(who.driverId, 10_000);
    const full = await group(4);
    await take(who, full.tripId);
    await drive(who, full);
    server.clock.set(new Date(at('23:00')));
    await server.app.get(BoardingService).completeForgotten();
    await server.app.get(BoardingService).completeForgotten();
    expect(await ledger(who.driverId)).toMatchObject([{ amount: -4960 }]);
  });
});

describe('ставка 0% и новая ставка', () => {
  it('A-11, COM-6: при 0% баланс скрыт, журнал пуст, пустой баланс взять не мешает', async () => {
    const who = await newDriver();
    expect(await balance(people.next())).toEqual({ enabled: false });
    expect(await balance(who)).toEqual({ enabled: false });
    const full = await group(4);
    expect((await take(who, full.tripId)).status).toBe(200);
    const complete = await drive(who, full);
    expect((await complete()).status).toBe(200);
    expect(await ledger(who.driverId)).toEqual([]);
  });

  it('A-11, COM-3: ставка выросла, взятая поездка идёт по старой', async () => {
    await setRate(500);
    const who = await newDriver();
    await topUp(who.driverId, 10_000);
    const full = await group(4);
    await take(who, full.tripId);
    await setRate(1000, { createdAt: new Date(NOON.getTime() + 2000) });
    const complete = await drive(who, full);
    expect(driverTripSchema.parse((await complete()).json).money.commissionRate).toBe(500);
    expect(await ledger(who.driverId)).toMatchObject([{ amount: -3100 }]);
  });
});

describe('COM-7: хватает ли баланса', () => {
  it('считаем и эту поездку, и уже взятые. Не хватило: ничего не изменилось', async () => {
    await setRate(1000);
    const who = await newDriver();
    const morning = await group(4, '09:00');
    const refused = await take(who, morning.tripId);
    expect(refused).toMatchObject({
      json: { code: 'LOW_BALANCE', details: { need: 6200, balance: 0 } },
    });
    expect(await prisma.trip.findUnique({ where: { id: morning.tripId } })).toMatchObject({
      ...{ driverId: null, status: 'full', commissionRate: null },
    });

    await topUp(who.driverId, 6200);
    expect((await take(who, morning.tripId)).status).toBe(200);
    // на вторую уже не хватает
    date = addDays(date, 1);
    const next = await group(4, '12:00', back);
    expect(await take(who, next.tripId)).toMatchObject({
      json: { code: 'LOW_BALANCE', details: { need: 12_400, balance: 6200 } },
    });
    await topUp(who.driverId, 6200);
    expect((await take(who, next.tripId)).status).toBe(200);
  });

  it('«Моя машина»: и первый пассажир, и следующий', async () => {
    await setRate(1000);
    const who = await newDriver();
    const accept = async (requestId: string) => {
      const list = await call(server, who, 'GET', `/driver/requests?routeId=${there}&date=${date}`);
      const { items } = list.json as { items: Record<string, unknown>[] };
      const { price, departsAt, tripId } = items.find((one) => one.requestId === requestId) ?? {};
      return post(who, `/driver/requests/${requestId}/accept`, { price, departsAt, tripId });
    };
    const { requestId } = await ask();
    const first = await accept(requestId);
    expect(code(first)).toBe('LOW_BALANCE');
    await topUp(who.driverId, 2000);
    const taken = await accept(requestId);
    expect(taken).toMatchObject({ status: 200 });

    // этот ждёт отдельно, в машину его берёт водитель
    const { id: tripId } = driverTripSchema.parse(taken.json);
    await prisma.trip.update({ where: { id: tripId }, data: { status: 'cancelled' } });
    const second = await ask();
    await prisma.trip.update({ where: { id: tripId }, data: { status: 'assigned' } });
    expect(second.tripId).not.toBe(tripId);
    expect(code(await accept(second.requestId))).toBe('LOW_BALANCE');
    await topUp(who.driverId, 2000);
    expect(await accept(second.requestId)).toMatchObject({ status: 200, json: { id: tripId } });
  });

  it('диспетчер назначает водителя: проверка та же', async () => {
    await setRate(1000);
    const who = await newDriver();
    const { tripId } = await group(4);
    const assign = () =>
      askAdmin(server, zarina.cookie, 'POST', `/trips/${tripId}/assign-driver`, {
        ...{ driverId: who.driverId, currentDriverId: null },
      });
    expect(code(await assign())).toBe('LOW_BALANCE');
    await topUp(who.driverId, 6200);
    expect((await assign()).status).toBe(204);
  });
});

describe('ставки для админа', () => {
  const create = (body: object) => askAdmin(server, boss.cookie, 'POST', '/commission-rules', body);
  const connect = () =>
    vi
      .spyOn(server.app.get(CommissionRulesService), 'isTopupConnected', 'get')
      .mockReturnValue(true);
  const fields = (reply: { json: unknown }) => apiErrorSchema.parse(reply.json).details;
  const notices = (ruleId: string) =>
    prisma.notification.findMany({
      where: { type: 'commission_change', params: { path: ['ruleId'], equals: ruleId } },
    });

  it('COM-1, COM-9: не раньше срока и не больше 0%, пока нет пополнения', async () => {
    await newDriver();
    const day = addDays(TODAY, 7);
    expect(fields(await create({ scope: 'general', rate: 500, startsOn: day }))).toEqual({
      fields: [{ path: 'rate', code: 'topup_required' }],
    });
    const early = { scope: 'general', rate: 0, startsOn: addDays(TODAY, 6) };
    expect(fields(await create(early))).toEqual({
      fields: [{ path: 'startsOn', code: 'too_early' }],
    });
    const reply = await create({ scope: 'general', rate: 0, startsOn: day });
    const rule = commissionRuleSchema.parse(reply.json);
    expect(rule).toMatchObject({
      ...{ state: 'planned', rate: 0, staff: { id: boss.id } },
      startsAt: new Date(`${day}T00:00:00+05:00`).toISOString(),
    });
    // 0% вместо 0%: писать не о чем
    expect(await notices(rule.id)).toEqual([]);
    expect(await prisma.auditLog.findFirst({ where: { entityId: rule.id } })).toMatchObject({
      ...{ action: 'commission.create', staffId: boss.id, before: { rate: 0 } },
    });
    const list = commissionRulesSchema.parse(
      (await askAdmin(server, boss.cookie, 'GET', '/commission-rules')).json,
    );
    expect(list).toMatchObject({ earliestDay: day, isTopupConnected: false });
    expect(list.items.map(({ state }) => state)).toEqual(['planned', 'current']);
    const nobody = { scope: 'driver', driverId: randomUUID(), rate: 0, startsOn: day };
    expect(code(await create(nobody))).toBe('NOT_FOUND');
  });

  it('уведомление: только тем, у кого ставка изменится, и только пока это правда', async () => {
    connect();
    const compose = async (ruleId: string, userId: string) => {
      const notice = (await notices(ruleId)).find((one) => one.userId === userId);
      return notice ? server.app.get(NoticeComposer).compose(notice) : null;
    };
    const [usual, special] = [await newDriver(), await newDriver()];
    const waiting = await newDriver({}, { status: 'pending' });
    const { driverId } = special;
    await setRate(300, { scope: 'driver', driverId });
    const startsOn = '2030-02-01';
    const save = async (body: object) =>
      commissionRuleSchema.parse((await create({ startsOn, ...body })).json).id;

    const general = await save({ scope: 'general', rate: 500 });
    expect((await notices(general)).map(({ userId }) => userId)).toEqual([usual.id]);
    expect(await notices(general)).toMatchObject([{ channel: 'push' }]);
    expect(await compose(general, usual.id)).toMatchObject({
      title: 'Комиссия изменится',
      body: 'С 1 февраля 5%. Взятые поездки не изменятся',
      until: new Date('2030-02-01T00:00:00+05:00'),
    });
    expect(await compose(general, waiting.id)).toBeNull();

    // COM-2: маршрут важнее общей, и меняется только он
    const route = await save({ scope: 'route', routeId: there, rate: 750 });
    expect(await compose(route, usual.id)).toMatchObject({
      body: 'Худжанд — Душанбе: с 1 февраля 7,5%. Взятые поездки не изменятся',
    });
    // передумали: действовать будет последняя
    const better = await save({ scope: 'general', rate: 400 });
    expect(await compose(general, usual.id)).toBe('ставка у него не меняется');
    expect(await compose(better, usual.id)).toMatchObject({
      body: 'Душанбе — Худжанд: с 1 февраля 4%. Взятые поездки не изменятся',
    });
    const list = commissionRulesSchema.parse(
      (await askAdmin(server, boss.cookie, 'GET', '/commission-rules')).json,
    );
    const stateOf = (id: string) => list.items.find((one) => one.id === id)?.state;
    expect([better, route, general].map(stateOf)).toEqual(['planned', 'planned', 'past']);
  });
});

describe('журнал денег', () => {
  const correct = (body: object, key?: string) =>
    askAdmin(server, boss.cookie, 'POST', '/ledger/correction', body, {
      Origin: 'http://localhost:4200',
      ...(key && { 'Idempotency-Key': key }),
    });
  const page = async (query: string) =>
    ledgerPageSchema.parse((await askAdmin(server, boss.cookie, 'GET', `/ledger?${query}`)).json);

  it('поправка новой строкой, с комментарием, один раз на ключ', async () => {
    const who = await newDriver();
    const { driverId } = who;
    const body = { driverId, amount: -1500, comment: 'Списали дважды' };
    expect(code(await correct(body))).toBe('VALIDATION');
    for (const wrong of [{ amount: 0 }, { comment: ' ' }, { amount: 1.5 }])
      expect((await correct({ ...body, ...wrong }, randomUUID())).status).toBe(400);
    const nobody = { ...body, driverId: randomUUID() };
    expect(code(await correct(nobody, randomUUID()))).toBe('NOT_FOUND');

    const key = randomUUID();
    const entry = ledgerEntrySchema.parse((await correct(body, key)).json);
    expect(ledgerEntrySchema.parse((await correct(body, key)).json)).toEqual(entry);
    expect(entry).toMatchObject({
      ...{ type: 'correction', amount: -1500, comment: 'Списали дважды', tripId: null },
      ...{ staff: { id: boss.id }, driver: { id: driverId } },
    });
    expect(await prisma.auditLog.findMany({ where: { entityId: entry.id } })).toMatchObject([
      { action: 'ledger.correct', staffId: boss.id, reason: 'Списали дважды' },
    ]);

    await topUp(driverId, 5000);
    const first = await page(`driverId=${driverId}&limit=1`);
    expect(first).toMatchObject({ balance: 3500, items: [{ type: 'topup', staff: null }] });
    const rest = await page(`driverId=${driverId}&limit=1&cursor=${first.nextCursor}`);
    expect(rest).toMatchObject({ items: [{ id: entry.id }], nextCursor: null });
    expect(await page('type=correction&limit=1')).toMatchObject({ balance: null });

    // комментарий сотрудника водителю не показываем
    await setRate(800);
    expect(JSON.stringify(await balance(who))).not.toContain('Списали');
  });
});
