import type { ErrorCode, RequestView, SeatNo, SeatView, TripView } from '@taxi/shared';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { server } from '../../../../packages/mobile/test/socket';
import { catalog, choose, config, id, NOW, press, show, startApp, THERE } from '../../test/app';
import { RequestScreen } from './request-screen';
import { TripsScreen } from './trips-screen';
import { WishScreen } from './wish-screen';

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

const REQUEST = id(50);
const at = (time: string) => `2026-12-29T${time}:00+05:00`;
const ends = catalog.routes[0]!;
const seat = (
  seatNo: SeatNo,
  status: SeatView['status'] = 'free',
  wantedTime?: string,
): SeatView => ({
  seatNo,
  status,
  price: seatNo === 1 ? 17000 : 15000,
  ...(wantedTime && { wantedTime }),
});
const trip = (part: Partial<TripView> = {}): TripView => ({
  id: id(21),
  status: 'gathering',
  from: ends.from,
  to: ends.to,
  window: { start: at('09:00'), end: at('10:00') },
  departsAt: null,
  arriveBy: null,
  seats: [
    seat(1, 'taken', '09:30'),
    seat(2, 'taken', '10:00'),
    seat(3, 'held'),
    seat(4, 'mine', '09:00'),
  ],
  holdExpiresAt: null,
  driver: null,
  version: 1,
  now: NOW,
  ...part,
});
const request = (part: Partial<RequestView> = {}): RequestView => ({
  id: REQUEST,
  status: 'grouped',
  isUrgent: false,
  wantedAt: at('09:00'),
  shift: 'min60',
  window: { start: at('08:00'), end: at('10:00') },
  seatsCount: 1,
  seatWish: 'any',
  frontFallback: 'back',
  seats: [4],
  price: 15000,
  rider: null,
  isShownToDrivers: false,
  short: null,
  car: null,
  canReview: false,
  trip: trip(),
  ...part,
});
const full = (part: Partial<RequestView> = {}) =>
  request({ trip: trip({ status: 'full', departsAt: at('10:00') }), ...part });

class Refusal {
  constructor(
    readonly code: ErrorCode,
    readonly details: object = {},
  ) {}
}
interface Call {
  name: string;
  body: Record<string, unknown> | undefined;
  key: string | undefined;
}
let calls: Call[];
/** Ответы по «МЕТОД путь». Массив: по одному на каждый вызов, последний остаётся. */
let answers: Record<string, unknown>;

beforeEach(async () => {
  await startApp();
  server.reset();
  jest.clearAllMocks();
  mockParams = { id: REQUEST };
  calls = [];
  answers = {
    'GET /config': { ...config, confirmBeforeMin: 120, urgentBeforeMin: 120 },
    'GET /catalog/routes': catalog,
    [`GET /requests/${REQUEST}`]: request(),
  };
  globalThis.fetch = jest.fn(
    async (
      url: string,
      init: { method: string; headers: Record<string, string>; body?: string },
    ) => {
      const name = `${init.method} ${url.replace('http://api/v1', '')}`;
      calls.push({
        name,
        body: init.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined,
        key: init.headers['Idempotency-Key'],
      });
      const found = answers[name];
      const answer: unknown = Array.isArray(found)
        ? found.length > 1
          ? found.shift()
          : found[0]
        : found;
      if (answer === 'OFFLINE') throw new TypeError('Network request failed');
      const refused = answer instanceof Refusal;
      const json = refused ? { code: answer.code, message: '', details: answer.details } : answer;
      return { ok: !refused, text: async () => JSON.stringify(json) };
    },
  ) as unknown as typeof fetch;
});
afterEach(() => jest.useRealTimers());
const sent = (name: string) => calls.filter((call) => call.name === name);

describe('4в. Своя заявка', () => {
  const open = async () => {
    await show(<WishScreen />);
    await screen.findByText('Какое место');
  };
  beforeEach(() => {
    mockParams = { routeId: THERE, seats: '1', date: '2026-12-29', time: '09:00', shift: 'min60' };
    answers['POST /requests'] = request();
  });

  it('PRICE-3: цены мест, заявка уходит с выбранным временем', async () => {
    await open();
    for (const name of [
      'Спереди, 170 сомони',
      'Сзади, 150 сомони',
      'Любое, 150 или 170 сомони',
      'Вся машина, 620 сомони',
    ])
      expect(screen.getByRole('radio', { name })).toBeTruthy();
    expect(screen.queryByText('Если спереди занято')).toBeNull();
    await press('Отправить заявку');
    await waitFor(() =>
      expect(mockRouter.push).toHaveBeenCalledWith({
        pathname: '/request/[id]',
        params: { id: REQUEST },
      }),
    );
    expect(mockRouter.dismissTo).toHaveBeenCalledWith('/trips');
    expect(sent('POST /requests')[0]?.body).toEqual({
      routeId: THERE,
      isUrgent: false,
      date: '2026-12-29',
      time: '09:00',
      shift: 'min60',
      seatsCount: 1,
      seatWish: 'any',
      frontFallback: 'back',
    });
  });

  it('SEAT-9: место спереди, спрашиваем, что делать, если занято', async () => {
    await open();
    await choose('Спереди, 170 сомони');
    await choose('Ждать спереди');
    await press('Отправить заявку');
    await waitFor(() => expect(sent('POST /requests')).toHaveLength(1));
    expect(sent('POST /requests')[0]?.body).toMatchObject({
      seatWish: 'front',
      frontFallback: 'wait_front',
    });
  });

  it('SEAT-8: искали 4 места, выбрана вся машина. Передумал: одно место', async () => {
    mockParams.seats = '4';
    await open();
    expect(screen.getByRole('radio', { name: /Вся машина/ })).toBeChecked();
    await press('Отправить заявку');
    await waitFor(() => expect(sent('POST /requests')).toHaveLength(1));
    expect(sent('POST /requests')[0]?.body).toMatchObject({
      seatsCount: 4,
      seatWish: 'whole_car',
    });
    await choose('Сзади, 150 сомони');
    await press('Отправить заявку');
    await waitFor(() => expect(sent('POST /requests')).toHaveLength(2));
    expect(sent('POST /requests')[1]?.body).toMatchObject({ seatsCount: 1, seatWish: 'back' });
  });

  it('TIME-8: срочная заявка без времени', async () => {
    mockParams = { routeId: THERE, seats: '2', isUrgent: 'true' };
    await open();
    expect(screen.getByText('Срочно')).toBeTruthy();
    expect(screen.getByText('Ближайшее время, до 10:10')).toBeTruthy();
    await press('Отправить заявку');
    await waitFor(() => expect(sent('POST /requests')).toHaveLength(1));
    const body = sent('POST /requests')[0]?.body;
    expect(body).toMatchObject({ isUrgent: true, seatsCount: 2 });
    expect(body).not.toHaveProperty('time');
  });

  it('SEAT-11: заказываю другому, без имени и телефона не отправить', async () => {
    await open();
    await choose('Заказываю другому');
    expect(screen.getByRole('button', { name: 'Отправить заявку' })).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Имя'), ' Зафар ');
    await fireEvent.changeText(screen.getByLabelText('Телефон пассажира'), '900000002');
    await press('Отправить заявку');
    await waitFor(() => expect(sent('POST /requests')).toHaveLength(1));
    expect(sent('POST /requests')[0]?.body?.rider).toEqual({
      name: 'Зафар',
      phone: '+992900000002',
    });
  });

  it('ответ потерялся: выбор не меняется, повтор идёт с тем же ключом', async () => {
    answers['POST /requests'] = ['OFFLINE', request()];
    await open();
    await press('Отправить заявку');
    await waitFor(() => expect(screen.getByRole('radio', { name: /Сзади/ })).toBeDisabled());
    await press('Отправить заявку');
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
    const [first, second] = sent('POST /requests');
    expect(first?.key).toBeTruthy();
    expect(second).toEqual(first);
  });

  it('TIME-9: на это время уже есть поездка, говорим когда', async () => {
    answers['POST /requests'] = new Refusal('TIME_CONFLICT', {
      busy: { start: at('08:00'), end: at('15:00') },
    });
    await open();
    await press('Отправить заявку');
    expect(await screen.findByText(/08:00.*15:00/)).toBeTruthy();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });
});

describe('5. Собираем машину', () => {
  const open = async () => {
    await show(<RequestScreen />);
    await screen.findByText('Собираем машину');
  };

  it('SEAT-12: о попутчиках только место и время', async () => {
    await open();
    expect(screen.getByText('3 из 4')).toBeTruthy();
    expect(screen.getByText('С 09:00 до 10:00')).toBeTruthy();
    expect(screen.getByText('Вы, сзади справа, хотите в 09:00')).toBeTruthy();
    expect(screen.getByText('Пассажир спереди, хочет в 09:30')).toBeTruthy();
    expect(screen.getByText('Пассажир сзади слева, хочет в 10:00')).toBeTruthy();
    // место, которое сейчас выбирают, ещё не человек
    expect(screen.queryByText(/сзади в центре/)).toBeNull();
    expect(screen.getByText('Место за вами, платите в конце.')).toBeTruthy();
    expect(screen.queryByText('Выехать втроём')).toBeNull();
  });

  it('все хотят в одно время: не обещаем уточнить его потом', async () => {
    answers[`GET /requests/${REQUEST}`] = request({
      trip: trip({ window: { start: at('11:00'), end: at('11:00') } }),
    });
    await open();
    expect(screen.getByText('Выезд в 11:00')).toBeTruthy();
    expect(screen.queryByText('Точное время сообщим')).toBeNull();
  });

  it('SEAT-13: группа собралась, экран сам меняется на следующий', async () => {
    server.answer = true;
    await open();
    await waitFor(() => expect(server.sockets).toHaveLength(1));
    const before = sent(`GET /requests/${REQUEST}`).length;
    const { trip } = request();
    answers[`GET /requests/${REQUEST}`] = request({
      trip: trip && { ...trip, status: 'full', departsAt: at('10:00') },
    });
    await act(async () => server.send('request.changed', { requestId: REQUEST }));
    await waitFor(() => expect(sent(`GET /requests/${REQUEST}`).length).toBeGreaterThan(before));
    expect(await screen.findByRole('button', { name: 'Не смогу поехать' })).toBeTruthy();
  });

  it('прошедшее время не показываем', async () => {
    answers[`GET /requests/${REQUEST}`] = request({
      trip: trip({ window: { start: at('04:00'), end: at('20:00') } }),
    });
    await open();
    // сейчас 08:10, до выезда не меньше minLeadMin
    expect(await screen.findByText('С 08:11 до 20:00')).toBeTruthy();
  });

  it('про водителей и уведомление пишем, только когда группу им показали', async () => {
    answers[`GET /requests/${REQUEST}`] = request({ isShownToDrivers: true });
    await open();
    expect(screen.getByText(/Группу уже видят водители/)).toBeTruthy();
  });

  it('SEAT-11: еду не я, показываем имя пассажира', async () => {
    answers[`GET /requests/${REQUEST}`] = request({
      rider: { name: 'Зафар', phone: '+992900000002' },
    });
    await open();
    expect(screen.getByText('Зафар, сзади справа, в 09:00')).toBeTruthy();
  });

  it('TIME-10: другое время в тот же день', async () => {
    answers[`PATCH /requests/${REQUEST}/time`] = request({ wantedAt: at('09:30') });
    await open();
    await press('Изменить время');
    await press('Время: Больше');
    await press('Сохранить');
    expect(await screen.findByText('Вы, сзади справа, хотите в 09:30')).toBeTruthy();
    expect(sent(`PATCH /requests/${REQUEST}/time`)[0]?.body).toEqual({
      time: '09:30',
      shift: 'min60',
    });
    expect(screen.queryByText('Сохранить')).toBeNull();
  });

  it('SHORT-5: выехать втроём: сумма до согласия, сколько согласны, можно передумать', async () => {
    const short = { price: 20000, hasAgreed: false, agreedSeats: 1 };
    const path = `POST /requests/${REQUEST}/agree-short`;
    answers[`GET /requests/${REQUEST}`] = request({ short });
    answers[path] = [
      request({ short: { ...short, hasAgreed: true, agreedSeats: 2 } }),
      new Refusal('TRIP_CHANGED'),
    ];
    await open();
    expect(screen.getByText(/ваша сумма станет 200 сомони/)).toBeTruthy();
    await press('Выехать втроём');
    expect(await screen.findByText(/Согласны мест: 2 из 3/)).toBeTruthy();
    // четвёртый сел в ту же секунду: предложения больше нет
    answers[`GET /requests/${REQUEST}`] = request();
    await press('Передумал, ждём четвёртого');
    await waitFor(() => expect(screen.queryByText('Можно выехать втроём')).toBeNull());
    expect(sent(path).map(({ body }) => body)).toEqual([{ agree: true }, { agree: false }]);
  });

  it('CANC-5: отменяем только после согласия', async () => {
    answers[`POST /requests/${REQUEST}/cancel`] = request({
      status: 'cancelled_by_passenger',
      seats: [],
      price: null,
    });
    await open();
    await press('Отменить заявку');
    expect(screen.getByText('Это бесплатно, место сразу освободится.')).toBeTruthy();
    await press('Не отменять');
    expect(sent(`POST /requests/${REQUEST}/cancel`)).toHaveLength(0);
    await press('Отменить заявку');
    await press('Отменить');
    expect(await screen.findByText('Вы отменили')).toBeTruthy();
    expect(sent(`POST /requests/${REQUEST}/cancel`)[0]?.key).toBeTruthy();
  });

  it('водитель взял группу в ту же секунду: не отменяем, показываем его', async () => {
    answers[`POST /requests/${REQUEST}/cancel`] = new Refusal('TRIP_CHANGED');
    await open();
    answers[`GET /requests/${REQUEST}`] = full({ status: 'driver_found' });
    await press('Отменить заявку');
    await press('Отменить');
    expect(await screen.findByText('Место за вами')).toBeTruthy();
  });
});

describe('6. Ищем водителя', () => {
  it('время, что указал человек, шаги и когда подключится диспетчер', async () => {
    answers[`GET /requests/${REQUEST}`] = full();
    await show(<RequestScreen />);
    expect(await screen.findByText('Выезд в 10:00')).toBeTruthy();
    expect(screen.getByText('Вы указали с 08:00 до 10:00')).toBeTruthy();
    expect(screen.getByLabelText('Группа собрана: готово')).toBeTruthy();
    expect(screen.getByLabelText('Ищем водителя: сейчас')).toBeTruthy();
    expect(
      screen.getByText('Если за 2 ч до выезда водителя не будет, его найдёт диспетчер.'),
    ).toBeTruthy();
    expect(screen.getByText('150 сомони')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Не смогу поехать' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Изменить время' })).toBeNull();
  });

  it('SEAT-8: вся машина, а не список из четырёх мест', async () => {
    answers[`GET /requests/${REQUEST}`] = full({
      seats: [1, 2, 3, 4],
      seatsCount: 4,
      price: 62000,
    });
    await show(<RequestScreen />);
    expect(await screen.findByText('Вся машина')).toBeTruthy();
    expect(screen.queryByText(/Сзади слева/)).toBeNull();
  });

  it('NODRV-3: срочную диспетчер ищет сразу', async () => {
    answers[`GET /requests/${REQUEST}`] = full({ isUrgent: true });
    await show(<RequestScreen />);
    expect(await screen.findByText(/водителя сразу ищет и диспетчер/)).toBeTruthy();
  });
});

describe('Мои поездки', () => {
  const list = (items: RequestView[], nextCursor: string | null = null) => ({ items, nextCursor });
  const ACTIVE = 'GET /requests?scope=active';
  const PAST = 'GET /requests?scope=past';

  it('впереди и прошлые, прошлые порциями, «Повторить» открывает поиск', async () => {
    answers[ACTIVE] = list([full()]);
    const done = (n: number) => request({ id: id(n), status: 'completed' });
    answers[PAST] = list([done(61)], id(61));
    answers[`${PAST}&cursor=${id(61)}`] = list([done(62)]);
    await show(<TripsScreen />);
    await screen.findByRole('button', { name: /Ищем водителя/ });
    await press(/Ищем водителя/);
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/request/[id]',
      params: { id: REQUEST },
    });
    await waitFor(() => expect(screen.getAllByText('Завершена')).toHaveLength(1));
    await press('Показать ещё');
    await waitFor(() => expect(screen.getAllByText('Завершена')).toHaveLength(2));
    expect(screen.queryByText('Показать ещё')).toBeNull();
    await fireEvent.press(screen.getAllByRole('button', { name: 'Повторить' })[0]!);
    expect(mockRouter.navigate).toHaveBeenCalledWith('/');
  });

  it('поездок нет: зовём искать машину', async () => {
    answers[ACTIVE] = list([]);
    answers[PAST] = list([]);
    await show(<TripsScreen />);
    expect(await screen.findByText('Поездок пока нет')).toBeTruthy();
    await press('Найти машину');
    expect(mockRouter.navigate).toHaveBeenCalledWith('/');
  });

  it('не загрузилось: говорим об этом, а не «поездок нет»', async () => {
    answers[ACTIVE] = 'OFFLINE';
    answers[PAST] = 'OFFLINE';
    await show(<TripsScreen />);
    expect(
      await screen.findByRole('button', { name: 'Повторить' }, { timeout: 4000 }),
    ).toBeTruthy();
    expect(screen.queryByText('Поездок пока нет')).toBeNull();
  });
});
