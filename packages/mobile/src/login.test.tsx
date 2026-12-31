import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import { Linking } from 'react-native';
import { AppProvider, useSession } from './app-provider';
import { LoginScreen } from './login-screen';
import { SignedInScreen } from './signed-in-screen';

type Answer = { status: number; body?: unknown } | 'нет связи';
interface Call {
  path: string;
  body: Record<string, unknown> | undefined;
  headers: Record<string, string>;
}

const user = {
  id: '5f0c2f0a-6a53-4a53-9d5c-0d6f3f1f2b11',
  phone: '+992900000001',
  name: 'Мадина',
  language: 'ru',
};
const tokens = { access: 'a1', refresh: 'r1' };
const signedIn: Answer = { status: 200, body: { ...tokens, user, isNew: false } };
const sent = (resendAfterSec = 60): Answer => ({
  status: 200,
  body: { expiresAt: '2026-12-29T10:05:00Z', resendAfterSec },
});
const refuse = (status: number, code: string, details?: object): Answer => ({
  status,
  body: { code, message: '', details },
});
const config = {
  mapStyleUrl: null,
  seatHoldSec: 1,
  groupMinPeople: 1,
  confirmBeforeMin: 1,
  confirmDeadlineMin: 1,
  timeOfferMin: 1,
  surchargeAnswerMin: 1,
  shortWaitMin: 1,
  noDriverChoiceBeforeMin: 1,
  urgentBeforeMin: 1,
  urgentFreeCancelMin: 1,
  minLeadMin: 1,
  boardWaitMin: 1,
  inCarAnswerMin: 1,
  noshowLimit: 1,
  noshowDays: 1,
  cancelLimit: 1,
  cancelDays: 1,
  blockDays: 1,
  driverRestHours: 1,
  contactsVisibleHours: 1,
  reviewDays: 1,
  ratingMinReviews: 1,
  minVersionPassenger: '0.0.0',
  minVersionDriver: '0.0.0',
  dayStart: '04:00',
  dayEnd: '20:00',
  timeStepMin: 1,
  bookingDaysAhead: 1,
  maxActiveRequests: 1,
  otpResendSec: 1,
  dispatcherPhone: '+992000000000',
  emergencyNumbers: ['112'],
};

let answers: Record<string, Answer[]>;
let calls: Call[];
const callsTo = (path: string) => calls.filter((call) => call.path === path);

beforeEach(async () => {
  calls = [];
  answers = {};
  await SecureStore.deleteItemAsync('session');
  await SecureStore.deleteItemAsync('language');
  globalThis.fetch = jest.fn(async (url: string, init: RequestInit) => {
    const path = `${init.method} ${url.replace('http://api/v1', '')}`;
    calls.push({
      path,
      body: init.body ? JSON.parse(init.body as string) : undefined,
      headers: init.headers as Record<string, string>,
    });
    const answer = path === 'GET /config' ? { status: 200, body: config } : answers[path]?.shift();
    if (!answer) throw new Error(`не ждали ${path}`);
    if (answer === 'нет связи') throw new TypeError('Network request failed');
    return {
      ok: answer.status < 400,
      status: answer.status,
      text: async () => JSON.stringify(answer.body) ?? '',
    };
  }) as unknown as typeof fetch;
});

function Routes() {
  return useSession().status === 'user' ? <SignedInScreen /> : <LoginScreen />;
}

async function open() {
  await render(
    <AppProvider app="passenger" theme="passenger" apiUrl="http://api">
      <Routes />
    </AppProvider>,
  );
}
const button = (name: string) => screen.getByRole('button', { name });
const press = (name: string) => fireEvent.press(button(name));

async function toCode(...codes: Answer[]) {
  answers['POST /auth/code'] = codes.length > 0 ? codes : [sent()];
  await open();
  await fireEvent.changeText(await screen.findByLabelText('Телефон'), '900000001');
  await press('Продолжить');
}
const typeCode = async (code: string) =>
  fireEvent.changeText(await screen.findByLabelText('Код из сообщения'), code);

it('REG-1: знакомый номер входит по коду, имя не спрашиваем', async () => {
  await toCode();
  expect(callsTo('POST /auth/code')[0]?.body).toEqual({
    phone: '+992900000001',
    channel: 'telegram',
    language: 'ru',
  });
  answers['POST /auth/verify'] = [signedIn];
  answers['GET /me'] = [{ status: 200, body: user }];
  await typeCode('1234');
  expect(await screen.findByText('Здравствуйте, Мадина')).toBeTruthy();
  expect(callsTo('POST /auth/verify')[0]).toMatchObject({
    body: { phone: '+992900000001', code: '1234', app: 'passenger' },
    headers: { 'X-App': 'passenger' },
  });
  expect(await SecureStore.getItemAsync('session')).toContain('r1');
});

it('REG-1: новый человек пишет имя, код второй раз не вводит', async () => {
  await toCode();
  answers['POST /auth/verify'] = [
    refuse(400, 'VALIDATION', { fields: [{ path: 'name', code: 'required' }] }),
    signedIn,
  ];
  answers['GET /me'] = [{ status: 200, body: user }];
  await typeCode('1234');
  const field = await screen.findByLabelText('Имя');
  expect(button('Готово')).toBeDisabled();
  await fireEvent.changeText(field, ' Мадина ');
  await press('Готово');
  expect(await screen.findByText('Здравствуйте, Мадина')).toBeTruthy();
  expect(callsTo('POST /auth/verify')[1]?.body).toMatchObject({ code: '1234', name: 'Мадина' });
});

it('неверный код: сколько попыток осталось, потом нужен новый код', async () => {
  await toCode();
  answers['POST /auth/verify'] = [
    refuse(400, 'OTP_INVALID', { attemptsLeft: 3 }),
    refuse(400, 'OTP_INVALID', { attemptsLeft: 0 }),
  ];
  await typeCode('1111');
  expect(await screen.findByText('Код не подошёл, осталось попыток: 3')).toBeTruthy();
  await typeCode('2222');
  expect(await screen.findByText(/попытки кончились/)).toBeTruthy();
});

it('REG-2: нет Telegram, код по SMS можно получить сразу', async () => {
  await toCode(refuse(409, 'OTP_NOT_SENT'), sent());
  expect(await screen.findByText(/Получите его по SMS/)).toBeTruthy();
  await press('Получить по SMS');
  expect(await screen.findByLabelText('Код из сообщения')).toBeTruthy();
  expect(callsTo('POST /auth/code')[1]?.body).toMatchObject({ channel: 'sms' });
});

it('ещё раз код можно попросить, когда кончился счётчик', async () => {
  await toCode(sent(1), sent());
  await screen.findByLabelText('Код из сообщения');
  expect(button('Отправить код ещё раз')).toBeDisabled();
  await waitFor(() => expect(button('Отправить код ещё раз')).toBeEnabled(), { timeout: 3000 });
  await press('Отправить код ещё раз');
  await waitFor(() => expect(callsTo('POST /auth/code')).toHaveLength(2));
});

it('слишком часто: ждём, но для другого номера можно сразу', async () => {
  await toCode(refuse(429, 'RATE_LIMITED', { retryAfterSec: 40 }));
  expect(await screen.findByText('Слишком часто, подождите немного')).toBeTruthy();
  expect(button('Продолжить')).toBeDisabled();
  await fireEvent.changeText(screen.getByLabelText('Телефон'), '900000002');
  expect(button('Продолжить')).toBeEnabled();
});

it('нет связи: говорим об этом, номер остаётся', async () => {
  await toCode('нет связи');
  expect(await screen.findByText(/Нет связи/)).toBeTruthy();
  expect(screen.getByLabelText('Телефон').props.value).toBe('90 000 00 01');
  expect(button('Продолжить')).toBeEnabled();
});

it('язык выбирают до входа, он запоминается и уходит в профиль', async () => {
  await open();
  await fireEvent.press(await screen.findByRole('radio', { name: 'Тоҷикӣ' }));
  expect(await SecureStore.getItemAsync('language')).toBe('tg');
  answers['POST /auth/code'] = [sent()];
  await fireEvent.changeText(screen.getByLabelText('Телефон'), '900000001');
  await press('Идома додан');
  answers['POST /auth/verify'] = [signedIn];
  answers['PATCH /me'] = [{ status: 200, body: { ...user, language: 'tg' } }];
  answers['GET /me'] = [{ status: 200, body: { ...user, language: 'tg' } }];
  await fireEvent.changeText(await screen.findByLabelText('Рамз аз паём'), '1234');
  await waitFor(() => expect(callsTo('PATCH /me')[0]?.body).toEqual({ language: 'tg' }));
  expect(callsTo('POST /auth/code')[0]?.body).toMatchObject({ language: 'tg' });
});

it('REG-3: звонок диспетчеру, правила и политика открываются до входа', async () => {
  const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  await open();
  await fireEvent.press(await screen.findByRole('button', { name: 'Позвонить диспетчеру' }));
  expect(openURL).toHaveBeenCalledWith('tel:+992000000000');
  await press('Правила');
  expect(await screen.findByText('Для водителей')).toBeTruthy();
});

describe('сохранённый вход', () => {
  const save = () => SecureStore.setItemAsync('session', JSON.stringify({ ...tokens, user }));

  it('короткий вход истёк: продлевается сам', async () => {
    await save();
    answers['GET /me'] = [refuse(401, 'UNAUTHORIZED'), { status: 200, body: user }];
    answers['POST /auth/refresh'] = [{ status: 200, body: { access: 'a2', refresh: 'r2' } }];
    await open();
    await waitFor(() => expect(callsTo('GET /me')).toHaveLength(2));
    expect(callsTo('GET /me')[1]?.headers.Authorization).toBe('Bearer a2');
    await waitFor(async () => expect(await SecureStore.getItemAsync('session')).toContain('r2'));
  });

  it('вход закрыли на сервере: снова экран входа', async () => {
    await save();
    answers['GET /me'] = [refuse(401, 'UNAUTHORIZED')];
    answers['POST /auth/refresh'] = [refuse(401, 'UNAUTHORIZED')];
    await open();
    expect(await screen.findByLabelText('Телефон')).toBeTruthy();
    expect(await SecureStore.getItemAsync('session')).toBeNull();
  });

  it('нет сети: вход остаётся, выйти можно и без неё', async () => {
    await save();
    answers['GET /me'] = ['нет связи'];
    answers['POST /auth/logout'] = ['нет связи'];
    await open();
    expect(await screen.findByText('Здравствуйте, Мадина')).toBeTruthy();
    await act(async () => press('Выйти'));
    expect(await screen.findByLabelText('Телефон')).toBeTruthy();
    expect(await SecureStore.getItemAsync('session')).toBeNull();
  });

  it('вышли без сети: сервер узнаёт при следующем запуске и уведомления больше не шлёт', async () => {
    await SecureStore.setItemAsync('left-session', 'r-старый');
    answers['POST /auth/logout'] = ['нет связи', { status: 204 }];
    await open();
    await waitFor(() => expect(callsTo('POST /auth/logout')).toHaveLength(1));
    expect(await SecureStore.getItemAsync('left-session')).toBe('r-старый');
    await screen.unmount();
    await open();
    await waitFor(async () => expect(await SecureStore.getItemAsync('left-session')).toBeNull());
    expect(callsTo('POST /auth/logout').at(-1)?.body).toEqual({ refresh: 'r-старый' });
  });
});
