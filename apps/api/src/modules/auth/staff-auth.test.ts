import {
  apiErrorSchema,
  type StaffSessionView,
  staffSessionSchema,
  totpSetupSchema,
} from '@taxi/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seed } from '../../../prisma/seed-run.js';
import { startApp } from '../../../test/app.js';
import { createDatabase } from '../../../test/database.js';
import { redisUrl } from '../../../test/redis.js';
import { type AdminReply, askAdmin } from '../../../test/staff.js';
import { hashPassword } from '../../common/password.js';
import { RedisService } from '../../common/redis.service.js';
import type { PrismaClient, Staff } from '../../generated/prisma/client.js';
import { StaffSecrets } from './staff-secrets.js';
import { StaffService } from './staff.service.js';
import { stepOf, totpAt } from './totp.js';

const START = new Date('2030-01-10T12:00:00+05:00');
const MINUTE = 60_000;
const TEMPORARY = 'временный пароль';
const PASSWORD = 'мой новый пароль';

let server: Awaited<ReturnType<typeof startApp>>;
let prisma: PrismaClient;
let staff: Staff;
let temporaryHash: string;
let count = 0;

beforeAll(async () => {
  const database = await createDatabase();
  prisma = database.prisma;
  await seed(prisma, { adminPassword: 'пароль из env', withDevData: false, now: START });
  server = await startApp({ DATABASE_URL: database.url, REDIS_URL: redisUrl(2) });
  temporaryHash = await hashPassword(TEMPORARY);
});
afterAll(async () => {
  await server.app.close();
  await prisma.$disconnect();
});
beforeEach(async () => {
  server.clock.set(START);
  await server.app.get(RedisService).client.flushdb();
  staff = await prisma.staff.create({
    data: {
      login: `worker${count++}`,
      name: 'Зарина',
      role: 'moderator',
      passwordHash: temporaryHash,
    },
  });
});

const pass = (ms: number) => server.clock.set(new Date(server.clock.now().getTime() + ms));
const cookieOf = ({ headers }: AdminReply) => headers.get('set-cookie')?.split(';')[0] ?? '';
const code = ({ json }: AdminReply) => apiErrorSchema.parse(json).code;
const ok = (reply: AdminReply): StaffSessionView => {
  expect(reply).toMatchObject({ status: 200 });
  return staffSessionSchema.parse(reply.json);
};
const ask = (cookie: string | null, method: string, path: string, body?: object) =>
  askAdmin(server, cookie, method, path, body);
const login = (password: string, name = staff.login) =>
  ask(null, 'POST', '/auth/login', { login: name, password });
const row = () => prisma.staff.findUniqueOrThrow({ where: { id: staff.id } });
/** То, что показал бы телефон сотрудника. */
async function phoneCode(shift = 0) {
  const { totpSecret } = await row();
  const secret = server.app.get(StaffSecrets).decrypt(totpSecret ?? '', staff.id);
  return totpAt(secret, stepOf(server.clock.now()) + shift);
}
const wrongCode = async () => ((await phoneCode()) === '000000' ? '000001' : '000000');
const totp = (cookie: string, value: string) => ask(cookie, 'POST', '/auth/totp', { code: value });

async function firstLogin() {
  const cookie = cookieOf(await login(TEMPORARY));
  ok(await ask(cookie, 'POST', '/auth/password', { password: TEMPORARY, newPassword: PASSWORD }));
  await ask(cookie, 'POST', '/auth/totp/setup');
  const reply = await totp(cookie, await phoneCode());
  ok(reply);
  // следующий код телефон покажет через полминуты
  pass(MINUTE);
  return cookieOf(reply);
}
const drivers = (cookie: string) => ask(cookie, 'GET', '/drivers');

describe('вход сотрудника', () => {
  it('STAFF-2: первый вход: пароль, код, и только потом всё остальное', async () => {
    const entered = await login(TEMPORARY, ` ${staff.login.toUpperCase()} `);
    expect(ok(entered)).toMatchObject({ next: 'password', staff: { hasTotp: false } });
    const cookie = cookieOf(entered);
    expect(entered.headers.get('set-cookie')).toMatch(
      /^taxi_staff=[\w-]{43}; Path=\/v1\/admin; HttpOnly; SameSite=Strict; Expires=/,
    );
    expect((await drivers(cookie)).status).toBe(401);
    expect(code(await ask(cookie, 'POST', '/auth/totp/setup'))).toBe('FORBIDDEN');

    const change = (newPassword: string) =>
      ask(cookie, 'POST', '/auth/password', { password: TEMPORARY, newPassword });
    expect(code(await change('короткий'))).toBe('VALIDATION');
    expect(code(await change(TEMPORARY))).toBe('VALIDATION');
    expect(ok(await change(PASSWORD)).next).toBe('totp_setup');
    expect((await drivers(cookie)).status).toBe(401);

    const setup = totpSetupSchema.parse((await ask(cookie, 'POST', '/auth/totp/setup')).json);
    expect(setup.uri).toContain(`secret=${setup.secret}`);
    expect((await row()).totpSecret).not.toContain(setup.secret);
    expect(code(await totp(cookie, await wrongCode()))).toBe('LOGIN_INVALID');
    const done = await totp(cookie, await phoneCode());
    expect(ok(done)).toMatchObject({ next: null, staff: { hasTotp: true } });

    // половина входа больше не работает, целый работает
    expect(cookieOf(done)).not.toBe(cookie);
    expect((await ask(cookie, 'GET', '/auth/me')).status).toBe(401);
    expect((await drivers(cookieOf(done))).status).toBe(200);
    expect(ok(await ask(cookieOf(done), 'GET', '/auth/me')).next).toBeNull();
  });

  it('обычный вход: пароль и код. Одного пароля мало, даже чтобы сменить пароль', async () => {
    await firstLogin();
    const cookie = cookieOf(await login(PASSWORD));
    expect(ok(await ask(cookie, 'GET', '/auth/me')).next).toBe('totp');
    expect((await drivers(cookie)).status).toBe(401);
    const change = { password: PASSWORD, newPassword: 'пароль чужого человека' };
    expect(code(await ask(cookie, 'POST', '/auth/password', change))).toBe('FORBIDDEN');
    expect(code(await ask(cookie, 'POST', '/auth/totp/setup'))).toBe('FORBIDDEN');
    expect(ok(await totp(cookie, await phoneCode())).next).toBeNull();
  });

  it('один код второй раз не подходит, даже одновременно', async () => {
    await firstLogin();
    const cookies = [];
    for (let i = 0; i < 3; i++) cookies.push(cookieOf(await login(PASSWORD)));
    const value = await phoneCode();
    const replies = await Promise.all(cookies.map((cookie) => totp(cookie, value)));
    expect(replies.map(({ status }) => status).sort()).toEqual([200, 400, 400]);
  });

  it('незнакомый и выключенный логин не отличаются от неверного пароля', async () => {
    await prisma.staff.update({ where: { id: staff.id }, data: { isActive: false } });
    const replies = [await login(TEMPORARY), await login(TEMPORARY, 'nobody')];
    expect(replies.map(code)).toEqual(['LOGIN_INVALID', 'LOGIN_INVALID']);
    expect(replies[0]?.json).toEqual(replies[1]?.json);
  });

  it('пароль из ADMIN_INITIAL_PASSWORD нужно сменить', async () => {
    expect(ok(await login('пароль из env', 'admin')).next).toBe('password');
  });

  it('пароли, коды и cookie не попадают в журнал сервера', async () => {
    const cookie = await firstLogin();
    const text = server.logs.join('\n');
    for (const secret of [TEMPORARY, PASSWORD, cookie.split('=')[1] ?? '-'])
      expect(text).not.toContain(secret);
  });
});

describe('пауза', () => {
  it('STAFF-1: пять ошибок, пауза 15 минут, верный пароль тоже ждёт', async () => {
    for (let i = 0; i < 4; i++) expect(code(await login('мимо'))).toBe('LOGIN_INVALID');
    const fifth = await login('мимо');
    expect(fifth.status).toBe(429);
    expect(fifth.json).toMatchObject({ details: { retryAfterSec: 900 } });
    expect((await login(TEMPORARY)).status).toBe(429);
    pass(15 * MINUTE - 1000);
    expect((await login(TEMPORARY)).status).toBe(429);
    pass(1000);
    // после паузы счёт сначала
    expect(code(await login('мимо'))).toBe('LOGIN_INVALID');
    expect((await login(TEMPORARY)).status).toBe(200);
    const locked = await prisma.auditLog.count({
      where: { staffId: staff.id, action: 'auth.locked' },
    });
    expect(locked).toBe(1);
  });

  it('STAFF-1: много запросов сразу не дают лишних попыток', async () => {
    const replies = await Promise.all(Array.from({ length: 12 }, () => login('мимо')));
    expect(replies.filter((reply) => code(reply) === 'LOGIN_INVALID')).toHaveLength(4);
    expect((await login(TEMPORARY)).status).toBe(429);
  });

  it('STAFF-1: код и пароль считаем вместе, верный пароль счёт не сбрасывает', async () => {
    await firstLogin();
    let last = 0;
    for (let i = 0; i < 5; i++) {
      const cookie = cookieOf(await login(PASSWORD));
      last = (await totp(cookie, await wrongCode())).status;
    }
    expect(last).toBe(429);
    expect((await login(PASSWORD)).status).toBe(429);
  });

  it('STAFF-1: пятая попытка верная: вход открыт', async () => {
    for (let i = 0; i < 4; i++) await login('мимо');
    expect((await login(TEMPORARY)).status).toBe(200);
  });

  it('пауза не выгоняет того, кто уже работает', async () => {
    const cookie = await firstLogin();
    for (let i = 0; i < 5; i++) await login('мимо');
    expect((await drivers(cookie)).status).toBe(200);
  });

  it('много разных логинов с одного адреса: ограничение по адресу', async () => {
    await prisma.setting.update({ where: { key: 'staff_login_ip_per_hour' }, data: { value: 3 } });
    for (let i = 0; i < 3; i++) await login('мимо', `none${i}`);
    expect((await login(TEMPORARY)).status).toBe(429);
    await prisma.setting.update({ where: { key: 'staff_login_ip_per_hour' }, data: { value: 60 } });
  });
});

describe('сессия', () => {
  it('живёт 12 часов, начатый вход полчаса', async () => {
    const cookie = await firstLogin();
    const half = cookieOf(await login(PASSWORD));
    pass(31 * MINUTE);
    expect((await ask(half, 'GET', '/auth/me')).status).toBe(401);
    expect((await drivers(cookie)).status).toBe(200);
    pass(12 * 60 * MINUTE);
    expect((await drivers(cookie)).status).toBe(401);
  });

  it('выход закрывает сразу и стирает cookie, повторный не ошибка', async () => {
    const cookie = await firstLogin();
    const out = await ask(cookie, 'POST', '/auth/logout');
    expect(out.status).toBe(204);
    expect(out.headers.get('set-cookie')).toMatch(/^taxi_staff=; .*Max-Age=0/);
    expect((await drivers(cookie)).status).toBe(401);
    expect((await ask(cookie, 'POST', '/auth/logout')).status).toBe(204);
    expect((await ask(null, 'POST', '/auth/logout')).status).toBe(204);
  });

  it('смена пароля закрывает остальные входы, свой остаётся', async () => {
    const other = await firstLogin();
    const second = await totp(cookieOf(await login(PASSWORD)), await phoneCode());
    const mine = cookieOf(second);
    const change = { password: PASSWORD, newPassword: 'ещё один пароль' };
    expect(ok(await ask(mine, 'POST', '/auth/password', change)).next).toBeNull();
    expect((await drivers(other)).status).toBe(401);
    expect((await drivers(mine)).status).toBe(200);
    expect(code(await login(PASSWORD))).toBe('LOGIN_INVALID');
  });

  it('STAFF-3: команда на сервере: временный пароль, код подключать заново', async () => {
    const cookie = await firstLogin();
    const { temporaryPassword } = await server.app.get(StaffService).resetByLogin(staff.login);
    expect((await drivers(cookie)).status).toBe(401);
    expect(code(await login(PASSWORD))).toBe('LOGIN_INVALID');
    expect(ok(await login(temporaryPassword))).toMatchObject({
      next: 'password',
      staff: { hasTotp: false },
    });
  });
});

describe('чужой сайт', () => {
  it('изменения только со страницы админки', async () => {
    const cookie = await firstLogin();
    const out = (headers: Record<string, string>) =>
      askAdmin(server, cookie, 'POST', '/auth/logout', undefined, headers);
    expect(code(await out({ Origin: 'https://evil.example' }))).toBe('FORBIDDEN');
    expect(code(await out({ Origin: 'null' }))).toBe('FORBIDDEN');
    expect(code(await out({}))).toBe('FORBIDDEN');
    expect((await drivers(cookie)).status).toBe(200);
    // войти под чужим логином с чужой страницы тоже нельзя
    const body = { login: staff.login, password: PASSWORD };
    const foreign = await askAdmin(server, null, 'POST', '/auth/login', body, {
      Origin: 'https://evil.example',
    });
    expect(code(foreign)).toBe('FORBIDDEN');
  });

  it('браузеру разрешаем cookie только для админки, ответы не сохраняются', async () => {
    const reply = await drivers(await firstLogin());
    expect(reply.headers.get('access-control-allow-origin')).toBe('http://localhost:4200');
    expect(reply.headers.get('access-control-allow-credentials')).toBe('true');
    expect(reply.headers.get('cache-control')).toBe('private, no-store');
  });
});
