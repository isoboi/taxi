import { adminTexts } from '@taxi/i18n/admin';
import type { Attention, StaffRole } from '@taxi/shared';
import { fakeServer, openAdmin, session, worker } from '../../testing/fake-server';

const t = adminTexts.summary;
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
const common = {
  assignee: null,
  tripId: id(20),
  from: end(1, 'Худжанд'),
  to: end(2, 'Душанбе'),
};
const silent: Attention['items'][number] = {
  ...common,
  type: 'passenger_silent',
  id: id(30),
  questionId: id(30),
  requestId: id(31),
  departsAt: '2030-01-10T09:00:00.000Z',
  seats: [2],
  riderName: 'Мадина',
  riderPhone: '+992900000001',
  bookedBy: { name: 'Рустам', phone: '+992900000002' },
  hasDriver: true,
};
const urgent: Attention['items'][number] = {
  ...common,
  type: 'no_driver',
  id: id(20),
  departsAt: null,
  until: '2030-01-10T10:00:00.000Z',
  isUrgent: true,
  riders: [{ requestId: id(32), name: 'Зарина', phone: '+992900000003', seats: [1] }],
};
const expired: Attention['items'][number] = {
  ...common,
  type: 'driver_document',
  id: id(21),
  departsAt: '2030-01-11T10:00:00.000Z',
  driver: { id: id(40), name: 'Далер', phone: '+992900000004' },
  people: 3,
};
const day = (date: string, trips: number) => ({ date, trips, alone: 2, groups: 3, freeDrivers: 4 });

const open = async (
  role: StaffRole = 'dispatcher',
  items: Attention['items'] = [silent, urgent, expired],
) => {
  const me = worker(role);
  const server = fakeServer({
    'GET /auth/me': session(me),
    'GET /summary': { days: [day('2030-01-10', 11), day('2030-01-11', 12)] },
    'GET /attention': { items },
    [`POST /questions/${id(30)}/answer`]: { id: id(30), answer: 'yes' },
    [`DELETE /attention/no_driver/${id(20)}/take`]: null,
  });
  return { me, server, page: await openAdmin(server, '/') };
};

it('числа на два дня и случаи: когда, что делать, кому звонить', async () => {
  const { page } = await open();
  expect(page.text()).toContain('Сегодня, 10.01.2030');
  expect(page.text()).toContain('Завтра, 11.01.2030');
  expect([...document.querySelectorAll('.day dd')].map((one) => one.textContent)).toEqual([
    '11',
    '2',
    '3',
    '4',
    '12',
    '2',
    '3',
    '4',
  ]);
  const row = page.row('Мадина').textContent;
  expect(row).toContain('Худжанд → Душанбе');
  expect(row).toContain('14:00');
  expect(row).toContain('Рустам');
  const call = page.row('Мадина').querySelector('a[href^="tel:"]')?.getAttribute('href');
  expect(call).toBe('tel:+992900000001');
  const trip = page.button(adminTexts.trips.trip, page.row('Мадина'));
  expect(trip.getAttribute('href')).toBe(`/trips?trip=${id(20)}`);
  expect(page.row('Зарина').textContent).toContain(t.urgent);
  expect(page.row('Зарина').textContent).toContain('не позже 10.01.2030, 15:00');
  expect(page.row('Далер').textContent).toContain('пассажиров: 3');
});

it('ATT-2: «Беру», другой успел раньше, «Отпустить» только своё', async () => {
  const { me, server, page } = await open();
  const path = `/attention/no_driver/${id(20)}/take`;
  const other = { id: id(50), name: 'Фаррух' };
  server.answers[`POST ${path}`] = { assignee: other };
  server.answers['GET /attention'] = { items: [{ ...urgent, assignee: other }] };
  await page.click(t.take, page.row('Зарина'));
  expect(page.text()).toContain('Этим уже занимается Фаррух');
  expect(page.has(t.take)).toBe(false);
  expect(page.has(t.release)).toBe(false);

  const mine = { id: me.id, name: me.name };
  server.answers['GET /attention'] = { items: [{ ...urgent, assignee: mine }] };
  await page.go('/password');
  await page.go('/');
  server.answers['GET /attention'] = { items: [urgent] };
  await page.click(t.release);
  expect(server.sent.some((one) => one.method === 'DELETE' && one.path === path)).toBe(true);
  expect(page.has(t.take)).toBe(true);
});

it('CONF-7: ответ за пассажира. «Не едет» спрашивает ещё раз', async () => {
  const { server, page } = await open();
  const answers = () => server.sent.filter(({ path }) => path.startsWith('/questions'));
  await page.click(t.no);
  expect(page.text()).toContain('Освободить место? Мадина не поедет');
  expect(answers()).toEqual([]);
  await page.click(adminTexts.cancel);
  await page.click(t.no);
  // пока звонили, человек ответил сам
  await page.click(t.leave);
  expect(answers().map(({ body }) => body)).toEqual([{ answer: 'no' }]);
  expect(page.text()).toContain('ответ уже записан раньше');
});

it('случая уже нет: причина на экране, список свежий', async () => {
  const { server, page } = await open();
  server.answers[`POST /questions/${id(30)}/answer`] = 'QUESTION_CLOSED';
  server.answers['GET /attention'] = { items: [] };
  await page.click(t.yes);
  expect(page.text()).toContain('На этот вопрос уже не нужно отвечать');
  expect(page.text()).toContain(t.calm);
});

it('модератор только смотрит', async () => {
  const { page } = await open('moderator');
  expect(page.text()).toContain('Мадина');
  for (const name of [t.take, t.yes, t.no, t.keep]) expect(page.has(name)).toBe(false);
});

it('BOARD-4, BOARD-11: не видит машину: звонить обоим и решить про неявку', async () => {
  const driver = { id: id(40), name: 'Далер', phone: '+992900000004' };
  const waiting: Attention['items'][number] = {
    ...common,
    type: 'passenger_waiting',
    id: id(30),
    questionId: id(30),
    requestId: id(31),
    departsAt: '2030-01-10T09:00:00.000Z',
    riderName: 'Мадина',
    riderPhone: '+992900000001',
    driver,
  };
  const dispute = { ...waiting, type: 'in_car_dispute' as const, id: id(33), riderName: 'Сабрина' };
  const forgotten: Attention['items'][number] = {
    ...common,
    type: 'trip_not_completed',
    id: id(22),
    departsAt: '2030-01-10T03:00:00.000Z',
    driver: { ...driver, name: 'Карим' },
    people: 3,
  };
  const { server, page } = await open('dispatcher', [waiting, dispute, forgotten]);
  const calls = [...page.row('Мадина').querySelectorAll('a[href^="tel:"]')].map(
    (one) => one.textContent,
  );
  expect(calls).toEqual(['+992900000001', '+992900000004']);
  expect(page.row('Сабрина').textContent).toContain(t.cases.in_car_dispute);
  expect(page.row('Карим').textContent).toContain(t.todo.trip_not_completed);
  server.answers[`POST /questions/${id(30)}/answer`] = { id: id(30), answer: 'excused' };
  await page.click(t.excused);
  expect(server.sent.find(({ path }) => path.startsWith('/questions'))?.body).toEqual({
    answer: 'excused',
  });
  expect(page.has(t.missed)).toBe(true);
});

it('SAFE-1: SOS в пути и без поездки: машина, место, кому звонить', async () => {
  const sos: Attention['items'][number] = {
    ...common,
    type: 'sos',
    id: id(60),
    departsAt: '2030-01-10T09:00:00.000Z',
    createdAt: '2030-01-10T10:30:00.000Z',
    position: { lat: 39.5, lng: 69 },
    person: { name: 'Мадина', phone: '+992900000001', isDriver: false },
    driver: { id: id(40), name: 'Далер', phone: '+992900000004' },
    plate: '1234AB02',
  };
  const alone: Attention['items'][number] = {
    ...sos,
    id: id(61),
    tripId: null,
    from: null,
    to: null,
    departsAt: null,
    position: null,
    person: { name: 'Рустам', phone: '+992900000002', isDriver: false },
    driver: null,
    plate: null,
  };
  const { page } = await open('dispatcher', [sos, alone]);
  const row = page.row('Мадина');
  for (const text of [t.cases.sos, '1234AB02', '39.50000, 69.00000', '15:30', 'Далер'])
    expect(row.textContent).toContain(text);
  expect(row.querySelectorAll('a[href^="tel:"]')).toHaveLength(2);
  expect(page.row('Рустам').textContent).toContain(t.sosNoTrip);
  expect(page.row('Рустам').textContent).toContain(t.sosNoPlace);
});
