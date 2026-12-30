import type { PushData } from '@taxi/shared';
import { useQueryClient } from '@tanstack/react-query';
import * as Notifications from 'expo-notifications';
import { useEffect, useRef } from 'react';
import { useApi, useLanguage, useSession } from '../app-provider';
import { handleResponse } from './answer';
import { registerDevice, setUpNotifications } from './device';
import { usePushPermission } from './use-push-permission';

// приложение открыто: без этого телефон сообщение не покажет
Notifications.setNotificationHandler({
  handleNotification: () =>
    Promise.resolve({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
});

/** Один раз на приложение, внутри навигации. onOpen: человек нажал на сообщение. */
export function useNotifications(onOpen: (data: PushData) => void): void {
  const api = useApi();
  const client = useQueryClient();
  const { language } = useLanguage();
  const session = useSession();
  const { permission } = usePushPermission();
  const { app } = api.options;

  useEffect(() => {
    setUpNotifications(app, language).catch((error: unknown) =>
      console.warn('Каналы и кнопки уведомлений не созданы', error),
    );
  }, [app, language]);

  const userId = session.status === 'user' ? session.user.id : null;
  const granted = permission?.granted;
  useEffect(() => {
    if (!userId || granted === undefined) return;
    // не вышло: сервер пришлёт SMS, а при следующем запуске попробуем снова
    registerDevice(api, granted).catch((error: unknown) =>
      console.warn('Адрес для уведомлений не отправлен', error),
    );
  }, [api, userId, granted]);

  const latest = useRef(onOpen);
  useEffect(() => {
    latest.current = onOpen;
  });
  useEffect(() => {
    const handle = (response: Notifications.NotificationResponse) => {
      // иначе то же нажатие вернётся при следующем запуске
      Notifications.clearLastNotificationResponse();
      handleResponse(api, response, (data) => latest.current(data))
        // ответили кнопкой, а этот же вопрос открыт на экране
        .then(() => client.invalidateQueries())
        .catch((error: unknown) => console.warn('Нажатие на уведомление не обработано', error));
    };
    // этим нажатием приложение и открыли
    const first = Notifications.getLastNotificationResponse();
    if (first) handle(first);
    const listener = Notifications.addNotificationResponseReceivedListener(handle);
    return () => listener.remove();
  }, [api, client]);
}
