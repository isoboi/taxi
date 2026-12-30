import type { PushData, QuestionView } from '@taxi/shared';
import { act, screen } from '@testing-library/react-native';
import { catalog, id, NOW, press, show, startApp } from '../../test/app';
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

const [QUESTION, REQUEST] = [id(60), id(50)];
const { from, to } = catalog.routes[0]!;
const question = (part: Partial<QuestionView> = {}): QuestionView => ({
  id: QUESTION,
  type: 'ride_confirm',
  status: 'open',
  answer: null,
  options: ['yes', 'no'],
  expiresAt: '2026-12-29T08:15:00+05:00',
  now: NOW,
  tripId: id(21),
  requestId: REQUEST,
  from,
  to,
  departsAt: '2026-12-29T10:00:00+05:00',
  price: 15000,
  surchargePrice: null,
  others: [],
  alternatives: [],
  ...part,
});

let view: QuestionView;
let refuse: string | null;
let sent: unknown[];
beforeEach(async () => {
  jest.clearAllMocks();
  await startApp();
  mockParams = { id: QUESTION };
  [view, refuse, sent] = [question(), null, []];
  globalThis.fetch = jest.fn(async (url: string, init: RequestInit) => {
    const reply = (body: unknown, status = 200) => ({
      ok: status < 400,
      status,
      text: async () => JSON.stringify(body),
    });
    if (init.method === 'GET' && url.endsWith(`/questions/${QUESTION}`)) return reply(view);
    if (init.method !== 'POST') return reply({ code: 'INTERNAL', message: '' }, 500);
    sent.push(JSON.parse(init.body as string));
    if (refuse) return reply({ code: refuse, message: '' }, 409);
    const { answer } = sent.at(-1) as { answer: string };
    view = question({ status: 'answered', answer });
    return reply({ id: QUESTION, answer });
  }) as unknown as typeof fetch;
});
afterEach(() => jest.useRealTimers());

it('CONF-1: видно, о какой поездке спрашивают, и «Да» говорит, когда прийти', async () => {
  await show(<QuestionScreen />);
  expect(await screen.findByText('29 декабря. Выезд в 10:00')).toBeTruthy();
  expect(screen.getByLabelText('Прийти к: 09:59')).toBeTruthy();
  await press('Да, еду');
  expect(sent).toEqual([{ answer: 'yes' }]);
  expect(await screen.findByText('Спасибо, ждём вас к 09:59')).toBeTruthy();
  await press('К поездке');
  expect(mockRouter.replace).toHaveBeenCalledWith({
    pathname: '/request/[id]',
    params: { id: REQUEST },
  });
});

it('«Не поеду»: видно, что место освободилось', async () => {
  await show(<QuestionScreen />);
  await screen.findByText(/место сразу освободится/);
  await press('Не поеду');
  expect(sent).toEqual([{ answer: 'no' }]);
  expect(await screen.findByText('Поездка отменена, место освободили')).toBeTruthy();
});

it('срок вышел, пока человек думал', async () => {
  await show(<QuestionScreen />);
  await screen.findByRole('button', { name: 'Да, еду' });
  refuse = 'QUESTION_CLOSED';
  view = question({ status: 'expired' });
  await press('Да, еду');
  expect(await screen.findByText('Время ответа вышло')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Да, еду' })).toBeNull();
});

it('другой вопрос: пока открываем саму поездку', async () => {
  view = question({ type: 'time_offer' });
  await show(<QuestionScreen />);
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
  expect(mockRedirect).toHaveBeenCalledWith({
    pathname: '/request/[id]',
    params: { id: REQUEST },
  });
});

it('нажатие на уведомление открывает вопрос, поездку или ничего', async () => {
  let open: (data: PushData) => void = () => undefined;
  function Probe() {
    open = useOpenNotification();
    return null;
  }
  await show(<Probe />);
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
  open({ type: 'ride_confirm', questionId: QUESTION, requestId: REQUEST });
  open({ type: 'time_offer', questionId: QUESTION, requestId: REQUEST });
  open({ type: 'passenger_restricted' });
  expect(mockRouter.push.mock.calls).toEqual([
    [{ pathname: '/question/[id]', params: { id: QUESTION } }],
    [{ pathname: '/request/[id]', params: { id: REQUEST } }],
  ]);
});
