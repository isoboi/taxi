import { adminTexts } from '@taxi/i18n/admin';
import { fakeServer, openAdmin, session, worker } from '../../testing/fake-server';

const t = adminTexts.staff;
const me = worker('admin', { name: 'Фаррух' });
const zarina = worker('moderator', { name: 'Зарина', login: 'zarina' });
const newcomer = worker('dispatcher', { name: 'Новичок', hasTotp: false });
const gone = worker('dispatcher', { name: 'Бывший', isActive: false });

const open = async (url = '/staff') => {
  const server = fakeServer({
    'GET /auth/me': session(me),
    'GET /staff': [me, zarina, newcomer, gone],
  });
  return { server, page: await openAdmin(server, url) };
};
const names = () =>
  [...document.querySelectorAll('td strong')].map((one) => one.textContent.trim());

it('фильтры берутся из адреса и пишутся в него', async () => {
  const { page } = await open('/staff?role=dispatcher&state=new');
  expect(names()).toEqual(['Новичок']);
  await page.go('/staff?state=чепуха');
  expect(names()).toHaveLength(4);
  const search = document.querySelector<HTMLInputElement>('input[type=search]');
  if (search) search.value = ' ЗАР ';
  search?.dispatchEvent(new Event('input'));
  await page.settle();
  expect(names()).toEqual(['Зарина']);
  expect(page.router.parseUrl(page.router.url).queryParams['search']).toBe(' ЗАР ');
  await page.go('/staff?search=никого');
  expect(page.text()).toContain(adminTexts.table.empty);
});

it('STAFF-4: себя не выключить, выключенного не сбросить', async () => {
  const { page } = await open();
  const buttons = (name: string) =>
    [...page.row(name).querySelectorAll('button')].map((one) => one.textContent.trim());
  expect(buttons('Фаррух')).toEqual([t.edit, t.reset]);
  expect(buttons('Зарина')).toEqual([t.edit, t.reset, t.off]);
  expect(buttons('Бывший')).toEqual([t.edit, t.on]);
});

it('выключить: без причины нельзя, ошибка остаётся в окне вместе с текстом', async () => {
  const { server, page } = await open();
  const path = `PATCH /staff/${zarina.id}`;
  server.answers[path] = 'DOWN';
  await page.click(t.off, page.row('Зарина'));
  const dialog = () => document.querySelector('mat-dialog-container') ?? document.body;
  expect(dialog().textContent).toContain('Выключить: Зарина?');
  await page.type('reason', '   ');
  expect(page.button(t.off, dialog()).disabled).toBe(true);
  await page.type('reason', ' Уволилась ');
  await page.click(t.off, dialog());
  expect(dialog().textContent).toContain(adminTexts.noConnection);

  server.answers[path] = { ...zarina, isActive: false };
  server.answers['GET /staff'] = [me, { ...zarina, isActive: false }];
  await page.click(t.off, dialog());
  expect(server.sent.at(-2)?.body).toEqual({ isActive: false, reason: 'Уволилась' });
  expect(page.row('Зарина').textContent).toContain(t.states.off);
});

it('новый сотрудник: роль выбирают сами, временный пароль показан один раз', async () => {
  const { server, page } = await open();
  await page.click(t.add);
  await page.type('name', 'Мадина');
  await page.type('login', 'Madina');
  // роль ещё не выбрана
  expect(page.button(adminTexts.save).disabled).toBe(true);
  document.querySelector<HTMLElement>('mat-dialog-container mat-select')?.click();
  await page.settle();
  const option = [...document.querySelectorAll<HTMLElement>('mat-option')].find((one) =>
    one.textContent.includes(adminTexts.roles.moderator),
  );
  option?.click();
  await page.settle();

  server.answers['POST /staff'] = {
    code: 'VALIDATION',
    details: { fields: [{ path: 'login', code: 'taken' }] },
  };
  await page.click(adminTexts.save);
  expect(page.text()).toContain(t.loginTaken);

  const temporaryPassword = 'abcd2345efgh67';
  server.answers['POST /staff'] = { staff: worker('moderator'), temporaryPassword };
  await page.click(adminTexts.save);
  expect(server.sent.at(-1)?.body).toEqual({ name: 'Мадина', login: 'madina', role: 'moderator' });
  expect(page.text()).toContain(temporaryPassword);
  await page.click(adminTexts.close);
  expect(page.text()).not.toContain(temporaryPassword);
});

it('STAFF-3: сбросил себя: сначала видит пароль, потом выходит', async () => {
  const { server, page } = await open();
  await page.click(t.reset, page.row('Фаррух'));
  expect(page.text()).toContain(t.resetSelf);
  await page.type('reason', 'Новый телефон');
  server.answers[`POST /staff/${me.id}/reset`] = { staff: me, temporaryPassword: 'zzzz2222' };
  server.answers['GET /staff'] = 'UNAUTHORIZED';
  await page.click(t.reset, document.querySelector('mat-dialog-container') ?? undefined);
  expect(page.text()).toContain('zzzz2222');
  expect(page.router.url).toBe('/staff');
  await page.click(adminTexts.close);
  expect(page.router.url).toBe('/login?next=%2Fstaff');
});

it('вход закончился посреди работы: после него та же страница', async () => {
  const { server, page } = await open('/staff?role=moderator');
  server.answers['PATCH /staff/' + zarina.id] = 'UNAUTHORIZED';
  await page.click(t.off, page.row('Зарина'));
  await page.type('reason', 'Причина');
  await page.click(t.off, document.querySelector('mat-dialog-container') ?? undefined);
  expect(document.querySelector('mat-dialog-container')).toBeNull();
  expect(page.router.url).toBe('/login?next=%2Fstaff%3Frole%3Dmoderator');
});

it('список не загрузился: ошибка и «Повторить»', async () => {
  const server = fakeServer({ 'GET /auth/me': session(me), 'GET /staff': 'INTERNAL' });
  const page = await openAdmin(server, '/staff');
  server.answers['GET /staff'] = [zarina];
  await page.click(adminTexts.retry);
  expect(names()).toEqual(['Зарина']);
});
