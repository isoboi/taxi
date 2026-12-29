import type { Watch } from '@taxi/shared';
import { act, render, waitFor } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import { AppState, type AppStateStatus } from 'react-native';
import { server } from '../test/socket';
import { AppProvider, useSession } from './app-provider';
import type { Topic } from './live';
import { useTopic } from './use-topic';

const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const user = { id: id(9), phone: '+992000000001', name: 'Мадина', language: 'ru' };
const TRIP: Watch = { kind: 'trip', tripId: id(1) };
const change = (n = 1) => act(async () => server.send('trip.changed', { tripId: id(n) }));

let refresh: jest.Mock<Promise<unknown>, []>;
let ready: boolean;
let status: string;
let refreshed: string[];
let refuseRefresh: boolean;
let appState: (state: AppStateStatus) => void;

function Probe({ topic }: { topic: Topic | null }) {
  const isReady = useTopic(topic, refresh);
  const session = useSession();
  ready = isReady;
  status = session.status;
  return null;
}
const app = (topic: Topic | null) => (
  <AppProvider app="passenger" theme="passenger" apiUrl="http://api/api">
    <Probe topic={topic} />
  </AppProvider>
);

beforeEach(async () => {
  server.reset();
  server.answer = true;
  refresh = jest.fn(async () => undefined);
  refreshed = [];
  refuseRefresh = false;
  await SecureStore.setItemAsync('session', JSON.stringify({ access: 'a1', refresh: 'r1', user }));
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, listener) => {
    appState = listener as typeof appState;
    return { remove: () => undefined } as never;
  });
  globalThis.fetch = jest.fn(async (_url: string, init: { body: string }) => {
    const { refresh: old } = JSON.parse(init.body) as { refresh: string };
    refreshed.push(old);
    const n = Number(old.slice(1)) + 1;
    return {
      ok: !refuseRefresh,
      text: async () =>
        JSON.stringify(
          refuseRefresh
            ? { code: 'UNAUTHORIZED', message: '' }
            : { access: `a${n}`, refresh: `r${n}` },
        ),
    };
  }) as never;
});

it('SEAT-13: просит следить за поездкой и обновляется по событию', async () => {
  await render(app(TRIP));
  await waitFor(() => expect(ready).toBe(true));
  expect(server.asked).toEqual([['watch', TRIP]]);
  expect(server.tokens).toEqual(['a1']);
  // сразу после подписки: перемены до неё прошли мимо
  expect(refresh).toHaveBeenCalledTimes(1);
  await change();
  expect(refresh).toHaveBeenCalledTimes(2);
  await change(2);
  await act(async () => server.send('trip.changed', 'мусор'));
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('много событий подряд: один запрос сразу и один после него', async () => {
  await render(app(TRIP));
  await waitFor(() => expect(ready).toBe(true));
  refresh.mockClear();
  let finish = () => undefined as void;
  refresh.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
  for (let i = 0; i < 5; i++) await change();
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('экран закрыт: слушать перестаёт', async () => {
  const view = await render(app(TRIP));
  await waitFor(() => expect(ready).toBe(true));
  await view.rerender(app(null));
  expect(server.asked.at(-1)).toEqual(['unwatch', TRIP]);
  expect(ready).toBe(false);
  refresh.mockClear();
  await change();
  expect(refresh).not.toHaveBeenCalled();
});

it('сервер отказал следить: экран спрашивает сам', async () => {
  server.canWatch = false;
  await render(app(TRIP));
  await waitFor(() => expect(server.asked).toHaveLength(1));
  expect(ready).toBe(false);
});

it('свернули приложение: связи нет, вернулись: данные обновились', async () => {
  await render(app('requests'));
  await waitFor(() => expect(ready).toBe(true));
  await act(async () => appState('background'));
  expect(ready).toBe(false);
  expect(server.sockets.some(({ connected }) => connected)).toBe(false);
  refresh.mockClear();
  await act(async () => appState('active'));
  await waitFor(() => expect(ready).toBe(true));
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('вход устарел: продлевает один раз и подключается', async () => {
  server.answer = 'UNAUTHORIZED';
  await render(app('requests'));
  // продлённый тоже не подошёл: сервер без остановки не спрашиваем
  await waitFor(() => expect(server.tokens).toEqual(['a1', 'a2']));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(server.tokens).toHaveLength(2);
  expect(refreshed).toEqual(['r1']);
  expect(status).toBe('user');
});

it('сервер закрыл вход: приложение выходит из аккаунта', async () => {
  await render(app('requests'));
  await waitFor(() => expect(ready).toBe(true));
  refuseRefresh = true;
  await act(async () => server.kick());
  await waitFor(() => expect(status).toBe('guest'));
  expect(ready).toBe(false);
  expect(server.tokens).toEqual(['a1']);
});
