import { format, messages } from '@taxi/i18n';
import {
  answeredSchema,
  type ButtonNotice,
  type ButtonPushData,
  buttonPushDataSchema,
  type PushData,
  pushDataSchema,
} from '@taxi/shared';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { z } from 'zod';
import { type Api, ApiFailure } from '../api';

export type ButtonAnswer = 'yes' | 'no';

/** Эти кнопки ничего не отправляют, а открывают экран: человек видит, что будет дальше. */
export const opensScreen = (type: ButtonNotice, answer: string) =>
  type !== 'time_offer' && answer === 'no';

/** Сервер ответил отказом: повторять тот же ответ незачем. */
const isRefused = (error: unknown) =>
  error instanceof ApiFailure &&
  !['OFFLINE', 'INTERNAL', 'RATE_LIMITED', 'UPDATE_REQUIRED'].includes(error.code);

type Content = { data?: unknown; dataString?: string };
const responseSchema = z.object({
  actionIdentifier: z.string(),
  notification: z.object({
    date: z.number(),
    request: z.object({
      identifier: z.string(),
      content: z.custom<Content>((value) => typeof value === 'object' && value !== null),
    }),
  }),
});

/** Данные своего сообщения. null: не наше или испорчено. */
export function readData(content: Content): PushData | null {
  let value = content.data;
  // в фоновую задачу данные приходят текстом: разбирает их только открытое приложение
  if (value === undefined && content.dataString !== undefined)
    try {
      value = JSON.parse(content.dataString);
    } catch {
      return null;
    }
  const button = buttonPushDataSchema.safeParse(value);
  return button.data ?? pushDataSchema.safeParse(value).data ?? null;
}

/** Свёрнутое приложение узнаёт о нажатии дважды: от фоновой задачи и само. */
const handled = new Set<string>();

/** Что открыть. answer: какую кнопку нажали, null: само сообщение. */
export type OpenNotification = (data: PushData, answer: ButtonAnswer | null) => void;

/** onOpen нет: приложение закрыто, открывать экраны негде. */
export async function handleResponse(
  api: Api,
  value: unknown,
  onOpen?: OpenNotification,
): Promise<void> {
  const response = responseSchema.safeParse(value);
  if (!response.success) return;
  const { actionIdentifier: action, notification } = response.data;
  const { identifier, content } = notification.request;
  const data = readData(content);
  if (!data) return;
  const button = buttonPushDataSchema.safeParse(data).data;
  const answer = action === 'yes' || action === 'no' ? action : null;
  const sends = button && answer && !opensScreen(button.type, answer);
  if (!sends && !onOpen) return;

  const key = `${identifier}:${notification.date}:${action}`;
  if (handled.has(key)) return;
  handled.add(key);
  if (!sends) return onOpen?.(data, answer);
  // на iPhone кнопка уже открыла приложение: показываем поездку, а не вопрос
  if (Platform.OS === 'ios') onOpen?.({ ...data, type: 'answered' }, answer);
  await sendAnswer(api, button, answer);
}

async function sendAnswer(api: Api, data: ButtonPushData, answer: ButtonAnswer): Promise<void> {
  const { type, questionId, requestId, tripId, key, language, arrive } = data;
  const answered = { type: 'answered', requestId, tripId };
  const { notify: t } = messages[language];
  let content: Notifications.NotificationContentInput;
  try {
    const path = `/questions/${questionId}/answer-by-key`;
    const saved = await api.open(answeredSchema, 'POST', path, { key, answer });
    // главный первый ответ: он мог быть другим
    const done = t.done[type][saved.answer === 'yes' ? 'yes' : 'no'];
    content = { title: format(done, { arrive }), data: answered };
  } catch (error) {
    content = isRefused(error)
      ? { title: t.refused, body: t.refusedText, data: answered }
      : // с теми же кнопками: ответить можно ещё раз, не открывая приложение
        { title: t.notSent, body: t.notSentText, data: { ...data }, categoryIdentifier: type };
  }
  await forgetQuestion(questionId);
  await Notifications.scheduleNotificationAsync({
    identifier: `answer-${questionId}`,
    content,
    trigger: Platform.OS === 'android' ? { channelId: 'important' } : null,
  });
}

/** Ответ уже есть: сам вопрос и напоминание о нём больше не нужны. */
export async function forgetQuestion(questionId: string): Promise<void> {
  const shown = await Notifications.getPresentedNotificationsAsync();
  await Promise.all(
    shown
      .filter(({ request }) => readData(request.content)?.questionId === questionId)
      .map(({ request }) => Notifications.dismissNotificationAsync(request.identifier)),
  );
}

/** Человек вышел: его сообщения не должны остаться следующему. */
export const forgetNotifications = () =>
  Notifications.dismissAllNotificationsAsync().catch(() => undefined);
