import { randomUUID } from 'node:crypto';
import {
  adminCitiesSchema,
  adminCitySchema,
  adminPlaceSchema,
  adminPlacesSchema,
  adminRouteSchema,
  adminRoutesSchema,
  apiErrorSchema,
  auditPageSchema,
  catalogSchema,
  requestViewSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DUSHANBE, KHUJAND, routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp, testEnv } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { call, createPeople, type Person } from '../../../test/people.js';
import { type AdminReply, askAdmin, signInStaff, type Worker } from '../../../test/staff.js';
import type { PrismaClient } from '../../generated/prisma/client.js';

const NOW = new Date('2030-01-10T12:00:00+05:00');
const THERE = routes[0]?.id ?? '';

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let admin: Worker;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: false, now: NOW });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(NOW);
  people = await createPeople(server, prisma, 20);
  admin = await signInStaff(server, prisma, 'admin');
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});
// каждое изменение позже предыдущего
let step = 0;
beforeEach(() => server.clock.set(new Date(NOW.getTime() + ++step * 1000)));

const ask = (method: string, path: string, body?: object, key?: string) =>
  askAdmin(server, admin.cookie, method, path, body, {
    Origin: testEnv.ADMIN_URL,
    ...(key && { 'Idempotency-Key': key }),
  });
const ok = ({ status, json }: AdminReply): unknown => {
  expect({ status, json }).toMatchObject({ status: 200 });
  return json;
};
const fields = (reply: AdminReply) => {
  expect(reply.status).toBe(400);
  return apiErrorSchema.parse(reply.json).details?.['fields'];
};
const lastAudit = async () => {
  const page = auditPageSchema.parse(ok(await ask('GET', '/audit?limit=1')));
  return page.items[0];
};
const name = (ru: string, tg = ru) => ({ ru, tg });
const places = async () => adminPlacesSchema.parse(ok(await ask('GET', '/meeting-places')));
const newPlace = (ru: string, extra: object = {}) => ({
  cityId: KHUJAND,
  name: name(ru),
  lat: 40.3,
  lng: 69.6,
  arriveBeforeMin: 15,
  ...extra,
});
const catalog = async (who: Person) =>
  catalogSchema.parse((await call(server, who, 'GET', '/catalog/routes')).json).routes;
const order = async (date: string, who = people.next()) => {
  const body = {
    routeId: THERE,
    date,
    time: '09:00',
    shift: 'min60',
    seatsCount: 1,
    seatWish: 'back',
    isUrgent: false,
  };
  const reply = await call(server, who, 'POST', '/requests', body, randomUUID());
  expect(reply).toMatchObject({ status: 200 });
  return { who, ...requestViewSchema.parse(reply.json) };
};
const look = async ({ who, id }: { who: Person; id: string }) =>
  requestViewSchema.parse((await call(server, who, 'GET', `/requests/${id}`)).json);

describe('места встречи', () => {
  it('A-13, MEET-2: у собранной группы место прежнее, у новой поездки новое', async () => {
    const before = await order('2030-01-12');
    const place = adminPlaceSchema.parse(
      ok(await ask('POST', '/meeting-places', newPlace('Новое'))),
    );
    expect(place).toMatchObject({ isCurrent: true, activeTo: null, arriveBeforeMin: 15 });
    const after = await order('2030-01-13');

    const trips = await prisma.request.findMany({
      where: { id: { in: [before.id, after.id] } },
      include: { trip: true },
      orderBy: { createdAt: 'asc' },
    });
    expect(trips[0]?.trip?.fromPlaceId).not.toBe(place.id);
    expect(trips[1]?.trip?.fromPlaceId).toBe(place.id);
    expect((await catalog(before.who))[0]?.from.place.id).toBe(place.id);
    expect(await lastAudit()).toMatchObject({
      action: 'place.create',
      entity: 'MeetingPlace',
      entityId: place.id,
      before: { currentPlaceId: trips[0]?.trip?.fromPlaceId },
    });
  });

  it('MEET-1: два администратора сразу, действующее место одно', async () => {
    const all = await Promise.all(
      ['А', 'Б', 'В', 'Г'].map((one) => ask('POST', '/meeting-places', newPlace(one))),
    );
    all.forEach(ok);
    const khujand = (await places()).filter(({ cityId }) => cityId === KHUJAND);
    expect(khujand.filter(({ activeTo }) => activeTo === null)).toHaveLength(1);
    expect(khujand.filter(({ isCurrent }) => isCurrent)).toHaveLength(1);
    expect(khujand.find(({ isCurrent }) => isCurrent)?.activeTo).toBeNull();
    // соседний город не задело
    expect((await places()).filter((one) => one.cityId === DUSHANBE && one.isCurrent)).toHaveLength(
      1,
    );
  });

  it('MEET-3: исправить можно название, но не точку и не время прихода', async () => {
    const current = (await places()).find((one) => one.cityId === KHUJAND && one.isCurrent);
    const path = `/meeting-places/${current?.id}`;
    const fixed = ok(await ask('PATCH', path, { name: name('Стоянка', 'Истгоҳ') }));
    expect(fixed).toEqual({ ...current, name: name('Стоянка', 'Истгоҳ') });
    expect(await lastAudit()).toMatchObject({
      action: 'place.update',
      before: { name: current?.name },
      after: { name: name('Стоянка', 'Истгоҳ') },
    });
    for (const extra of [{ lat: 1 }, { arriveBeforeMin: 5 }])
      expect((await ask('PATCH', path, { name: name('Х'), ...extra })).status).toBe(400);
  });

  it('нет города, нет места, точка вне карты', async () => {
    const nobody = randomUUID();
    const post = (extra: object) => ask('POST', '/meeting-places', newPlace('Где-то', extra));
    expect((await post({ cityId: nobody })).status).toBe(404);
    expect(fields(await post({ lat: 91 }))).toMatchObject([{ path: 'lat' }]);
    expect((await ask('PATCH', `/meeting-places/${nobody}`, { name: name('Х') })).status).toBe(404);
  });
});

describe('маршруты и цены', () => {
  it('PRICE-2: старая заявка держит цену, новая берёт новую', async () => {
    const before = await order('2030-01-14');
    const route = adminRouteSchema.parse(
      ok(await ask('PATCH', `/routes/${THERE}`, { priceBack: 16000, priceFront: 18000 })),
    );
    expect(route).toMatchObject({ priceBack: 16000, priceFront: 18000, surcharge: 5000 });
    const after = await order('2030-01-15');
    expect((await look(before)).price).toBe(15000);
    expect(after.price).toBe(16000);
    expect((await catalog(after.who))[0]).toMatchObject({ priceBack: 16000, priceFront: 18000 });
    expect(await lastAudit()).toMatchObject({
      action: 'route.update',
      before: { priceBack: 15000 },
      after: { priceBack: 16000 },
    });
  });

  it('MEET-4: выключенный маршрут пропал из поиска, поездка осталась, нужна причина', async () => {
    const mine = await order('2030-01-16');
    const path = `/routes/${THERE}`;
    expect(fields(await ask('PATCH', path, { isActive: false }))).toMatchObject([
      { path: 'reason' },
    ]);
    ok(await ask('PATCH', path, { isActive: false, reason: 'Дорога закрыта' }));
    expect(await lastAudit()).toMatchObject({ reason: 'Дорога закрыта' });
    expect((await catalog(mine.who)).map(({ id }) => id)).not.toContain(THERE);
    expect((await look(mine)).trip?.id).toBe(mine.trip?.id);

    ok(await ask('PATCH', path, { isActive: true }));
    expect((await catalog(mine.who)).map(({ id }) => id)).toContain(THERE);
  });

  it('новый маршрут виден людям, когда у города есть место встречи', async () => {
    const city = adminCitySchema.parse(
      ok(await ask('POST', '/cities', { name: name('Истаравшан') })),
    );
    const body = {
      fromCityId: KHUJAND,
      toCityId: city.id,
      priceBack: 5000,
      priceFront: 6000,
      surcharge: 0,
      distanceKm: 75,
      durationMin: 90,
    };
    const key = randomUUID();
    const route = adminRouteSchema.parse(ok(await ask('POST', '/routes', body, key)));
    expect(route).toMatchObject({ to: { cityId: city.id }, polyline: null, isActive: true });
    // нажали ещё раз: тот же ответ, второго маршрута и записи в журнале нет
    expect(ok(await ask('POST', '/routes', body, key))).toEqual(route);
    expect(await prisma.auditLog.count({ where: { action: 'route.create' } })).toBe(1);

    const who = people.next();
    const isShown = async () => (await catalog(who)).some(({ id }) => id === route.id);
    expect(await isShown()).toBe(false);
    ok(await ask('POST', '/meeting-places', newPlace('Рынок', { cityId: city.id })));
    expect(await isShown()).toBe(true);

    expect(fields(await ask('POST', '/routes', body))).toEqual([
      { path: 'toCityId', code: 'taken' },
    ]);
    const same = { ...body, toCityId: KHUJAND };
    expect(fields(await ask('POST', '/routes', same))).toMatchObject([{ path: 'toCityId' }]);
    expect((await ask('POST', '/routes', { ...body, toCityId: randomUUID() })).status).toBe(404);
  });

  it('линию дороги можно поставить и убрать, в журнал она не попадает', async () => {
    const path = `/routes/${THERE}`;
    const line = '_p~iF~ps|U_ulLnnqC';
    expect(ok(await ask('PATCH', path, { polyline: line }))).toMatchObject({ polyline: line });
    const entry = await lastAudit();
    expect(entry).toMatchObject({ before: { hasPolyline: false }, after: { hasPolyline: true } });
    expect(JSON.stringify(entry)).not.toContain('ulLnnqC');
    // другое изменение линию не трогает
    expect(ok(await ask('PATCH', path, { distanceKm: 310 }))).toMatchObject({ polyline: line });
    expect(ok(await ask('PATCH', path, { polyline: null }))).toMatchObject({ polyline: null });
  });

  it('деньги целым числом, пустое изменение и чужой номер не проходят', async () => {
    const path = `/routes/${THERE}`;
    expect(fields(await ask('PATCH', path, { priceBack: 150.5 }))).toMatchObject([
      { path: 'priceBack' },
    ]);
    expect((await ask('PATCH', path, { priceBack: 0 })).status).toBe(400);
    expect((await ask('PATCH', path, {})).status).toBe(400);
    expect((await ask('PATCH', path, { reason: 'просто так' })).status).toBe(400);
    expect((await ask('PATCH', `/routes/${randomUUID()}`, { priceBack: 1 })).status).toBe(404);
    expect(adminRoutesSchema.parse(ok(await ask('GET', '/routes'))).length).toBeGreaterThan(1);
  });
});

describe('города', () => {
  it('название меняется, выключенный город закрывает свои маршруты', async () => {
    const path = `/cities/${DUSHANBE}`;
    ok(await ask('PATCH', path, { name: name('Душанбе-сити', 'Душанбе') }));
    expect(await lastAudit()).toMatchObject({
      action: 'city.update',
      before: { name: { ru: 'Душанбе' } },
      after: { name: { ru: 'Душанбе-сити' } },
    });
    const who = people.next();
    expect((await catalog(who))[0]?.to.city.ru).toBe('Душанбе-сити');

    expect(fields(await ask('PATCH', path, { isActive: false }))).toMatchObject([
      { path: 'reason' },
    ]);
    ok(await ask('PATCH', path, { isActive: false, reason: 'Проверка' }));
    expect((await catalog(who)).map(({ id }) => id)).not.toContain(THERE);
    const all = adminCitiesSchema.parse(ok(await ask('GET', '/cities')));
    expect(all.find(({ id }) => id === DUSHANBE)?.isActive).toBe(false);
    ok(await ask('PATCH', path, { isActive: true }));
    expect((await ask('PATCH', `/cities/${randomUUID()}`, { isActive: true })).status).toBe(404);
  });
});
