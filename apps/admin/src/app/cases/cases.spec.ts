import { adminTexts } from '@taxi/i18n/admin';
import type { ComplaintEntry, SosEntry, StaffRole } from '@taxi/shared';
import { fakeServer, openAdmin, session, worker } from '../../testing/fake-server';

const t = adminTexts.cases;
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
  departsAt: '2030-01-10T05:00:00.000Z',
  createdAt: '2030-01-10T07:00:00.000Z',
  driver: { id: id(40), name: 'Далер', phone: '+992900000004' },
  plate: '1234AA02',
  status: 'open' as const,
  resolution: null,
};
const sos: SosEntry = {
  ...common,
  type: 'sos',
  id: id(30),
  position: { lat: 39.5, lng: 69 },
  person: { name: 'Мадина', phone: '+992900000001', isDriver: false },
};
const complaint: ComplaintEntry = {
  ...common,
  id: id(31),
  text: 'Ехал слишком быстро',
  person: { name: 'Зарина', phone: '+992900000003', isDriver: false },
};
const page = (...items: object[]) => ({ items, nextCursor: null });

/** Звук понарошку: играет или нет и разрешил ли браузер. */
class FakeAudio extends EventTarget {
  static isAllowed = true;
  static playing = 0;
  state = FakeAudio.isAllowed ? 'running' : 'suspended';
  sampleRate = 100;
  resume() {
    this.state = 'running';
    this.dispatchEvent(new Event('statechange'));
    return Promise.resolve();
  }
  createBuffer = (_: number, length: number) => ({
    getChannelData: () => new Float32Array(length),
  });
  createBufferSource = () => ({
    connect: () => undefined,
    disconnect: () => undefined,
    start: () => void FakeAudio.playing++,
    stop: () => void FakeAudio.playing--,
  });
}

const open = async (role: StaffRole, url: string, answers: Record<string, object> = {}) => {
  const me = worker(role);
  const server = fakeServer({
    'GET /auth/me': session(me),
    'GET /sos': page(sos),
    'GET /complaints': page(complaint),
    [`POST /attention/sos/${sos.id}/take`]: { assignee: { id: me.id, name: me.name } },
    ...answers,
  });
  return { me, server, view: await openAdmin(server, url) };
};
const bar = () => document.querySelector('app-sos-alert .sos');

beforeEach(() => {
  FakeAudio.isAllowed = true;
  FakeAudio.playing = 0;
  vi.stubGlobal('AudioContext', FakeAudio);
});
afterEach(() => vi.unstubAllGlobals());

describe('A-16: сигнал SOS', () => {
  it('событие с сервера: полоса и звук на любой странице, «Беру» их убирает', async () => {
    const { server, view } = await open('dispatcher', '/password', { 'GET /sos': page() });
    expect(bar()).toBeNull();
    expect(FakeAudio.playing).toBe(0);

    server.answers['GET /sos'] = page(sos);
    server.socket.fire('sos.created', { id: sos.id });
    await view.settle();
    expect(bar()?.textContent).toContain('Мадина');
    expect(bar()?.querySelector('a')?.getAttribute('href')).toBe('tel:+992900000001');
    expect(FakeAudio.playing).toBe(1);

    server.answers['GET /sos'] = page();
    await view.click(t.take, bar() ?? undefined);
    expect(server.sent.some(({ path }) => path.endsWith(`/sos/${sos.id}/take`))).toBe(true);
    expect(bar()).toBeNull();
    expect(FakeAudio.playing).toBe(0);
  });

  it('событие пришло, пока ждали прошлый ответ: спрашиваем ещё раз', async () => {
    const { server, view } = await open('dispatcher', '/password', { 'GET /sos': page() });
    let asked = 0;
    server.answers['GET /sos'] = () => {
      asked++;
      // нажали SOS сразу после того, как сервер собрал ответ
      if (asked === 1) server.socket.fire('sos.created');
      return asked === 1 ? page() : page(sos);
    };
    server.socket.fire('attention.changed');
    await view.settle();
    expect(asked).toBe(2);
    expect(bar()).not.toBeNull();
  });

  it('связи нет: спрашивает сам чаще, чем раз в 10 секунд', async () => {
    const timer = vi.spyOn(globalThis, 'setInterval');
    const { server, view } = await open('dispatcher', '/password');
    const last = () => Number(timer.mock.calls.at(-1)?.[1]);
    expect(last()).toBeLessThan(10_000);
    server.socket.fire('connect');
    await view.settle();
    expect(last()).toBe(30_000);
    server.socket.fire('disconnect');
    await view.settle();
    expect(last()).toBeLessThan(10_000);
    timer.mockRestore();
  });

  it('браузер не разрешил звук: говорим об этом, кнопка включает', async () => {
    FakeAudio.isAllowed = false;
    const { view } = await open('dispatcher', '/password');
    expect(view.text()).toContain(t.soundOff);
    await view.click(t.soundOn);
    expect(view.text()).not.toContain(t.soundOff);
  });

  it('модератору звук не нужен: взять SOS он не может', async () => {
    const { view } = await open('moderator', '/cases');
    expect(FakeAudio.playing).toBe(0);
    expect(bar()).toBeNull();
    expect(view.text()).toContain('Мадина');
    for (const name of [t.take, t.resolve]) expect(view.has(name)).toBe(false);
  });

  it('пропуск новый на каждое подключение, вышел: связь закрыта', async () => {
    const { server, view } = await open('dispatcher', '/password', {
      'POST /live': { token: 'пропуск' },
      'POST /auth/logout': () => null,
    });
    const auth = () => new Promise((done) => server.socket.options.auth?.(done));
    expect(await auth()).toEqual({ token: 'пропуск' });
    expect(await auth()).toEqual({ token: 'пропуск' });
    expect(server.sent.filter(({ path }) => path === '/live')).toHaveLength(2);
    expect(server.socket.isOpen()).toBe(true);
    await view.click(adminTexts.logout);
    expect(server.socket.isOpen()).toBe(false);
  });
});

describe('«Споры и SOS»', () => {
  it('SAFE-7: SOS с машиной и телефонами, решить можно только с текстом', async () => {
    const { server, view } = await open('dispatcher', '/cases', {
      [`PATCH /sos/${sos.id}`]: { ...sos, status: 'resolved', resolution: 'Помогли' },
    });
    const row = view.row('Мадина');
    for (const text of ['Худжанд → Душанбе', '1234AA02', '39.50000', 'Далер', t.statuses.open])
      expect(row.textContent).toContain(text);
    expect(view.button(adminTexts.trips.trip, row).getAttribute('href')).toBe(
      `/trips?trip=${common.tripId}`,
    );
    await view.click(t.resolve, row);
    const dialog = document.querySelector('mat-dialog-container') ?? undefined;
    expect(view.button(t.resolve, dialog).disabled).toBe(true);
    await view.type('reason', 'Помогли');
    server.answers['GET /sos'] = page({ ...sos, status: 'resolved', resolution: 'Помогли' });
    await view.click(t.resolve, dialog);
    expect(server.sent.find(({ method }) => method === 'PATCH')?.body).toEqual({
      resolution: 'Помогли',
    });
    expect(view.row('Мадина').textContent).toContain(`${t.resolution}: Помогли`);
    expect(view.has(t.resolve)).toBe(false);
  });

  it('SAFE-1: место на карте. Карты нет: остаются координаты', async () => {
    const { view } = await open('moderator', '/cases', { 'GET /v1/config': { mapStyleUrl: null } });
    await view.click(t.map);
    const dialog = document.querySelector('mat-dialog-container');
    expect(dialog?.textContent).toContain(t.mapUnavailable);
    expect(dialog?.textContent).toContain('39.50000, 69.00000');
  });

  it('REV-6: жалобу берут, отпускают и решают', async () => {
    const path = `PATCH /complaints/${complaint.id}`;
    const { me, server, view } = await open('dispatcher', '/cases?tab=complaints', {
      [path]: complaint,
    });
    const mine = { ...complaint, status: 'in_work', assignee: { id: me.id, name: me.name } };
    expect(view.row('Зарина').textContent).toContain('Ехал слишком быстро');
    server.answers['GET /complaints'] = page(mine);
    await view.click(t.take, view.row('Зарина'));
    await view.click(t.release, view.row('Зарина'));
    await view.click(t.resolve, view.row('Зарина'));
    await view.type('reason', 'Поговорили с водителем');
    await view.click(t.resolve, document.querySelector('mat-dialog-container') ?? undefined);
    expect(server.sent.filter(({ method }) => method === 'PATCH').map(({ body }) => body)).toEqual([
      { status: 'in_work' },
      { status: 'open' },
      { status: 'resolved', resolution: 'Поговорили с водителем' },
    ]);
  });

  it('ATT-2: чужой случай не отпустить, вкладки меняют список', async () => {
    const other = { id: id(50), name: 'Фаррух' };
    const { view } = await open('dispatcher', '/cases', {
      'GET /sos': page({ ...sos, status: 'in_work', assignee: other }),
    });
    expect(view.row('Мадина').textContent).toContain('Фаррух');
    expect(view.has(t.release)).toBe(false);
    await view.click(t.tabs.complaints);
    expect(view.router.url).toBe('/cases?tab=complaints');
    expect(view.text()).toContain('Ехал слишком быстро');
    await view.click(t.tabs.sos);
    expect(view.router.url).toBe('/cases');
  });
});
