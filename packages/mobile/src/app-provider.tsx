import type { Language } from '@taxi/i18n';
import { appConfigSchema } from '@taxi/shared';
import type { ThemeName } from '@taxi/tokens';
import { UiProvider, useAppFonts } from '@taxi/ui';
import { focusManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { AppState } from 'react-native';
import { Api, ApiFailure } from './api';
import { Live } from './live';

const LANGUAGE_KEY = 'language';

interface AppContextValue {
  api: Api;
  live: Live;
  language: Language;
  /** Язык выбрал сам человек, а не мы по умолчанию. */
  languageChosen: boolean;
  chooseLanguage: (language: Language) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('Экран должен быть внутри AppProvider');
  return value;
}

export const useApi = (): Api => useApp().api;

export const useLiveConnection = (): Live => useApp().live;

export function useSession() {
  const { subscribe, getState } = useApi();
  return useSyncExternalStore(subscribe, getState);
}

export function useLanguage() {
  const { language, languageChosen, chooseLanguage } = useApp();
  return { language, languageChosen, chooseLanguage };
}

export function useConfig() {
  const api = useApi();
  return useQuery({
    queryKey: ['config'],
    queryFn: () => api.open(appConfigSchema, 'GET', '/config'),
  });
}

/** Стандартные три повтора держали бы человека без сети у пустого экрана 7 секунд. */
const retryOnce = (count: number, error: Error) =>
  count < 1 &&
  error instanceof ApiFailure &&
  (error.code === 'OFFLINE' || error.code === 'INTERNAL');

interface AppProviderProps {
  app: 'passenger' | 'driver';
  theme: ThemeName;
  /** EXPO_PUBLIC_API_URL. Передаёт приложение: Expo подставляет переменную при сборке. */
  apiUrl: string | undefined;
  children: ReactNode;
}

export function AppProvider({ app, theme, apiUrl, children }: AppProviderProps) {
  if (!apiUrl)
    throw new Error('Нет EXPO_PUBLIC_API_URL: создай .env в папке приложения, см. README');
  const [api] = useState(
    () => new Api({ url: apiUrl, app, version: Constants.expoConfig?.version ?? '0.0.0' }),
  );
  const [live] = useState(() => new Live(api));
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: retryOnce } } }),
  );
  useEffect(() => () => client.clear(), [client]);
  // свёрнутое приложение сервер не спрашивает, а после возврата сразу обновляет данные
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) =>
      focusManager.setFocused(state === 'active'),
    );
    return () => listener.remove();
  }, []);
  const [chosen, setChosen] = useState<Language | null>(null);
  const [ready, setReady] = useState(false);
  const fonts = useAppFonts();
  const session = useSyncExternalStore(api.subscribe, api.getState);

  useEffect(() => {
    const loadLanguage = SecureStore.getItemAsync(LANGUAGE_KEY)
      .then((saved) => (saved === 'ru' || saved === 'tg') && setChosen(saved))
      .catch(() => undefined);
    void Promise.all([api.load(), loadLanguage]).then(() => setReady(true));
  }, [api]);

  // у следующего человека на этом телефоне не должно остаться чужих данных
  useEffect(() => {
    if (session.status === 'guest')
      client.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== 'config' });
  }, [client, session.status]);

  // события нужны открытому приложению. В фоне связь только тратила бы заряд
  const userId = session.status === 'user' ? session.user.id : null;
  useEffect(() => {
    if (!userId) return;
    const follow = (state: string | null | undefined) =>
      state === 'background' ? live.stop() : live.start();
    follow(AppState.currentState);
    const listener = AppState.addEventListener('change', follow);
    return () => {
      listener.remove();
      live.stop();
    };
  }, [live, userId]);

  const language = chosen ?? (session.status === 'user' ? session.user.language : 'ru');
  const value = useMemo(
    () => ({
      api,
      live,
      language,
      languageChosen: chosen !== null,
      chooseLanguage: (next: Language) => {
        setChosen(next);
        void SecureStore.setItemAsync(LANGUAGE_KEY, next).catch(() => undefined);
      },
    }),
    [api, live, language, chosen],
  );

  if (!fonts || !ready) return null;
  return (
    <QueryClientProvider client={client}>
      <AppContext value={value}>
        <UiProvider theme={theme} language={language}>
          {children}
        </UiProvider>
      </AppContext>
    </QueryClientProvider>
  );
}
