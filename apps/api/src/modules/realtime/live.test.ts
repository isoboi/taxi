import { randomUUID } from 'node:crypto';
import {
  liveTicketSchema,
  requestViewSchema,
  type TakeResult,
  takeResultSchema,
  tripViewSchema,
  type Watch,
} from '@taxi/shared';
import { io, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { id, routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { call, createPeople, type Person } from '../../../test/people.js';
import { askAdmin, signInStaff, type Worker } from '../../../test/staff.js';
import { redisUrl } from '../../../test/redis.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { LiveService } from '../../common/live.service.js';
import type { PrismaService } from '../../common/prisma.service.js';
import { TokensService } from '../auth/tokens.service.js';
import { createLiveSender } from './live.adapter.js';

type Server = Awaited<ReturnType<typeof startApp>>;
const NOON = new Date('2030-01-10T12:00:00+05:00');
const routeId = routes[0]?.id ?? '';
const driver = { driverId: id(8, 1), vehicleId: id(9, 1), commissionRate: 0 };

/** first и second связаны через Redis, alone до Redis не достаёт. */
let first: Server;
let second: Server;
let alone: Server;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
const sockets: Socket[] = [];

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: new Date() });
  const env = { DATABASE_URL: database.url, REDIS_URL: redisUrl() };
  // по очереди: настройки сервер берёт из общего окружения
  first = await startApp(env);
  second = await startApp(env);
  alone = await startApp({ DATABASE_URL: database.url });
  for (const { clock } of [first, second, alone]) clock.set(NOON);
  people = await createPeople(first, prisma, 60);
});
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.disconnect();
});
afterAll(async () => {
  await Promise.all([first, second, alone].map(({ app }) => app.close()));
  await prisma.$disconnect();
});

let days = 0;
/** Каждому тесту свой день: чужие заявки не подсядут и чужих событий нет. */
const newDate = () => `2030-01-${String(11 + (days++ % 13)).padStart(2, '0')}`;

async function connect(server: Server, token: unknown): Promise<Socket> {
  const socket = io(await server.app.getUrl(), {
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    auth: { token },
  });
  sockets.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  return socket;
}

/** Подключённый телефон: что пришло и просьба слушать. */
async function phone(server: Server, who: Person) {
  const socket = await connect(server, who.access);
  const events: [string, unknown][] = [];
  socket.onAny((name: string, data: unknown) => events.push([name, data]));
  const ask = (name: string, body: unknown) =>
    socket.timeout(5000).emitWithAck(name, body) as Promise<boolean>;
  return {
    socket,
    events,
    names: () => events.map(([name]) => name).sort(),
    watch: (watch: Watch) => ask('watch', watch),
    unwatch: (watch: Watch) => ask('unwatch', watch),
    ask,
    /** Всё, что сервер успел отправить раньше, уже дошло: сообщения идут по порядку. */
    flush: () => ask('unwatch', { kind: 'trip', tripId: id(99, 1) }),
  };
}

async function wish(server: Server, who: Person, date: string) {
  const { json, status } = await call(
    server,
    who,
    'POST',
    '/requests',
    {
      routeId,
      date,
      time: '10:00',
      shift: 'min60',
      seatsCount: 1,
      seatWish: 'any',
      isUrgent: false,
    },
    randomUUID(),
  );
  expect({ status, json }).toMatchObject({ status: 200 });
  return requestViewSchema.parse(json);
}
const hold = (server: Server, who: Person, tripId: string, seats: number[]) =>
  call(server, who, 'POST', `/trips/${tripId}/hold`, { seats });
async function sit(server: Server, who: Person, tripId: string, seat: number): Promise<TakeResult> {
  expect(await hold(server, who, tripId, [seat])).toMatchObject({ status: 200 });
  const { window } = tripViewSchema.parse(
    (await call(server, who, 'GET', `/trips/${tripId}`)).json,
  );
  const body = { seats: [seat], seenTime: window };
  const { json } = await call(server, who, 'POST', `/trips/${tripId}/take`, body, randomUUID());
  return takeResultSchema.parse(json);
}
const tripOf = async (requestId: string) =>
  (await prisma.request.findUniqueOrThrow({ where: { id: requestId } })).tripId ?? '';
async function group(server = first) {
  const [owner, date] = [people.next(), newDate()];
  const request = await wish(server, owner, date);
  return { owner, date, requestId: request.id, tripId: await tripOf(request.id) };
}

describe('вход', () => {
  it('A-17: без входа и с чужим токеном не пускает', async () => {
    const who = people.next();
    const stranger = await first.app
      .get(TokensService)
      .signAccess({ userId: who.id, sessionId: randomUUID() }, 60);
    for (const token of [undefined, 1, 'мусор', `${who.access}x`, stranger])
      await expect(connect(first, token)).rejects.toThrow('UNAUTHORIZED');
    await expect(connect(first, who.access)).resolves.toBeTruthy();
  });

  it('вышел из аккаунта: связь рвётся сразу, даже на другом сервере и без Redis', async () => {
    for (const [from, to] of [
      [first, second],
      [alone, alone],
    ] as const) {
      const login = { phone: `+99290${days}0000${from === first ? 1 : 2}` };
      const user = await prisma.user.create({ data: { name: 'Тест', ...login } });
      const tokens = to.app.get(TokensService);
      const session = await prisma.session.create({
        data: {
          userId: user.id,
          app: 'passenger',
          refreshHash: randomUUID(),
          expiresAt: new Date('2031-01-01'),
        },
      });
      const refresh = tokens.firstRefresh(session.id);
      await prisma.session.update({
        where: { id: session.id },
        data: { refreshHash: tokens.hashRefresh(refresh) },
      });
      const access = await tokens.signAccess({ userId: user.id, sessionId: session.id }, 60);
      const socket = await connect(to, access);
      const closed = new Promise((resolve) => socket.once('disconnect', resolve));
      await from.fetch('/v1/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh }),
      });
      expect(await closed).toBe('io server disconnect');
      await expect(connect(to, access)).rejects.toThrow('UNAUTHORIZED');
    }
  });
});

describe('кто что слышит', () => {
  it('SEAT-13: держат, отпустили, заняли. Слышат схема, список машин и попутчик', async () => {
    const { owner, date, tripId, requestId } = await group();
    const [viewer, lister, rider, actor] = await Promise.all([
      phone(first, people.next()),
      phone(second, people.next()),
      phone(second, owner),
      Promise.resolve(people.next()),
    ]);
    expect(await viewer.watch({ kind: 'trip', tripId })).toBe(true);
    expect(await lister.watch({ kind: 'cars', routeId, date })).toBe(true);
    const all = [viewer, lister, rider];
    const expectOne = async (act: () => Promise<unknown>) => {
      for (const { events } of all) events.length = 0;
      await act();
      await vi.waitFor(() => {
        expect(viewer.events).toEqual([['trip.changed', { tripId }]]);
        expect(lister.events).toEqual([['cars.changed', { routeId, date }]]);
        expect(rider.events).toEqual([['request.changed', { requestId }]]);
      });
    };
    await expectOne(() => hold(first, actor, tripId, [4]));
    await expectOne(() => call(first, actor, 'DELETE', `/trips/${tripId}/hold`));
    await expectOne(() => hold(first, actor, tripId, [4]));
    await expectOne(async () => {
      const { window } = tripViewSchema.parse(
        (await call(first, actor, 'GET', `/trips/${tripId}`)).json,
      );
      const body = { seats: [4], seenTime: window };
      await call(first, actor, 'POST', `/trips/${tripId}/take`, body, randomUUID());
    });
  });

  it('A-17: в событиях только номера, данных попутчика нет', async () => {
    const { owner, date, tripId } = await group();
    const [viewer, joined] = [await phone(first, people.next()), people.next()];
    await viewer.watch({ kind: 'trip', tripId });
    await viewer.watch({ kind: 'cars', routeId, date });
    await sit(first, joined, tripId, 4);
    await vi.waitFor(() => expect(viewer.events.length).toBeGreaterThanOrEqual(4));
    const text = JSON.stringify(viewer.events);
    for (const { id, name, phone } of [owner, joined])
      for (const secret of [id, name, phone]) expect(text).not.toContain(secret);
    expect(new Set(viewer.names())).toEqual(new Set(['cars.changed', 'trip.changed']));
  });

  it('чужие заявки не слышно, свои слышно на обоих телефонах', async () => {
    const { owner, date, requestId } = await group();
    const [mine, tablet, stranger] = await Promise.all([
      phone(first, owner),
      phone(second, owner),
      phone(first, people.next()),
    ]);
    await call(first, owner, 'POST', `/requests/${requestId}/cancel`, undefined, randomUUID());
    for (const one of [mine, tablet])
      await vi.waitFor(() => expect(one.events).toEqual([['request.changed', { requestId }]]));
    await wish(first, people.next(), date);
    await stranger.flush();
    expect(stranger.events).toEqual([]);
  });

  it('SEAT-15: закрытую поездку слышит участник, а посторонний нет', async () => {
    const { owner, tripId } = await group();
    await prisma.trip.update({
      where: { id: tripId },
      data: { ...driver, status: 'in_progress', departsAt: NOON },
    });
    const [member, stranger] = [await phone(first, owner), await phone(first, people.next())];
    expect(await member.watch({ kind: 'trip', tripId })).toBe(true);
    expect(await stranger.watch({ kind: 'trip', tripId })).toBe(false);
    expect(await stranger.watch({ kind: 'trip', tripId: randomUUID() })).toBe(false);
  });

  it('комнату другого человека по имени не открыть, мусор не ломает связь', async () => {
    const { owner } = await group();
    const one = await phone(first, people.next());
    for (const body of [
      `user:${owner.id}`,
      { kind: 'user', userId: owner.id },
      { kind: 'trip', tripId: `user:${owner.id}` },
      null,
      [],
      { kind: 'cars', routeId, date: 'вчера' },
    ])
      expect(await one.ask('watch', body)).toBe(false);
    expect(await one.watch({ kind: 'cars', routeId, date: '2030-01-20' })).toBe(true);
  });

  it('комнат не больше, чем нужно приложению', async () => {
    const one = await phone(first, people.next());
    const answers = [];
    for (let i = 0; i < 40; i++)
      answers.push(await one.watch({ kind: 'cars', routeId: randomUUID(), date: '2030-01-20' }));
    expect(answers[0]).toBe(true);
    expect(answers.at(-1)).toBe(false);
  });

  it('«не слушать» сразу после «слушать»: событий нет', async () => {
    const { tripId } = await group();
    const one = await phone(first, people.next());
    const watch: Watch = { kind: 'trip', tripId };
    await Promise.all([one.watch(watch), one.unwatch(watch)]);
    await hold(first, people.next(), tripId, [4]);
    await one.flush();
    expect(one.events).toEqual([]);
  });
});

describe('сотрудники', () => {
  const ticket = async (server: Server, { cookie }: Worker) =>
    liveTicketSchema.parse((await askAdmin(server, cookie, 'POST', '/live')).json).token;
  async function desk(server: Server, who: Worker) {
    const socket = await connect(server, await ticket(server, who));
    const events: [string, unknown][] = [];
    socket.onAny((name: string, data: unknown) => events.push([name, data]));
    return { socket, events };
  }

  it('A-16: SOS приходит в админку сразу, и с другого сервера. Внутри только номер', async () => {
    const zarina = await signInStaff(first, prisma, 'dispatcher');
    const [here, there] = [await desk(first, zarina), await desk(second, zarina)];
    const rider = people.next();
    const passenger = await phone(first, rider);
    const sent = await call(first, rider, 'POST', '/sos', { lat: 39.5, lng: 69 });
    const id = (sent.json as { id: string }).id;
    for (const { events } of [here, there])
      await vi.waitFor(() => expect(events).toEqual([['sos.created', { id }]]));

    // взяли и решили: у остальных случай тоже обновится
    await askAdmin(first, zarina.cookie, 'POST', `/attention/sos/${id}/take`);
    await askAdmin(first, zarina.cookie, 'PATCH', `/sos/${id}`, { resolution: 'помогли' });
    await vi.waitFor(() =>
      expect(there.events.slice(1)).toEqual([
        ['attention.changed', {}],
        ['attention.changed', {}],
      ]),
    );
    await passenger.flush();
    expect(passenger.events).toEqual([]);
  });

  it('пропуск действует минуту, для запросов не подходит, чужие поездки с ним не слышно', async () => {
    const zarina = await signInStaff(first, prisma, 'moderator');
    const token = await ticket(first, zarina);
    const asUser = await first.fetch('/v1/me', { headers: { Authorization: `Bearer ${token}` } });
    expect(asUser.status).toBe(401);
    const { tripId } = await group();
    const { socket } = await desk(first, zarina);
    const answer: unknown = await socket.emitWithAck('watch', { kind: 'trip', tripId });
    expect(answer).toBe(false);
    first.clock.set(new Date(NOON.getTime() + 61_000));
    await expect(connect(first, token)).rejects.toThrow('UNAUTHORIZED');
    first.clock.set(NOON);
  });

  it('STAFF-4: вышел, сбросили вход или выключили: связь рвётся сразу', async () => {
    const admin = await signInStaff(first, prisma, 'admin');
    const ends: ((who: Worker) => Promise<{ status: number }>)[] = [
      (who) => askAdmin(first, who.cookie, 'POST', '/auth/logout'),
      (who) =>
        askAdmin(first, admin.cookie, 'POST', `/staff/${who.id}/reset`, { reason: 'телефон' }),
      (who) =>
        askAdmin(first, admin.cookie, 'PATCH', `/staff/${who.id}`, {
          isActive: false,
          reason: 'уволен',
        }),
    ];
    for (const end of ends) {
      const who = await signInStaff(first, prisma, 'dispatcher');
      const token = await ticket(second, who);
      const { socket } = await desk(second, who);
      const closed = new Promise((resolve) => socket.once('disconnect', resolve));
      expect((await end(who)).status).toBeLessThan(300);
      expect(await closed).toBe('io server disconnect');
      await expect(connect(second, token)).rejects.toThrow('UNAUTHORIZED');
    }
  });
});

describe('когда отправляем', () => {
  it('ошибка: ничего не сохранилось, события нет', async () => {
    const { tripId } = await group();
    const one = await phone(first, people.next());
    await one.watch({ kind: 'trip', tripId });
    const [a, b] = [people.next(), people.next()];
    await hold(first, a, tripId, [4]);
    await vi.waitFor(() => expect(one.events).toHaveLength(1));
    expect(await hold(first, b, tripId, [4])).toMatchObject({ status: 409 });
    // нечего отпускать: на экране ничего не поменялось
    await call(first, b, 'DELETE', `/trips/${tripId}/hold`);
    await one.flush();
    expect(one.events).toHaveLength(1);
  });

  it('когда событие пришло, сервер уже отдаёт новые данные', async () => {
    const { tripId } = await group();
    const who = people.next();
    const one = await phone(second, who);
    await one.watch({ kind: 'trip', tripId });
    const seen = new Promise<unknown>((resolve) =>
      one.socket.once('trip.changed', () =>
        resolve(call(second, who, 'GET', `/trips/${tripId}`).then(({ json }) => json)),
      ),
    );
    await hold(first, people.next(), tripId, [4]);
    expect(tripViewSchema.parse(await seen).seats[3]?.status).toBe('held');
  });

  it('SEAT-14: выбрал место в другой машине, прежняя тоже обновилась', async () => {
    const [old, next] = [await group(), await group()];
    const [one, who] = [await phone(first, people.next()), people.next()];
    await hold(first, who, old.tripId, [4]);
    await one.watch({ kind: 'trip', tripId: old.tripId });
    await hold(first, who, next.tripId, [4]);
    await vi.waitFor(() => expect(one.events).toEqual([['trip.changed', { tripId: old.tripId }]]));
  });

  it('Redis не отвечает: места заказывают, свои события приходят', async () => {
    const { owner, tripId, requestId } = await group(alone);
    const one = await phone(alone, owner);
    await sit(alone, people.next(), tripId, 4);
    await vi.waitFor(() => expect(one.events).toContainEqual(['request.changed', { requestId }]));
  });
});

it('SEAT-13: событие из worker доходит до телефона на любом сервере', async () => {
  const { tripId } = await group();
  const [a, b] = [await phone(first, people.next()), await phone(second, people.next())];
  for (const one of [a, b]) expect(await one.watch({ kind: 'trip', tripId })).toBe(true);
  const sender = createLiveSender(redisUrl());
  try {
    const live = new LiveService(prisma as PrismaService);
    live.attach(sender.server);
    await vi.waitFor(
      async () => {
        await live.transaction((tx) => {
          live.toWatchers(tx, { kind: 'trip', tripId }, 'trip.changed', { tripId });
          return Promise.resolve();
        });
        for (const one of [a, b]) expect(one.events).toContainEqual(['trip.changed', { tripId }]);
      },
      { timeout: 5000, interval: 100 },
    );
  } finally {
    sender.close();
  }
});
