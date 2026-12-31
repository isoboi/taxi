import { type Messages, messages, type Language } from '@taxi/i18n';
import type { ButtonNotice, DeviceInput } from '@taxi/shared';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { z } from 'zod';
import type { Api } from '../api';
import { opensScreen } from './answer';

const NOTICES = {
  passenger: ['ride_confirm', 'time_offer'],
  driver: ['driver_confirm'],
} as const satisfies Record<string, ButtonNotice[]>;

/** Каналы Android и кнопки. Имена каналов и категорий те же, что присылает сервер. */
export async function setUpNotifications(
  app: keyof typeof NOTICES,
  language: Language,
): Promise<void> {
  const { notify: t }: Messages = messages[language];
  const { HIGH, DEFAULT, LOW } = Notifications.AndroidImportance;
  // на iPhone каналов нет, и вызов там ничего не делает
  await Promise.all([
    Notifications.setNotificationChannelAsync('important', { name: t.important, importance: HIGH }),
    Notifications.setNotificationChannelAsync('trip', { name: t.trip, importance: DEFAULT }),
    Notifications.setNotificationChannelAsync('quiet', { name: t.quiet, importance: LOW }),
  ]);
  // пассажиру этот канал в настройках телефона ни к чему
  if (app === 'driver')
    await Notifications.setNotificationChannelAsync('groups', {
      name: t.groups,
      importance: DEFAULT,
    });
  for (const type of NOTICES[app])
    await Notifications.setNotificationCategoryAsync(
      type,
      (['yes', 'no'] as const).map((answer) => ({
        identifier: answer,
        buttonTitle: t.buttons[type][answer],
        options: {
          // закрытое приложение iPhone в фоне не запускает, поэтому открываем его
          opensAppToForeground: Platform.OS === 'ios' || opensScreen(type, answer),
        },
      })),
    );
}

/**
 * Сообщает серверу, куда слать push. Адрес узнать не вышло (нет сети или Firebase): молчим,
 * иначе стёрли бы на сервере прежний рабочий.
 */
export async function registerDevice(api: Api, granted: boolean): Promise<void> {
  const pushToken = granted ? (await Notifications.getExpoPushTokenAsync()).data : null;
  const device: DeviceInput = {
    pushToken,
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
    pushEnabled: granted,
  };
  await api.call(z.unknown(), 'PUT', '/me/device', device);
}
