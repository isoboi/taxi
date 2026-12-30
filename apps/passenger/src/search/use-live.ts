import { type Topic, useLiveQuery } from '@taxi/mobile';
import type { QueryKey } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';

/** SEAT-13. paused: человек сейчас меняет данные сам. */
export const useLive = (topic: Topic, queryKey: QueryKey, paused = false) =>
  useLiveQuery({ topic, queryKey, isShown: useIsFocused(), paused });

/** На сколько часы сервера впереди часов телефона, мс. */
export const withClock = <Result extends { now: string }>(result: Result) => ({
  ...result,
  clockOffset: Date.parse(result.now) - Date.now(),
});
