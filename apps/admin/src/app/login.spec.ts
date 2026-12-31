import { messages } from '@taxi/i18n';
import { adminTexts as t } from '@taxi/i18n/admin';
import { fakeServer, openAdmin, session, worker } from '../testing/fake-server';

const admin = worker('admin', { name: 'Фаррух' });
const staff = { 'GET /staff': [admin] };

const drivers = { 'GET /drivers': { items: [], nextCursor: null } };

it('STAFF-2: первый вход: пароль, свой пароль, QR, код, и открылся раздел', async () => {
  const server = fakeServer({
    ...staff,
    'GET /auth/me': 'UNAUTHORIZED',
    'POST /auth/login': session(admin, 'password'),
    'POST /auth/password': session(admin, 'totp_setup'),
    'POST /auth/totp/setup': { secret: 'ABCDEFGH', uri: 'otpauth://totp/x:admin?secret=ABCDEFGH' },
    'POST /auth/totp': session(admin),
  });
  const page = await openAdmin(server, '/staff?role=admin');
  expect(page.router.url).toBe('/login?next=%2Fstaff%3Frole%3Dadmin');
  await page.click(t.login.submit);
  expect(server.sent.map(({ path }) => path)).toEqual(['/auth/me']);
  await page.type('login', 'admin');
  await page.type('password', 'временный');
  await page.click(t.login.submit);

  await page.type('current', 'временный');
  await page.type('new', 'короткий');
  await page.type('repeat', 'короткий');
  await page.click(t.save);
  expect(page.text()).toContain('Не короче 10 знаков');
  await page.type('new', 'длинный пароль');
  await page.click(t.save);
  expect(page.text()).toContain(t.password.mismatch);
  await page.type('repeat', 'длинный пароль');
  await page.click(t.save);

  expect(page.text()).toContain('ABCD EFGH');
  expect(document.querySelector('app-qr path:last-child')?.getAttribute('d')).toMatch(/^M4 4h1/);
  // приложения показывают код с пробелом
  await page.type('code', '123 456');
  await page.click(t.totp.submit);
  expect(page.router.url).toBe('/staff?role=admin');
  expect(page.text()).toContain('Фаррух');
  expect(server.sent.at(-2)?.body).toEqual({ code: '123456' });
});

it('STAFF-1: ошибка и пауза показаны словами', async () => {
  const server = fakeServer({
    'GET /auth/me': 'UNAUTHORIZED',
    'POST /auth/login': 'LOGIN_INVALID',
  });
  const page = await openAdmin(server, '/login');
  await page.type('login', 'admin');
  await page.type('password', 'мимо');
  await page.click(t.login.submit);
  expect(page.text()).toContain(messages.ru.errors.LOGIN_INVALID);
  server.answers['POST /auth/login'] = { code: 'RATE_LIMITED', details: { retryAfterSec: 841 } };
  await page.click(t.login.submit);
  expect(page.text()).toContain('Подождите 15 мин.');
});

it('код не подошёл: поле пустое, можно ввести следующий или начать сначала', async () => {
  const server = fakeServer({
    'GET /auth/me': session(admin, 'totp'),
    'POST /auth/totp': 'LOGIN_INVALID',
    'POST /auth/logout': null,
  });
  const page = await openAdmin(server, '/login');
  await page.type('code', '000000');
  await page.click(t.totp.submit);
  expect(page.text()).toContain(t.totp.wrong);
  expect(document.querySelector<HTMLInputElement>('[name=code]')?.value).toBe('');
  await page.click(t.login.startOver);
  expect(document.querySelector('[name=login]')).toBeTruthy();
});

it('ссылка на чужой сайт после входа не уводит с админки', async () => {
  const server = fakeServer({
    ...staff,
    ...drivers,
    'GET /auth/me': session(admin, 'totp'),
    'POST /auth/totp': session(admin),
  });
  const page = await openAdmin(server, '/login?next=//evil.example');
  await page.type('code', '123456');
  await page.click(t.totp.submit);
  expect(page.router.url).toBe('/');
});

it('сервер не отвечает: «Повторить» открывает ту же страницу', async () => {
  const server = fakeServer({ ...staff, 'GET /auth/me': 'DOWN' });
  const page = await openAdmin(server, '/staff?search=фар');
  expect(page.text()).toContain(t.noConnection);
  server.answers['GET /auth/me'] = session(admin);
  await page.click(t.retry);
  expect(page.router.url).toBe('/staff?search=%D1%84%D0%B0%D1%80');
  expect(page.text()).not.toContain(t.noConnection);
});

it.each(['moderator', 'dispatcher'] as const)(
  '%s: чужого раздела нет ни в меню, ни по адресу',
  async (role) => {
    const server = fakeServer({ ...drivers, 'GET /auth/me': session(worker(role)) });
    const page = await openAdmin(server, '/staff');
    expect(page.router.url).toBe('/');
    expect(document.querySelector('nav .active')?.textContent).toContain(t.summary.title);
    expect(page.has(t.dispatcher.title)).toBe(role === 'dispatcher');
    expect(page.has(t.drivers.title)).toBe(true);
    expect(page.text()).toContain(t.roles[role]);
    expect(page.has(t.staff.title)).toBe(false);
    expect(server.sent.map(({ path }) => path)).not.toContain('/staff');
  },
);

it('выход: сервер не ответил, человек это видит и остаётся внутри', async () => {
  const server = fakeServer({
    ...staff,
    'GET /auth/me': session(admin),
    'POST /auth/logout': 'DOWN',
  });
  const page = await openAdmin(server, '/staff');
  await page.click(t.logout);
  expect(page.text()).toContain(t.noConnection);
  expect(page.router.url).toBe('/staff');
  server.answers['POST /auth/logout'] = null;
  await page.click(t.logout);
  expect(page.router.url).toBe('/login');
});
