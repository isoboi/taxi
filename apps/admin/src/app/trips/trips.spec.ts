import { adminTexts } from '@taxi/i18n/admin';
import type { AdminDriverCard, AdminTrip, StaffRole } from '@taxi/shared';
import { fakeServer, openAdmin, session, worker } from '../../testing/fake-server';

const t = adminTexts.trips;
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
const window = { start: '2030-01-10T04:00:00.000Z', end: '2030-01-10T05:00:00.000Z' };
const rider = {
  requestId: id(21),
  status: 'grouped' as const,
  name: 'Мадина',
  phone: '+992900000001',
  bookedBy: { name: 'Рустам', phone: '+992900000002' },
  hasAccount: true,
  seats: [1 as const],
  price: 17000,
  window,
  confirmedAt: null,
  cancelledAt: null,
  noShows: [],
  canRelease: true,
};
const system = { kind: 'system' as const, name: null };
const trip: AdminTrip = {
  id: id(20),
  status: 'gathering',
  from: end(1, 'Худжанд'),
  to: end(2, 'Душанбе'),
  date: '2030-01-10',
  departsAt: null,
  window,
  people: 1,
  driver: null,
  plate: null,
  plannedAt: '2030-01-10T04:30:00.000Z',
  isDriverCar: false,
  ownSeats: [],
  surcharge: 0,
  canAssign: true,
  canCancel: true,
  riders: [rider],
  events: [
    {
      id: id(30),
      type: 'created',
      at: '2030-01-09T04:00:00.000Z',
      actor: { kind: 'passenger', name: 'Рустам' },
      requestId: null,
      driverName: null,
      reason: null,
    },
    {
      id: id(31),
      type: 'driver_cancelled',
      at: '2030-01-09T05:00:00.000Z',
      actor: { kind: 'driver', name: 'Далер' },
      requestId: null,
      driverName: null,
      reason: 'illness',
    },
    {
      id: id(32),
      type: 'что-то новое',
      at: '2030-01-09T06:00:00.000Z',
      actor: system,
      requestId: null,
      driverName: null,
      reason: null,
    },
    {
      id: id(33),
      type: 'driver_replaced',
      at: '2030-01-09T07:00:00.000Z',
      actor: { kind: 'staff', name: 'Зарина' },
      requestId: null,
      driverName: 'Сухроб',
      reason: 'Сломалась машина',
    },
  ],
  questions: [
    {
      id: id(40),
      type: 'ride_confirm',
      status: 'answered',
      requestId: rider.requestId,
      answer: 'keep',
      askedAt: '2030-01-10T02:00:00.000Z',
      answeredAt: '2030-01-10T02:30:00.000Z',
      answeredBy: 'Зарина',
    },
  ],
  notifications: [
    {
      id: id(50),
      type: 'driver_cancelled',
      channel: 'sms',
      status: 'failed',
      to: 'Рустам',
      createdAt: '2030-01-09T05:00:00.000Z',
      sentAt: null,
    },
  ],
};
const daler = { id: id(60), name: 'Далер', phone: '+992900000004' };
const taken: AdminTrip = {
  ...trip,
  status: 'assigned',
  departsAt: '2030-01-10T04:30:00.000Z',
  driver: daler,
  plate: '1234AA02',
};
const driver = (
  n: number,
  name: string,
  extra: Partial<AdminDriverCard> = {},
): AdminDriverCard => ({
  id: id(n),
  name,
  phone: `+9929000000${n}`,
  language: 'ru',
  status: 'approved',
  reason: null,
  vehicle: null,
  rating: null,
  reviews: 0,
  tripsDone: 0,
  blockedUntil: null,
  closedBy: null,
  isWaiting: false,
  ...extra,
});
const page = (...items: object[]) => ({ items, nextCursor: null as string | null });
const card = `/trips?trip=${trip.id}`;

const open = async (role: StaffRole, url: string, answers: Record<string, object> = {}) => {
  const server = fakeServer({
    'GET /auth/me': session(worker(role)),
    'GET /routes': [],
    'POST /trips/search': page(trip),
    [`GET /trips/${trip.id}`]: trip,
    'GET /drivers': page(
      driver(60, 'Далер'),
      driver(61, 'Фаррух'),
      driver(62, 'Сухроб', { closedBy: 'DRIVER_BLOCKED' }),
    ),
    ...answers,
  });
  return { server, view: await openAdmin(server, url) };
};
const dialog = () => document.querySelector('mat-dialog-container') ?? undefined;
/** Поиск ждёт, пока человек допечатает. */
const typed = () => new Promise((resolve) => setTimeout(resolve, 320));
const choose = async (view: Awaited<ReturnType<typeof open>>['view'], name: string) => {
  const found = [...(dialog()?.querySelectorAll('li button') ?? [])].find((one) =>
    one.textContent.includes(name),
  );
  (found as HTMLButtonElement).click();
  await view.settle();
};
const sentTo = (server: ReturnType<typeof fakeServer>, path: string) =>
  server.sent.filter((one) => one.path === path).map(({ body }) => body);

describe('«Поездки и заявки»: список', () => {
  it('телефон не попадает в адрес, фильтры попадают', async () => {
    const url = '/trips?date=2030-01-10&status=gathering';
    const { server, view } = await open('dispatcher', url);
    await view.type('search', '900000001');
    await typed();
    await view.settle();
    expect(sentTo(server, '/trips/search').at(-1)).toMatchObject({
      search: '900000001',
      date: '2030-01-10',
      status: 'gathering',
    });
    expect(view.router.url).toBe(url);
    expect(view.text()).toContain('выезд с 09:00 до 10:00');
    expect(view.text()).toContain(t.choose);
  });

  it('выбор поездки открывает карточку и не перечитывает список', async () => {
    const { server, view } = await open('dispatcher', '/trips');
    const before = sentTo(server, '/trips/search').length;
    document.querySelector<HTMLButtonElement>('aside li button')?.click();
    await view.settle();
    expect(view.router.url).toBe(card);
    expect(view.text()).toContain('Мадина');
    expect(sentTo(server, '/trips/search')).toHaveLength(before);
  });

  it('новый поиск начинает список с первой страницы', async () => {
    const { server, view } = await open('dispatcher', `/trips?cursor=${id(99)}`);
    expect(sentTo(server, '/trips/search').at(-1)).toMatchObject({ cursor: id(99) });
    await view.type('search', '1234');
    await typed();
    await view.settle();
    expect(view.router.url).toBe('/trips');
    expect(sentTo(server, '/trips/search').at(-1)).not.toHaveProperty('cursor', id(99));
  });
});

describe('карточка поездки', () => {
  it('состав, история, вопросы и дошли ли уведомления', async () => {
    const { view } = await open('moderator', card);
    for (const text of [
      'Мадина',
      'Заказал Рустам',
      'Спереди',
      '170 сомони',
      'Рустам, пассажир',
      'Заболел',
      // сервер новее страницы: показываем как есть
      'что-то новое',
      'Сняли прежнего водителя: Сухроб',
      'Сломалась машина',
      'Мадина: Вы едете?',
      'Место оставить',
      'записал Зарина',
      t.deliveries.failed,
    ])
      expect(view.text()).toContain(text);
  });

  it('модератор только смотрит', async () => {
    const { view } = await open('moderator', card);
    for (const name of [t.assign, t.cancel, t.release]) expect(view.has(name)).toBe(false);
  });

  it('NODRV-6: назначить можно только доступного водителя', async () => {
    const path = `/trips/${trip.id}/assign-driver`;
    const { server, view } = await open('dispatcher', card, { [`POST ${path}`]: () => null });
    await view.click(t.assign);
    expect(view.button(t.assign, dialog()).disabled).toBe(true);
    await choose(view, 'Сухроб');
    expect(view.button(t.assign, dialog()).disabled).toBe(true);
    await choose(view, 'Фаррух');
    server.answers[`GET /trips/${trip.id}`] = taken;
    await view.click(t.assign, dialog());
    expect(sentTo(server, path)).toEqual([{ driverId: id(61), currentDriverId: null }]);
    expect(dialog()).toBeUndefined();
    expect(view.text()).toContain('1234AA02');
  });

  it('NODRV-6: замена с причиной, прежнего в списке нет. Отказ виден в окне', async () => {
    const path = `/trips/${trip.id}/assign-driver`;
    const { server, view } = await open('dispatcher', card, {
      [`GET /trips/${trip.id}`]: taken,
      [`POST ${path}`]: () => 'TIME_CONFLICT',
    } as never);
    await view.click(t.replace);
    expect(dialog()?.querySelector('ul')?.textContent).not.toContain('Далер');
    await choose(view, 'Фаррух');
    expect(view.button(t.replace, dialog()).disabled).toBe(true);
    await view.type('reason', 'Сломалась машина');
    await view.click(t.replace, dialog());
    expect(sentTo(server, path)).toEqual([
      { driverId: id(61), currentDriverId: daler.id, reason: 'Сломалась машина' },
    ]);
    expect(dialog()?.textContent).toContain(t.driverBusy);
  });

  it('CANC-22: место и поездка только с причиной', async () => {
    const release = `/requests/${rider.requestId}/release`;
    const cancel = `/trips/${trip.id}/cancel`;
    const { server, view } = await open('dispatcher', card, {
      [`POST ${release}`]: () => null,
      [`POST ${cancel}`]: () => 'TRIP_CLOSED',
    } as never);
    await view.click(t.release);
    expect(view.button(t.release, dialog()).disabled).toBe(true);
    await view.type('reason', 'Попросил');
    await view.click(t.release, dialog());
    expect(sentTo(server, release)).toEqual([{ reason: 'Попросил' }]);

    await view.click(t.cancel);
    await view.type('reason', 'Перевал закрыт');
    await view.click(t.cancel, dialog());
    expect(sentTo(server, cancel)).toEqual([{ reason: 'Перевал закрыт' }]);
    expect(dialog()?.textContent).toContain(t.late);
  });

  it('CANC-14: неявку снимают с причиной, снятую второй раз не снять', async () => {
    const missed = { id: id(70), isLateCancel: false, removedAt: null, removeReason: null };
    const withMissed = (noShow: object) => ({
      ...trip,
      status: 'completed',
      canAssign: false,
      canCancel: false,
      riders: [{ ...rider, status: 'no_show', canRelease: false, noShows: [noShow] }],
    });
    const path = `/no-shows/${missed.id}/remove`;
    const { server, view } = await open('dispatcher', card, {
      [`GET /trips/${trip.id}`]: withMissed(missed),
      [`POST ${path}`]: () => null,
    });
    for (const name of [t.assign, t.cancel, t.release]) expect(view.has(name)).toBe(false);
    await view.click(t.removeNoShow);
    await view.type('reason', 'Ошибка водителя');
    server.answers[`GET /trips/${trip.id}`] = withMissed({
      ...missed,
      removedAt: '2030-01-10T09:00:00.000Z',
      removeReason: 'Ошибка водителя',
    });
    await view.click(t.removeNoShow, dialog());
    expect(sentTo(server, path)).toEqual([{ reason: 'Ошибка водителя' }]);
    expect(view.has(t.removeNoShow)).toBe(false);
    expect(view.text()).toContain('Неявку сняли: Ошибка водителя');
  });
});
