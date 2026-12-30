import type { DriverTrip, WaitingRider } from '@taxi/shared';
import { fireEvent, screen } from '@testing-library/react-native';
import {
  catalog,
  config,
  dushanbe,
  id,
  isDisabled,
  khujand,
  press,
  Refusal,
  server,
  settle,
  show,
  startServer,
} from '../../test/app';
import { GroupsScreen } from '../groups/groups-screen';
import { OffersScreen } from '../waiting/offers-screen';
import { OwnScreen } from './own-screen';
import { TripScreen } from './trip-screen';

const mockRouter = { push: jest.fn(), replace: jest.fn(), dismissTo: jest.fn() };
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  useIsFocused: () => true,
  Redirect: () => null,
}));

const NOW = '2030-01-10T08:00:00+05:00';
const DAY = '2030-01-10';
const at = (time: string, day = DAY) => `${day}T${time}:00+05:00`;
const money = (passengers: number) => ({
  passengers,
  commissionRate: 0,
  commission: 0,
  driver: passengers,
});
const CAR = id(50);
const REQUEST = id(70);
const waiting = (part: Partial<WaitingRider> = {}): WaitingRider => ({
  requestId: REQUEST,
  seats: [2],
  price: 15000,
  wantedTime: '12:00',
  rating: 4.8,
  window: { start: at('11:00'), end: at('13:00') },
  wish: 'any',
  tripId: null,
  departsAt: at('12:00'),
  isUrgent: false,
  money: money(15000),
  freeFrom: null,
  ...part,
});
const madina: DriverTrip['riders'][number] = {
  seats: [1],
  price: 17000,
  wantedTime: '12:00',
  rating: 4.8,
  requestId: id(71),
  status: 'driver_found',
  window: { start: at('11:00'), end: at('13:00') },
  name: 'Мадина',
  phone: '+992900000001',
};
const car = (part: Partial<DriverTrip> = {}): DriverTrip => ({
  id: CAR,
  status: 'assigned',
  departsAt: at('12:00'),
  people: 1,
  ownSeats: [],
  money: money(17000),
  from: khujand,
  to: dushanbe,
  arriveBy: at('11:50'),
  version: 3,
  now: NOW,
  isDriverCar: true,
  timeRange: { start: at('11:00'), end: at('13:00'), stepMin: 30 },
  riders: [madina],
  ...part,
});
const list = (...items: WaitingRider[]) => ({ now: NOW, items });
const REQUESTS = `GET /driver/requests?routeId=${id(1)}&date=${DAY}`;
const ACCEPT = `POST /driver/requests/${REQUEST}/accept`;
const ACTIVE = 'GET /driver/trips?scope=active&limit=50';
const TRIP = `GET /driver/trips/${CAR}`;
const OFFERS = `GET /driver/trips/${CAR}/offers`;
const SKIP = `POST /driver/trips/${CAR}/offers/${REQUEST}/skip`;
const TIME = `PATCH /driver/trips/${CAR}/time`;
const WITHDRAW = `POST /driver/trips/${CAR}/withdraw`;
const CREATE = 'POST /driver/trips';
const TAKE = 'Взять: Хочет в 12:00, Сзади слева, 150 сомони';
const toCar = { pathname: '/trip/[id]', params: { id: CAR } };
const keys = (name: string) => server.sent(name).map(({ headers }) => headers['Idempotency-Key']);

beforeEach(async () => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: new Date(NOW), advanceTimers: true });
  mockParams = { id: CAR };
  await startServer({
    'GET /config': { ...config, timeStepMin: 30, minLeadMin: 30 },
    'GET /catalog/routes': catalog,
    [`GET /driver/groups?routeId=${id(1)}&date=${DAY}`]: list(),
    [REQUESTS]: list(waiting()),
    [ACTIVE]: { items: [], nextCursor: null },
    [TRIP]: car(),
    [OFFERS]: list(),
  });
});
afterEach(() => jest.useRealTimers());

describe('2б. Заявки', () => {
  beforeEach(() => {
    mockParams = { tab: 'requests' };
  });

  it('DRV-3, DRV-14: перед взятием видно время и место, отправляем то, что на экране', async () => {
    server.answers[ACCEPT] = car();
    await show(<GroupsScreen />);
    expect(await screen.findByText('Подходит с 11:00 до 13:00')).toBeTruthy();
    await press(TAKE);
    expect(server.sent(ACCEPT)).toEqual([]);
    expect(screen.getByText('Выезд в 12:00')).toBeTruthy();
    expect(screen.getByLabelText('Место встречи: Вокзал Худжанд')).toBeTruthy();
    await press('Взять пассажира');
    expect(server.sent(ACCEPT)[0]?.body).toEqual({
      tripId: null,
      departsAt: at('12:00'),
      price: 15000,
    });
    expect(mockRouter.push).toHaveBeenCalledWith(toCar);
  });

  it('CONF-5: срочная: «Успеете к 11:50?»', async () => {
    server.answers[REQUESTS] = list(waiting({ isUrgent: true }));
    server.answers[ACCEPT] = car();
    await show(<GroupsScreen />);
    await press(TAKE);
    expect(screen.getByText('Успеете к 11:50?')).toBeTruthy();
    await press('Успею, беру');
    expect(mockRouter.push).toHaveBeenCalledWith(toCar);
  });

  it('DRV-9: водитель в это время занят: видно, но взять нельзя', async () => {
    server.answers[REQUESTS] = list(waiting({ freeFrom: at('23:00') }));
    await show(<GroupsScreen />);
    expect(await screen.findByText('Вы свободны с 23:00')).toBeTruthy();
    expect(isDisabled(TAKE)).toBe(true);
  });

  it('REQUEST_TAKEN: пассажира уже взяли', async () => {
    server.answers[REQUESTS] = [list(waiting()), list()];
    server.answers[ACCEPT] = new Refusal('REQUEST_TAKEN');
    await show(<GroupsScreen />);
    await press(TAKE);
    await press('Взять пассажира');
    expect(await screen.findByText('Этого пассажира уже нет в заявках')).toBeTruthy();
    await press('К списку');
    expect(await screen.findByText('Заявок пока нет')).toBeTruthy();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it('DRV-14: время изменилось: показываем новое, берём со второго нажатия', async () => {
    server.answers[REQUESTS] = [list(waiting()), list(waiting({ departsAt: at('12:30') }))];
    server.answers[ACCEPT] = [new Refusal('TRIP_CHANGED'), car()];
    await show(<GroupsScreen />);
    await press(TAKE);
    await press('Взять пассажира');
    expect(await screen.findByText(/Время или место изменились/)).toBeTruthy();
    expect(screen.getByText('Выезд в 12:30')).toBeTruthy();
    await press('Взять пассажира');
    expect(server.sent(ACCEPT)[1]?.body).toMatchObject({ departsAt: at('12:30') });
    expect(mockRouter.push).toHaveBeenCalledWith(toCar);
  });

  it('TIME_CONFLICT: с какого времени свободен', async () => {
    server.answers[REQUESTS] = [list(waiting()), list(waiting({ freeFrom: at('23:00') }))];
    server.answers[ACCEPT] = new Refusal('TIME_CONFLICT', { freeFrom: at('23:00') });
    await show(<GroupsScreen />);
    await press(TAKE);
    await press('Взять пассажира');
    expect(await screen.findByText(/Следующий выезд возможен с 23:00/)).toBeTruthy();
    expect(isDisabled('Взять пассажира')).toBe(true);
  });

  it('ответ потерялся и заявка пропала из списка: повтор с тем же ключом открывает машину', async () => {
    server.answers[REQUESTS] = [list(waiting()), list()];
    server.answers[ACCEPT] = ['OFFLINE', car()];
    await show(<GroupsScreen />);
    await press(TAKE);
    await press('Взять пассажира');
    expect(await screen.findByText(/Нет связи/)).toBeTruthy();
    await press('Взять пассажира');
    const sent = keys(ACCEPT);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBe(sent[1]);
    expect(mockRouter.push).toHaveBeenCalledWith(toCar);
  });

  it('кнопка «Своих пассажиров» ведёт с тем же маршрутом и днём', async () => {
    await show(<GroupsScreen />);
    await press('Найти ещё пассажиров');
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/own',
      params: { routeId: id(1), date: DAY },
    });
  });
});

describe('3б. Моя машина', () => {
  it('DRV-11: время меняется на экране, отправляет «Сохранить время»', async () => {
    server.answers[TIME] = car({ departsAt: at('12:30') });
    await show(<TripScreen />);
    expect(await screen.findByText('Мадина: удобно с 11:00 до 13:00')).toBeTruthy();
    expect(screen.getByRole('text', { name: 'Спереди, Мадина' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Сохранить время' })).toBeNull();
    await press('Время выезда: Больше');
    expect(server.sent(TIME)).toEqual([]);
    server.answers[TRIP] = car({ departsAt: at('12:30') });
    await press('Сохранить время');
    const { departsAt } = server.sent(TIME)[0]?.body as { departsAt: string };
    expect(Date.parse(departsAt)).toBe(Date.parse(at('12:30')));
    expect(screen.getByLabelText('Время выезда: 12:30')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Сохранить время' })).toBeNull();
  });

  it('DRV-11: за пределы, удобные всем, не выйти', async () => {
    server.answers[TRIP] = car({ departsAt: at('13:00') });
    await show(<TripScreen />);
    await screen.findByText('Выезд можно выбрать с 11:00 до 13:00');
    expect(isDisabled('Время выезда: Больше')).toBe(true);
    expect(isDisabled('Время выезда: Меньше')).toBe(false);
  });

  it('DRV-11: менять время поздно: кнопок нет', async () => {
    server.answers[TRIP] = car({ timeRange: null });
    await show(<TripScreen />);
    expect(await screen.findByText('Менять время уже поздно')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Время выезда: Больше' })).toBeNull();
  });

  it('TRIP_CHANGED: пределы изменились, пока выбирал', async () => {
    server.answers[TIME] = new Refusal('TRIP_CHANGED');
    await show(<TripScreen />);
    await press('Время выезда: Меньше');
    await press('Сохранить время');
    expect(await screen.findByText(/Пределы времени изменились/)).toBeTruthy();
  });

  it('DRV-5: видно, сколько подходит, и дорога в «Заявки» того же дня', async () => {
    server.answers[OFFERS] = list(waiting({ tripId: CAR }));
    await show(<TripScreen />);
    await press('Посмотреть: Подходят ещё: 1');
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/trip/[id]/offers',
      params: { id: CAR },
    });
    await press('Взять ещё из заявок');
    expect(mockRouter.dismissTo).toHaveBeenCalledWith({
      pathname: '/',
      params: expect.objectContaining({ tab: 'requests', routeId: id(1), date: DAY }) as object,
    });
  });

  it('DRV-19: машину снимают, только пока пассажиров нет, и после вопроса', async () => {
    server.answers[TRIP] = car({ riders: [], people: 0, ownSeats: [1, 2], money: money(0) });
    server.answers[WITHDRAW] = undefined;
    await show(<TripScreen />);
    expect(await screen.findByText('Своих: 2')).toBeTruthy();
    await press('Снять машину');
    expect(server.sent(WITHDRAW)).toEqual([]);
    const buttons = screen.getAllByRole('button', { name: 'Снять машину' });
    await fireEvent.press(buttons[buttons.length - 1]!);
    await settle();
    expect(server.sent(WITHDRAW)).toHaveLength(1);
    expect(mockRouter.dismissTo).toHaveBeenCalledWith('/trips');
  });

  it('DRV-19: пассажир есть: снять нельзя, звонок диспетчеру', async () => {
    server.answers['GET /config'] = { ...config, dispatcherPhone: '+992900000099' };
    await show(<TripScreen />);
    expect(await screen.findByRole('button', { name: 'Позвонить диспетчеру' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Снять машину' })).toBeNull();
  });
});

describe('Нашли ещё', () => {
  it('DRV-18: выезд сдвинется: видно до взятия', async () => {
    const moved = waiting({ tripId: CAR, departsAt: at('12:30') });
    server.answers[ACTIVE] = { items: [car()], nextCursor: null };
    server.answers[OFFERS] = list(moved);
    server.answers[ACCEPT] = car();
    await show(<OffersScreen />);
    expect(await screen.findByText('Выезд станет 12:30')).toBeTruthy();
    await press(TAKE);
    await press('Взять пассажира');
    expect(server.sent(ACCEPT)[0]?.body).toMatchObject({ tripId: CAR, departsAt: at('12:30') });
    expect(mockRouter.dismissTo).toHaveBeenCalledWith(toCar);
  });

  it('DRV-17: пропущенного больше нет', async () => {
    server.answers[OFFERS] = list(waiting({ tripId: CAR }));
    server.answers[SKIP] = list();
    await show(<OffersScreen />);
    await press('Пропустить: Хочет в 12:00, Сзади слева, 150 сомони');
    expect(server.sent(SKIP)).toHaveLength(1);
    expect(await screen.findByText('Пока никто не подходит')).toBeTruthy();
  });
});

describe('Свои пассажиры', () => {
  beforeEach(() => {
    mockParams = { routeId: id(1), date: DAY };
  });

  it('DRV-7, DRV-18: места, время и сколько ждать', async () => {
    server.answers[CREATE] = car();
    await show(<OwnScreen />);
    // 08:00 + 30 минут уже поздно: нужно строго позже
    expect(await screen.findByLabelText('Время выезда: 09:00')).toBeTruthy();
    expect(isDisabled('Отметьте занятые места')).toBe(true);
    await press('Спереди, свободно');
    await press('Сзади слева, свободно');
    expect(screen.getByText('Выезд с 09:00 до 09:30, как только наберём')).toBeTruthy();
    await fireEvent.press(screen.getByRole('radio', { name: 'Пока не наберу' }));
    expect(screen.getByText('Выезд с 09:00 до 20:00, как только наберём')).toBeTruthy();
    await press('Найти ещё двоих');
    expect(server.sent(CREATE)[0]?.body).toEqual({
      routeId: id(1),
      date: DAY,
      time: '09:00',
      wait: 'until_full',
      ownSeats: [1, 2],
    });
    expect(mockRouter.replace).toHaveBeenCalledWith(toCar);
  });

  it('DRV-7: четвёртое место отметить нельзя', async () => {
    await show(<OwnScreen />);
    await press('Спереди, свободно');
    await press('Сзади слева, свободно');
    await press('Сзади в центре, свободно');
    expect(isDisabled('Сзади справа, свободно')).toBe(true);
    expect(screen.getByRole('button', { name: 'Найти ещё одного' })).toBeTruthy();
  });

  it('нет связи: повтор с тем же ключом, второй машины не будет', async () => {
    server.answers[CREATE] = ['OFFLINE', car()];
    await show(<OwnScreen />);
    await press('Спереди, свободно');
    await press('Найти ещё троих');
    expect(await screen.findByText(/Нет связи/)).toBeTruthy();
    await press('Найти ещё троих');
    const sent = keys(CREATE);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBe(sent[1]);
  });

  it('TIME_CONFLICT: с какого времени свободен', async () => {
    server.answers[CREATE] = new Refusal('TIME_CONFLICT', { freeFrom: at('05:00', '2030-01-11') });
    await show(<OwnScreen />);
    await press('Спереди, свободно');
    await press('Найти ещё троих');
    expect(await screen.findByText(/возможен с 05:00, 11 января/)).toBeTruthy();
  });
});
