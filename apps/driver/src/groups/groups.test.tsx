import type { DriverTrip, GroupCard, GroupView } from '@taxi/shared';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Linking } from 'react-native';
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
import { ProfileScreen } from '../profile/profile-screen';
import { StartGate } from '../trips/start-gate';
import { TripScreen } from '../trips/trip-screen';
import { TripsScreen } from '../trips/trips-screen';
import { GroupScreen } from './group-screen';
import { GroupsScreen } from './groups-screen';

const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  navigate: jest.fn(),
  dismissTo: jest.fn(),
};
const mockRedirect = jest.fn();
let mockParams: Record<string, string> = {};
let mockPath = '/';
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  usePathname: () => mockPath,
  useIsFocused: () => true,
  Redirect: ({ href }: { href: unknown }) => {
    mockRedirect(href);
    return null;
  },
}));

const NOW = '2030-01-10T08:00:00+05:00';
const DAY = '2030-01-10';
const at = (time: string, day = DAY) => `${day}T${time}:00+05:00`;
const money = (passengers: number, commissionRate = 0) => {
  const commission = (passengers * commissionRate) / 10_000;
  return { passengers, commissionRate, commission, driver: passengers - commission };
};
const card = (n: number, part: Partial<GroupCard> = {}): GroupCard => ({
  id: id(n),
  departsAt: at('12:00'),
  people: 4,
  isFull: true,
  isUrgent: false,
  money: money(62000),
  freeFrom: null,
  ...part,
});
const places = {
  from: khujand,
  to: dushanbe,
  arriveBy: at('11:50'),
  version: 3,
  now: NOW,
};
const group = (part: Partial<GroupView> = {}): GroupView => ({
  ...card(50),
  ...places,
  riders: [
    { seats: [1], price: 17000, wantedTime: '12:00', rating: 4.8 },
    { seats: [2, 3, 4], price: 45000, wantedTime: '11:30', rating: null },
  ],
  ...part,
});
const trip = (part: Partial<DriverTrip> = {}): DriverTrip => ({
  id: id(50),
  status: 'assigned',
  departsAt: at('12:00'),
  people: 1,
  ownSeats: [],
  money: money(17000),
  ...places,
  isDriverCar: false,
  timeRange: null,
  riders: [
    {
      seats: [1],
      price: 17000,
      wantedTime: '12:00',
      rating: 4.8,
      requestId: id(70),
      status: 'driver_found',
      window: { start: at('11:00'), end: at('13:00') },
      name: 'Мадина',
      phone: '+992900000001',
      canReview: false,
    },
  ],
  ...part,
});
const none = { items: [], nextCursor: null };
const LIST = `GET /driver/groups?routeId=${id(1)}&date=${DAY}`;
const GROUP = `GET /driver/groups/${id(50)}`;
const ACCEPT = `POST /driver/groups/${id(50)}/accept`;
const TRIP = `GET /driver/trips/${id(50)}`;
const ACTIVE = 'GET /driver/trips?scope=active&limit=50';
const PAST = 'GET /driver/trips?scope=past';
const items = (...all: GroupCard[]) => ({ now: NOW, items: all });
const driver = (part: object = {}) => ({
  status: 'approved',
  reason: null,
  documents: [],
  vehicle: { plate: '7777AB01', model: 'Toyota Camry', color: 'белый' },
  hasQr: false,
  blockedUntil: null,
  closedBy: null,
  ...part,
});

beforeEach(async () => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: new Date(NOW), advanceTimers: true });
  mockParams = { id: id(50) };
  mockPath = '/';
  await startServer({
    'GET /config': config,
    'GET /catalog/routes': catalog,
    'GET /driver/me': driver(),
    [LIST]: items(),
    [ACTIVE]: none,
    [PAST]: none,
  });
});
afterEach(() => jest.useRealTimers());

/** Экран спрашивает сервер сам раз в 10 секунд: связи для событий в тесте нет. */
const wait = async (ms: number) => {
  await act(() => jest.advanceTimersByTimeAsync(ms));
  await settle();
};

describe('2а. Группы', () => {
  it('DRV-2, COM-6: готовая и неполная, сумма без слов о комиссии', async () => {
    server.answers[LIST] = items(
      card(50),
      card(51, { people: 3, isFull: false, isUrgent: true, departsAt: at('09:00') }),
    );
    await show(<GroupsScreen />);
    expect(await screen.findByText('4 из 4, готова')).toBeTruthy();
    expect(screen.getByText('3 из 4, собирается')).toBeTruthy();
    expect(screen.getByText('Срочно')).toBeTruthy();
    expect(screen.queryByText(/Комиссия|заплатят/)).toBeNull();
    await press('Взять заранее: Выезд в 09:00, 620 сомони');
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/group/[id]',
      params: { id: id(51) },
    });
  });

  it('DRV-9: занятая по времени группа видна с пометкой', async () => {
    server.answers[LIST] = items(card(50, { freeFrom: at('05:00', '2030-01-11') }));
    await show(<GroupsScreen />);
    expect(await screen.findByText('Вы свободны с 05:00, 11 января')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Состав группы/ })).toBeTruthy();
  });

  it('группа пропала: карточка пять секунд серая, потом её нет', async () => {
    server.answers[LIST] = [items(card(50)), items()];
    await show(<GroupsScreen />);
    await screen.findByText('4 из 4, готова');
    await wait(10_000);
    expect(await screen.findByText('Уже недоступна')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Посмотреть и взять/ })).toBeNull();
    await wait(5_000);
    expect(screen.queryByText('Уже недоступна')).toBeNull();
    expect(screen.getByText('Групп пока нет')).toBeTruthy();
  });

  it('DOC-1, DOC-7: брать нельзя: причина и дорога к документам', async () => {
    server.answers[LIST] = new Refusal('DOCUMENT_EXPIRED', { date: DAY });
    await show(<GroupsScreen />);
    expect(await screen.findByText(/К этому дню срок документа закончится/)).toBeTruthy();
    await press('Открыть документы');
    expect(mockRouter.push).toHaveBeenCalledWith('/documents');
  });

  it('вечером сегодняшних выездов нет: сразу завтра', async () => {
    jest.setSystemTime(new Date(at('21:00')));
    server.answers[`GET /driver/groups?routeId=${id(1)}&date=2030-01-11`] = items(card(50));
    await show(<GroupsScreen />);
    expect(await screen.findByText('4 из 4, готова')).toBeTruthy();
    expect(server.sent(LIST)).toEqual([]);
  });
});

describe('3а. Состав группы', () => {
  it('DRV-10, DRV-14: берём то, что на экране, и открываем поездку', async () => {
    server.answers[GROUP] = group();
    server.answers[ACCEPT] = trip();
    await show(<GroupScreen />);
    expect(await screen.findByLabelText('Вам 620 сомони')).toBeTruthy();
    expect(
      screen.getByLabelText('Спереди, 170 сомони, хочет в 12:00, 4,8', { exact: true }),
    ).toBeTruthy();
    await press('Взять поездку');
    expect(server.sent(ACCEPT)[0]?.body).toEqual({ version: 3, departsAt: at('12:00') });
    expect(mockRouter.replace).toHaveBeenCalledWith({
      pathname: '/trip/[id]',
      params: { id: id(50) },
    });
  });

  it('COM-6: ставка больше нуля: видно, сколько заплатят и комиссию', async () => {
    server.answers[GROUP] = group({ money: money(62000, 800) });
    await show(<GroupScreen />);
    expect(await screen.findByLabelText('Комиссия 8%: 49,60 сомони')).toBeTruthy();
    expect(screen.getByLabelText('Пассажиры заплатят: 620 сомони')).toBeTruthy();
    expect(screen.getByLabelText('Вам 570,40 сомони')).toBeTruthy();
  });

  it('CONF-5: срочная: «Успеете к 11:50?»', async () => {
    server.answers[GROUP] = group({ isUrgent: true });
    server.answers[ACCEPT] = trip({ status: 'confirmed' });
    await show(<GroupScreen />);
    expect(await screen.findByText('Успеете к 11:50?')).toBeTruthy();
    await press('Успею, беру');
    expect(mockRouter.replace).toHaveBeenCalled();
  });

  it('DRV-8: опоздал: группу взял другой', async () => {
    server.answers[GROUP] = [group(), new Refusal('GROUP_TAKEN')];
    server.answers[ACCEPT] = new Refusal('GROUP_TAKEN');
    server.answers[TRIP] = new Refusal('NOT_FOUND');
    await show(<GroupScreen />);
    await press('Взять поездку');
    expect(await screen.findByText('Эту группу только что взяли')).toBeTruthy();
    await press('К списку групп');
    expect(mockRouter.dismissTo).toHaveBeenCalledWith('/');
  });

  it('ответ потерялся, а группа уже его: открываем поездку, а не «взяли»', async () => {
    server.answers[GROUP] = [group(), new Refusal('GROUP_TAKEN')];
    server.answers[ACCEPT] = 'OFFLINE';
    server.answers[TRIP] = trip();
    await show(<GroupScreen />);
    await press('Взять поездку');
    expect(await screen.findByText(/Нет связи/)).toBeTruthy();
    await wait(10_000);
    await waitFor(() =>
      expect(mockRedirect).toHaveBeenCalledWith({
        pathname: '/trip/[id]',
        params: { id: id(50) },
      }),
    );
    expect(screen.queryByText('Эту группу только что взяли')).toBeNull();
  });

  it('нет связи: повтор идёт с тем же ключом', async () => {
    server.answers[GROUP] = group();
    server.answers[ACCEPT] = ['OFFLINE', trip()];
    await show(<GroupScreen />);
    await press('Взять поездку');
    await press('Взять поездку');
    const keys = server.sent(ACCEPT).map(({ headers }) => headers['Idempotency-Key']);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('DRV-14: состав изменился: показываем новый и просим нажать ещё раз', async () => {
    const next = group({ version: 4, departsAt: at('11:30') });
    server.answers[GROUP] = [group(), next];
    server.answers[ACCEPT] = [new Refusal('TRIP_CHANGED'), trip()];
    await show(<GroupScreen />);
    await press('Взять поездку');
    expect(await screen.findByText(/Люди или время изменились/)).toBeTruthy();
    expect(screen.getByLabelText('Выезд: 11:30')).toBeTruthy();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    await press('Взять поездку');
    expect(server.sent(ACCEPT)[1]?.body).toEqual({ version: 4, departsAt: at('11:30') });
    expect(mockRouter.replace).toHaveBeenCalled();
  });

  it('DRV-9: в это время у него поездка: взять нельзя', async () => {
    server.answers[GROUP] = group({ freeFrom: at('23:00') });
    await show(<GroupScreen />);
    expect(await screen.findByText(/Следующий выезд возможен с 23:00/)).toBeTruthy();
    expect(isDisabled('Взять поездку')).toBe(true);
  });

  it.each(['TRIP_CLOSED', 'FORBIDDEN', 'NOT_FOUND'] as const)(
    '%s: группы больше нет',
    async (code) => {
      server.answers[GROUP] = new Refusal(code);
      await show(<GroupScreen />);
      expect(await screen.findByText('Группа уже недоступна')).toBeTruthy();
    },
  );
});

describe('Взятая поездка и список', () => {
  it('имена, звонок пассажиру и отмена (CANC-9)', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    server.answers[TRIP] = trip();
    await show(<TripScreen />);
    await press('Позвонить: Мадина');
    expect(open).toHaveBeenCalledWith('tel:+992900000001');
    await press('Не смогу поехать');
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/trip/[id]/cancel',
      params: { id: trip().id },
    });
  });

  it('уже поехали: отменить нельзя', async () => {
    server.answers[TRIP] = { ...trip(), status: 'in_progress' };
    await show(<TripScreen />);
    await screen.findByText('Мадина');
    expect(screen.queryByRole('button', { name: 'Не смогу поехать' })).toBeNull();
  });

  it('впереди и прошлые, нажатие открывает поездку', async () => {
    server.answers[ACTIVE] = { items: [trip()], nextCursor: null };
    server.answers[PAST] = {
      items: [{ ...trip(), id: id(51), status: 'completed' }],
      nextCursor: null,
    };
    await show(<TripsScreen />);
    expect(await screen.findByText('Прошлые')).toBeTruthy();
    await press(/10 января.*Взята/);
    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: '/trip/[id]',
      params: { id: id(50) },
    });
  });
});

describe('вкладки', () => {
  const gate = (
    <StartGate>
      <GroupsScreen />
    </StartGate>
  );
  const busy = { items: [trip()], nextCursor: null };

  it('DRV-1: до одобрения только документы', async () => {
    server.answers['GET /driver/me'] = driver({
      status: 'pending',
      closedBy: 'DRIVER_NOT_APPROVED',
    });
    await show(gate);
    expect(await screen.findByText(/Документы на проверке/)).toBeTruthy();
    expect(screen.queryByText('Групп пока нет')).toBeNull();
    // одобрили: вкладки открылись сами
    server.answers['GET /driver/me'] = driver();
    await wait(30_000);
    expect(await screen.findByText('Групп пока нет')).toBeTruthy();
  });

  it('новая проверка при взятой поездке вкладок не закрывает', async () => {
    server.answers['GET /driver/me'] = driver({
      status: 'pending',
      closedBy: 'DRIVER_NOT_APPROVED',
    });
    server.answers[LIST] = new Refusal('DRIVER_NOT_APPROVED');
    server.answers[ACTIVE] = busy;
    await show(gate);
    expect(await screen.findByText('Новые поездки закрыты')).toBeTruthy();
  });

  it('есть активная поездка: открываемся на «Поездках», но не со ссылки', async () => {
    server.answers[ACTIVE] = busy;
    const { unmount } = await show(gate);
    await waitFor(() => expect(mockRouter.navigate).toHaveBeenCalledWith('/trips'));
    await unmount();
    mockRouter.navigate.mockClear();
    mockPath = `/trip/${id(50)}`;
    await show(gate);
    await screen.findByText('Групп пока нет');
    expect(mockRouter.navigate).not.toHaveBeenCalled();
  });
});

it('DRV-18: маршрут в профиле выключается, отказ сервера виден', async () => {
  const PUT = `PUT /driver/group-notices/${id(1)}`;
  server.answers['GET /driver/me'] = {
    status: 'approved',
    reason: null,
    documents: [],
    vehicle: null,
    hasQr: false,
    blockedUntil: null,
    closedBy: null,
  };
  server.answers['GET /driver/group-notices'] = { mutedRouteIds: [] };
  server.answers[PUT] = { mutedRouteIds: [id(1)] };
  await show(<ProfileScreen />);
  const toggle = () => screen.getByLabelText('Худжанд — Душанбе');
  const isOn = () => (toggle().props.accessibilityState as { checked: boolean }).checked;
  await screen.findByLabelText('Худжанд — Душанбе');
  expect(isOn()).toBe(true);
  await fireEvent(toggle(), 'valueChange', false);
  await settle();
  expect(server.sent(PUT)[0]?.body).toEqual({ isOn: false });
  expect(isOn()).toBe(false);

  server.answers[PUT] = new Refusal('INTERNAL');
  await fireEvent(toggle(), 'valueChange', true);
  await settle();
  expect(isOn()).toBe(false);
  expect(screen.getByText('Попробуйте ещё раз')).toBeTruthy();
});

it('профиль: язык меняется на экране и на сервере', async () => {
  server.answers['PATCH /me'] = {
    id: id(9),
    phone: '+992000000001',
    name: 'Рустам',
    language: 'tg',
  };
  await show(<ProfileScreen />);
  await fireEvent.press(await screen.findByRole('radio', { name: 'Тоҷикӣ' }));
  await settle();
  expect(server.sent('PATCH /me')[0]?.body).toEqual({ language: 'tg' });
  expect(await screen.findByRole('button', { name: 'Ҳуҷҷатҳо ва мошин' })).toBeTruthy();
});
