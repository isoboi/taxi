import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import type { NowResult } from '@taxi/shared';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import { server } from '../../../../packages/mobile/test/socket';
import {
  BACK,
  catalog,
  choose,
  config,
  id,
  press,
  session,
  show,
  startApp,
  THERE,
  user,
  NOW,
} from '../../test/app';
import { HomeScreen } from './home-screen';
import { NowScreen } from './now-screen';

const mockPush = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  useLocalSearchParams: () => mockParams,
  useIsFocused: () => true,
  Redirect: () => null,
}));

let answers: Record<string, unknown>;

beforeEach(async () => {
  await startApp();
  server.reset();
  mockPush.mockClear();
  mockParams = {};
  answers = { '/config': config, '/catalog/routes': catalog };
  globalThis.fetch = jest.fn(async (url: string) => {
    const answer = answers[url.replace('http://api/v1', '')];
    if (!answer) throw new TypeError('Network request failed');
    return { ok: true, status: 200, text: async () => JSON.stringify(answer) };
  }) as unknown as typeof fetch;
});
afterEach(() => jest.useRealTimers());

describe('2а. Куда и когда', () => {
  const open = async () => {
    const view = await show(<HomeScreen />);
    await screen.findByText('Найти машину');
    return view;
  };

  it('PRICE-3: цена меняется с числом мест, четыре места это вся машина', async () => {
    await open();
    expect(screen.getByText('150 или 170 сомони')).toBeTruthy();
    await choose('2');
    expect(screen.getByText('300 или 320 сомони')).toBeTruthy();
    await choose('4');
    expect(screen.getByText('620 сомони')).toBeTruthy();
    expect(screen.getByText('Вся машина')).toBeTruthy();
    await press('Найти машину');
    expect(mockPush).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/wish' }));
  });

  it('TIME-1: выбор дня, времени и сдвига уходит в поиск', async () => {
    await open();
    await choose('Завтра');
    await press('Время: Больше');
    expect(screen.getByText(/Выезд с 08:30 до 10:30\./)).toBeTruthy();
    expect(screen.getByText('Чем шире время, тем быстрее соберётся машина.')).toBeTruthy();
    await choose('Точно');
    expect(screen.getByText(/Выезд в 09:30\./)).toBeTruthy();
    await press('Поменять города местами');
    expect(screen.getByRole('button', { name: 'Откуда: Душанбе' })).toBeTruthy();
    await press('Найти машину');
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/cars',
      params: { routeId: BACK, date: '2026-12-30', time: '09:30', shift: 'exact', seats: 1 },
    });
  });

  it('сегодня нельзя выбрать прошедшее время', async () => {
    await open();
    await press('Время: Меньше');
    expect(screen.getByLabelText('Время: 08:30')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Время: Меньше' })).toBeDisabled();
  });

  it('город из списка: выбрали тот же, что с другой стороны, едем обратно', async () => {
    await open();
    await press('Откуда: Худжанд');
    await press('Душанбе');
    expect(screen.getByRole('button', { name: 'Куда: Худжанд' })).toBeTruthy();
  });

  it('дата из системного календаря в разрешённых границах', async () => {
    const calendar = jest.spyOn(DateTimePickerAndroid, 'open').mockImplementation(() => undefined);
    await open();
    await choose('Дата');
    const options = calendar.mock.calls[0]?.[0];
    expect(options?.minimumDate?.getDate()).toBe(29);
    expect(options?.maximumDate?.getDate()).toBe(12);
    await act(async () =>
      options?.onValueChange?.(
        { nativeEvent: { timestamp: 0, utcOffset: 0 } },
        new Date(2027, 0, 5),
      ),
    );
    expect(await screen.findByRole('radio', { name: '5 января' })).toBeChecked();
  });

  it('последний выбор остаётся на телефоне, но не для другого человека', async () => {
    const first = await open();
    await choose('Завтра');
    await choose('3');
    await first.unmount();
    const second = await open();
    expect(screen.getByRole('radio', { name: 'Завтра' })).toBeChecked();
    expect(screen.getByText('450 или 470 сомони')).toBeTruthy();
    await second.unmount();
    await SecureStore.setItemAsync('session', session().replace(user.id, id(8)));
    await open();
    expect(screen.getByRole('radio', { name: 'Сегодня' })).toBeChecked();
  });

  it('«Сейчас» открывает ближайшие машины', async () => {
    await open();
    await choose('Сейчас');
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/now',
      params: { routeId: THERE, seats: 1 },
    });
  });

  it('нет связи: говорим об этом, «Повторить» загружает', async () => {
    answers = {};
    await show(<HomeScreen />);
    expect(await screen.findByText(/Нет связи/, {}, { timeout: 4000 })).toBeTruthy();
    answers = { '/config': config, '/catalog/routes': catalog };
    await press('Повторить');
    expect(await screen.findByText('Найти машину')).toBeTruthy();
  });

  it('таджикский: города и тексты', async () => {
    await SecureStore.setItemAsync('session', session('tg'));
    await show(<HomeScreen />);
    expect(await screen.findByRole('button', { name: 'Аз куҷо: Хуҷанд' })).toBeTruthy();
    expect(screen.getByText('150 ё 170 сомонӣ')).toBeTruthy();
  });
});

describe('2б. Уехать сейчас', () => {
  const car = (
    n: number,
    departsAt: string,
    rating: number | null,
  ): NowResult['items'][number] => ({
    id: id(n),
    departsAt,
    seats: [
      { seatNo: 1, status: 'taken', price: 17000 },
      { seatNo: 2, status: 'held', price: 15000 },
      { seatNo: 3, status: 'free', price: 15000 },
      { seatNo: 4, status: 'free', price: 15000 },
    ],
    driver: { name: 'Фаррух', rating, model: 'Toyota Camry', color: 'белый' },
  });
  const path = `/trips/now?routeId=${THERE}&seats=1`;
  beforeEach(() => {
    mockParams = { routeId: THERE, seats: '1' };
  });

  it('TIME-8: через сколько выезд считаем по часам сервера, уехавших не показываем', async () => {
    answers[path] = {
      // телефон отстаёт на 10 минут
      now: '2026-12-29T08:20:00+05:00',
      items: [
        car(21, '2026-12-29T08:19:00+05:00', 4.9),
        car(22, '2026-12-29T08:55:00+05:00', 4.9),
        car(23, '2026-12-29T09:50:00+05:00', null),
      ],
    } satisfies NowResult;
    await show(<NowScreen />);
    expect(await screen.findByText(/^Через 3[45] мин$/)).toBeTruthy();
    expect(screen.getByText(/^Через 1 ч (29|30) мин$/)).toBeTruthy();
    expect(screen.getByText('Выезд в 08:55')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Фаррух/ })).toHaveLength(2);
    expect(screen.getByText('4,9')).toBeTruthy();
    expect(screen.getByText('новый')).toBeTruthy();
    // спереди занято: осталась одна цена
    expect(screen.getAllByText('150 сомони')).toHaveLength(2);
    await fireEvent.press(screen.getByRole('button', { name: /Выезд в 08:55/ }));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/trip/[id]/seat',
      params: { id: id(22), routeId: THERE, seats: 1 },
    });
  });

  it('SEAT-13: появилась машина, список обновляется по событию', async () => {
    server.answer = true;
    answers[path] = { now: NOW, items: [] } satisfies NowResult;
    await show(<NowScreen />);
    const cars = { kind: 'cars', routeId: THERE, date: '2026-12-29' };
    await waitFor(() => expect(server.asked).toEqual([['watch', cars]]));
    answers[path] = {
      now: NOW,
      items: [car(22, '2026-12-29T08:55:00+05:00', 4.9)],
    } satisfies NowResult;
    await act(async () => server.send('cars.changed', { routeId: THERE, date: '2026-12-29' }));
    expect(await screen.findByText(/08:55/)).toBeTruthy();
  });

  it('машин нет: срочная заявка или вся машина', async () => {
    answers[path] = { now: '2026-12-29T08:10:00+05:00', items: [] } satisfies NowResult;
    await show(<NowScreen />);
    expect(await screen.findByText('Сейчас машин нет')).toBeTruthy();
    await press('Взять всю машину: 620 сомони');
    await press('Оставить срочную заявку');
    const params = { routeId: THERE, isUrgent: 'true' };
    expect(mockPush.mock.calls).toEqual([
      [{ pathname: '/wish', params: { ...params, seats: 4 } }],
      [{ pathname: '/wish', params: { ...params, seats: 1 } }],
    ]);
  });

  it('не загрузилось: можно повторить, а заявку оставить и так', async () => {
    await show(<NowScreen />);
    expect(await screen.findByText('Не получилось загрузить', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Оставить срочную заявку' })).toBeEnabled();
  });
});
