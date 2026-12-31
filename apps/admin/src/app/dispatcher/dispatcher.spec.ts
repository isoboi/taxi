import { adminTexts } from '@taxi/i18n/admin';
import type { StaffCar, StaffRequestResult } from '@taxi/shared';
import { fakeServer, openAdmin, type Sent, session, worker } from '../../testing/fake-server';
import { fitText, toPhone } from './dispatcher-texts';

const t = adminTexts.dispatcher;
const id = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
const khujand = { id: id(1), name: { ru: 'Худжанд', tg: 'Хуҷанд' }, isActive: true };
const dushanbe = { id: id(2), name: { ru: 'Душанбе', tg: 'Душанбе' }, isActive: true };
const end = ({ id, name }: typeof khujand) => ({ cityId: id, city: name });
const route = {
  id: id(10),
  from: end(khujand),
  to: end(dushanbe),
  priceBack: 15000,
  priceFront: 17000,
  surcharge: 5000,
  distanceKm: 300,
  durationMin: 310,
  polyline: null,
  isActive: true,
};
const at = (time: string) => new Date(`2030-01-20T${time}:00+05:00`).toISOString();
type Status = StaffCar['seats'][number]['status'];
const seats = (...statuses: Status[]): StaffCar['seats'] =>
  statuses.map((status, i) => ({
    seatNo: (i + 1) as 1 | 2 | 3 | 4,
    status,
    price: i === 0 ? 17000 : 15000,
  }));
const car: StaffCar = {
  id: id(30),
  window: { start: at('09:00'), end: at('11:00') },
  departsAt: null,
  seats: seats('free', 'taken', 'free', 'held'),
  people: 1,
  driver: null,
  riders: [{ name: 'Мадина', seats: [2] }],
};
const evening: StaffCar = {
  ...car,
  id: id(31),
  window: { start: at('12:00'), end: at('12:00') },
  seats: seats('free', 'free', 'free', 'free'),
  people: 0,
  riders: [],
};
const result: StaffRequestResult = {
  requestId: id(40),
  tripId: car.id,
  status: 'grouped',
  seats: [3],
  price: 15000,
  window: { start: at('09:00'), end: at('11:00') },
  departsAt: null,
  people: 2,
};
const held = (left: number, ...statuses: Status[]) => ({
  now: at('08:00'),
  expiresAt: new Date(Date.parse(at('08:00')) + left).toISOString(),
  seats: seats(...statuses),
});
const PHONE = '+992900000001';

const open = async (query = 'date=2030-01-20&time=10:00', passenger: object | null = null) => {
  const server = fakeServer({
    'GET /auth/me': session(worker('dispatcher')),
    'GET /cities': [khujand, dushanbe],
    'GET /routes': [route],
    'GET /v1/config': {
      dayStart: '05:00',
      dayEnd: '22:00',
      timeStepMin: 30,
      bookingDaysAhead: 14,
    },
    'POST /requests/search': ({ body }: Sent) => ({
      now: at('08:00'),
      items: [car],
      later: [evening],
      passenger: (body as { phone?: string }).phone ? passenger : null,
    }),
    [`POST /trips/${car.id}/hold`]: held(180_000, 'free', 'taken', 'mine', 'held'),
    [`DELETE /trips/${car.id}/hold`]: null,
    'POST /requests': result,
  });
  return { server, page: await openAdmin(server, `/dispatcher?${query}`) };
};
type Page = Awaited<ReturnType<typeof openAdmin>>;
const seat = (name: string) => {
  const found = document.querySelector<HTMLButtonElement>(`button[aria-label^="${name}"]`);
  if (!found) throw new Error(`Нет места «${name}»`);
  return found;
};
const press = async (page: Page, name: string) => {
  seat(name).click();
  await page.settle();
};
const person = async (page: Page, name = 'Бобо Карим') => {
  await page.type('phone', '90 000 00 01');
  await page.type('name', name);
};
const sentTo = (server: ReturnType<typeof fakeServer>, method: string, path: string) =>
  server.sent.filter((one) => one.method === method && one.path === path);

it('таблица: кто в машине, как подходит, сумма, последняя строка всегда «Новая машина»', async () => {
  const { page } = await open();
  const rows = [...document.querySelectorAll('tbody tr')].map((one) =>
    one.textContent.replace(/\s+/g, ' '),
  );
  expect(rows).toHaveLength(3);
  expect(rows[0]).toContain('с 09:00 до 11:00');
  expect(rows[0]).toContain('Мадина');
  expect(rows[0]).toContain(t.onTime);
  expect(rows[0]).toContain('150 или 170 сомони');
  expect(rows[1]).toContain('Позже на 2 ч');
  expect(rows[2]).toContain(t.newCar);
  expect(page.button(t.submit).disabled).toBe(true);
});

it('время не выбрано: сервер не спрашиваем', async () => {
  const { server, page } = await open('date=2030-01-20');
  expect(page.text()).toContain(t.askTime);
  expect(sentTo(server, 'POST', '/requests/search')).toEqual([]);
});

it('место держим на сервере, потом запись. Телефона в адресе нет', async () => {
  const { server, page } = await open();
  await page.click(t.choose, page.row('Мадина'));
  expect(seat(t.seats[2]).textContent).toContain('Мадина');
  for (const busy of [t.seats[2], t.seats[4]]) expect(seat(busy).disabled).toBe(true);
  await press(page, t.seats[3]);
  expect(seat(t.seats[3]).getAttribute('aria-pressed')).toBe('true');
  expect(page.text()).toMatch(/Держим место ещё (3:00|2:5\d)/);
  expect(page.button(t.submit).disabled).toBe(true);

  await person(page);
  expect(page.router.url).not.toMatch(/9000|name/);
  await page.click(t.submit);
  const [sent] = sentTo(server, 'POST', '/requests');
  expect(sent?.key).toBeTruthy();
  expect(sent?.body).toEqual({
    car: 'trip',
    tripId: car.id,
    seats: [3],
    search: { time: '10:00', shift: 'min60' },
    seenTime: car.window,
    rider: { name: 'Бобо Карим', phone: PHONE },
  });
  expect(page.text()).toContain(t.done);
  expect(page.text()).toContain('150 сомони');
  await page.click(t.nextCall);
  expect(document.querySelector<HTMLInputElement>('[name=phone]')?.value).toBe('');
  // место уже занято заявкой, отпускать его нельзя
  expect(sentTo(server, 'DELETE', `/trips/${car.id}/hold`)).toEqual([]);
});

it('SEAT-5: место заняли, схема обновилась, имя и телефон остались', async () => {
  const { server, page } = await open();
  server.answers[`POST /trips/${car.id}/hold`] = {
    code: 'SEAT_TAKEN',
    details: { seats: seats('free', 'taken', 'taken', 'held') },
  };
  await person(page);
  await page.click(t.choose, page.row('Мадина'));
  await press(page, t.seats[3]);
  expect(page.text()).toContain('Это место только что заняли');
  expect(seat(t.seats[3]).disabled).toBe(true);
  expect(document.querySelector<HTMLInputElement>('[name=name]')?.value).toBe('Бобо Карим');
});

it('время удержания вышло: место снова не выбрано', async () => {
  const { server, page } = await open();
  server.answers[`POST /trips/${car.id}/hold`] = held(1000, 'free', 'taken', 'mine', 'held');
  await person(page);
  await page.click(t.choose, page.row('Мадина'));
  await press(page, t.seats[3]);
  await vi.waitFor(() => expect(page.text()).toContain(t.holdExpired), 4000);
  await page.settle();
  expect(seat(t.seats[3]).getAttribute('aria-pressed')).toBe('false');
  expect(page.button(t.submit).disabled).toBe(true);
});

it.each(['другая машина', 'другой раздел'])('SEAT-14: %s отпускает место', async (how) => {
  const { server, page } = await open();
  await page.click(t.choose, page.row('Мадина'));
  await press(page, t.seats[3]);
  if (how === 'другая машина') await page.click(t.choose, page.row(t.newCarHint));
  else {
    server.answers['GET /drivers/review'] = 'NOT_FOUND';
    await page.go('/drivers/review');
  }
  expect(sentTo(server, 'DELETE', `/trips/${car.id}/hold`)).toHaveLength(1);
});

it('CALL-2: имя из аккаунта и предупреждение, записать можно. Другой телефон: имя убираем', async () => {
  const { page } = await open(undefined, { name: 'Зарина', restrictedUntil: at('08:00') });
  const name = () => document.querySelector<HTMLInputElement>('[name=name]')?.value;
  await page.type('phone', PHONE);
  expect(page.text()).toContain('Есть аккаунт: Зарина');
  expect(page.text()).toContain('Часто не приходит');
  expect(name()).toBe('Зарина');
  await page.click(t.choose, page.row(t.newCarHint));
  expect(page.button(t.submit).disabled).toBe(false);
  await page.type('phone', '90');
  expect(name()).toBe('');
});

it('CALL-5: новая машина. После обрыва повтор с тем же ключом', async () => {
  const { server, page } = await open('date=2030-01-20&time=10:00&seats=4&shift=any');
  await person(page);
  await page.click(t.choose, page.row(t.newCarHint));
  expect(page.text()).toContain('620 сомони');
  server.answers['POST /requests'] = 'DOWN';
  await page.click(t.submit);
  expect(page.text()).toContain(adminTexts.noConnection);
  server.answers['POST /requests'] = 'TIME_CONFLICT';
  await page.click(t.submit);
  expect(page.text()).toContain(t.timeConflict);
  const [first, second] = sentTo(server, 'POST', '/requests');
  expect(second?.key).toBe(first?.key);
  expect(first?.body).toEqual({
    car: 'new',
    routeId: route.id,
    date: '2030-01-20',
    time: '10:00',
    shift: 'any',
    seatsCount: 4,
    seatWish: 'whole_car',
    frontFallback: 'back',
    rider: { name: 'Бобо Карим', phone: PHONE },
  });
});

it('телефон понимаем в любом виде, чужие номера нет', () => {
  for (const good of ['900000001', '90 000-00-01', '+992 (90) 000 00 01', '992900000001'])
    expect(toPhone(good)).toBe(PHONE);
  for (const bad of ['', '90000000', '+79000000001', '9000000012', 'сто'])
    expect(toPhone(bad)).toBeNull();
});

it('насколько машина подходит', () => {
  const wanted = new Date(at('10:00'));
  expect(fitText({ start: at('10:30'), end: at('11:00') }, wanted)).toBe('Позже на 30 мин');
  expect(fitText({ start: at('09:00'), end: at('09:30') }, wanted)).toBe('Раньше на 30 мин');
});
