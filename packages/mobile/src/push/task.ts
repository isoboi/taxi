import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { Api } from '../api';
import { handleResponse } from './answer';

const TASK = 'notification-answer';

interface AnswerTaskOptions {
  app: 'passenger' | 'driver';
  apiUrl: string | undefined;
}

/**
 * Android: кнопка отвечает, даже если приложение закрыто. Вызывать в корневом файле до экранов:
 * система запускает этот файл сама, без окна. На iPhone так нельзя, там кнопка открывает
 * приложение.
 */
export function defineAnswerTask({ app, apiUrl }: AnswerTaskOptions): void {
  // об отсутствии адреса скажет AppProvider
  if (Platform.OS !== 'android' || !apiUrl) return;
  // вход не нужен: в сообщении есть ключ вопроса
  const api = new Api({ url: apiUrl, app, version: Constants.expoConfig?.version ?? '0.0.0' });
  // сюда приходят и сами сообщения, но их handleResponse пропустит
  TaskManager.defineTask(TASK, ({ data }) => handleResponse(api, data));
  Notifications.registerTaskAsync(TASK).catch((error: unknown) =>
    console.warn('Кнопки в уведомлениях не ответят из закрытого приложения', error),
  );
}
