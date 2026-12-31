import { randomUUID } from 'node:crypto';
import { answeredSchema, apiErrorSchema, requestViewSchema } from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { routes } from '../../../prisma/seed-data.js';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { call, createPeople, type Person } from '../../../test/people.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { TripsService } from '../trips/trips.service.js';
import { QuestionsService } from './questions.service.js';

const NOON = new Date('2030-01-10T12:00:00+05:00');
const MINUTE = 60_000;

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let people: Awaited<ReturnType<typeof createPeople>>;
let questions: QuestionsService;
/** Что вопрос сделал с поездкой. */
let done: string[] = [];
let failing = '';
let stale = '';

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: true, now: NOON });
  server = await startApp({ DATABASE_URL: database.url });
  server.clock.set(NOON);
  people = await createPeople(server, prisma, 30);
  questions = server.app.get(QuestionsService);
  const trips = server.app.get(TripsService);
  const note = (text: string) => {
    done.push(text);
    return Promise.resolve();
  };
  // проверяем сами вопросы, а не «Вы в машине?»: вместо него простой обработчик
  (Reflect.get(questions, 'handlers') as Map<string, unknown>).delete('in_car');
  questions.register('in_car', {
    answers: () => ['yes', 'no'],
    view: () => Promise.reject(new Error('экрана нет')),
    isActual: (_, { id }) => Promise.resolve(id !== stale),
    reminders: ({ confirm_push2_min, confirm_sms_min }) => ({
      pushMin: confirm_push2_min,
      smsMin: confirm_sms_min,
    }),
    lock: (tx, { tripId }) => trips.lock(tx, tripId ?? ''),
    onAnswer: (_, __, answer) => note(answer),
    onExpire: (_, { id }) =>
      id === failing ? Promise.reject(new Error('сломан')) : note('expired'),
    remind: (_, __, channel) => note(channel),
  });
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});
beforeEach(async () => {
  await prisma.question.deleteMany();
  server.clock.set(NOON);
  [done, failing, stale] = [[], '', ''];
});

const tick = (ms: number) => server.clock.set(new Date(server.clock.now().getTime() + ms));
let day = 11;
async function asked() {
  const who = people.next();
  const body = {
    routeId: routes[0]?.id,
    date: `2030-01-${day++}`,
    time: '10:00',
    shift: 'exact',
    seatsCount: 1,
    seatWish: 'any',
    isUrgent: false,
  };
  const reply = await call(server, who, 'POST', '/requests', body, randomUUID());
  const { id: requestId, trip } = requestViewSchema.parse(reply.json);
  const tripId = trip?.id ?? '';
  const ask = () =>
    prisma.$transaction((tx) =>
      questions.ask(tx, { type: 'in_car', tripId, requestId, answerMin: 15 }),
    );
  const id = (await ask())?.id ?? '';
  return { who, id, tripId, ask };
}
const answer = (who: Person, id: string, text: string, key?: string) =>
  call(server, who, 'POST', `/questions/${id}/answer`, { answer: text }, key);
const statusOf = async (id: string) =>
  (await prisma.question.findUniqueOrThrow({ where: { id } })).status;

it('один открытый вопрос: второй такой же не задаём', async () => {
  const { ask, id } = await asked();
  expect(await ask()).toBeNull();
  expect(await prisma.question.findMany()).toMatchObject([
    { id, askedAt: NOON, expiresAt: new Date(NOON.getTime() + 15 * MINUTE) },
  ]);
});

it('главный первый ответ, повторный получает его же', async () => {
  const { who, id } = await asked();
  const replies = await Promise.all(['yes', 'no', 'yes'].map((one) => answer(who, id, one)));
  expect(replies.map(({ status }) => status)).toEqual([200, 200, 200]);
  const answers = replies.map(({ json }) => answeredSchema.parse(json).answer);
  expect(new Set(answers).size).toBe(1);
  expect(done).toEqual([answers[0]]);
});

it('чужой вопрос не найден, неизвестный ответ не принимаем', async () => {
  const { who, id } = await asked();
  expect((await answer(people.next(), id, 'yes')).status).toBe(404);
  expect((await answer(who, id, 'может быть')).status).toBe(400);
  expect(await statusOf(id)).toBe('open');
});

it('срок вышел: ответ не принимаем, даже если worker ещё не дошёл', async () => {
  const { who, id } = await asked();
  tick(15 * MINUTE - 1);
  await questions.expireDue();
  expect(await statusOf(id)).toBe('open');
  tick(1);
  const late = await answer(who, id, 'yes');
  expect(apiErrorSchema.parse(late.json).code).toBe('QUESTION_CLOSED');
  await Promise.all([questions.expireDue(), questions.expireDue()]);
  expect(await statusOf(id)).toBe('expired');
  expect(done).toEqual(['expired']);
});

it('ошибка в одном вопросе не держит остальные, к нему вернёмся', async () => {
  const [bad, good] = [await asked(), await asked()];
  failing = bad.id;
  tick(15 * MINUTE);
  await questions.expireDue();
  expect([await statusOf(bad.id), await statusOf(good.id)]).toEqual(['open', 'expired']);
  failing = '';
  await questions.expireDue();
  expect(await statusOf(bad.id)).toBe('expired');
});

it('CONF-2: напоминаем один раз через 5 минут и SMS через 10, ответившему не пишем', async () => {
  const [silent, ready] = [await asked(), await asked()];
  await answer(ready.who, ready.id, 'yes');
  done = [];
  tick(5 * MINUTE - 1);
  await questions.remindDue();
  expect(done).toEqual([]);
  tick(1);
  await Promise.all([questions.remindDue(), questions.remindDue()]);
  expect(done).toEqual(['push']);
  tick(5 * MINUTE);
  await questions.remindDue();
  await questions.remindDue();
  expect(done).toEqual(['push', 'sms']);
  expect(await statusOf(silent.id)).toBe('open');
});

it('закрытый вопрос: ответ уже не нужен', async () => {
  const { who, id, tripId } = await asked();
  await prisma.$transaction((tx) => questions.close(tx, { tripId }));
  const reply = await answer(who, id, 'yes');
  expect(apiErrorSchema.parse(reply.json).code).toBe('QUESTION_CLOSED');
  tick(20 * MINUTE);
  await questions.expireDue();
  expect(done).toEqual([]);
});

it('поездка изменилась: не отвечаем и не наказываем, вопрос закрыт', async () => {
  const { who, id } = await asked();
  stale = id;
  const reply = await answer(who, id, 'yes');
  expect(apiErrorSchema.parse(reply.json).code).toBe('QUESTION_CLOSED');
  tick(15 * MINUTE);
  await questions.expireDue();
  expect([await statusOf(id), done]).toEqual(['closed', []]);
});
