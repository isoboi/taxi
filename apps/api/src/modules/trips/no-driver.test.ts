import { randomUUID } from 'node:crypto';
import {
  addDays,
  apiErrorSchema,
  attentionSchema,
  groupViewSchema,
  questionViewSchema,
  requestViewSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { createDriver } from '../../../test/drivers.js';
import { call, createPeople, type Person, type Reply } from '../../../test/people.js';
import { askAdmin, signInStaff, type Worker } from '../../../test/staff.js';
import { SmsService } from '../../common/sms.service.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { NotificationSender } from '../notifications/sender.service.js';
import { QuestionsService } from '../questions/questions.service.js';
import { NoDriverService } from './no-driver.service.js';
import { TimeOffersService } from './time-offers.service.js';

const TODAY = '2030-01-10';
const NOON = new Date(`${TODAY}T12:00:00+05:00`);

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let noDriver: NoDriverService;
let offers: TimeOffersService;
let dispatcher: Worker;
let questions: QuestionsService;
let texts: { phone: string; text: string }[] = [];

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: NOON });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 120);
  noDriver = server.app.get(NoDriverService);
  offers = server.app.get(TimeOffersService);
  dispatcher = await signInStaff(server, prisma, 'dispatcher');
  questions = server.app.get(QuestionsService);
  vi.spyOn(server.app.get(SmsService), 'send').mockImplementation((phone, text) => {
    texts.push({ phone, text });
    return Promise.resolve();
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
  // чужие поездки дня не должны попасть в вопросы этого теста
  await prisma.question.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.trip.updateMany({ data: { departsAt: new Date('2029-01-01') } });
  await prisma.request.updateMany({ data: { status: 'cancelled_by_service' } });
  routeId = routes[slot % 2]?.id ?? '';
  date = addDays(TODAY, 1 + (slot >> 1));
  slot++;
  server.clock.set(NOON);
  texts = [];
});

const at = (time: string, day = date) => new Date(`${day}T${time}:00+05:00`);
const code = ({ json }: { json: unknown }) => apiErrorSchema.parse(json).code;
const newDriver = () => createDriver(prisma, people.next(), NOON);
const ask = async (time = '14:00', extra: object = {}, who = people.next()) => {
  server.clock.set(new Date(server.clock.now().getTime() + 1000));
  const base = { routeId, date, shift: 'min60', seatsCount: 1, seatWish: 'any', isUrgent: false };
  const body = { ...base, time, ...extra };
  const reply = await call(server, who, 'POST', '/requests', body, randomUUID());
  expect(reply).toMatchObject({ status: 200 });
  return { who, id: requestViewSchema.parse(reply.json).id };
};
const requestOf = (id: string) =>
  prisma.request.findUniqueOrThrow({ where: { id }, include: { seats: true, trip: true } });

const acceptGroup = async (who: Person, id: string) => {
  const { json } = await call(server, who, 'GET', `/driver/groups/${id}`);
  const { version, departsAt } = groupViewSchema.parse(json);
  return call(
    server,
    who,
    'POST',
    `/driver/groups/${id}/accept`,
    { version, departsAt },
    randomUUID(),
  );
};
const four = async (time = '14:00', extra: object = {}) =>
  [
    await ask(time, extra),
    await ask(time, extra),
    await ask(time, extra),
    await ask(time, extra),
  ] as const;
const open = (type: string) =>
  prisma.question.findMany({
    where: { type: type as never, status: 'open' },
    orderBy: { id: 'asc' },
  });
const openOne = async (type: string, requestId: string) => {
  const found = (await open(type)).find((one) => one.requestId === requestId);
  if (!found) throw new Error(`вопроса ${type} нет`);
  return found;
};
const answer = (who: Person, id: string, text: string): Promise<Reply> =>
  call(server, who, 'POST', `/questions/${id}/answer`, { answer: text });
const see = async (who: Person, id: string) =>
  questionViewSchema.parse((await call(server, who, 'GET', `/questions/${id}`)).json);
const attention = async () =>
  attentionSchema
    .parse((await askAdmin(server, dispatcher.cookie, 'GET', '/attention')).json)
    .items.flatMap((one) => (one.type === 'no_driver' ? [one] : []));
const drain = async () => {
  while ((await server.app.get(NotificationSender).sendBatch()) > 0);
};
const textsTo = ({ phone }: Person) =>
  texts.filter((one) => one.phone === phone).map(({ text }) => text);

describe('NODRV-1: за 2 часа', () => {
  it('пассажирам один раз, диспетчеру в список. Водитель нашёлся: из списка ушла', async () => {
    const riders = await four();
    const tripId = (await requestOf(riders[0].id)).tripId ?? '';
    server.clock.set(new Date(at('12:00').getTime() - 1));
    await noDriver.alertDue();
    expect(await attention()).toEqual([]);
    server.clock.set(at('12:00'));
    texts = [];
    await Promise.all([noDriver.alertDue(), noDriver.alertDue()]);
    await noDriver.alertDue();
    await drain();
    expect(textsTo(riders[0].who).filter((text) => text.startsWith('Водителя пока нет'))).toEqual([
      'Водителя пока нет. Ищем вместе с диспетчером. Место за вами, выезд сегодня в 14:00',
    ]);
    const list = await attention();
    expect(list).toMatchObject([{ tripId, isUrgent: false, until: at('14:00').toISOString() }]);
    expect(list[0]?.riders).toHaveLength(4);
    expect(await acceptGroup(await newDriver(), tripId)).toMatchObject({ status: 200 });
    expect(await attention()).toEqual([]);
  });

  it('водитель отменил: об этом уже написали, второй раз не пишем', async () => {
    const riders = await four();
    const tripId = (await requestOf(riders[0].id)).tripId ?? '';
    const driver = await newDriver();
    await acceptGroup(driver, tripId);
    server.clock.set(at('12:30'));
    const body = { reason: 'vehicle_problem' };
    const path = `/driver/trips/${tripId}/cancel`;
    const reply = await call(server, driver, 'POST', path, body, randomUUID());
    expect(reply.status).toBeLessThan(300);
    await noDriver.alertDue();
    expect(await prisma.notification.count({ where: { type: 'no_driver_alert' } })).toBe(0);
    expect(await attention()).toHaveLength(1);
  });
});

describe('NODRV-2: выбор за час', () => {
  it('спрашиваем всех один раз, водитель нашёлся: отвечать не на что', async () => {
    const riders = await four();
    const tripId = (await requestOf(riders[0].id)).tripId ?? '';
    server.clock.set(new Date(at('13:00').getTime() - 1));
    await noDriver.askDue();
    expect(await open('no_driver_choice')).toEqual([]);
    server.clock.set(at('13:00'));
    await Promise.all([noDriver.askDue(), noDriver.askDue()]);
    await noDriver.askDue();
    expect(await open('no_driver_choice')).toHaveLength(4);
    const { id } = await openOne('no_driver_choice', riders[0].id);
    expect(await see(riders[0].who, id)).toMatchObject({
      status: 'open',
      options: ['later', 'cancel'],
      expiresAt: at('14:00').toISOString(),
    });
    await acceptGroup(await newDriver(), tripId);
    expect((await see(riders[0].who, id)).status).toBe('closed');
    expect(code(await answer(riders[0].who, id, 'later'))).toBe('QUESTION_CLOSED');
  });

  it('«Позже»: ищем ещё 2 часа, четверо снова вместе и едут позже', async () => {
    const riders = await four();
    server.clock.set(at('13:00'));
    await noDriver.askDue();
    for (const { who, id } of riders) {
      const question = await openOne('no_driver_choice', id);
      expect(await answer(who, question.id, 'later')).toMatchObject({ status: 200 });
    }
    const [first] = riders;
    const late = await requestOf(first.id);
    expect(late.windowStart > at('14:00')).toBe(true);
    const all = await Promise.all(riders.map(({ id }) => requestOf(id)));
    expect(new Set(all.map(({ tripId }) => tripId)).size).toBe(1);
    expect(all[0]?.trip).toMatchObject({ status: 'full', departsAt: at('16:00') });
    // о новом времени спросим за час до него
    await noDriver.askDue();
    expect(await open('no_driver_choice')).toEqual([]);
    server.clock.set(at('15:00'));
    await noDriver.askDue();
    expect(await open('no_driver_choice')).toHaveLength(4);
  });

  it('«Отменить»: бесплатно, место свободно', async () => {
    const [rider] = await four();
    server.clock.set(at('13:00'));
    await noDriver.askDue();
    const { id } = await openOne('no_driver_choice', rider.id);
    expect((await answer(rider.who, id, 'cancel')).status).toBe(200);
    expect(await requestOf(rider.id)).toMatchObject({
      status: 'cancelled_by_passenger',
      seats: [],
    });
    expect(await prisma.noShow.count({ where: { requestId: rider.id } })).toBe(0);
  });

  it('«Другая машина»: видим её в вопросе и пересаживаемся одним шагом', async () => {
    const riders = await four();
    const other = await ask('18:00', { shift: 'exact' });
    const target = (await requestOf(other.id)).tripId ?? '';
    server.clock.set(at('13:00'));
    await noDriver.askDue();
    const [{ who, id }] = riders;
    const question = await openOne('no_driver_choice', id);
    const [car] = (await see(who, question.id)).alternatives;
    expect(car?.id).toBe(target);
    const free = car?.seats.find(({ status }) => status === 'free')?.seatNo ?? 0;
    const hold = await call(server, who, 'POST', `/trips/${target}/hold`, { seats: [free] });
    expect(hold.status).toBe(200);
    const body = { seats: [free], seenTime: car?.window };
    const take = (replaces?: string, by = who) =>
      call(server, by, 'POST', `/trips/${target}/take`, { ...body, replaces }, randomUUID());
    // чужую заявку заменить нельзя
    expect((await take(riders[1].id)).status).toBe(404);
    expect(await take(id)).toMatchObject({ status: 200 });
    expect((await requestOf(id)).status).toBe('cancelled_by_passenger');
    expect(await open('no_driver_choice')).toHaveLength(3);
    const active = await prisma.request.findMany({
      where: { userId: who.id, status: { in: ['searching', 'grouped'] } },
    });
    expect(active.map(({ tripId }) => tripId)).toEqual([target]);
  });

  it('водитель взял прежнюю группу: заменить заявку уже нельзя, место не потеряно', async () => {
    const [{ who, id }] = await four();
    const other = await ask('18:00', { shift: 'exact' });
    const target = (await requestOf(other.id)).tripId ?? '';
    const view = await call(server, who, 'POST', `/trips/${target}/hold`, { seats: [4] });
    expect(view.status).toBe(200);
    await acceptGroup(await newDriver(), (await requestOf(id)).tripId ?? '');
    const time = at('18:00').toISOString();
    const body = { seats: [4], seenTime: { start: time, end: time }, replaces: id };
    const reply = await call(server, who, 'POST', `/trips/${target}/take`, body, randomUUID());
    expect(code(reply)).toBe('TRIP_CHANGED');
    expect((await requestOf(id)).status).toBe('driver_found');
  });

  it('молчит до выезда: заявка закрыта бесплатно, об этом написали', async () => {
    const riders = await four();
    server.clock.set(at('13:00'));
    await noDriver.askDue();
    server.clock.set(new Date(at('14:00').getTime() - 1));
    await noDriver.closeDue();
    expect((await requestOf(riders[0].id)).status).toBe('grouped');
    server.clock.set(at('14:00'));
    texts = [];
    await questions.expireDue();
    await Promise.all([noDriver.closeDue(), noDriver.closeDue()]);
    for (const { id } of riders)
      expect(await requestOf(id)).toMatchObject({ status: 'cancelled_by_service', seats: [] });
    expect(await prisma.noShow.count({ where: { requestId: riders[0].id } })).toBe(0);
    await drain();
    for (const { who } of riders)
      expect(textsTo(who).filter((text) => text.startsWith('Машина не нашлась'))).toHaveLength(1);
  });

  it('ранний выезд: выбор накануне в 21:00, ночью не будим', async () => {
    await four('05:00', { shift: 'exact' });
    const evening = addDays(date, -1);
    server.clock.set(at('20:59', evening));
    await noDriver.askDue();
    expect(await open('no_driver_choice')).toEqual([]);
    server.clock.set(at('21:00', evening));
    await noDriver.askDue();
    expect(await open('no_driver_choice')).toHaveLength(4);
  });
});

describe('NODRV-3, NODRV-4', () => {
  it('срочная: диспетчер сразу, выбор за полчаса до конца', async () => {
    date = TODAY;
    const who = people.next();
    const body = { routeId, seatsCount: 1, seatWish: 'any', isUrgent: true };
    const reply = await call(server, who, 'POST', '/requests', body, randomUUID());
    const { id, window } = requestViewSchema.parse(reply.json);
    expect(await attention()).toMatchObject([{ isUrgent: true, departsAt: null }]);
    const end = new Date(window.end).getTime();
    server.clock.set(new Date(end - 30 * 60_000 - 1));
    await noDriver.askDue();
    expect(await open('no_driver_choice')).toEqual([]);
    server.clock.set(new Date(end - 30 * 60_000));
    await noDriver.askDue();
    const question = await openOne('no_driver_choice', id);
    expect((await see(who, question.id)).departsAt).toBeNull();
    await drain();
    expect(textsTo(who).some((text) => text.startsWith('Машины пока нет'))).toBe(true);
  });

  it('времени нет: «Позже» продлевает промежуток, желаемое время то же', async () => {
    const { who, id } = await ask('14:00');
    server.clock.set(at('14:00'));
    await noDriver.askDue();
    const question = await openOne('no_driver_choice', id);
    expect((await answer(who, question.id, 'later')).status).toBe(200);
    expect(await requestOf(id)).toMatchObject({
      status: 'searching',
      wantedAt: at('14:00'),
      windowStart: at('13:00'),
      windowEnd: at('17:00'),
    });
    server.clock.set(at('16:00'));
    await noDriver.askDue();
    expect(await openOne('no_driver_choice', id)).toMatchObject({ expiresAt: at('17:00') });
    server.clock.set(at('17:00'));
    await noDriver.closeDue();
    expect((await requestOf(id)).status).toBe('cancelled_by_service');
  });

  it('заявку оставили поздно: спрашиваем сразу', async () => {
    server.clock.set(at('13:10'));
    const { id } = await ask('14:00', { shift: 'exact' });
    await noDriver.askDue();
    expect(await openOne('no_driver_choice', id)).toMatchObject({ expiresAt: at('14:00') });
  });

  it('день кончается: позже не предлагаем', async () => {
    const { who, id } = await ask('20:00', { shift: 'exact' });
    server.clock.set(at('19:30'));
    await noDriver.askDue();
    const question = await openOne('no_driver_choice', id);
    expect((await see(who, question.id)).options).toEqual(['cancel']);
  });
});

describe('TIME-5, TIME-7: другое время', () => {
  /** Трое и водитель в 14:00 и человек, который хочет ровно в time. */
  async function near(time = '14:30') {
    const group = [
      await ask('14:00', { shift: 'exact' }),
      await ask('14:00', { shift: 'exact' }),
      await ask('14:00', { shift: 'exact' }),
    ] as const;
    const target = (await requestOf(group[0].id)).tripId ?? '';
    const driver = await newDriver();
    expect(await acceptGroup(driver, target)).toMatchObject({ status: 200 });
    const rider = await ask(time, { shift: 'exact' });
    return { rider, target, driver };
  }

  it('«Подходит»: сразу в машине с водителем, SMS без приложения', async () => {
    const { rider, target } = await near();
    await Promise.all([offers.offerDue(), offers.offerDue()]);
    const all = await open('time_offer');
    expect(all).toHaveLength(1);
    const { id, expiresAt, askedAt } = await openOne('time_offer', rider.id);
    expect(expiresAt.getTime() - askedAt.getTime()).toBe(15 * 60_000);
    const view = await see(rider.who, id);
    expect(view).toMatchObject({ tripId: target, departsAt: at('14:00').toISOString() });
    await drain();
    expect(textsTo(rider.who).some((text) => text.includes('есть машина'))).toBe(true);
    expect(await answer(rider.who, id, 'yes')).toMatchObject({ status: 200 });
    const { seats, ...request } = await requestOf(rider.id);
    expect(request).toMatchObject({
      tripId: target,
      status: 'driver_found',
      windowStart: at('14:00'),
      windowEnd: at('14:30'),
    });
    expect(seats.map(({ price }) => price)).toEqual([view.price]);
    // человек сам согласился: о смене места не пишем
    expect(
      await prisma.notification.count({ where: { type: 'seat_changed', userId: rider.who.id } }),
    ).toBe(0);
  });

  it.each(['no', 'молчание'])(
    '«%s»: остаётся в поиске, эту машину больше не предлагаем',
    async (reply) => {
      const { rider, target } = await near();
      await offers.offerDue();
      const { id } = await openOne('time_offer', rider.id);
      if (reply === 'no') expect((await answer(rider.who, id, 'no')).status).toBe(200);
      else {
        server.clock.set(new Date(server.clock.now().getTime() + 15 * 60_000));
        await questions.expireDue();
      }
      await offers.offerDue();
      expect(await open('time_offer')).toEqual([]);
      const { tripId, status } = await requestOf(rider.id);
      expect(status).toBe('searching');
      expect(tripId).not.toBe(target);
    },
  );

  it('место заняли, пока думал: QUESTION_CLOSED, заявка в поиске', async () => {
    const { rider, target } = await near();
    await offers.offerDue();
    const { id } = await openOne('time_offer', rider.id);
    const last = await ask('14:00', { shift: 'exact' });
    expect((await requestOf(last.id)).tripId).toBe(target);
    expect(code(await answer(rider.who, id, 'yes'))).toBe('QUESTION_CLOSED');
    expect((await requestOf(rider.id)).status).toBe('searching');
  });

  it('дальше часа не предлагаем', async () => {
    await near('15:01');
    await offers.offerDue();
    expect(await open('time_offer')).toEqual([]);
  });

  it('ночью не предлагаем, утром предложим', async () => {
    const { rider } = await near('14:30');
    server.clock.set(at('23:30', TODAY));
    await offers.offerDue();
    expect(await open('time_offer')).toEqual([]);
    server.clock.set(at('08:00'));
    await offers.offerDue();
    expect(await openOne('time_offer', rider.id)).toBeTruthy();
  });

  it('группа без водителя: только если не хватает как раз этого человека', async () => {
    const early = { shift: 'exact' };
    const group = [await ask('14:00', early), await ask('14:00', early)] as const;
    const rider = await ask('14:30', early);
    await offers.offerDue();
    expect(await open('time_offer')).toEqual([]);
    await ask('14:00', early);
    await offers.offerDue();
    const { id } = await openOne('time_offer', rider.id);
    expect((await answer(rider.who, id, 'yes')).status).toBe(200);
    const { trip } = await requestOf(rider.id);
    expect(trip).toMatchObject({ status: 'full', departsAt: at('14:00') });
    expect(trip?.id).toBe((await requestOf(group[0].id)).tripId);
  });
});
