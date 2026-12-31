import { AppProvider } from '@taxi/mobile';
import { type AppConfig, type Catalog, type ErrorCode, PUBLIC_SETTINGS } from '@taxi/shared';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as SecureStore from 'expo-secure-store';
import type { ReactElement } from 'react';

export const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
export const config = {
  ...Object.fromEntries(Object.keys(PUBLIC_SETTINGS).map((key) => [key, 1])),
  dayStart: '04:00',
  dayEnd: '20:00',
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
    name: { ru: `Вокзал ${ru}`, tg: `Вокзал ${tg}` },
    lat: 0,
    lng: 0,
    arriveBeforeMin: 10,
  },
});
export const khujand = end(11, 'Худжанд', 'Хуҷанд');
export const dushanbe = end(12, 'Душанбе', 'Душанбе');
const prices = { priceBack: 15000, priceFront: 17000 };
export const catalog: Catalog = {
  routes: [
    { id: id(1), from: khujand, to: dushanbe, ...prices },
    { id: id(2), from: dushanbe, to: khujand, ...prices },
  ],
};

export class Refusal {
  constructor(
    readonly code: ErrorCode,
    readonly details: object = {},
  ) {}
}
interface Call {
  name: string;
  body: unknown;
  headers: Record<string, string>;
}

/** Вместо сервера. Массив: ответы по очереди, последний повторяется. 'OFFLINE': нет связи. */
export const server = {
  answers: {} as Record<string, unknown>,
  calls: [] as Call[],
  sent: (name: string) => server.calls.filter((call) => call.name === name),
};

export async function startServer(answers: Record<string, unknown>, language = 'ru') {
  server.calls = [];
  server.answers = answers;
  await SecureStore.setItemAsync(
    'session',
    JSON.stringify({
      access: 'a',
      refresh: 'r',
      user: { id: id(9), phone: '+992000000001', name: 'Рустам', language },
    }),
  );
  await SecureStore.deleteItemAsync('language');
  globalThis.fetch = jest.fn(
    async (
      url: string,
      init: { method: string; headers: Record<string, string>; body?: unknown },
    ) => {
      const name = `${init.method} ${url.replace('http://api/v1', '')}`;
      server.calls.push({
        name,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
        headers: init.headers,
      });
      const found = server.answers[name];
      const answer: unknown = Array.isArray(found) && found.length > 1 ? found.shift() : found;
      const value: unknown = Array.isArray(answer) ? answer[0] : answer;
      if (value === 'OFFLINE') throw new TypeError('Network request failed');
      const refused = value instanceof Refusal;
      const json = refused ? { code: value.code, message: '', details: value.details } : value;
      return { ok: !refused, text: async () => JSON.stringify(json) };
    },
  ) as unknown as typeof fetch;
}

export const show = (element: ReactElement) =>
  render(
    <AppProvider app="driver" theme="driver" apiUrl="http://api">
      {element}
    </AppProvider>,
  );
export const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
export const press = async (name: string | RegExp) => {
  await fireEvent.press(await screen.findByRole('button', { name }));
  await settle();
};
export const isDisabled = (name: string) =>
  screen.getByRole('button', { name }).props.accessibilityState?.disabled as boolean;
