import type {
  ErrorCode,
  RequestView,
  SeatNo,
  SeatView,
  TakeSeats,
  TripCard,
  TripView,
} from '@taxi/shared';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { server } from '../../../../packages/mobile/test/socket';
import { catalog, choose, config, id, NOW, press, show, startApp, THERE } from '../../test/app';
import { CarsScreen } from '../search/cars-screen';
import { RequestScreen } from '../request/request-screen';
import { SeatScreen } from './seat-screen';

const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  navigate: jest.fn(),
  dismissTo: jest.fn(),
};
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  useIsFocused: () => true,
  Redirect: () => null,
}));

const TRIP = id(21);
const at = (time: string) => `2026-12-29T${time}:00+05:00`;
const driver = { name: 'Фаррух', rating: 4.9, model: 'Toyota Camry', color: 'белый' };
const seat = (seatNo: SeatNo, status: SeatView['status'] = 'free'): SeatView => ({
  seatNo,
  status,
  price: seatNo === 1 ? 17000 : 15000,
});
const allFree = () => [seat(1), seat(2), seat(3), seat(4)];
const ends = catalog.routes[0]!;
const trip = (part: Partial<TripView> = {}): TripView => ({
  id: TRIP,
  status: 'assigned',
  from: ends.from,
  to: ends.to,
  window: { start: at('10:00'), end: at('10:00') },
  departsAt: at('10:00'),
  arriveBy: at('09:45'),
  seats: allFree(),
  holdExpiresAt: null,
  driver,
  version: 1,
  now: NOW,
  ...part,
});

class Refusal {
  constructor(
    readonly code: ErrorCode,
    readonly details: object = {},
  ) {}
}
interface Call {
  method: string;
  path: string;
  body: { seats?: SeatNo[] } & Partial<TakeSeats>;
  key: string | undefined;
}
let view: TripView;
let calls: Call[];
/** Ответ на действие вместо обычного. OFFLINE: связь пропала. */
let next: Record<string, unknown>;
let answers: Record<string, unknown>;

/** Сервер в памяти: держит, отпускает и занимает места, как настоящий. */
function serve(call: Call): unknown {
  const name = `${call.method} ${call.path.split('?')[0]?.split('/').pop() ?? ''}`;
  if (name in next) {
    const answer = next[name];
    delete next[name];
    if (answer === 'OFFLINE') throw new TypeError('Network request failed');
    return answer;
  }
  const { seats = [] } = call.body;
  const put = (from: SeatView['status'][], part: (one: SeatView) => SeatView) =>
    view.seats.map((one) => (from.includes(one.status) ? part(one) : one));
  if (name === 'POST hold') {
    const picked = put(['free', 'mine'], (one) => ({
      ...one,
      status: seats.includes(one.seatNo) ? 'mine' : 'free',
    }));
    view = { ...view, seats: picked, holdExpiresAt: at('08:13') };
    return { now: NOW, expiresAt: at('08:13'), seats: picked };
  }
  if (name === 'DELETE hold') {
    const seatsNow = put(['mine'], (one) => ({ ...one, status: 'free' }));
    view = { ...view, seats: seatsNow, holdExpiresAt: null };
    return undefined;
  }
  if (name === 'POST take')
    return { requestId: id(50), status: 'driver_found', price: 1, trip: view };
  if (call.path === `/trips/${TRIP}`) return view;
  return answers[call.path];
}

beforeEach(async () => {
  await startApp();
  server.reset();
  jest.clearAllMocks();
  mockParams = { id: TRIP, routeId: THERE, seats: '1' };
  view = trip();
  calls = [];
  next = {};
  answers = { '/config': config, '/catalog/routes': catalog };
  globalThis.fetch = jest.fn(
    async (
      url: string,
      init: { method: string; headers: Record<string, string>; body?: string },
    ) => {
      const call: Call = {
        method: init.method,
        path: url.replace('http://api/v1', ''),
        body: init.body ? (JSON.parse(init.body) as Call['body']) : {},
        key: init.headers['Idempotency-Key'],
      };
      calls.push(call);
      const answer = serve(call);
      const refused = answer instanceof Refusal;
      const json = refused ? { code: answer.code, message: '', details: answer.details } : answer;
      return { ok: !refused, text: async () => (json === undefined ? '' : JSON.stringify(json)) };
    },
  ) as unknown as typeof fetch;
});
afterEach(() => jest.useRealTimers());

const sent = (method: string, end: string) =>
  calls.filter((call) => call.method === method && call.path.endsWith(end));
const open = async () => {
  const shown = await show(<SeatScreen />);
  await screen.findByText('Выбор места');
  await screen.findByRole('button', { name: /^Сзади слева/ });
  return shown;
};
const pick = async (name: RegExp) => {
  await press(name);
  await screen.findByRole('button', { name: new RegExp(`${name.source}, моё`) });
};
const LEFT = /^Сзади слева/;
const CENTER = /^Сзади в центре/;
const RIGHT = /^Сзади справа/;

describe('4а и 4б. Выбор места', () => {
  it('SEAT-2: держим, показываем отсчёт и сумму, повторное нажатие отпускает', async () => {
    await open();
    expect(screen.getByRole('button', { name: 'Занять место' })).toBeDisabled();
    await pick(RIGHT);
    expect(sent('POST', '/hold').map(({ body }) => body)).toEqual([{ seats: [4] }]);
    expect(screen.getByText('Держим место')).toBeTruthy();
    expect(screen.getByText('3:00')).toBeTruthy();
    expect(screen.getAllByText('150 сомони').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Занять место' })).toBeEnabled();
    await press(RIGHT);
    expect(await screen.findByText('Выберите место на схеме')).toBeTruthy();
    expect(sent('DELETE', '/hold')).toHaveLength(1);
  });

  it('SEAT-3, SEAT-5: чужие места не нажимаются, просмотр ничего не держит', async () => {
    view = trip({ seats: [seat(1, 'taken'), seat(2, 'held'), seat(3), seat(4)] });
    await open();
    expect(screen.getByRole('button', { name: 'Спереди, занято' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Сзади слева, выбирают/ })).toBeDisabled();
    expect(sent('POST', '/hold')).toHaveLength(0);
  });

  it('SEAT-13: место заняли другие, схема обновляется по событию', async () => {
    server.answer = true;
    await open();
    await waitFor(() => expect(server.asked).toEqual([['watch', { kind: 'trip', tripId: TRIP }]]));
    view = trip({ seats: [seat(1), seat(2, 'held'), seat(3), seat(4)] });
    await act(async () => server.send('trip.changed', { tripId: TRIP }));
    expect(await screen.findByRole('button', { name: /Сзади слева, выбирают/ })).toBeDisabled();
  });

  it('событие пришло, пока держим место: выбор не сбрасывается, обновляем после ответа', async () => {
    server.answer = true;
    await open();
    await waitFor(() => expect(server.asked).toHaveLength(1));
    const serverAnswer = globalThis.fetch;
    let reply = () => undefined as void;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (url.endsWith('/hold')) await new Promise<void>((resolve) => (reply = resolve));
      return serverAnswer(url, init);
    }) as typeof fetch;
    await press(LEFT);
    const before = sent('GET', TRIP).length;
    await act(async () => server.send('trip.changed', { tripId: TRIP }));
    expect(sent('GET', TRIP)).toHaveLength(before);
    await act(async () => reply());
    expect(await screen.findByRole('button', { name: /Сзади слева, моё/ })).toBeTruthy();
    await waitFor(() => expect(sent('GET', TRIP)).toHaveLength(before + 1));
    expect(screen.getByRole('button', { name: /Сзади слева, моё/ })).toBeTruthy();
  });

  it('SEAT-6, SEAT-7: два места одним запросом, не рядом предупреждаем', async () => {
    mockParams.seats = '2';
    await open();
    await pick(LEFT);
    expect(screen.getByText('Вы искали 2 места, выбрано 1')).toBeTruthy();
    await pick(RIGHT);
    expect(sent('POST', '/hold').at(-1)?.body).toEqual({ seats: [2, 4] });
    expect(screen.getByText('Два места, не рядом')).toBeTruthy();
    expect(screen.queryByText(/Вы искали/)).toBeNull();
    expect(screen.getByText('300 сомони')).toBeTruthy();
  });

  it('места 2 и 3 рядом: не предупреждаем', async () => {
    mockParams.seats = '2';
    await open();
    await pick(LEFT);
    await pick(CENTER);
    expect(screen.queryByText('Два места, не рядом')).toBeNull();
  });

  it('SEAT-11, SEAT-5: место заняли, имя и телефон другого остаются, заказ уходит с ними', async () => {
    Object.assign(mockParams, { date: '2026-12-29', time: '10:00', shift: 'min60' });
    await open();
    await pick(LEFT);
    await choose('Заказываю другому');
    expect(screen.getByText('Ему отправим SMS.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Занять место' })).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Имя'), ' Зафар ');
    await fireEvent.changeText(screen.getByLabelText('Телефон пассажира'), '900000005');

    const now = [seat(1), seat(2, 'taken'), seat(3), seat(4)];
    next['POST take'] = new Refusal('SEAT_TAKEN', { seats: now });
    view = trip({ seats: now });
    await press('Занять место');
    expect(await screen.findByText(/Это место только что заняли. Выберите/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Сзади слева, занято' })).toBeDisabled();
    expect(screen.getByLabelText('Имя').props.value).toBe(' Зафар ');

    await pick(RIGHT);
    await press('Занять место');
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/request/[id]',
      params: { id: id(50) },
    });
    const last = sent('POST', '/take').at(-1);
    expect(last?.body).toEqual({
      seats: [4],
      seenTime: { start: at('10:00'), end: at('10:00') },
      search: { time: '10:00', shift: 'min60' },
      rider: { name: 'Зафар', phone: '+992900000005' },
    });
    expect(last?.key).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-8[\da-f]{3}-[\da-f]{12}$/);
  });

  it('SEAT-17: мест больше нет, предлагаем другие машины', async () => {
    await open();
    await pick(LEFT);
    const other: TripCard = {
      id: id(22),
      window: { start: at('11:00'), end: at('11:00') },
      departsAt: at('11:00'),
      seats: allFree(),
      people: 0,
      driver,
    };
    next['POST take'] = new Refusal('TRIP_FULL', { seats: [], alternatives: [other] });
    await press('Занять место');
    expect(await screen.findByText('Мест больше нет')).toBeTruthy();
    await press(/Выезд в 11:00/);
    expect(mockRouter.replace).toHaveBeenCalledWith({
      pathname: '/trip/[id]/seat',
      params: { id: id(22), routeId: THERE, seats: 1 },
    });
    await press('Оставить свою заявку');
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/wish',
      params: { routeId: THERE, seats: 1, isUrgent: 'true' },
    });
  });

  it('SEAT-2: время вышло, просим выбрать ещё раз', async () => {
    view = trip({
      seats: [seat(1), seat(2, 'mine'), seat(3), seat(4)],
      holdExpiresAt: '2026-12-29T08:10:00.300+05:00',
    });
    await open();
    jest.setSystemTime(new Date('2026-12-29T08:10:01+05:00'));
    view = trip();
    expect(await screen.findByText('Время вышло, выберите место ещё раз')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Занять место' })).toBeDisabled();
  });

  it('пока выбирал снова, заняли все места: говорим об этом, а не «выберите ещё раз»', async () => {
    await open();
    next['POST hold'] = new Refusal('SEAT_TAKEN', {
      seats: ([1, 2, 3, 4] as const).map((seatNo) => seat(seatNo, 'taken')),
    });
    await press(LEFT);
    expect(await screen.findByText('Мест больше нет')).toBeTruthy();
    expect(screen.queryByText(/выберите другое/i)).toBeNull();
    await press('Выбрать другую машину');
    expect(mockRouter.back).toHaveBeenCalled();
  });

  it('TIME-12: время изменилось, записываем только после согласия', async () => {
    await open();
    await pick(LEFT);
    next['POST take'] = new Refusal('TRIP_TIME_CHANGED', {
      window: { start: at('10:30'), end: at('10:30') },
      departsAt: at('10:30'),
    });
    await press('Занять место');
    expect(await screen.findByText('Теперь так: Выезд в 10:30. Вам подходит?')).toBeTruthy();
    expect(mockRouter.push).not.toHaveBeenCalled();
    await press('Подходит');
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
    const [first, second] = sent('POST', '/take');
    expect(second?.body.seenTime).toEqual({ start: at('10:30'), end: at('10:30') });
    expect(second?.key).not.toBe(first?.key);
  });

  it('ответ потерялся: место уже наше, повтор идёт с тем же ключом', async () => {
    await open();
    await pick(LEFT);
    next['POST take'] = 'OFFLINE';
    view = trip({
      seats: [seat(1), { ...seat(2, 'mine'), wantedTime: '10:00' }, seat(3), seat(4)],
    });
    await press('Занять место');
    expect(await screen.findByText('Связь прервалась. Нажмите ещё раз')).toBeTruthy();
    expect(screen.getByRole('button', { name: RIGHT })).toBeDisabled();
    await press('Занять место');
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
    const [first, second] = sent('POST', '/take');
    expect(second).toEqual(first);
  });

  it('нет связи: видно сохранённое, места и кнопка не нажимаются', async () => {
    await open();
    await pick(LEFT);
    globalThis.fetch = jest.fn().mockRejectedValue(new TypeError('Network request failed'));
    await press(RIGHT);
    expect(await screen.findByText(/Нет связи/, {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByRole('button', { name: RIGHT })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Занять место' })).toBeDisabled();
  });

  it('ушёл с экрана: отпускаем, но только если держали', async () => {
    const looked = await open();
    await looked.unmount();
    expect(sent('DELETE', '/hold')).toHaveLength(0);
    const chose = await open();
    await pick(LEFT);
    await chose.unmount();
    await waitFor(() => expect(sent('DELETE', '/hold')).toHaveLength(1));
  });

  it('место заняли и ушли с экрана: отпускать нечего', async () => {
    const shown = await open();
    await pick(LEFT);
    await press('Занять место');
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
    await shown.unmount();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(sent('DELETE', '/hold')).toHaveLength(0);
  });

  it('SEAT-15: в машину сесть уже нельзя', async () => {
    await open();
    next['POST hold'] = new Refusal('TRIP_CLOSED');
    await press(LEFT);
    expect(await screen.findByText('В эту машину сесть уже нельзя')).toBeTruthy();
    await press('Выбрать другую машину');
    expect(mockRouter.back).toHaveBeenCalled();
  });

  it('TIME-9: на это время уже есть поездка, говорим когда', async () => {
    await open();
    await pick(LEFT);
    next['POST take'] = new Refusal('TIME_CONFLICT', {
      busy: { start: at('09:00'), end: at('11:00') },
    });
    await press('Занять место');
    expect(
      await screen.findByText('На это время у вас уже есть поездка. Занято с 09:00 до 11:00.'),
    ).toBeTruthy();
  });

  it('группа без водителя: промежуток, «Присоединиться», «На карте»', async () => {
    Object.assign(mockParams, { date: '2026-12-29', time: '10:00', shift: 'min60' });
    view = trip({
      status: 'gathering',
      driver: null,
      departsAt: null,
      arriveBy: null,
      window: { start: at('08:00'), end: at('10:30') },
    });
    const map = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await open();
    // общее время группы и этого человека, как в списке
    expect(await screen.findByText('С 09:00 до 10:30')).toBeTruthy();
    expect(screen.getByText('Точное время сообщим')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Присоединиться' })).toBeTruthy();
    expect(screen.getByLabelText('Водитель: ищем')).toBeTruthy();
    await press('На карте');
    expect(map).toHaveBeenCalledWith(expect.stringMatching(/^(geo|maps):/));
  });
});

describe('3. Подходящие машины', () => {
  const path = `/trips/search?routeId=${THERE}&date=2026-12-29&time=10:00&shift=min60&seats=1`;
  const card = (n: number, part: Partial<TripCard>): TripCard => ({
    id: id(n),
    window: { start: at('10:00'), end: at('10:00') },
    departsAt: at('10:00'),
    seats: allFree(),
    people: 2,
    driver,
    ...part,
  });
  beforeEach(() => {
    mockParams = { routeId: THERE, date: '2026-12-29', time: '10:00', shift: 'min60', seats: '1' };
  });

  it('машина с водителем и группа выглядят по-разному, выбор уходит дальше', async () => {
    const group = {
      driver: null,
      departsAt: null,
      window: { start: at('09:00'), end: at('10:30') },
    };
    answers[path] = { now: NOW, items: [card(31, {}), card(32, group)] };
    await show(<CarsScreen />);
    expect(await screen.findByText('Выезд в 10:00')).toBeTruthy();
    expect(screen.getByText('Место сразу ваше')).toBeTruthy();
    expect(screen.getByText('С 09:00 до 10:30')).toBeTruthy();
    expect(screen.getByText('Нужно ещё 2 человека')).toBeTruthy();
    expect(screen.getByText('Худжанд — Душанбе, 29 декабря')).toBeTruthy();
    await press(/С 09:00 до 10:30/);
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/trip/[id]/seat',
      params: { id: id(32), ...mockParams, seats: 1 },
    });
  });

  it('TIME-16: машин нет, показываем более поздние и свою заявку', async () => {
    answers[path] = { now: NOW, items: [] };
    answers[`${path}&outside=true`] = {
      now: NOW,
      items: [card(33, { departsAt: at('12:00'), people: 0 })],
    };
    await show(<CarsScreen />);
    expect(await screen.findByText('Пока нет машин')).toBeTruthy();
    await press('Показать машины после 11:00');
    expect(await screen.findByText('Выезд в 12:00')).toBeTruthy();
    await press('Оставить свою заявку');
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/wish',
      params: { ...mockParams, seats: 1 },
    });
  });

  it('«Любое» время: позже ничего нет, кнопки тоже нет', async () => {
    mockParams.shift = 'any';
    answers[path.replace('min60', 'any')] = { now: NOW, items: [] };
    await show(<CarsScreen />);
    expect(await screen.findByText('Пока нет машин')).toBeTruthy();
    expect(screen.queryByText(/Показать машины после/)).toBeNull();
  });
});

it('место занято: показываем место, время и сумму этой заявки', async () => {
  mockParams = { id: id(50) };
  answers[`/requests/${id(50)}`] = {
    id: id(50),
    status: 'driver_found',
    isUrgent: false,
    wantedAt: at('10:00'),
    shift: 'exact',
    window: { start: at('10:00'), end: at('10:00') },
    seatsCount: 2,
    seatWish: 'any',
    frontFallback: 'back',
    seats: [1, 4],
    price: 32000,
    rider: null,
    isShownToDrivers: false,
    short: null,
    car: null,
    canReview: false,
    trip: trip(),
  } satisfies RequestView;
  await show(<RequestScreen />);
  expect(await screen.findByText('Спереди\nСзади справа')).toBeTruthy();
  expect(screen.getByText('320 сомони')).toBeTruthy();
  await press('Поездки');
  expect(mockRouter.dismissTo).toHaveBeenCalledWith('/trips');
});
