import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';

const KEY = ['push-permission'];
const ASKED = 'push-asked';

interface PushPermission {
  granted: boolean;
  /** false: телефон своё окно больше не покажет, только настройки. */
  canAsk: boolean;
  wasAsked: boolean;
}

async function read(): Promise<PushPermission> {
  const [{ granted, canAskAgain }, asked] = await Promise.all([
    Notifications.getPermissionsAsync(),
    SecureStore.getItemAsync(ASKED),
  ]);
  return { granted, canAsk: canAskAgain, wasAsked: asked !== null };
}

/** Включены ли уведомления. Вернулся из настроек телефона: узнаём заново. */
export function usePushPermission() {
  const client = useQueryClient();
  const { data } = useQuery({ queryKey: KEY, queryFn: read });
  /** Отказался: больше сами не спрашиваем, даже если телефон позволяет. */
  const remember = () => SecureStore.setItemAsync(ASKED, '1');
  const update = async () => client.setQueryData(KEY, await read());
  return {
    permission: data,
    ask: async () => {
      await remember();
      await Notifications.requestPermissionsAsync();
      await update();
    },
    skip: async () => {
      await remember();
      await update();
    },
  };
}
