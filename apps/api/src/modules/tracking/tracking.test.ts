import { randomUUID } from 'node:crypto';
import {
  addDays,
  apiErrorSchema,
  requestViewSchema,
  shareLinkSchema,
  trackSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { createDriver } from '../../../test/drivers.js';
import { call, createPeople, type Person, type Reply } from '../../../test/people.js';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';

const TODAY = '2030-01-10';
const NOON = new Date(`${TODAY}T12:00:00+05:00`);
const MINUTE = 60_000;
const routeId = routes[0]?.id ?? '';
/** Прямо на юг: (40, 69) → (39, 69) → (38, 69). */
const LINE = '_ocsF_qcdL~hbE?~hbE?';

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let road = 0;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: false, now: NOON });
  const MAP_STYLE_URL = 'https://tiles.example/style';
  server = await startApp({ DATABASE_URL: database.url, MAP_STYLE_URL });
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 40);
  road = (await prisma.route.findUniqueOrThrow({ where: { id: routeId } })).durationMin;
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});

let slot = 0;
let departsAt = NOON;
beforeEach(async () => {
  departsAt = new Date(`${addDays(TODAY, ++slot)}T09:00:00+05:00`);
  server.clock.set(NOON);
  await prisma.route.update({ where: { id: routeId }, data: { polyline: LINE } });
});
const min = (minutes: number) => new Date(departsAt.getTime() + minutes * MINUTE);
const code = ({ json }: Reply) => apiErrorSchema.parse(json).code;

/** Машина с двумя пассажирами. На часах сервера столько минут после выезда. */
async function ride(data: Prisma.TripUncheckedUpdateInput, minutes: number) {
  const riders: { who: Person; requestId: string }[] = [];
  for (let i = 0; i < 2; i++) {
    const who = people.next();
    const body = {
      routeId,
      date: addDays(TODAY, slot),
      time: '09:00',
      shift: 'exact',
      seatsCount: 1,
      seatWish: 'any',
      isUrgent: false,
    };
    const reply = await call(server, who, 'POST', '/requests', body, randomUUID());
    riders.push({ who, requestId: requestViewSchema.parse(reply.json).id });
  }
  const [first, second] = riders;
  if (!first || !second) throw new Error('нет людей');
  const request = await prisma.request.findUniqueOrThrow({ where: { id: first.requestId } });
  const tripId = request.tripId ?? '';
  const driver = await createDriver(prisma, people.next(), NOON);
  const { driverId } = driver;
  const vehicle = await prisma.vehicle.findFirstOrThrow({ where: { driverId } });
  await prisma.trip.update({
    where: { id: tripId },
    data: { driverId, vehicleId: vehicle.id, departsAt, commissionRate: 0, ...data },
  });
  await prisma.request.updateMany({ where: { tripId }, data: { status: 'onboard' } });
  server.clock.set(min(minutes));
  const send = (points: [number, number, number][], who: Person = driver) =>
    call(server, who, 'POST', `/driver/trips/${tripId}/locations`, {
      points: points.map(([lat, lng, at]) => ({ lat, lng, at: min(at) })),
    });
  const look = (who = first.who, query = '') =>
    call(server, who, 'GET', `/trips/${tripId}/track${query}`);
  return {
    tripId,
    driver,
    first,
    second,
    plate: vehicle.plate,
    send,
    look,
    track: async (query = '') => trackSchema.parse((await look(first.who, query)).json),
    saved: async () =>
      (
        await prisma.tripLocation.findMany({ where: { tripId }, orderBy: { recordedAt: 'asc' } })
      ).map(({ recordedAt }) => (recordedAt.getTime() - departsAt.getTime()) / MINUTE),
  };
}
const moving = () => ({ status: 'in_progress' as const, startedAt: min(0) });

it('SAFE-4: храним только путь от «Едем» до «Завершить», повтор не задваивает', async () => {
  const { send, saved, tripId } = await ride(moving(), 60);
  const batch: [number, number, number][] = [
    [40, 69, -5],
    [40, 69, 0],
    [39.9, 69, 30],
  ];
  expect((await send(batch)).status).toBe(204);
  expect((await send(batch)).status).toBe(204);
  expect(await saved()).toEqual([0, 30]);
  // BOARD-9: часы телефона спешат
  await send([[39.8, 69, 500]]);
  expect(await saved()).toEqual([0, 30, 60]);

  // сети не было, путь дошёл уже после завершения
  await prisma.trip.update({
    where: { id: tripId },
    data: { status: 'completed', completedAt: min(300) },
  });
  server.clock.set(min(400));
  expect(
    (
      await send([
        [38, 69, 290],
        [38, 69, 301],
      ])
    ).status,
  ).toBe(204);
  expect(await saved()).toEqual([0, 30, 60, 290]);
});

it('точки принимаем только от водителя этой поездки и только после «Едем»', async () => {
  const { send, tripId, first, saved } = await ride({ status: 'boarding' }, 1);
  expect(code(await send([[40, 69, 0]]))).toBe('TRIP_CHANGED');
  expect(code(await send([[40, 69, 0]], first.who))).toBe('NOT_FOUND');
  expect(code(await send([]))).toBe('VALIDATION');
  expect(code(await send([[91, 69, 0]]))).toBe('VALIDATION');
  await prisma.trip.update({ where: { id: tripId }, data: { status: 'cancelled' } });
  expect(code(await send([[40, 69, 0]]))).toBe('TRIP_CLOSED');
  expect(await saved()).toEqual([]);
});

it('прибытие: по пройденной части линии от последней точки', async () => {
  const { send, track } = await ride(moving(), 60);
  // точек ещё нет: по времени выезда
  expect(await track()).toMatchObject({
    position: null,
    arrivesAt: min(road).toISOString(),
    polyline: null,
  });
  await send([
    [39.5, 69, 40],
    [39.9, 69, 10],
  ]);
  const { position, arrivesAt } = await track();
  expect(position).toEqual({ lat: 39.5, lng: 69, at: min(40).toISOString() });
  expect(new Date(arrivesAt ?? 0).getTime()).toBeCloseTo(min(40 + road * 0.75).getTime(), -3);
  expect((await track('?line=true')).polyline).toBe(LINE);

  // линии нет: место показываем, время по выезду
  await prisma.route.update({ where: { id: routeId }, data: { polyline: null } });
  expect(await track()).toMatchObject({ position, arrivesAt: min(road).toISOString() });
  // опаздывают: прибытие не бывает в прошлом
  server.clock.set(min(road + 20));
  expect((await track()).arrivesAt).toBe(min(road + 20).toISOString());
});

it('до выезда места машины нет, после завершения тоже', async () => {
  const { track, tripId } = await ride({ status: 'confirmed' }, -10);
  expect(await track()).toMatchObject({ position: null, arrivesAt: min(road).toISOString() });
  await prisma.tripLocation.create({ data: { tripId, lat: 38, lng: 69, recordedAt: min(290) } });
  await prisma.trip.update({
    where: { id: tripId },
    data: { status: 'completed', completedAt: min(300) },
  });
  expect(await track()).toMatchObject({ position: null, arrivesAt: null });
});

it('чужой, отменивший и не пришедший машину не видят', async () => {
  const { look, first, second } = await ride(moving(), 10);
  expect((await look(second.who)).status).toBe(200);
  expect(code(await look(people.next()))).toBe('NOT_FOUND');
  for (const status of ['no_show', 'cancelled_by_passenger'] as const) {
    await prisma.request.update({ where: { id: first.requestId }, data: { status } });
    expect(code(await look())).toBe('NOT_FOUND');
  }
});

it('SAFE-3: номер машины и телефон водителя в заявке, пока не вышел срок', async () => {
  const { tripId, first, driver, plate } = await ride({ status: 'confirmed' }, -10);
  const car = async () => {
    const reply = await call(server, first.who, 'GET', `/requests/${first.requestId}`);
    return requestViewSchema.parse(reply.json).car;
  };
  expect(await car()).toEqual({ plate, phone: driver.phone });
  const data = { status: 'completed' as const, completedAt: min(300) };
  await prisma.trip.update({ where: { id: tripId }, data });
  server.clock.set(min(300 + 24 * 60 - 1));
  expect(await car()).toEqual({ plate, phone: driver.phone });
  server.clock.set(min(300 + 24 * 60));
  expect(await car()).toEqual({ plate, phone: null });

  // не пришёл: он может искать машину. Отменил: телефон больше не его дело
  await prisma.request.update({ where: { id: first.requestId }, data: { status: 'no_show' } });
  expect(await car()).not.toBeNull();
  const cancelled = { status: 'cancelled_by_passenger' as const };
  await prisma.request.update({ where: { id: first.requestId }, data: cancelled });
  expect(await car()).toBeNull();
});

describe('ссылка для близких', () => {
  const share = (who: Person, tripId: string) =>
    call(server, who, 'POST', `/trips/${tripId}/share`, undefined, randomUUID());
  const link = async (who: Person, tripId: string) => {
    const reply = await share(who, tripId);
    expect(reply).toMatchObject({ status: 200 });
    return new URL(shareLinkSchema.parse(reply.json).url);
  };
  const open = async ({ pathname, search }: URL) => {
    const response = await server.fetch(pathname + search);
    return { status: response.status, headers: response.headers, html: await response.text() };
  };

  it('SAFE-2: машина, путь и прибытие, но ни имён, ни телефонов', async () => {
    const { tripId, first, second, driver, plate, send } = await ride(moving(), 60);
    const url = await link(first.who, tripId);
    expect(url.pathname).toMatch(/^\/s\/[\w-]{22}$/);
    // SAFE-6: одна ссылка на поездку
    expect((await link(second.who, tripId)).href).toBe(url.href);
    expect((await open(url)).html).toContain('пока не видно');

    await send([[39.5, 69, 40]]);
    const { status, headers, html } = await open(url);
    expect(status).toBe(200);
    for (const text of [plate, 'Машина в пути', 'Худжанд → Душанбе', 'сегодня в 09:40'])
      expect(html).toContain(text);
    expect(html).toContain('data-position="39.5,69"');
    expect(html).toContain('data-style="https://tiles.example/style"');
    expect(html).toContain('data-line="_');
    for (const { name, phone } of [driver, first.who, second.who]) {
      expect(html).not.toContain(name);
      expect(html).not.toContain(phone);
    }
    expect(html).not.toContain(tripId);
    expect(headers.get('cache-control')).toBe('no-store');
    expect(headers.get('referrer-policy')).toBe('no-referrer');
    expect(headers.get('content-security-policy')).toContain("script-src 'self';");
    // линия дороги у открытой страницы уже есть
    url.searchParams.set('refresh', '1');
    expect((await open(url)).html).toContain('data-line=""');
    // токен это ключ к поездке, в журнал он не попадает
    expect(server.logs.join()).not.toContain(url.pathname.slice(3));
  });

  it('SAFE-2: после завершения машины на странице нет', async () => {
    const { tripId, first, plate, send } = await ride(moving(), 60);
    const url = await link(first.who, tripId);
    await send([[39.5, 69, 40]]);
    const end = async (data: Prisma.TripUncheckedUpdateInput) => {
      await prisma.trip.update({ where: { id: tripId }, data });
      const { html } = await open(url);
      for (const hidden of [plate, '39.5', '<script']) expect(html).not.toContain(hidden);
      return html;
    };
    const done = await end({ status: 'completed', completedAt: min(300) });
    expect(done).toContain('Поездка завершена');
    expect(await end({ status: 'cancelled' })).toContain('Поездка отменена');
    expect(code(await share(first.who, tripId))).toBe('TRIP_CLOSED');
  });

  it('SAFE-6: до выезда время, водитель отменил: ищем другую машину, язык того, кто поделился', async () => {
    const { tripId, first, plate } = await ride({ status: 'confirmed' }, -30);
    await prisma.user.update({ where: { id: first.who.id }, data: { language: 'tg' } });
    const url = await link(first.who, tripId);
    expect(url.searchParams.get('l')).toBe('tg');
    expect((await open(url)).html).toContain('lang="tg"');
    url.search = '';
    const before = (await open(url)).html;
    expect(before).toContain('Выезд сегодня в 09:00');
    expect(before).not.toContain('data-position');
    const data = { status: 'gathering' as const, driverId: null, vehicleId: null };
    await prisma.trip.update({ where: { id: tripId }, data: { ...data, commissionRate: null } });
    const { html } = await open(url);
    expect(html).toContain('Ищем другую машину');
    expect(html).not.toContain(plate);
    expect(code(await share(first.who, tripId))).toBe('TRIP_CHANGED');
  });

  it('чужой ссылку не получит, выдуманная не работает', async () => {
    const { tripId } = await ride(moving(), 10);
    expect(code(await share(people.next(), tripId))).toBe('NOT_FOUND');
    for (const path of ['/s/AAAAAAAAAAAAAAAAAAAAAA', '/s/%3Cscript%3E?l=%3Cb%3E']) {
      const { status, html } = await open(new URL(path, 'http://x'));
      expect(status).toBe(404);
      expect(html).toContain('Ссылка не работает');
      expect(html).not.toContain('<script');
    }
  });

  it('скрипт и карта лежат на своём сервере', async () => {
    for (const [file, type] of [
      ['share.js', 'javascript'],
      ['map/maplibre-gl.mjs', 'javascript'],
      ['map/maplibre-gl-worker.mjs', 'javascript'],
      ['map/maplibre-gl.css', 'css'],
    ] as const) {
      const response = await server.fetch(`/s/assets/${file}`);
      await response.body?.cancel();
      expect(response.status, file).toBe(200);
      expect(response.headers.get('content-type'), file).toContain(type);
    }
    expect((await server.fetch('/s/assets/map/package.json')).status).toBe(404);
  });
});
