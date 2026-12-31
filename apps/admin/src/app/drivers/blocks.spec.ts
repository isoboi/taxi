import { adminTexts } from '@taxi/i18n/admin';
import type { Blocks, StaffRole } from '@taxi/shared';
import { fakeServer, openAdmin, session, worker } from '../../testing/fake-server';

const t = adminTexts.blocks;
const id = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
const end = (n: number, city: string) => ({
  cityId: id(n),
  city: { ru: city, tg: city },
  place: {
    id: id(n + 5),
    name: { ru: 'Вокзал', tg: 'Вокзал' },
    lat: 40,
    lng: 69,
    arriveBeforeMin: 15,
  },
});
const cancel = {
  reason: 'illness' as const,
  comment: null,
  createdAt: '2030-01-09T07:00:00.000Z',
  from: end(1, 'Худжанд'),
  to: end(2, 'Душанбе'),
  departsAt: null,
  isCounted: true,
};
const blocks: Blocks = {
  items: [
    {
      driverId: id(10),
      name: 'Далер',
      phone: '+992900000001',
      block: {
        id: id(11),
        startsAt: '2030-01-09T07:00:00.000Z',
        endsAt: '2030-01-16T07:00:00.000Z',
      },
      count: 3,
      cancellations: [cancel],
    },
    {
      driverId: id(12),
      name: 'Рустам',
      phone: null,
      block: null,
      count: 2,
      cancellations: [
        { ...cancel, reason: 'other', comment: 'Свадьба' },
        { ...cancel, reason: 'no_answer', createdAt: '2030-01-08T07:00:00.000Z', isCounted: false },
      ],
    },
  ],
};
const open = async (role: StaffRole) => {
  const server = fakeServer({ 'GET /auth/me': session(worker(role)), 'GET /blocks': blocks });
  return { server, page: await openAdmin(server, '/drivers/blocks') };
};

it('CANC-8: кто заблокирован, у кого осталась одна отмена, история', async () => {
  const { page } = await open('dispatcher');
  expect(page.row('Далер').textContent).toContain('до 16.01.2030, 12:00');
  expect(page.row('Далер').textContent).toContain('Заболел');
  const row = page.row('Рустам').textContent;
  expect(row).toContain(t.oneLeft);
  expect(row).toContain('(Свадьба)');
  expect(row).toContain(t.system.no_answer);
  expect(row).toContain(t.notCounted);
  expect(page.has(t.lift)).toBe(false);
});

it('CANC-11: снимает только главный администратор и только с причиной', async () => {
  const { server, page } = await open('admin');
  expect(page.row('Рустам').querySelector('button')).toBeNull();
  await page.click(t.lift, page.row('Далер'));
  const dialog = document.querySelector('mat-dialog-container') ?? document.body;
  expect(dialog.textContent).toContain('Счёт отмен начнётся заново');
  expect(page.button(t.lift, dialog).disabled).toBe(true);
  const field = dialog.querySelector('textarea');
  if (!field) throw new Error('Нет поля причины');
  field.value = 'Машина сломалась в дороге';
  field.dispatchEvent(new Event('input'));
  await page.settle();
  server.answers[`POST /blocks/${id(11)}/lift`] = null;
  server.answers['GET /blocks'] = { items: [] };
  await page.click(t.lift, dialog);
  expect(server.sent.find(({ method }) => method === 'POST')?.body).toEqual({
    reason: 'Машина сломалась в дороге',
  });
  expect(page.text()).toContain('Далер: блокировку сняли');
  expect(page.text()).toContain(adminTexts.table.empty);
});
