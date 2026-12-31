import type { DriverTrip, QuestionView } from '@taxi/shared';
import type { OpenNotification } from '@taxi/mobile/push';
import { fireEvent, screen } from '@testing-library/react-native';
import {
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
import { BlockedScreen } from '../blocked/blocked-screen';
import { CancelScreen } from '../trips/cancel-screen';
import { TripScreen } from '../trips/trip-screen';
import { QuestionScreen } from './question-screen';
import { useOpenNotification } from './use-open-notification';

const mockRouter = { push: jest.fn(), replace: jest.fn(), dismissTo: jest.fn() };
const mockRedirect = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  useIsFocused: () => true,
  Redirect: ({ href }: { href: unknown }) => {
    mockRedirect(href);
    return null;
  },
}));

const NOW = '2030-01-10T08:00:00+05:00';
const DEPARTS = '2030-01-10T10:00:00+05:00';
const [QUESTION, TRIP] = [id(60), id(50)];
const GET = `GET /questions/${QUESTION}`;
const ANSWER = `POST /questions/${QUESTION}/answer`;
const PREVIEW = `GET /driver/trips/${TRIP}/cancel-preview`;
const CANCEL = `POST /driver/trips/${TRIP}/cancel`;
const toTrip = { pathname: '/trip/[id]', params: { id: TRIP } };
const toQuestion = { pathname: '/question/[id]', params: { id: QUESTION } };
const toCancel = { pathname: '/trip/[id]/cancel', params: { id: TRIP, question: QUESTION } };

const question = (part: Partial<QuestionView> = {}): QuestionView => ({
  id: QUESTION,
  type: 'ride_confirm',
  status: 'open',
  answer: null,
  options: ['yes'],
  expiresAt: '2030-01-10T08:15:00+05:00',
  now: NOW,
  tripId: TRIP,
  requestId: null,
  from: khujand,
  to: dushanbe,
  departsAt: DEPARTS,
  price: 62000,
  surchargePrice: null,
  others: [],
  alternatives: [],
  ...part,
});
const trip: DriverTrip = {
  id: TRIP,
  status: 'assigned',
  departsAt: DEPARTS,
  people: 4,
  ownSeats: [],
  money: { passengers: 62000, commissionRate: 0, commission: 0, driver: 62000 },
  from: khujand,
  to: dushanbe,
  arriveBy: '2030-01-10T09:50:00+05:00',
  version: 1,
  now: NOW,
  isDriverCar: false,
  timeRange: null,
  riders: [],
};

beforeEach(async () => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: new Date(NOW), advanceTimers: true });
  mockParams = { id: QUESTION };
  await startServer({
    'GET /config': config,
    [GET]: question(),
    [`GET /driver/trips/${TRIP}`]: trip,
    [ANSWER]: { id: QUESTION, answer: 'yes' },
    [PREVIEW]: { number: 2, blockedUntil: null },
  });
});
afterEach(() => jest.useRealTimers());

describe('4. Подтверждение', () => {
  it('CONF-1: видно, о чём спрашивают, и «Да» говорит, когда быть на месте', async () => {
    await show(<QuestionScreen />);
    expect(await screen.findByLabelText('Вам: 620 сомони')).toBeTruthy();
    expect(screen.getByText('Людей: 4')).toBeTruthy();
    expect(screen.getByLabelText('Выезд: 10:00, 10 января')).toBeTruthy();
    expect(screen.getByText(/посчитаем отменой/)).toBeTruthy();
    server.answers[GET] = question({ status: 'answered', answer: 'yes' });
    await press('Да, выезжаю');
    expect(server.sent(ANSWER)[0]?.body).toEqual({ answer: 'yes' });
    expect(await screen.findByText('Спасибо, пассажиры ждут вас к 09:50')).toBeTruthy();
    await press('К поездке');
    expect(mockRouter.replace).toHaveBeenCalledWith(toTrip);
  });

  it('CONF-3: срок вышел, пока думал: в потерянную поездку не ведём', async () => {
    await show(<QuestionScreen />);
    await screen.findByRole('button', { name: 'Да, выезжаю' });
    server.answers[ANSWER] = new Refusal('QUESTION_CLOSED');
    server.answers[GET] = question({ status: 'expired' });
    await press('Да, выезжаю');
    expect(await screen.findByText('Время ответа вышло')).toBeTruthy();
    await press('К моим поездкам');
    expect(mockRouter.dismissTo).toHaveBeenCalledWith('/trips');
  });

  it('нет связи: говорим об этом, кнопка остаётся', async () => {
    await show(<QuestionScreen />);
    await screen.findByRole('button', { name: 'Да, выезжаю' });
    server.answers[ANSWER] = 'OFFLINE';
    await press('Да, выезжаю');
    expect(await screen.findByText(/Нет связи/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Да, выезжаю' })).toBeTruthy();
  });

  it('CANC-20: «Не смогу» ничего не отправляет, а ведёт к причине', async () => {
    await show(<QuestionScreen />);
    await press('Не смогу поехать');
    expect(server.sent(ANSWER)).toEqual([]);
    expect(mockRouter.push).toHaveBeenCalledWith(toCancel);
  });
});

describe('Ехать ли с тремя', () => {
  const short = (part: Partial<QuestionView> = {}) =>
    question({
      type: 'short_trip',
      options: ['go', 'surcharge', 'wait_30', 'wait_60', 'refuse'],
      price: 47000,
      surchargePrice: 62000,
      ...part,
    });
  const people = (count: number) => {
    server.answers[`GET /driver/trips/${TRIP}`] = { ...trip, people: count };
  };
  const pick = async (name: string) => fireEvent.press(await screen.findByRole('radio', { name }));
  beforeEach(() => {
    server.answers[GET] = short();
    people(3);
  });

  it('SHORT-1, SHORT-2: варианты с настоящими суммами и временем', async () => {
    await show(<QuestionScreen />);
    expect(await screen.findByText('Ехать ли с тремя?')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Еду с тремя, 470 сомони' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Подождать до 10:30' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Подождать до 11:00' })).toBeTruthy();
    expect(screen.getByText(/посчитаем отменой/)).toBeTruthy();
    expect(isDisabled('Ответить')).toBe(true);
    await pick('Еду, если доплатят, 620 сомони');
    expect(screen.getByText(/50 сомони с места/)).toBeTruthy();
    server.answers[GET] = short({ status: 'answered', answer: 'surcharge' });
    await press('Ответить');
    expect(server.sent(ANSWER)[0]?.body).toEqual({ answer: 'surcharge' });
    expect(await screen.findByText('Спросили пассажиров о доплате')).toBeTruthy();
    await press('К поездке');
    expect(mockRouter.replace).toHaveBeenCalledWith(toTrip);
  });

  it('SHORT-6: один пассажир: доплаты нет, число другое', async () => {
    people(1);
    server.answers[GET] = short({ options: ['go', 'refuse'], surchargePrice: null });
    await show(<QuestionScreen />);
    expect(await screen.findByText('Ехать ли с одним?')).toBeTruthy();
    expect(screen.getAllByRole('radio')).toHaveLength(1);
  });

  it('SHORT-8: подождать: видно новое время и когда быть на месте', async () => {
    await show(<QuestionScreen />);
    await pick('Подождать до 10:30');
    server.answers[GET] = short({ status: 'answered', answer: 'wait_30' });
    await press('Ответить');
    expect(server.sent(ANSWER)[0]?.body).toEqual({ answer: 'wait_30' });
    expect(await screen.findByText('Выезд теперь в 10:30')).toBeTruthy();
    expect(screen.getByText('Будьте на месте к 10:20.')).toBeTruthy();
  });

  it('DRV-9: пока думал, взял другую поездку: ждать нельзя, остальное можно', async () => {
    await show(<QuestionScreen />);
    await pick('Подождать до 11:00');
    server.answers[ANSWER] = new Refusal('TIME_CONFLICT');
    await press('Ответить');
    expect(await screen.findByText('На это время у вас уже есть поездка')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Еду с тремя, 470 сомони' })).toBeTruthy();
  });

  it('CANC-13: отказ переспрашиваем и говорим, что он не в счёт', async () => {
    await show(<QuestionScreen />);
    await press('Отказаться');
    expect(await screen.findByText(/Отменой не считаем/)).toBeTruthy();
    expect(server.sent(ANSWER)).toEqual([]);
    server.answers[GET] = short({ status: 'answered', answer: 'refuse' });
    const buttons = screen.getAllByRole('button', { name: 'Отказаться' });
    await fireEvent.press(buttons[0]!);
    await settle();
    expect(server.sent(ANSWER)[0]?.body).toEqual({ answer: 'refuse' });
    expect(await screen.findByText('Вы отказались от поездки')).toBeTruthy();
    await press('К моим поездкам');
    expect(mockRouter.dismissTo).toHaveBeenCalledWith('/trips');
  });

  it('SHORT-4: нашёлся четвёртый: отвечать уже не нужно', async () => {
    await show(<QuestionScreen />);
    await pick('Еду с тремя, 470 сомони');
    server.answers[ANSWER] = new Refusal('QUESTION_CLOSED');
    server.answers[GET] = short({ status: 'closed' });
    await press('Ответить');
    expect(await screen.findByText('Поездка изменилась, отвечать уже не нужно')).toBeTruthy();
  });

  it('поездка не загрузилась: ответить можно', async () => {
    server.answers[`GET /driver/trips/${TRIP}`] = new Refusal('NOT_FOUND');
    await show(<QuestionScreen />);
    expect(await screen.findByText('Машина неполная')).toBeTruthy();
    await pick('Еду, 470 сомони');
    expect(isDisabled('Ответить')).toBe(false);
  });

  it('CANC-13: из поездки «Не смогу поехать» ведёт на вопрос, а не на отмену', async () => {
    const rider = {
      seats: [1],
      price: 17000,
      wantedTime: '12:00',
      rating: 4.8,
      requestId: id(71),
      status: 'driver_found',
      window: { start: DEPARTS, end: DEPARTS },
      name: 'Мадина',
      phone: '+992900000001',
      canReview: false,
    };
    server.answers[`GET /driver/trips/${TRIP}`] = { ...trip, people: 3, riders: [rider] };
    server.answers['GET /questions'] = { items: [short()] };
    mockParams = { id: TRIP };
    await show(<TripScreen />);
    expect(await screen.findByText(/Решите до 08:15/)).toBeTruthy();
    await press('Ответить');
    await press('Не смогу поехать');
    expect(mockRouter.push.mock.calls).toEqual([[toQuestion], [toQuestion]]);
  });
});

describe('Водитель заблокирован', () => {
  const HISTORY = 'GET /driver/cancellations';
  const me = (blockedUntil: string | null) => ({
    status: 'approved',
    reason: null,
    documents: [],
    vehicle: null,
    hasQr: false,
    blockedUntil,
    closedBy: blockedUntil && 'DRIVER_BLOCKED',
  });
  const past = (reason: string, day: number, comment: string | null = null) => ({
    reason,
    comment,
    createdAt: `2030-01-0${day}T08:00:00+05:00`,
    from: khujand,
    to: dushanbe,
    departsAt: null,
  });

  it('CANC-8, CANC-10: до какого дня и за что, взятые поездки остаются', async () => {
    server.answers['GET /config'] = { ...config, dispatcherPhone: '+992900000000' };
    server.answers['GET /driver/me'] = me('2030-01-24T08:00:00+05:00');
    server.answers[HISTORY] = { items: [past('no_answer', 9), past('other', 8, 'ДТП')] };
    await show(<BlockedScreen />);
    expect(await screen.findByText('Новые поездки закрыты до 24 января 2030')).toBeTruthy();
    expect(await screen.findByText('Не ответили на вопрос')).toBeTruthy();
    expect(screen.getByText('9 января 2030')).toBeTruthy();
    expect(screen.getByText('ДТП')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Позвонить диспетчеру' })).toBeTruthy();
    await press('К моим поездкам');
    expect(mockRouter.dismissTo).toHaveBeenCalledWith('/trips');
  });

  it('CANC-11: блокировку сняли: возвращаем к группам', async () => {
    server.answers['GET /driver/me'] = me(null);
    server.answers[HISTORY] = { items: [] };
    await show(<BlockedScreen />);
    await settle();
    expect(mockRedirect).toHaveBeenCalledWith('/');
  });
});

describe('Водитель отменяет', () => {
  beforeEach(() => {
    mockParams = { id: TRIP };
  });

  it('CANC-9: видно, какая это отмена, без причины не отменить', async () => {
    server.answers[CANCEL] = { number: 2, blockedUntil: null };
    await show(<CancelScreen />);
    expect(await screen.findByLabelText('Отмена по счёту: 2')).toBeTruthy();
    expect(isDisabled('Отменить поездку')).toBe(true);
    await fireEvent.press(screen.getByRole('radio', { name: 'Заболел' }));
    await press('Отменить поездку');
    expect(server.sent(CANCEL)[0]?.body).toEqual({ reason: 'illness' });
    expect(await screen.findByText('Ищем пассажирам другого водителя.')).toBeTruthy();
    await press('К моим поездкам');
    expect(mockRouter.dismissTo).toHaveBeenCalledWith('/trips');
  });

  it('CANC-8: о блокировке говорим до отмены и после', async () => {
    const last = { number: 3, blockedUntil: '2030-01-24T08:00:00+05:00' };
    server.answers[PREVIEW] = last;
    server.answers[CANCEL] = last;
    await show(<CancelScreen />);
    expect(await screen.findByText(/новые поездки закроются до 24 января 2030/)).toBeTruthy();
    await fireEvent.press(screen.getByRole('radio', { name: 'Другое' }));
    await fireEvent.changeText(screen.getByLabelText('Что случилось'), ' ДТП ');
    await press('Отменить поездку');
    expect(server.sent(CANCEL)[0]?.body).toEqual({ reason: 'other', comment: 'ДТП' });
    expect(await screen.findByText(/Новые поездки закрыты до 24 января 2030/)).toBeTruthy();
    await press('Почему закрыто');
    expect(mockRouter.push).toHaveBeenCalledWith('/blocked');
  });

  it('обрыв связи: повтор с тем же ключом', async () => {
    server.answers[CANCEL] = ['OFFLINE', { number: 2, blockedUntil: null }];
    await show(<CancelScreen />);
    await fireEvent.press(await screen.findByRole('radio', { name: 'Заболел' }));
    await press('Отменить поездку');
    expect(await screen.findByText(/Нет связи/)).toBeTruthy();
    await press('Отменить поездку');
    const [first, second] = server.sent(CANCEL).map(({ headers }) => headers['Idempotency-Key']);
    expect(first).toBeTruthy();
    expect(second).toBe(first);
  });

  it('CANC-20: «Всё-таки еду» с вопроса это ответ «Да»', async () => {
    mockParams = { id: TRIP, question: QUESTION };
    await show(<CancelScreen />);
    await press('Всё-таки еду');
    expect(server.sent(ANSWER)[0]?.body).toEqual({ answer: 'yes' });
    expect(mockRouter.dismissTo).toHaveBeenCalledWith(toQuestion);
  });

  it('«Всё-таки еду» без вопроса только закрывает экран', async () => {
    await show(<CancelScreen />);
    await press('Всё-таки еду');
    expect(server.sent(ANSWER)).toEqual([]);
    expect(mockRouter.dismissTo).toHaveBeenCalledWith(toTrip);
  });

  it('CANC-20: время выезда прошло: отменить нельзя, можно позвонить', async () => {
    server.answers['GET /config'] = { ...config, dispatcherPhone: '+992900000000' };
    server.answers[CANCEL] = new Refusal('TRIP_CLOSED');
    await show(<CancelScreen />);
    await fireEvent.press(await screen.findByRole('radio', { name: 'Заболел' }));
    await press('Отменить поездку');
    expect(await screen.findByText(/Отменить уже нельзя/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Позвонить диспетчеру' })).toBeTruthy();
  });
});

it('нажатие на уведомление открывает то, о чём оно', async () => {
  let open: OpenNotification = () => undefined;
  function Probe() {
    open = useOpenNotification();
    return null;
  }
  await show(<Probe />);
  await settle();
  const opened = (...args: Parameters<OpenNotification>) => {
    mockRouter.push.mockClear();
    open(...args);
    return mockRouter.push.mock.calls.map(([to]) => to);
  };
  const confirm = { type: 'driver_confirm', questionId: QUESTION, tripId: TRIP };
  expect(opened(confirm, null)).toEqual([toQuestion]);
  expect(opened(confirm, 'no')).toEqual([toQuestion, toCancel]);
  expect(opened({ type: 'short_trip', questionId: QUESTION, tripId: TRIP }, null)).toEqual([
    toQuestion,
  ]);
  expect(opened({ type: 'seat_taken', tripId: TRIP }, null)).toEqual([toTrip]);
  expect(opened({ type: 'document_result' }, null)).toEqual(['/documents']);
  expect(opened({ type: 'trip_lost', tripId: TRIP }, null)).toEqual([]);
  expect(opened({ type: 'driver_blocked' }, null)).toEqual(['/blocked']);
  expect(opened({ type: 'driver_unblocked' }, null)).toEqual([]);
  expect(mockRouter.dismissTo).toHaveBeenLastCalledWith('/');
  expect(opened({ type: 'commission_change' }, null)).toEqual([]);
  expect(mockRouter.dismissTo).toHaveBeenLastCalledWith('/');
  // DRV-18
  expect(opened({ type: 'group_ready', tripId: TRIP }, null)).toEqual([
    { pathname: '/group/[id]', params: { id: TRIP } },
  ]);
  expect(mockRouter.dismissTo).toHaveBeenLastCalledWith('/');
});
