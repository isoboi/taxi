import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import * as TaskManager from 'expo-task-manager';
import { Linking, Platform } from 'react-native';
import { Api } from '../api';
import { AppProvider } from '../app-provider';
import { AskNotifications } from './ask-notifications';
import { handleResponse } from './answer';
import { setUpNotifications } from './device';
import { NotificationsCard } from './notifications-card';
import { defineAnswerTask } from './task';
import { useNotifications } from './use-notifications';

const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const [QUESTION, REQUEST] = [id(1), id(2)];
const data = {
  type: 'ride_confirm',
  questionId: QUESTION,
  requestId: REQUEST,
  key: 'ключ',
  language: 'ru',
  arrive: '09:50',
};
const TAP = Notifications.DEFAULT_ACTION_IDENTIFIER;
let date = 0;
/** Нажатие, каким его видит открытое приложение. */
const response = (actionIdentifier: string, value: object = data) => ({
  actionIdentifier,
  notification: { date: ++date, request: { identifier: 'push', content: { data: value } } },
});
/** То же в фоновой задаче: данные ещё не разобраны. */
const inBackground = (actionIdentifier: string) => ({
  actionIdentifier,
  notification: {
    date: ++date,
    request: { identifier: 'push', content: { dataString: JSON.stringify(data) } },
  },
});

type Reply = { status: number; body?: unknown };
let replies: (Reply | 'нет связи')[];
let calls: { path: string; body: unknown }[];
const api = new Api({ url: 'http://api', app: 'passenger', version: '1.0.0' });
const ok = (answer: string): Reply => ({ status: 200, body: { id: QUESTION, answer } });
const shown = () => jest.mocked(Notifications.scheduleNotificationAsync).mock.calls.at(-1)?.[0];
const permission = (granted: boolean, canAskAgain = true) =>
  jest
    .mocked(Notifications.getPermissionsAsync)
    .mockResolvedValue({ granted, canAskAgain } as Notifications.NotificationPermissionsStatus);

beforeEach(async () => {
  jest.clearAllMocks();
  permission(true);
  replies = [];
  calls = [];
  await SecureStore.deleteItemAsync('push-asked');
  await SecureStore.setItemAsync(
    'session',
    JSON.stringify({
      access: 'a',
      refresh: 'r',
      user: { id: id(9), phone: '+992000000001', name: 'Мадина', language: 'ru' },
    }),
  );
  globalThis.fetch = jest.fn(async (url: string, init: RequestInit) => {
    calls.push({
      path: `${init.method} ${url.replace('http://api/v1', '')}`,
      body: init.body && JSON.parse(init.body as string),
    });
    const reply = replies.shift() ?? { status: 204 };
    if (reply === 'нет связи') throw new TypeError('Network request failed');
    const text = JSON.stringify(reply.body) ?? '';
    return { ok: reply.status < 400, status: reply.status, text: async () => text };
  }) as unknown as typeof fetch;
});

describe('кнопки', () => {
  it('CONF-1: «Да» из закрытого приложения уходит с ключом и говорит спасибо', async () => {
    replies = [ok('yes')];
    defineAnswerTask({ app: 'passenger', apiUrl: 'http://api' });
    const task = jest.mocked(TaskManager.defineTask).mock.calls[0]?.[1];
    await task?.({ data: inBackground('yes') } as never);
    expect(calls).toEqual([
      {
        path: `POST /questions/${QUESTION}/answer-by-key`,
        body: { key: 'ключ', answer: 'yes' },
      },
    ]);
    expect(shown()?.content).toMatchObject({ title: 'Спасибо, ждём вас к 09:50' });
  });

  it('само сообщение в фоне и чужие данные ничего не делают', async () => {
    await handleResponse(api, { notification: null, data: { dataString: '{}' } });
    await handleResponse(api, response('yes', { type: 'другое' }));
    await handleResponse(api, response(TAP));
    expect(calls).toEqual([]);
    expect(shown()).toBeUndefined();
  });

  it('одно нажатие из задачи и из приложения отправляем один раз', async () => {
    replies = [ok('yes'), ok('yes')];
    const pressed = response('yes');
    await Promise.all([handleResponse(api, pressed), handleResponse(api, pressed, jest.fn())]);
    expect(calls).toHaveLength(1);
  });

  it('«Не поеду» ничего не отправляет, а открывает экран', async () => {
    const open = jest.fn();
    const pressed = response('no');
    // фоновая задача приходит первой и не должна забрать нажатие себе
    await handleResponse(api, pressed);
    await handleResponse(api, pressed, open);
    expect(open).toHaveBeenCalledWith(data, 'no');
    expect(calls).toEqual([]);
  });

  it('CANC-20: «Не смогу» водителя открывает экран, «Да, выезжаю» уходит сразу', async () => {
    const confirm = { ...data, requestId: undefined, type: 'driver_confirm', tripId: id(3) };
    const open = jest.fn();
    await handleResponse(api, response('no', confirm), open);
    expect(open).toHaveBeenCalledWith(confirm, 'no');
    expect(calls).toEqual([]);
    replies = [ok('yes')];
    await handleResponse(api, response('yes', confirm));
    expect(shown()?.content).toMatchObject({
      title: 'Спасибо, пассажиры ждут вас к 09:50',
      data: { type: 'answered', tripId: id(3) },
    });
  });

  it('показываем тот ответ, который записан, а не последнюю кнопку', async () => {
    replies = [ok('no')];
    await handleResponse(api, response('yes', { ...data, type: 'time_offer' }));
    expect(shown()?.content.title).toBe('Хорошо, ищем дальше на ваше время');
  });

  it('нет сети: говорим об этом, и ответить можно ещё раз', async () => {
    replies = ['нет связи'];
    await handleResponse(api, response('yes'));
    expect(shown()?.content).toMatchObject({
      title: 'Ответ не отправлен',
      categoryIdentifier: 'ride_confirm',
      data,
    });
  });

  it('срок вышел: второй раз не предлагаем', async () => {
    replies = [{ status: 409, body: { code: 'QUESTION_CLOSED', message: '' } }];
    await handleResponse(api, response('yes'));
    expect(shown()?.content.title).toBe('Ответ не принят');
    expect(shown()?.content.categoryIdentifier).toBeUndefined();
  });

  it('ответили: вопрос и напоминание убираем, остальное оставляем', async () => {
    replies = [ok('yes')];
    const one = (identifier: string, questionId: string) => ({
      request: { identifier, content: { data: { ...data, questionId } } },
    });
    jest
      .mocked(Notifications.getPresentedNotificationsAsync)
      .mockResolvedValueOnce([
        one('вопрос', QUESTION),
        one('напоминание', QUESTION),
        one('другой', id(7)),
      ] as never);
    await handleResponse(api, response('yes'));
    expect(jest.mocked(Notifications.dismissNotificationAsync).mock.calls).toEqual([
      ['вопрос'],
      ['напоминание'],
    ]);
  });

  it('iPhone: кнопка открывает поездку, ответ уходит сразу', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    try {
      replies = [ok('yes')];
      const open = jest.fn();
      await handleResponse(api, response('yes'), open);
      expect(open).toHaveBeenCalledWith({ ...data, type: 'answered' }, 'yes');
      expect(calls).toHaveLength(1);
      expect(shown()?.trigger).toBeNull();
    } finally {
      jest.restoreAllMocks();
    }
  });
});

const open = jest.fn();
function App() {
  useNotifications(open);
  return (
    <>
      <AskNotifications />
      <NotificationsCard />
    </>
  );
}
const start = () =>
  render(
    <AppProvider app="passenger" theme="passenger" apiUrl="http://api">
      <App />
    </AppProvider>,
  );
const press = async (name: string) => {
  await fireEvent.press((await screen.findAllByRole('button', { name }))[0]!);
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
};
const device = () => calls.filter(({ path }) => path === 'PUT /me/device').map(({ body }) => body);

describe('приложение', () => {
  it('создаёт каналы и кнопки, сообщает адрес телефона', async () => {
    await start();
    await waitFor(() =>
      expect(device()).toEqual([
        { pushToken: 'ExponentPushToken[тест]', platform: 'android', pushEnabled: true },
      ]),
    );
    expect(jest.mocked(Notifications.setNotificationChannelAsync).mock.calls).toEqual([
      ['important', { name: 'Важное', importance: 6 }],
      ['trip', { name: 'Поездка', importance: 5 }],
      ['quiet', { name: 'Тихие', importance: 4 }],
    ]);
    expect(jest.mocked(Notifications.setNotificationCategoryAsync).mock.calls[0]).toEqual([
      'ride_confirm',
      [
        { identifier: 'yes', buttonTitle: 'Да, еду', options: { opensAppToForeground: false } },
        { identifier: 'no', buttonTitle: 'Не поеду', options: { opensAppToForeground: true } },
      ],
    ]);
  });

  it('DRV-18: канал «Новые группы» есть только у водителя', async () => {
    await setUpNotifications('driver', 'ru');
    expect(jest.mocked(Notifications.setNotificationChannelAsync).mock.calls.at(-1)).toEqual([
      'groups',
      { name: 'Новые группы', importance: 5 },
    ]);
  });

  it('адрес узнать не вышло: прежний на сервере не стираем', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.mocked(Notifications.getExpoPushTokenAsync).mockRejectedValueOnce(new Error('нет сети'));
    await start();
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(device()).toEqual([]);
    warn.mockRestore();
  });

  it('открыли нажатием на сообщение: один раз', async () => {
    jest
      .mocked(Notifications.getLastNotificationResponse)
      .mockReturnValueOnce(response(TAP) as never);
    await start();
    await waitFor(() => expect(open).toHaveBeenCalledWith(data, null));
    expect(Notifications.clearLastNotificationResponse).toHaveBeenCalled();
  });

  it('сначала объясняем зачем, потом окно телефона', async () => {
    permission(false);
    await start();
    expect(await screen.findByText('Сообщим, когда найдётся водитель')).toBeTruthy();
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(device()).toEqual([{ pushToken: null, platform: 'android', pushEnabled: false }]),
    );
    permission(true);
    await press('Включить уведомления');
    expect(Notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(await screen.findByLabelText('Уведомления: Включены')).toBeTruthy();
    await waitFor(() => expect(device()).toHaveLength(2));
  });

  it('отказался: больше не спрашиваем, включить можно в профиле', async () => {
    permission(false, false);
    await SecureStore.setItemAsync('push-asked', '1');
    const settings = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
    await start();
    expect(await screen.findByLabelText('Уведомления: Выключены')).toBeTruthy();
    expect(screen.queryByText('Сообщим, когда найдётся водитель')).toBeNull();
    await press('Включить уведомления');
    expect(settings).toHaveBeenCalled();
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('«Не сейчас»: окно телефона не показываем и запоминаем', async () => {
    permission(false);
    await start();
    await screen.findByText('Сообщим, когда найдётся водитель');
    await press('Не сейчас');
    await waitFor(() => expect(screen.queryByText('Сообщим, когда найдётся водитель')).toBeNull());
    expect(await SecureStore.getItemAsync('push-asked')).toBe('1');
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  });
});
