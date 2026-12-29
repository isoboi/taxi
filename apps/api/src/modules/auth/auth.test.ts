import {
  profileSchema,
  requestCodeResultSchema,
  tokensSchema,
  verifyCodeResultSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { redisUrl } from '../../../test/redis.js';
import { RedisService } from '../../common/redis.service.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { OtpSender } from './otp-sender.js';

const MINUTE = 60_000;
const start = new Date('2026-12-28T05:00:00Z');
const errorSchema = z.object({
  code: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let phone: string;
let phones = 0;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'тест', withDevData: false, now: start });
  server = await startApp({
    DATABASE_URL: database.url,
    REDIS_URL: redisUrl(),
    TRUST_PROXY_HOPS: '1',
  });
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});

beforeEach(async () => {
  phones += 1;
  phone = `+99200${String(phones).padStart(7, '0')}`;
  server.clock.set(start);
  await server.app.get(RedisService).client.flushall();
});

const pass = (ms: number) => server.clock.set(new Date(server.clock.now().getTime() + ms));

async function call(method: string, path: string, body?: unknown, headers = {}) {
  const response = await server.fetch(`/v1${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text ? (JSON.parse(text) as unknown) : null };
}
const post = (path: string, body: unknown, headers = {}) => call('POST', path, body, headers);
const me = (access: string) => call('GET', '/me', undefined, { Authorization: `Bearer ${access}` });

/** Код берём там же, где разработчик: из журнала. */
async function requestCode(number = phone): Promise<string> {
  const before = server.logs.length;
  const answer = await post('/auth/code', { phone: number, channel: 'telegram' });
  expect(answer.status).toBe(200);
  requestCodeResultSchema.parse(answer.body);
  const line = server.logs.slice(before).find((log) => log.includes('код входа'));
  return /: (\d{4})$/.exec(line ?? '')?.[1] ?? '';
}

const verify = (code: string, extra = {}) =>
  post('/auth/verify', {
    phone,
    code,
    name: 'Мадина',
    language: 'tg',
    app: 'passenger',
    ...extra,
  });

async function login(extra = {}) {
  const answer = await verify(await requestCode(), extra);
  expect(answer.status).toBe(200);
  return verifyCodeResultSchema.parse(answer.body);
}

function expectError(answer: { status: number; body: unknown }, status: number, code: string) {
  expect(answer).toMatchObject({ status, body: { code } });
  return errorSchema.parse(answer.body).details;
}

const wrong = (code: string) => (code === '0000' ? '1111' : '0000');

describe('код', () => {
  it('REG-1: новый человек входит по коду, повторный вход берёт имя из профиля', async () => {
    const first = await login();
    expect(first).toMatchObject({ isNew: true, user: { phone, name: 'Мадина', language: 'tg' } });
    pass(MINUTE);
    const second = await login({ name: 'Другое', language: 'ru' });
    expect(second).toMatchObject({ isNew: false, user: first.user });
  });

  it('REG-1: новому без имени отказ, но код остаётся в силе', async () => {
    const code = await requestCode();
    const details = expectError(await verify(code, { name: undefined }), 400, 'VALIDATION');
    expect(details).toEqual({ fields: [{ path: 'name', code: 'required' }] });
    expect((await verify(code)).status).toBe(200);
  });

  it('REG-4: один аккаунт для двух приложений', async () => {
    const passenger = await login();
    pass(MINUTE);
    const driver = await login({ app: 'driver' });
    expect(driver.user.id).toBe(passenger.user.id);
    expect((await me(passenger.access)).status).toBe(200);
  });

  it('код одноразовый, даже если прислать его 4 раза сразу', async () => {
    const code = await requestCode();
    const answers = await Promise.all(Array.from({ length: 4 }, () => verify(code)));
    expect(answers.filter(({ status }) => status === 200)).toHaveLength(1);
    expect(await prisma.user.count({ where: { phone } })).toBe(1);
    expectError(await verify(code), 400, 'OTP_EXPIRED');
  });

  it('подбор: из 20 одновременных попыток проверяются только 5, потом не подходит и верный', async () => {
    const code = await requestCode();
    const answers = await Promise.all(Array.from({ length: 20 }, () => verify(wrong(code))));
    const codes = answers.map(({ body }) => errorSchema.parse(body).code);
    expect(codes.filter((value) => value === 'OTP_INVALID')).toHaveLength(5);
    expect(codes.filter((value) => value === 'OTP_EXPIRED')).toHaveLength(15);
    expectError(await verify(code), 400, 'OTP_EXPIRED');
  });

  it('неверный код: говорим, сколько попыток осталось', async () => {
    const code = await requestCode();
    for (const attemptsLeft of [4, 3, 2, 1, 0])
      expect(expectError(await verify(wrong(code)), 400, 'OTP_INVALID')).toEqual({ attemptsLeft });
    expectError(await verify(code), 400, 'OTP_EXPIRED');
  });

  it('через 5 минут код не действует', async () => {
    const code = await requestCode();
    pass(5 * MINUTE);
    expectError(await verify(code), 400, 'OTP_EXPIRED');
  });

  it('новый код отменяет старый', async () => {
    const old = await requestCode();
    pass(MINUTE);
    const fresh = await requestCode();
    if (old !== fresh) expectError(await verify(old), 400, 'OTP_INVALID');
    expect((await verify(fresh)).status).toBe(200);
  });

  it('в базе нет самого кода, в журнале нет телефона', async () => {
    const code = await requestCode();
    const saved = await prisma.otpCode.findFirstOrThrow({ where: { phone } });
    expect(saved.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(saved.codeHash).not.toContain(code + code);
    expect(server.logs.join('\n')).not.toContain(phone.slice(1));
  });

  it.each(['992900001234', '+99290000123', '+79001234567', ''])(
    'телефон «%s» не подходит',
    async (bad) => {
      expectError(await post('/auth/code', { phone: bad, channel: 'sms' }), 400, 'VALIDATION');
    },
  );
});

describe('ограничение частоты', () => {
  const ask = (ip = '10.0.0.1', number = phone) =>
    post('/auth/code', { phone: number, channel: 'sms' }, { 'X-Forwarded-For': ip });

  it('раз в минуту, даже если нажать 5 раз сразу', async () => {
    const answers = await Promise.all(Array.from({ length: 5 }, () => ask()));
    expect(answers.filter(({ status }) => status === 200)).toHaveLength(1);
    pass(20_000);
    expect(expectError(await ask(), 429, 'RATE_LIMITED')).toEqual({ retryAfterSec: 40 });
    pass(40_000);
    expect((await ask()).status).toBe(200);
  });

  it('5 раз в час на номер, дальше ждать до конца часа', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await ask()).status).toBe(200);
      pass(MINUTE);
    }
    expect(expectError(await ask(), 429, 'RATE_LIMITED')).toEqual({ retryAfterSec: 55 * 60 });
    pass(55 * MINUTE);
    expect((await ask()).status).toBe(200);
  });

  it('30 в час с одного адреса, другой адрес не страдает', async () => {
    const number = (i: number) => `+99201${String(i).padStart(7, '0')}`;
    for (let i = 0; i < 30; i++) expect((await ask('10.0.0.2', number(i))).status).toBe(200);
    const details = expectError(await ask('10.0.0.2', number(30)), 429, 'RATE_LIMITED');
    expect(details?.retryAfterSec).toBeGreaterThan(3500);
    expect((await ask('10.0.0.3', number(31))).status).toBe(200);
  });
});

describe('REG-2: код не ушёл', () => {
  it('OTP_NOT_SENT, а SMS можно получить сразу', async () => {
    const sender = server.app.get(OtpSender);
    const original = sender.send.bind(sender);
    sender.send = () => Promise.reject(new Error(`нет Telegram у ${phone}`));
    try {
      expectError(await post('/auth/code', { phone, channel: 'telegram' }), 409, 'OTP_NOT_SENT');
    } finally {
      sender.send = original;
    }
    expect(server.logs.join('\n')).not.toContain(phone.slice(1));
    expect((await post('/auth/code', { phone, channel: 'sms' })).status).toBe(200);
  });
});

describe('сессия', () => {
  const refresh = (token: string) => post('/auth/refresh', { refresh: token });

  it('access живёт 15 минут, refresh даёт новую пару', async () => {
    const { access, refresh: old } = await login();
    expect((await me(access)).status).toBe(200);
    pass(15 * MINUTE);
    expectError(await me(access), 401, 'UNAUTHORIZED');
    const next = tokensSchema.parse((await refresh(old)).body);
    expect(next.refresh).not.toBe(old);
    expect((await me(next.access)).status).toBe(200);
  });

  it('потерянный ответ: повтор за 60 секунд даёт тот же токен, и он работает дальше', async () => {
    const { refresh: old } = await login();
    const answers = await Promise.all([refresh(old), refresh(old), refresh(old)]);
    const received = answers.map(({ body }) => tokensSchema.parse(body).refresh);
    expect(new Set(received).size).toBe(1);
    pass(59_000);
    expect(tokensSchema.parse((await refresh(old)).body).refresh).toBe(received[0]);
    pass(15 * MINUTE);
    expect((await refresh(received[0] ?? '')).status).toBe(200);
  });

  it('старый refresh позже 60 секунд закрывает все входы человека, но не чужие', async () => {
    const { access: other } = await login();
    const mine = phone;
    phone = '+992020000001';
    const { access: stranger } = await login();
    phone = mine;
    pass(MINUTE);
    const { refresh: old } = await login({ app: 'driver' });
    const next = tokensSchema.parse((await refresh(old)).body);
    pass(MINUTE);
    expectError(await refresh(old), 401, 'UNAUTHORIZED');
    expectError(await refresh(next.refresh), 401, 'UNAUTHORIZED');
    expectError(await me(next.access), 401, 'UNAUTHORIZED');
    expectError(await me(other), 401, 'UNAUTHORIZED');
    expect((await me(stranger)).status).toBe(200);
  });

  it('refresh истекает через 30 дней', async () => {
    const { refresh: token } = await login();
    pass(30 * 24 * 60 * MINUTE);
    expectError(await refresh(token), 401, 'UNAUTHORIZED');
  });

  it('выход действует сразу и только на этот вход, повторный не ошибка', async () => {
    const first = await login();
    pass(MINUTE);
    const second = await login({ app: 'driver' });
    for (let i = 0; i < 2; i++)
      expect((await post('/auth/logout', { refresh: first.refresh })).status).toBe(204);
    expectError(await me(first.access), 401, 'UNAUTHORIZED');
    expectError(await refresh(first.refresh), 401, 'UNAUTHORIZED');
    expect((await me(second.access)).status).toBe(200);
  });

  it('удалённый аккаунт теряет доступ сразу', async () => {
    const { access, refresh: token, user } = await login();
    await prisma.user.update({ where: { id: user.id }, data: { deletedAt: start, phone: null } });
    expectError(await me(access), 401, 'UNAUTHORIZED');
    expectError(await refresh(token), 401, 'UNAUTHORIZED');
  });

  it('в базе нет самого refresh', async () => {
    const { refresh: token, user } = await login();
    const sessions = await prisma.session.findMany({ where: { userId: user.id } });
    expect(JSON.stringify(sessions)).not.toContain(token.split('.')[1]);
  });

  it.each(['мусор', '00000000-0000-7000-8000-000000000001.' + 'a'.repeat(43)])(
    'чужой refresh «%s» не подходит',
    async (token) => {
      expectError(await refresh(token), 401, 'UNAUTHORIZED');
      expect((await post('/auth/logout', { refresh: token })).status).toBe(204);
    },
  );
});

describe('/me', () => {
  it('без входа и с подделанным токеном отказ', async () => {
    const { access } = await login();
    const [header, payload] = access.split('.');
    const none = Buffer.from('{"alg":"none"}').toString('base64url');
    expectError(await call('GET', '/me'), 401, 'UNAUTHORIZED');
    for (const forged of [`${header}.${payload}.AAAA`, `${none}.${payload}.`])
      expectError(await me(forged), 401, 'UNAUTHORIZED');
  });

  it('меняет имя и язык, но не телефон', async () => {
    const { access, user } = await login();
    const headers = { Authorization: `Bearer ${access}` };
    const patch = (body: unknown) => call('PATCH', '/me', body, headers);
    const changed = await patch({ name: '  Нигина ', language: 'ru', phone: '+992000009999' });
    expect(profileSchema.parse(changed.body)).toEqual({ ...user, name: 'Нигина', language: 'ru' });
    expectError(await patch({}), 400, 'VALIDATION');
    expectError(await patch({ name: '   ' }), 400, 'VALIDATION');
    expect((await me(access)).body).toEqual(changed.body);
  });
});
