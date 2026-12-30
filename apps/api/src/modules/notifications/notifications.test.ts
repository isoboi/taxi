import { randomUUID } from 'node:crypto';
import {
  addDays,
  type DriverTrip,
  driverTripSchema,
  requestViewSchema,
  waitingRidersSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { createDriver } from '../../../test/drivers.js';
import { call, createPeople, type Person } from '../../../test/people.js';
import { SmsService } from '../../common/sms.service.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { RidersFoundService } from '../trips/riders-found.service.js';
import type { PushMessage, PushResult } from './expo-push.js';
import { PushService } from './push.service.js';
import { NotificationSender } from './sender.service.js';

const TODAY = '2030-01-10';
const NOON = new Date(`${TODAY}T12:00:00+05:00`);
const MINUTE = 60_000;

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let sender: NotificationSender;

let pushes: PushMessage[] = [];
let texts: { phone: string; text: string; id: string }[] = [];
const accepted = (): PushResult => ({ ok: true, id: randomUUID() });
let onPush: (message: PushMessage) => PushResult = accepted;
let onSms: () => void = () => undefined;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: NOON });
  server = await startApp({ DATABASE_URL: database.url });
  // вход действует от времени выдачи
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 80);
  sender = server.app.get(NotificationSender);
  vi.spyOn(server.app.get(PushService), 'send').mockImplementation((messages) => {
    pushes.push(...messages);
    return Promise.resolve(messages.map((one) => onPush(one)));
  });
  vi.spyOn(server.app.get(SmsService), 'send').mockImplementation((phone, text, id) => {
    texts.push({ phone, text, id });
    return Promise.resolve(onSms());
  });
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});

let slot = 0;
let routeId = '';
let date = '';
beforeEach(async () => {
  await prisma.notification.deleteMany();
  routeId = routes[slot % 2]?.id ?? '';
  date = addDays(TODAY, 1 + (slot >> 1));
  slot++;
  server.clock.set(NOON);
  [pushes, texts, onPush, onSms] = [[], [], accepted, () => undefined];
});

const tick = (ms: number) => server.clock.set(new Date(server.clock.now().getTime() + ms));
const at = (time: string) => new Date(`${date}T${time}:00+05:00`);
const drain = async () => {
  while ((await sender.sendBatch()) > 0);
};
const token = () => `ExponentPushToken[${randomUUID()}]`;
const withPhone = async (
  who: Person,
  pushToken = token(),
  app = 'passenger',
  pushEnabled = true,
) => {
  const session = { userId: who.id, app, refreshHash: randomUUID() };
  await prisma.device.create({
    data: {
      app,
      pushToken,
      pushEnabled,
      platform: 'android',
      user: { connect: { id: who.id } },
      session: { create: { ...session, expiresAt: new Date('2031-01-01') } },
    },
  });
  return pushToken;
};
const ask = async (time: string, extra: object = {}, who = people.next()) => {
  tick(1000);
  const base = { routeId, date, shift: 'min60', seatsCount: 1, seatWish: 'any', isUrgent: false };
  const body = { ...base, time, ...extra };
  const reply = await call(server, who, 'POST', '/requests', body, randomUUID());
  expect(reply).toMatchObject({ status: 200 });
  return { ...requestViewSchema.parse(reply.json), who };
};
const newDriver = () => createDriver(prisma, people.next(), NOON);
const accept = async (who: Person, requestId: string): Promise<DriverTrip> => {
  const path = `/driver/requests?routeId=${routeId}&date=${date}`;
  const { items } = waitingRidersSchema.parse((await call(server, who, 'GET', path)).json);
  const item = items.find((one) => one.requestId === requestId);
  if (!item) throw new Error('заявки нет в списке');
  const { tripId, departsAt, price } = item;
  const body = { tripId, departsAt, price };
  const reply = await call(server, who, 'POST', `/driver/requests/${requestId}/accept`, body);
  expect(reply).toMatchObject({ status: 200 });
  return driverTripSchema.parse(reply.json);
};
/** Готовое сообщение: одинокий пассажир, которого взял водитель. */
const found = async (withApp = true) => {
  const rider = await ask('09:00');
  const pushToken = withApp ? await withPhone(rider.who) : '';
  const driver = await newDriver();
  const car = await accept(driver, rider.id);
  return { rider, driver, car, pushToken };
};
const rows = (type: string, channel: 'push' | 'sms') =>
  prisma.notification.findMany({ where: { type, channel } });

describe('PUT /me/device', () => {
  const put = (who: Person, body: object) =>
    call(server, who, 'PUT', '/me/device', { platform: 'android', pushEnabled: true, ...body });

  it('один вход это один адрес, у адреса один хозяин', async () => {
    const [a, b, pushToken] = [people.next(), people.next(), token()];
    expect((await put(a, { pushToken: token() })).status).toBe(204);
    expect((await put(a, { pushToken })).status).toBe(204);
    expect(await prisma.device.findMany({ where: { userId: a.id } })).toMatchObject([
      { pushToken, app: 'passenger', pushEnabled: true },
    ]);
    // на том же телефоне вошёл другой
    expect((await put(b, { pushToken })).status).toBe(204);
    expect(await prisma.device.findMany({ where: { pushToken } })).toMatchObject([
      { userId: b.id },
    ]);
    expect((await put(b, { pushToken: null, pushEnabled: false })).status).toBe(204);
    expect(await prisma.device.count({ where: { userId: b.id } })).toBe(0);
  });

  it('чужой вид адреса не принимаем', async () => {
    const who = people.next();
    for (const body of [{ pushToken: 'https://example.com' }, { pushToken: null }, {}])
      expect((await put(who, body)).status).toBe(400);
  });
});

describe('отправка', () => {
  it('driver_found: push без телефона и SMS с телефоном водителя, каждое один раз', async () => {
    const { driver, pushToken, rider } = await found();
    // два процесса сразу: одну строку берёт один
    await Promise.all([sender.sendBatch(), sender.sendBatch(), sender.sendBatch()]);
    await drain();
    const mine = pushes.filter(({ to }) => to === pushToken);
    expect(mine).toMatchObject([
      { title: 'Водитель найден', channelId: 'important', priority: 'high', sound: 'default' },
    ]);
    expect(mine[0]?.body).toMatch(/Toyota Camry, белый, \d{4}DT01\. Выезд .*09:00$/);
    expect(JSON.stringify(pushes)).not.toMatch(/\+?992\d+/);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toMatchObject({ phone: rider.who.phone });
    expect(texts[0]?.text).toContain(driver.phone);
    expect(await rows('driver_found', 'push')).toMatchObject([{ status: 'sent', attempts: 1 }]);
    expect(server.logs.join()).not.toContain(driver.phone);
  });

  it('нет приложения: driver_found одной SMS, а не двумя', async () => {
    await found(false);
    await drain();
    expect(pushes).toEqual([]);
    expect(texts).toHaveLength(1);
  });

  it('SEAT-11: заказал другому и сам без приложения: SMS обоим', async () => {
    const rider = { name: 'Мадина', phone: '+992009999999' };
    const booked = await ask('09:00', { rider });
    await drain();
    expect(texts.map(({ phone }) => phone)).toEqual([rider.phone]);
    expect(texts[0]?.text).toMatch(/^Вы записаны: .*, выезд с 08:00 до 10:00\./);
    texts = [];
    await accept(await newDriver(), booked.id);
    await drain();
    expect(texts.map(({ phone }) => phone).sort()).toEqual([booked.who.phone, rider.phone].sort());
  });

  it('уведомления выключены или адрес умер: SMS, мёртвый адрес удаляем', async () => {
    const [off, gone] = [await ask('09:00'), await ask('09:00')];
    await ask('09:00');
    await withPhone(off.who, token(), 'passenger', false);
    const dead = await withPhone(gone.who);
    onPush = () => ({ ok: false, isGone: true, error: 'Expo: DeviceNotRegistered' });
    await ask('09:00');
    await drain();
    const full = texts.filter(({ text }) => text.startsWith('Все места заняты. Выезд'));
    expect(full.map(({ phone }) => phone)).toEqual(
      expect.arrayContaining([off.who.phone, gone.who.phone]),
    );
    expect(await prisma.device.count({ where: { pushToken: dead } })).toBe(0);
    expect(pushes).toHaveLength(1);
  });

  it('сбой: пять попыток с растущей паузой, номер сообщения один', async () => {
    await found(false);
    onSms = () => {
      throw new Error('нет связи с +992000001234');
    };
    const pauses: number[] = [];
    for (let i = 0; i < 6; i++) {
      await drain();
      const [row] = await rows('driver_found', 'sms');
      if (row?.status !== 'pending') break;
      const pause = row.nextAttemptAt.getTime() - server.clock.now().getTime();
      pauses.push(pause / 1000);
      tick(pause - 1);
      expect(await sender.sendBatch()).toBe(0);
      tick(1);
    }
    expect(pauses).toEqual([10, 30, 120, 300]);
    expect(texts).toHaveLength(5);
    expect(new Set(texts.map(({ id }) => id)).size).toBe(1);
    const [row] = await rows('driver_found', 'sms');
    expect(row).toMatchObject({ status: 'failed', attempts: 5 });
    expect(row?.error).not.toContain('992000001234');
  });

  it('процесс умер посреди отправки: через две минуты строку берут снова', async () => {
    await found(false);
    await prisma.notification.deleteMany({ where: { channel: 'push' } });
    const claimed = {
      attempts: 1,
      nextAttemptAt: new Date(server.clock.now().getTime() + 2 * MINUTE),
    };
    await prisma.notification.updateMany({ data: claimed });
    expect(await sender.sendBatch()).toBe(0);
    tick(2 * MINUTE);
    await drain();
    expect(texts).toHaveLength(1);
  });

  it('опоздавшее не отправляем', async () => {
    await found();
    server.clock.set(at('09:01'));
    await drain();
    expect([...pushes, ...texts]).toEqual([]);
    for (const row of await prisma.notification.findMany())
      expect(row).toMatchObject({ status: 'skipped' });
  });

  it('квитанция: push не довезли, отправляем SMS', async () => {
    const { car, driver, pushToken } = await found();
    await drain();
    const receipts = vi.spyOn(server.app.get(PushService), 'receipts');
    try {
      receipts.mockResolvedValue(new Map());
      tick(14 * MINUTE);
      await sender.checkReceipts();
      expect(receipts).not.toHaveBeenCalled();
      tick(MINUTE);
      await sender.checkReceipts();
      expect(await rows('driver_found', 'push')).toMatchObject([{ status: 'sent' }]);

      const path = `/driver/trips/${car.id}/time`;
      const body = { departsAt: at('09:30').toISOString() };
      expect((await call(server, driver, 'PATCH', path, body)).status).toBe(200);
      await drain();
      expect(pushes.at(-1)).toMatchObject({ to: pushToken, title: 'Выезд в 09:30' });
      texts = [];
      receipts.mockImplementation((ids) =>
        Promise.resolve(
          new Map(ids.map((id) => [id, { ok: false, isGone: true, error: 'Expo: нет' }])),
        ),
      );
      tick(15 * MINUTE);
      await sender.checkReceipts();
      await drain();
      expect(texts.map(({ text }) => text)).toEqual([expect.stringMatching(/^Выезд в 09:30\. /)]);
      expect(await prisma.device.count({ where: { pushToken } })).toBe(0);
    } finally {
      receipts.mockRestore();
    }
  });
});

describe('новые сообщения', () => {
  it('SEAT-16: пересадили вперёд, место и цена в сообщении. Последнему, кто сел, не пишем', async () => {
    const any = await ask('09:00');
    const pushToken = await withPhone(any.who);
    for (let i = 0; i < 2; i++) await ask('09:00', { seatWish: 'back' });
    expect(await rows('seat_changed', 'push')).toEqual([]);
    await ask('09:00', { seatWish: 'back' });
    await drain();
    expect((await rows('seat_changed', 'push')).map(({ userId }) => userId)).toEqual([any.who.id]);
    const mine = pushes.filter(({ to }) => to === pushToken);
    expect(mine.map(({ title }) => title).sort()).toEqual([
      'Ваше место изменилось',
      'Все места заняты',
    ]);
    expect(mine.map(({ body }) => body)).toContain('Теперь: спереди, 170 сомони');
    expect(await rows('trip_full', 'push')).toHaveLength(4);
  });

  it('DRV-5: сел в машину с водителем: водителю место, пассажиру водитель. Ночью тихо', async () => {
    const { driver, car } = await found();
    const driverToken = await withPhone(driver, token(), 'driver');
    // то же приложение пассажира: водительское сообщение туда не идёт
    await withPhone(driver);
    await drain();
    [pushes, texts] = [[], []];
    server.clock.set(new Date(`${TODAY}T22:00:00+05:00`));
    const other = people.next();
    const held = await call(server, other, 'POST', `/trips/${car.id}/hold`, { seats: [1] });
    expect(held).toMatchObject({ status: 200 });
    const { departsAt } = car;
    const path = `/trips/${car.id}/take`;
    const body = { seats: [1], seenTime: { start: departsAt, end: departsAt } };
    const taken = await call(server, other, 'POST', path, body, randomUUID());
    expect(taken).toMatchObject({ status: 200 });
    await drain();
    expect(pushes).toMatchObject([
      { to: driverToken, title: 'Новый пассажир', channelId: 'quiet', sound: null },
    ]);
    expect(pushes[0]?.body).toMatch(/^Спереди, выезд /);
    expect(texts.map(({ phone }) => phone)).toEqual([other.phone]);
  });

  it('DRV-5: «Нашли пассажиров» не чаще раза в 15 минут и о каждом один раз', async () => {
    const { driver, car } = await found();
    await withPhone(driver, token(), 'driver');
    await drain();
    const check = async () => {
      await server.app.get(RidersFoundService).check();
      pushes = [];
      await drain();
      return pushes.filter(({ data }) => data.tripId === car.id).map(({ title }) => title);
    };
    expect(await check()).toEqual([]);
    await ask('09:00');
    expect(await check()).toEqual(['Нашли пассажиров: 1']);
    await ask('09:00');
    tick(14 * MINUTE);
    expect(await check()).toEqual([]);
    tick(MINUTE);
    expect(await check()).toEqual(['Нашли пассажиров: 1']);
    tick(15 * MINUTE);
    expect(await check()).toEqual([]);
  });

  it('DOC-3: ответ модератора с причиной, без приложения по SMS', async () => {
    const driver = await newDriver();
    const reason = 'не видно номер';
    await prisma.driver.update({
      where: { id: driver.driverId },
      data: { status: 'rejected', statusReason: reason },
    });
    await prisma.notification.create({
      data: {
        type: 'document_result',
        channel: 'push',
        userId: driver.id,
        params: { driverId: driver.driverId, decision: 'reject' },
        dedupeKey: `document_result:${driver.driverId}:1:push`,
        createdAt: NOON,
        nextAttemptAt: NOON,
      },
    });
    await drain();
    expect(texts).toMatchObject([{ phone: driver.phone, text: `Документы не приняты. ${reason}` }]);
  });
});
