import { AppProvider } from '@taxi/mobile';
import { type AppConfig, type Catalog, PUBLIC_SETTINGS } from '@taxi/shared';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import type { ReactElement } from 'react';

export const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
export const [THERE, BACK] = [id(1), id(2)];
export const user = { id: id(9), phone: '+992000000001', name: 'Мадина', language: 'ru' };
export const session = (language = 'ru') =>
  JSON.stringify({ access: 'a', refresh: 'r', user: { ...user, language } });

export const config = {
  ...Object.fromEntries(Object.keys(PUBLIC_SETTINGS).map((key) => [key, 1])),
  dayStart: '04:00',
  dayEnd: '20:00',
  timeStepMin: 30,
  bookingDaysAhead: 14,
  dispatcherPhone: null,
  mapStyleUrl: null,
  emergencyNumbers: [],
  minVersionPassenger: '0.0.0',
  minVersionDriver: '0.0.0',
} as unknown as AppConfig;

const end = (n: number, ru: string, tg: string) => ({
  cityId: id(n),
  city: { ru, tg },
  place: {
    id: id(n + 10),
    name: { ru: 'Вокзал', tg: 'Вокзал' },
    lat: 0,
    lng: 0,
    arriveBeforeMin: 1,
  },
});
const khujand = end(11, 'Худжанд', 'Хуҷанд');
const dushanbe = end(12, 'Душанбе', 'Душанбе');
const prices = { priceBack: 15000, priceFront: 17000 };
export const catalog: Catalog = {
  routes: [
    { id: THERE, from: khujand, to: dushanbe, ...prices },
    { id: BACK, from: dushanbe, to: khujand, ...prices },
  ],
};

/** Часы стоят на этом времени, таймеры настоящие: иначе запросы не дождаться. */
export const NOW = '2026-12-29T08:10:00+05:00';
export async function startApp(): Promise<void> {
  jest.useFakeTimers({
    now: new Date(NOW),
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'requestIdleCallback',
      'cancelIdleCallback',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
  await SecureStore.setItemAsync('session', session());
  await SecureStore.deleteItemAsync('search');
}

export const show = (element: ReactElement) =>
  render(
    <AppProvider app="passenger" theme="passenger" apiUrl="http://api">
      {element}
    </AppProvider>,
  );
/** react-query сообщает экрану о новых данных не сразу, а следующим шагом. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
export const press = async (name: string | RegExp) => {
  await fireEvent.press(screen.getByRole('button', { name }));
  await settle();
};
export const choose = async (name: string) => {
  await fireEvent.press(screen.getByRole('radio', { name }));
  await settle();
};
